import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  EmploymentLetterService,
  type EmploymentLetterState,
  notEligible,
  ONBOARDING_INCOMPLETE,
} from '../documents/employment-letter.service';
import { documentReference } from '../documents/letterhead';
import { PdfWorkQueue } from '../documents/pdf-work-queue';
import { renderEarningsStatements } from './earnings-statement-pdf';
import {
  type EarningsStatement,
  paidPeriods,
  statementRole,
  yearToDateCents,
} from './earnings-statements';
import { localDate } from './payroll-time';
import { PayrollRepository } from './payroll.repository';
import { PAYROLL_CLOCK } from './payroll.service';

export const EARNINGS_STATEMENTS_DISABLED =
  'Earnings statements are not available yet';
export const EARNINGS_STATEMENTS_NOT_ELIGIBLE =
  'Earnings statements are only available to approved, active instructors';
export const EARNINGS_STATEMENTS_NOT_FOR_NON_AFFILIATED =
  'Earnings statements are only for instructors who teach for the school';
export const EARNINGS_STATEMENTS_LEGAL_NAME_REQUIRED =
  'Add your legal first and last name to your profile to get an earnings statement';
export const STATEMENT_PERIOD_NOT_FOUND =
  'No paid earnings found for one or more of these pay periods';
export const STATEMENT_OTHER_CURRENCY =
  'Earnings statements are issued in CAD only, and one or more of these pay periods include earnings in another currency';
export const STATEMENT_NO_TAUGHT_LESSON =
  'Earnings statements are only available for pay periods in which you taught a lesson';

export interface EarningsStatementPeriod {
  id: string;
  startsOn: string;
  endsOn: string;
  paidOn: string;
  gross: number;
  currency: string;
}

export interface EarningsStatementsResponse {
  state: EmploymentLetterState;
  periods: EarningsStatementPeriod[];
}

export interface EarningsStatementFile {
  filename: string;
  bytes: Uint8Array;
}

@Injectable()
export class EarningsStatementsService {
  private readonly now: () => Date;

  constructor(
    private readonly letters: EmploymentLetterService,
    private readonly repo: PayrollRepository,
    private readonly pdfQueue: PdfWorkQueue,
    @Optional() @Inject(PAYROLL_CLOCK) clock?: () => Date,
  ) {
    this.now = clock ?? (() => new Date());
  }

  async list(authUserId: string): Promise<EarningsStatementsResponse> {
    const eligibility = await this.letters.eligibility(authUserId);
    if (eligibility.state !== 'ready') {
      return { state: eligibility.state, periods: [] };
    }
    const periods = paidPeriods(
      await this.repo.linesForInstructor(eligibility.instructor.id),
    );
    return {
      state: 'ready',
      periods: periods
        .filter((period) => !period.hasOtherCurrency && period.hasTaughtLesson)
        .map((period) => ({
          id: period.id,
          startsOn: period.startsOn,
          endsOn: period.endsOn,
          paidOn: period.paidOn,
          gross: period.grossCents / 100,
          currency: period.currency,
        })),
    };
  }

  async generate(
    authUserId: string,
    periodIds: string[],
  ): Promise<EarningsStatementFile> {
    const eligibility = await this.letters.eligibility(authUserId);
    switch (eligibility.state) {
      case 'disabled':
        throw new NotFoundException(EARNINGS_STATEMENTS_DISABLED);
      case 'not_eligible':
        throw notEligible(
          eligibility.nonAffiliated,
          EARNINGS_STATEMENTS_NOT_FOR_NON_AFFILIATED,
          EARNINGS_STATEMENTS_NOT_ELIGIBLE,
        );
      case 'onboarding_incomplete':
        throw new ForbiddenException(ONBOARDING_INCOMPLETE);
      case 'legal_name_missing':
        throw new ConflictException(EARNINGS_STATEMENTS_LEGAL_NAME_REQUIRED);
    }
    const { instructor, legalName } = eligibility;
    const periods = paidPeriods(
      await this.repo.linesForInstructor(instructor.id),
    );
    const wanted = new Set(periodIds);
    const chosen = periods
      .filter((period) => wanted.has(period.id))
      .sort((a, b) => a.startsOn.localeCompare(b.startsOn));
    if (chosen.length !== wanted.size) {
      throw new NotFoundException(STATEMENT_PERIOD_NOT_FOUND);
    }
    if (chosen.some((period) => period.hasOtherCurrency)) {
      throw new ConflictException(STATEMENT_OTHER_CURRENCY);
    }
    if (chosen.some((period) => !period.hasTaughtLesson)) {
      throw new ConflictException(STATEMENT_NO_TAUGHT_LESSON);
    }
    const issueDate = localDate(this.now());
    const secret = this.letters.referenceSecret();
    const payeeRole = statementRole(
      await this.letters.verifiedCertifications(instructor.id, issueDate),
    );
    const statements: EarningsStatement[] = chosen.map((period) => ({
      ...period,
      number: documentReference(
        secret,
        'SSE',
        period.startsOn,
        period.id,
        instructor.id,
      ),
      issueDate,
      payeeName: legalName,
      payeeEmail: instructor.email,
      payeeRole,
      ytdYear: period.paidOn.slice(0, 4),
      ytdCents: yearToDateCents(periods, period),
    }));
    const bytes = await this.pdfQueue.run(() =>
      renderEarningsStatements(statements),
    );
    const first = chosen[0].startsOn;
    const last = chosen[chosen.length - 1].endsOn;
    return { filename: `earnings-statement-${first}_${last}.pdf`, bytes };
  }
}
