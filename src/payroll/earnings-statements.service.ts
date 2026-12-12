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
  type InstructorEligibility,
  ONBOARDING_INCOMPLETE,
} from '../documents/employment-letter.service';
import { documentReference } from '../documents/letterhead';
import { PdfWorkQueue } from '../documents/pdf-work-queue';
import {
  EarningsStatementIssuesRepository,
  type StatementIssueRow,
} from './earnings-statement-issues.repository';
import { renderEarningsStatements } from './earnings-statement-pdf';
import {
  type EarningsStatement,
  type PaidPeriod,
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
  issuedOn: string | null;
  gross: number;
  currency: string;
}

export interface EarningsStatementsResponse {
  state: InstructorEligibility['state'];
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
    private readonly issues: EarningsStatementIssuesRepository,
    @Optional() @Inject(PAYROLL_CLOCK) clock?: () => Date,
  ) {
    this.now = clock ?? (() => new Date());
  }

  async list(authUserId: string): Promise<EarningsStatementsResponse> {
    const eligibility = await this.letters.eligibility(authUserId);
    if (eligibility.state !== 'ready') {
      return { state: eligibility.state, periods: [] };
    }
    const instructorId = eligibility.instructor.id;
    const [lines, issues] = await Promise.all([
      this.repo.linesForInstructor(instructorId),
      this.storedIssues(instructorId),
    ]);
    const periods = paidPeriods(lines);
    return {
      state: 'ready',
      periods: periods
        .filter((period) => !period.hasOtherCurrency && period.hasTaughtLesson)
        .map((period) => ({
          id: period.id,
          startsOn: period.startsOn,
          endsOn: period.endsOn,
          paidOn: period.paidOn,
          issuedOn: currentIssue(period, issues)?.issued_on ?? null,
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
        throw new ForbiddenException(EARNINGS_STATEMENTS_NOT_ELIGIBLE);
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
    const today = localDate(this.now());
    const secret = this.letters.referenceSecret();
    const stored = await this.storedIssues(instructor.id);
    const issued = await Promise.all(
      chosen.map(async (period) => {
        const current = currentIssue(period, stored);
        if (current) {
          return current;
        }
        const reissue = stored.has(period.id) ? [period.finalizedAt] : [];
        return this.issues.issue({
          instructorId: instructor.id,
          periodId: period.id,
          periodFinalizedAt: period.finalizedAt,
          issuedOn: today,
          statementNo: documentReference(
            secret,
            'SSE',
            period.startsOn,
            period.id,
            instructor.id,
            ...reissue,
          ),
        });
      }),
    );
    const issueDates = [...new Set(issued.map((issue) => issue.issued_on))];
    const roles = new Map(
      await Promise.all(
        issueDates.map(
          async (date): Promise<[string, string]> => [
            date,
            statementRole(
              await this.letters.verifiedCertifications(instructor.id, date),
            ),
          ],
        ),
      ),
    );
    const statements: EarningsStatement[] = chosen.map((period, index) => ({
      ...period,
      number: issued[index].statement_no,
      issueDate: issued[index].issued_on,
      payeeName: legalName,
      payeeEmail: instructor.email,
      payeeRole: roles.get(issued[index].issued_on) as string,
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

  private async storedIssues(
    instructorId: string,
  ): Promise<Map<string, StatementIssueRow>> {
    const rows = await this.issues.forInstructor(instructorId);
    return new Map(rows.map((row) => [row.period_id, row]));
  }
}

function currentIssue(
  period: PaidPeriod,
  issues: Map<string, StatementIssueRow>,
): StatementIssueRow | null {
  const issue = issues.get(period.id);
  return issue &&
    Date.parse(issue.period_finalized_at) === Date.parse(period.finalizedAt)
    ? issue
    : null;
}
