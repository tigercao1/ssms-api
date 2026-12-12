import { Inject, Injectable } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { check, type DbResult } from '../database/db-result';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';

export const EMPLOYMENT_LETTER_ISSUES_TABLE = 'employment_letter_issues';

export interface EmploymentLetterIssue {
  instructorId: string;
  seasonKey: string;
  issuedOn: string;
  reference: string;
}

export interface LetterIssueOutcome {
  allowed: boolean;
  remaining: number;
}

export abstract class EmploymentLetterIssuesRepository {
  abstract issuedDates(
    instructorId: string,
    seasonKey: string,
  ): Promise<string[]>;
  abstract issue(
    issue: EmploymentLetterIssue,
    limit: number,
  ): Promise<LetterIssueOutcome>;
}

@Injectable()
export class SupabaseEmploymentLetterIssuesRepository extends EmploymentLetterIssuesRepository {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
  ) {
    super();
  }

  async issuedDates(
    instructorId: string,
    seasonKey: string,
  ): Promise<string[]> {
    const { data, error } = (await this.supabase
      .from(EMPLOYMENT_LETTER_ISSUES_TABLE)
      .select('issued_on')
      .eq('instructor_id', instructorId)
      .eq('season_key', seasonKey)
      .order('issued_on', { ascending: true })) as DbResult<
      { issued_on: string }[]
    >;
    check(error, 'list employment letter issues');
    return (data ?? []).map((row) => row.issued_on);
  }

  async issue(
    issue: EmploymentLetterIssue,
    limit: number,
  ): Promise<LetterIssueOutcome> {
    const { data, error } = (await this.supabase
      .rpc('issue_employment_letter', {
        p_instructor_id: issue.instructorId,
        p_season_key: issue.seasonKey,
        p_issued_on: issue.issuedOn,
        p_reference: issue.reference,
        p_limit: limit,
      })
      .single()) as DbResult<LetterIssueOutcome>;
    check(error, 'issue employment letter');
    if (!data) {
      throw new Error('Failed to issue employment letter: no row returned');
    }
    return { allowed: data.allowed, remaining: data.remaining };
  }
}
