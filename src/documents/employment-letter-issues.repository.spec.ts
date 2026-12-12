import { DatabaseError } from '../database/db-result';
import { SupabaseEmploymentLetterIssuesRepository } from './employment-letter-issues.repository';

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
    const query = {
      select: () => query,
      eq: (column: string, value: string) => {
        this.filters.push([column, value]);
        return query;
      },
      order: () => Promise.resolve(this.result),
    };
    return query;
  }
}

function makeRepo() {
  const fake = new FakeSupabase();
  return {
    fake,
    repo: new SupabaseEmploymentLetterIssuesRepository(fake as never),
  };
}

const ISSUE = {
  instructorId: 'inst-1',
  seasonKey: '2026/27',
  issuedOn: '2026-12-11',
  reference: 'SSL-20261211-ABCDEF',
};

describe('SupabaseEmploymentLetterIssuesRepository', () => {
  it('lists the dates issued in a season', async () => {
    const { fake, repo } = makeRepo();
    fake.result = {
      data: [{ issued_on: '2026-11-02' }, { issued_on: '2026-12-11' }],
      error: null,
    };
    await expect(repo.issuedDates('inst-1', '2026/27')).resolves.toEqual([
      '2026-11-02',
      '2026-12-11',
    ]);
    expect(fake.filters).toEqual([
      ['instructor_id', 'inst-1'],
      ['season_key', '2026/27'],
    ]);
  });

  it('records an issue through issue_employment_letter', async () => {
    const { fake, repo } = makeRepo();
    fake.result = { data: { allowed: false, remaining: 0 }, error: null };
    await expect(repo.issue(ISSUE, 2)).resolves.toEqual({
      allowed: false,
      remaining: 0,
    });
    expect(fake.rpcCalls).toEqual([
      {
        name: 'issue_employment_letter',
        params: {
          p_instructor_id: 'inst-1',
          p_season_key: '2026/27',
          p_issued_on: '2026-12-11',
          p_reference: 'SSL-20261211-ABCDEF',
          p_limit: 2,
        },
      },
    ]);
  });

  it('throws when the database fails', async () => {
    const { fake, repo } = makeRepo();
    fake.result = { data: null, error: { message: 'boom' } };
    await expect(repo.issue(ISSUE, 2)).rejects.toThrow(DatabaseError);
    await expect(repo.issuedDates('inst-1', '2026/27')).rejects.toThrow(
      'Failed to list employment letter issues: boom',
    );
  });

  it('throws when the function returns no row', async () => {
    const { repo } = makeRepo();
    await expect(repo.issue(ISSUE, 2)).rejects.toThrow(
      'Failed to issue employment letter: no row returned',
    );
  });
});
