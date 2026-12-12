import { createHash, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { DocumentInstructorRow } from '../documents/documents.types';
import {
  EmploymentLetterService,
  type InstructorEligibility,
  ONBOARDING_INCOMPLETE,
} from '../documents/employment-letter.service';
import { documentReference } from '../documents/letterhead';
import { PdfWorkQueue } from '../documents/pdf-work-queue';
import { PrivateStorageClient } from '../documents/private-storage.client';
import { storageKeys } from '../documents/storage-keys';
import {
  EarningsStatementIssuesRepository,
  type StatementIssueRow,
} from './earnings-statement-issues.repository';
import {
  combineEarningsStatements,
  renderEarningsStatements,
} from './earnings-statement-pdf';
import {
  type EarningsStatement,
  type PaidPeriod,
  paidPeriods,
  statementRole,
  yearToDateCents,
} from './earnings-statements';
import { localDate } from './payroll-time';
import {
  type InstructorLineRow,
  PayrollRepository,
} from './payroll.repository';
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

export const STATEMENT_PERIOD_CHANGED =
  'This pay period was just updated, please try again';
export const STATEMENT_CORRUPTED =
  'This earnings statement could not be read, please contact us';
export const STATEMENT_MISSING =
  'The stored statement is missing, contact admin@ssnow.club';

const ISSUE_ATTEMPTS = 2;
const STATEMENT_MAX_BYTES = 20 * 1024 * 1024;
const PDF_CONTENT_TYPE = 'application/pdf';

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
  private readonly logger = new Logger(EarningsStatementsService.name);
  private readonly now: () => Date;

  constructor(
    private readonly letters: EmploymentLetterService,
    private readonly repo: PayrollRepository,
    private readonly pdfQueue: PdfWorkQueue,
    private readonly issues: EarningsStatementIssuesRepository,
    private readonly storage: PrivateStorageClient,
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
    for (let attempt = 0; attempt < ISSUE_ATTEMPTS; attempt++) {
      const file = await this.tryGenerate(
        eligibility.instructor,
        eligibility.legalName,
        periodIds,
      );
      if (file) {
        return file;
      }
    }
    throw new ConflictException(STATEMENT_PERIOD_CHANGED);
  }

  private async tryGenerate(
    instructor: DocumentInstructorRow,
    legalName: string,
    periodIds: string[],
  ): Promise<EarningsStatementFile | null> {
    const rows = await this.repo.linesForInstructor(instructor.id);
    const periods = paidPeriods(rows);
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
    if (!readInOneVersion(rows, wanted)) {
      return null;
    }
    const today = localDate(this.now());
    const secret = this.letters.referenceSecret();
    const stored = await this.storedIssues(instructor.id);
    let role: Promise<string> | null = null;
    const issued = await Promise.all(
      chosen.map((period) => {
        const current = currentIssue(period, stored);
        if (current) {
          return this.storedStatement(instructor.id, current);
        }
        role ??= this.letters
          .verifiedCertifications(instructor.id, today)
          .then(statementRole);
        return this.issueStatement(
          {
            ...period,
            number: documentReference(
              secret,
              'SSE',
              period.startsOn,
              period.id,
              instructor.id,
              ...(stored.has(period.id) ? [period.finalizedAt] : []),
            ),
            issueDate: today,
            payeeName: legalName,
            payeeEmail: instructor.email,
            ytdYear: period.paidOn.slice(0, 4),
            ytdCents: yearToDateCents(periods, period),
          },
          instructor.id,
          role,
          stored.get(period.id) ?? null,
        );
      }),
    );
    const statements = issued.filter(
      (statement): statement is IssuedStatement => statement !== null,
    );
    if (statements.length !== issued.length) {
      return null;
    }
    const bytes =
      statements.length === 1
        ? statements[0].bytes
        : await this.pdfQueue.run(() => combineEarningsStatements(statements));
    const first = chosen[0].startsOn;
    const last = chosen[chosen.length - 1].endsOn;
    return { filename: `earnings-statement-${first}_${last}.pdf`, bytes };
  }

  private async issueStatement(
    draft: Omit<EarningsStatement, 'payeeRole'>,
    instructorId: string,
    role: Promise<string>,
    previous: StatementIssueRow | null,
  ): Promise<IssuedStatement | null> {
    const statement = { ...draft, payeeRole: await role };
    const bytes = await this.pdfQueue.run(() =>
      renderEarningsStatements([statement]),
    );
    const sha256 = sha256Hex(bytes);
    const objectKey = storageKeys.earningsStatement(
      instructorId,
      statement.id,
      statement.number,
      randomUUID(),
      sha256,
    );
    await this.storage.put(objectKey, bytes, PDF_CONTENT_TYPE);
    const issue = await this.issues.issue({
      instructorId,
      periodId: statement.id,
      periodFinalizedAt: statement.finalizedAt,
      issuedOn: statement.issueDate,
      statementNo: statement.number,
      objectKey,
      sha256,
    });
    if (issue?.object_key !== objectKey) {
      await this.storage.delete(objectKey);
      return issue ? this.storedStatement(instructorId, issue) : null;
    }
    if (previous && previous.object_key !== objectKey) {
      await this.discard(previous.object_key);
    }
    return { issueDate: issue.issued_on, bytes };
  }

  private async storedStatement(
    instructorId: string,
    issue: StatementIssueRow,
  ): Promise<IssuedStatement | null> {
    const bytes = await this.storage.getBuffer(
      issue.object_key,
      STATEMENT_MAX_BYTES,
    );
    if (!bytes) {
      const latest = (await this.storedIssues(instructorId)).get(
        issue.period_id,
      );
      if (latest?.object_key === issue.object_key) {
        this.logger.error(
          `Issued earnings statement ${issue.object_key} is missing from storage`,
        );
        throw new InternalServerErrorException(STATEMENT_MISSING);
      }
      return null;
    }
    if (sha256Hex(bytes) !== issue.sha256) {
      throw new InternalServerErrorException(STATEMENT_CORRUPTED);
    }
    return { issueDate: issue.issued_on, bytes: new Uint8Array(bytes) };
  }

  private async discard(objectKey: string): Promise<void> {
    try {
      await this.storage.delete(objectKey);
    } catch (err) {
      this.logger.warn(
        `Could not delete replaced earnings statement ${objectKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async storedIssues(
    instructorId: string,
  ): Promise<Map<string, StatementIssueRow>> {
    const rows = await this.issues.forInstructor(instructorId);
    return new Map(rows.map((row) => [row.period_id, row]));
  }
}

interface IssuedStatement {
  issueDate: string;
  bytes: Uint8Array;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readInOneVersion(
  rows: InstructorLineRow[],
  periodIds: Set<string>,
): boolean {
  const finalizedAt = new Map<string, string | null>();
  for (const row of rows) {
    if (!periodIds.has(row.period_id)) {
      continue;
    }
    const value = row.period?.finalized_at ?? null;
    if (
      finalizedAt.has(row.period_id) &&
      finalizedAt.get(row.period_id) !== value
    ) {
      return false;
    }
    finalizedAt.set(row.period_id, value);
  }
  return true;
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
