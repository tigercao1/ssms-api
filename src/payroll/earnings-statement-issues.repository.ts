import { Inject, Injectable } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { check, type DbResult } from '../database/db-result';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';

export const EARNINGS_STATEMENT_ISSUES_TABLE = 'earnings_statement_issues';
const ISSUE_COLUMNS =
  'period_id, statement_no, issued_on, period_finalized_at, object_key, sha256';

export interface StatementIssueRow {
  period_id: string;
  statement_no: string;
  issued_on: string;
  period_finalized_at: string;
  object_key: string;
  sha256: string;
}

export interface NewStatementIssue {
  instructorId: string;
  periodId: string;
  periodFinalizedAt: string;
  issuedOn: string;
  statementNo: string;
  objectKey: string;
  sha256: string;
}

export abstract class EarningsStatementIssuesRepository {
  abstract forInstructor(instructorId: string): Promise<StatementIssueRow[]>;
  abstract issue(issue: NewStatementIssue): Promise<StatementIssueRow | null>;
}

@Injectable()
export class SupabaseEarningsStatementIssuesRepository extends EarningsStatementIssuesRepository {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
  ) {
    super();
  }

  async forInstructor(instructorId: string): Promise<StatementIssueRow[]> {
    const { data, error } = (await this.supabase
      .from(EARNINGS_STATEMENT_ISSUES_TABLE)
      .select(ISSUE_COLUMNS)
      .eq('instructor_id', instructorId)) as DbResult<StatementIssueRow[]>;
    check(error, 'list earnings statement issues');
    return data ?? [];
  }

  async issue(issue: NewStatementIssue): Promise<StatementIssueRow | null> {
    const { data, error } = (await this.supabase
      .rpc('issue_earnings_statement', {
        p_instructor_id: issue.instructorId,
        p_period_id: issue.periodId,
        p_period_finalized_at: issue.periodFinalizedAt,
        p_issued_on: issue.issuedOn,
        p_statement_no: issue.statementNo,
        p_object_key: issue.objectKey,
        p_sha256: issue.sha256,
      })
      .maybeSingle()) as DbResult<StatementIssueRow>;
    check(error, 'issue earnings statement');
    if (!data) {
      return null;
    }
    return {
      period_id: data.period_id,
      statement_no: data.statement_no,
      issued_on: data.issued_on,
      period_finalized_at: data.period_finalized_at,
      object_key: data.object_key,
      sha256: data.sha256,
    };
  }
}
