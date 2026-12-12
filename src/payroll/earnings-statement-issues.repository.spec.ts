import { DatabaseError } from '../database/db-result';
import { SupabaseEarningsStatementIssuesRepository } from './earnings-statement-issues.repository';

type Result = { data: unknown; error: { message: string } | null };

class FakeSupabase {
  result: Result = { data: null, error: null };
  rpcCalls: Array<{ name: string; params: unknown }> = [];
  filters: Array<[string, string]> = [];

  rpc(name: string, params: unknown) {
    this.rpcCalls.push({ name, params });
    return { single: () => Promise.resolve(this.result) };
  }

  from() {
    return {
      select: () => ({
        eq: (column: string, value: string) => {
          this.filters.push([column, value]);
          return Promise.resolve(this.result);
        },
      }),
    };
  }
}

function makeRepo() {
  const fake = new FakeSupabase();
  return {
    fake,
    repo: new SupabaseEarningsStatementIssuesRepository(fake as never),
  };
}

const ROW = {
  period_id: 'period-1',
  statement_no: 'SSE-20251215-ABCDEF',
  issued_on: '2026-01-20',
  period_finalized_at: '2026-01-16T17:00:00+00:00',
};

const ISSUE = {
  instructorId: 'inst-1',
  periodId: 'period-1',
  periodFinalizedAt: '2026-01-16T17:00:00+00:00',
  issuedOn: '2026-01-20',
  statementNo: 'SSE-20251215-ABCDEF',
};

describe('SupabaseEarningsStatementIssuesRepository', () => {
  it('lists the issues of an instructor', async () => {
    const { fake, repo } = makeRepo();
    fake.result = { data: [ROW], error: null };
    await expect(repo.forInstructor('inst-1')).resolves.toEqual([ROW]);
    expect(fake.filters).toEqual([['instructor_id', 'inst-1']]);
  });

  it('records an issue through issue_earnings_statement', async () => {
    const { fake, repo } = makeRepo();
    fake.result = {
      data: { ...ROW, instructor_id: 'inst-1', created_at: 'x' },
      error: null,
    };
    await expect(repo.issue(ISSUE)).resolves.toEqual(ROW);
    expect(fake.rpcCalls).toEqual([
      {
        name: 'issue_earnings_statement',
        params: {
          p_instructor_id: 'inst-1',
          p_period_id: 'period-1',
          p_period_finalized_at: '2026-01-16T17:00:00+00:00',
          p_issued_on: '2026-01-20',
          p_statement_no: 'SSE-20251215-ABCDEF',
        },
      },
    ]);
  });

  it('throws when the database fails', async () => {
    const { fake, repo } = makeRepo();
    fake.result = { data: null, error: { message: 'boom' } };
    await expect(repo.issue(ISSUE)).rejects.toThrow(DatabaseError);
    await expect(repo.forInstructor('inst-1')).rejects.toThrow(
      'Failed to list earnings statement issues: boom',
    );
  });

  it('throws when the function returns no row', async () => {
    const { repo } = makeRepo();
    await expect(repo.issue(ISSUE)).rejects.toThrow(
      'Failed to issue earnings statement: no row returned',
    );
  });
});
