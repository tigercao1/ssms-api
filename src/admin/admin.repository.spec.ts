import { InternalServerErrorException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  cappedSupabase,
  POSTGREST_MAX_ROWS,
} from '../../test/helpers/capped-supabase';
import { recordingSupabase } from '../../test/helpers/lessons-fakes';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';
import { AdminRepository, SupabaseAdminRepository } from './admin.repository';

/**
 * Chainable Supabase double: every builder method returns the builder and
 * records its args; the terminal call (`maybeSingle`/`single`) or awaiting the
 * builder resolves to the configured `{ data, error }`.
 */
function makeSupabaseStub(result: {
  data?: unknown;
  count?: number | null;
  error?: { message: string; code?: string } | null;
}) {
  const calls: {
    from?: string;
    select?: unknown[];
    eq: unknown[][];
    gt: unknown[][];
    or: unknown[][];
    order: unknown[][];
    update?: unknown;
    insert?: unknown;
    delete?: boolean;
  } = { eq: [], gt: [], or: [], order: [] };

  const resolved = {
    data: result.data ?? null,
    count: result.count ?? null,
    error: result.error ?? null,
  };

  const builder: Record<string, unknown> = {};
  builder.select = jest.fn((...a: unknown[]) => {
    calls.select = a;
    return builder;
  });
  builder.eq = jest.fn((...a: unknown[]) => {
    calls.eq.push(a);
    return builder;
  });
  builder.gt = jest.fn((...a: unknown[]) => {
    calls.gt.push(a);
    return builder;
  });
  builder.or = jest.fn((...a: unknown[]) => {
    calls.or.push(a);
    return builder;
  });
  builder.order = jest.fn((...a: unknown[]) => {
    calls.order.push(a);
    return builder;
  });
  builder.range = jest.fn(() => builder);
  builder.update = jest.fn((v: unknown) => {
    calls.update = v;
    return builder;
  });
  builder.insert = jest.fn((v: unknown) => {
    calls.insert = v;
    return builder;
  });
  builder.delete = jest.fn(() => {
    calls.delete = true;
    return builder;
  });
  builder.maybeSingle = jest.fn(() => Promise.resolve(resolved));
  builder.single = jest.fn(() => Promise.resolve(resolved));
  builder.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(resolved).then(resolve);

  const client = {
    from: jest.fn((table: string) => {
      calls.from = table;
      return builder;
    }),
  };
  return { client, calls };
}

const FIRST_PAGE = { limit: 50, offset: 0 };

async function build(stub: ReturnType<typeof makeSupabaseStub>) {
  const moduleRef = await Test.createTestingModule({
    providers: [
      { provide: AdminRepository, useClass: SupabaseAdminRepository },
      { provide: SUPABASE_CLIENT, useValue: stub.client },
    ],
  }).compile();
  return moduleRef.get(AdminRepository);
}

describe('SupabaseAdminRepository', () => {
  it('listInstructors matches every search word against English name, Chinese name or email', async () => {
    const stub = makeSupabaseStub({ data: [] });
    const repo = await build(stub);

    await repo.listInstructors({ q: ' eric  wang ' }, FIRST_PAGE);
    expect(stub.calls.or).toEqual([
      [
        'display_name_en.ilike."%eric%",display_name_zh.ilike."%eric%",email.ilike."%eric%"',
      ],
      [
        'display_name_en.ilike."%wang%",display_name_zh.ilike."%wang%",email.ilike."%wang%"',
      ],
    ]);

    stub.calls.or = [];
    await repo.listInstructors({ q: '   ' }, FIRST_PAGE);
    expect(stub.calls.or).toEqual([]);
  });

  it('listInstructors applies no eq filters when none given, orders deterministically', async () => {
    const stub = makeSupabaseStub({ data: [] });
    const repo = await build(stub);

    await repo.listInstructors({}, FIRST_PAGE);

    expect(stub.calls.from).toBe('instructors');
    expect(stub.calls.eq).toEqual([]);
    expect(stub.calls.order).toEqual([
      ['inserted_at', { ascending: false }],
      ['id', { ascending: true }],
    ]);
  });

  it('listInstructors selects min_student_age', async () => {
    const stub = makeSupabaseStub({ data: [] });
    const repo = await build(stub);

    await repo.listInstructors({}, FIRST_PAGE);

    expect(String(stub.calls.select?.[0])).toContain('min_student_age');
  });

  it('listInstructors embeds the linked calendar in the same query', async () => {
    const stub = makeSupabaseStub({ data: [] });
    const repo = await build(stub);

    await repo.listInstructors({}, FIRST_PAGE);

    expect(String(stub.calls.select?.[0])).toMatch(
      /, instructor_calendars\(instructor_id\)$/,
    );
  });

  it('listInstructors narrows by status and isActive', async () => {
    const stub = makeSupabaseStub({ data: [] });
    const repo = await build(stub);

    await repo.listInstructors(
      { status: 'pending', isActive: false },
      FIRST_PAGE,
    );

    expect(stub.calls.eq).toEqual([
      ['approval_status', 'pending'],
      ['is_active', false],
    ]);
  });

  it('listInstructors narrows by instructor type', async () => {
    const stub = makeSupabaseStub({ data: [] });
    const repo = await build(stub);

    await repo.listInstructors(
      { instructorType: 'non_affiliated' },
      FIRST_PAGE,
    );

    expect(stub.calls.eq).toEqual([['instructor_type', 'non_affiliated']]);
    expect(stub.calls.select?.[0]).toContain('instructor_type');
  });

  it('listInstructors surfaces Supabase errors as 500', async () => {
    const stub = makeSupabaseStub({ error: { message: 'boom' } });
    const repo = await build(stub);
    await expect(repo.listInstructors({}, FIRST_PAGE)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });

  it(`listAllInstructors reads past the ${POSTGREST_MAX_ROWS}-row response cap, newest first`, async () => {
    const rows = Array.from({ length: POSTGREST_MAX_ROWS + 1 }, (_, i) => ({
      id: `i${String(i).padStart(4, '0')}`,
      inserted_at: '2026-01-01T00:00:00Z',
    }));
    const { client, requests } = cappedSupabase({ instructors: rows });
    const listed = await new SupabaseAdminRepository(
      client as never,
    ).listAllInstructors({});
    expect(listed.map((row) => row.id)).toEqual(rows.map((row) => row.id));
    expect(requests).toEqual([
      { table: 'instructors', range: [0, 999] },
      { table: 'instructors', range: [1000, 1999] },
    ]);
  });

  it('listInstructors pages filtered matches with a range and an exact count', async () => {
    const { client, queries } = recordingSupabase({
      instructors: { data: [{ id: 'i51' }], error: null, count: 51 },
    });
    await expect(
      new SupabaseAdminRepository(client).listInstructors(
        { status: 'approved', isActive: true, q: 'wang' },
        { limit: 50, offset: 50 },
      ),
    ).resolves.toEqual({ rows: [{ id: 'i51' }], total: 51 });
    expect(queries[0].ops).toEqual([
      ['select', expect.any(String), { count: 'exact' }],
      ['eq', 'approval_status', 'approved'],
      ['eq', 'is_active', true],
      [
        'or',
        'display_name_en.ilike."%wang%",display_name_zh.ilike."%wang%",email.ilike."%wang%"',
      ],
      ['order', 'inserted_at', { ascending: false }],
      ['order', 'id', { ascending: true }],
      ['range', 50, 99],
    ]);
  });

  it('listInstructors answers a page past the end with no rows and the real filtered total', async () => {
    const { client, queries } = recordingSupabase({
      instructors: [
        {
          data: null,
          error: {
            message: 'Requested range not satisfiable',
            code: 'PGRST103',
          },
        },
        { data: null, error: null, count: 7 },
      ],
    });
    await expect(
      new SupabaseAdminRepository(client).listInstructors(
        { status: 'pending', q: 'eric' },
        { limit: 50, offset: 500 },
      ),
    ).resolves.toEqual({ rows: [], total: 7 });
    expect(queries[1].ops).toEqual([
      ['select', 'id', { count: 'exact', head: true }],
      ['eq', 'approval_status', 'pending'],
      [
        'or',
        'display_name_en.ilike."%eric%",display_name_zh.ilike."%eric%",email.ilike."%eric%"',
      ],
    ]);
  });

  it.each([
    [true, ['not', 'instructor_calendars', 'is', null]],
    [false, ['is', 'instructor_calendars', null]],
  ])(
    'listInstructors with calendarConnected=%s filters on the calendar embed',
    async (calendarConnected, calendarOp) => {
      const { client, queries } = recordingSupabase({
        instructors: { data: [], error: null, count: 0 },
      });
      await new SupabaseAdminRepository(client).listInstructors(
        { status: 'approved', calendarConnected },
        { limit: 50, offset: 0 },
      );
      expect(queries[0].ops).toEqual([
        [
          'select',
          expect.stringMatching(/, instructor_calendars\(instructor_id\)$/),
          { count: 'exact' },
        ],
        ['eq', 'approval_status', 'approved'],
        calendarOp,
        ['order', 'inserted_at', { ascending: false }],
        ['order', 'id', { ascending: true }],
        ['range', 0, 49],
      ]);
    },
  );

  it.each([
    [true, ['not', 'instructor_calendars', 'is', null]],
    [false, ['is', 'instructor_calendars', null]],
  ])(
    'listInstructors counts a past-the-end page with calendarConnected=%s through the calendar embed',
    async (calendarConnected, calendarOp) => {
      const { client, queries } = recordingSupabase({
        instructors: [
          {
            data: null,
            error: {
              message: 'Requested range not satisfiable',
              code: 'PGRST103',
            },
          },
          { data: null, error: null, count: 3 },
        ],
      });
      await expect(
        new SupabaseAdminRepository(client).listInstructors(
          { isActive: true, calendarConnected },
          { limit: 50, offset: 500 },
        ),
      ).resolves.toEqual({ rows: [], total: 3 });
      expect(queries[1].ops).toEqual([
        [
          'select',
          'id, instructor_calendars(instructor_id)',
          { count: 'exact', head: true },
        ],
        ['eq', 'is_active', true],
        calendarOp,
      ]);
    },
  );

  it('listInstructors surfaces a failed past-the-end count as 500', async () => {
    const { client } = recordingSupabase({
      instructors: [
        { data: null, error: { message: 'range', code: 'PGRST103' } },
        { data: null, error: { message: 'boom' } },
      ],
    });
    await expect(
      new SupabaseAdminRepository(client).listInstructors(
        {},
        { limit: 50, offset: 500 },
      ),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('updateInstructor sends the patch and returns the row', async () => {
    const row = { id: 'i1', approval_status: 'approved' };
    const stub = makeSupabaseStub({ data: row });
    const repo = await build(stub);

    const result = await repo.updateInstructor('i1', {
      approval_status: 'approved',
    });

    expect(stub.calls.update).toEqual({ approval_status: 'approved' });
    expect(stub.calls.eq).toEqual([['id', 'i1']]);
    expect(result).toEqual(row);
  });

  it('insertReference maps camelCase input to snake_case columns', async () => {
    const row = {
      id: 'r1',
      key: 'language.fr',
      name: 'French',
      sort_order: 5,
      is_active: true,
    };
    const stub = makeSupabaseStub({ data: row });
    const repo = await build(stub);

    const result = await repo.insertReference('languages', {
      key: 'language.fr',
      name: 'French',
      nameZh: '法语',
      nameEnTranslatedBy: null,
      nameZhTranslatedBy: 'gemini-test',
      sortOrder: 5,
      isActive: true,
    });

    expect(stub.calls.from).toBe('languages');
    expect(stub.calls.insert).toEqual({
      key: 'language.fr',
      name: 'French',
      name_zh: '法语',
      name_en_translated_by: null,
      name_zh_translated_by: 'gemini-test',
      sort_order: 5,
      is_active: true,
    });
    expect(result).toEqual(row);
  });

  it('insertReference re-throws the raw error (so the service can map 23505)', async () => {
    const stub = makeSupabaseStub({ error: { message: 'dup', code: '23505' } });
    const repo = await build(stub);
    await expect(
      repo.insertReference('languages', {
        key: 'k',
        name: 'n',
        nameZh: null,
        nameEnTranslatedBy: null,
        nameZhTranslatedBy: null,
        sortOrder: 0,
        isActive: true,
      }),
    ).rejects.toMatchObject({ code: '23505' });
  });

  const refRow = {
    id: 'r1',
    key: 'location.whistler',
    name: 'Whistler',
    sort_order: 1,
    is_active: false,
  };

  it('listReferences reads every row (no is_active filter) in public order', async () => {
    const stub = makeSupabaseStub({ data: [refRow] });
    const repo = await build(stub);

    const result = await repo.listReferences('teaching_locations');

    expect(stub.calls.from).toBe('teaching_locations');
    expect(stub.calls.eq).toEqual([]);
    expect(stub.calls.order).toEqual([
      ['sort_order', { ascending: true }],
      ['key', { ascending: true }],
    ]);
    expect(result).toEqual([refRow]);
  });

  it('listReferences returns [] when Supabase yields no data', async () => {
    const stub = makeSupabaseStub({ data: null });
    const repo = await build(stub);
    await expect(repo.listReferences('languages')).resolves.toEqual([]);
  });

  it('findReferenceById returns the row or null', async () => {
    const found = makeSupabaseStub({ data: refRow });
    await expect(
      (await build(found)).findReferenceById('languages', 'r1'),
    ).resolves.toEqual(refRow);
    expect(found.calls.eq).toEqual([['id', 'r1']]);

    const missing = makeSupabaseStub({ data: null });
    await expect(
      (await build(missing)).findReferenceById('languages', 'r1'),
    ).resolves.toBeNull();
  });

  it('updateReference sends only the patch columns and returns the row', async () => {
    const stub = makeSupabaseStub({ data: refRow });
    const repo = await build(stub);

    const result = await repo.updateReference('languages', 'r1', {
      is_active: false,
    });

    expect(stub.calls.from).toBe('languages');
    expect(stub.calls.update).toEqual({ is_active: false });
    expect(stub.calls.eq).toEqual([['id', 'r1']]);
    expect(result).toEqual(refRow);
  });

  it('updateReference returns null for an unknown id', async () => {
    const stub = makeSupabaseStub({ data: null });
    const repo = await build(stub);
    await expect(
      repo.updateReference('languages', 'nope', { name: 'x' }),
    ).resolves.toBeNull();
  });

  it('reads the Chinese name and translation provenance of reference rows', async () => {
    const stub = makeSupabaseStub({ data: [refRow] });
    const repo = await build(stub);

    await repo.listReferences('languages');

    expect(String(stub.calls.select?.[0])).toContain(
      'name_zh, name_en_translated_by, name_zh_translated_by',
    );
  });

  it('countReferenceLinks counts junction rows for the reference id', async () => {
    const stub = makeSupabaseStub({ count: 7 });
    const repo = await build(stub);

    const result = await repo.countReferenceLinks(
      { table: 'instructors_languages', column: 'language_id' },
      'r1',
    );

    expect(stub.calls.from).toBe('instructors_languages');
    expect(stub.calls.select).toEqual([
      'instructor_id',
      { count: 'exact', head: true },
    ]);
    expect(stub.calls.eq).toEqual([['language_id', 'r1']]);
    expect(result).toBe(7);
  });

  it('countReferenceLinks treats a null count as 0', async () => {
    const stub = makeSupabaseStub({ count: null });
    const repo = await build(stub);
    await expect(
      repo.countReferenceLinks(
        { table: 'instructors_languages', column: 'language_id' },
        'r1',
      ),
    ).resolves.toBe(0);
  });

  it('deleteReference deletes by id and returns the removed row', async () => {
    const stub = makeSupabaseStub({ data: refRow });
    const repo = await build(stub);

    const result = await repo.deleteReference('teaching_locations', 'r1');

    expect(stub.calls.from).toBe('teaching_locations');
    expect(stub.calls.delete).toBe(true);
    expect(stub.calls.eq).toEqual([['id', 'r1']]);
    expect(result).toEqual(refRow);
  });

  it('deleteReference returns null for an unknown id', async () => {
    const stub = makeSupabaseStub({ data: null });
    const repo = await build(stub);
    await expect(
      repo.deleteReference('teaching_locations', 'nope'),
    ).resolves.toBeNull();
  });

  it.each([
    ['listReferences', (r: AdminRepository) => r.listReferences('languages')],
    [
      'findReferenceById',
      (r: AdminRepository) => r.findReferenceById('languages', 'r1'),
    ],
    [
      'updateReference',
      (r: AdminRepository) =>
        r.updateReference('languages', 'r1', { name: 'x' }),
    ],
    [
      'countReferenceLinks',
      (r: AdminRepository) =>
        r.countReferenceLinks(
          { table: 'instructors_languages', column: 'language_id' },
          'r1',
        ),
    ],
    [
      'deleteReference',
      (r: AdminRepository) => r.deleteReference('languages', 'r1'),
    ],
  ])('%s surfaces Supabase errors as 500', async (_name, call) => {
    const stub = makeSupabaseStub({ error: { message: 'boom' } });
    const repo = await build(stub);
    await expect(call(repo)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });

  describe('auth email', () => {
    async function buildWithAuth(admin: Record<string, jest.Mock>) {
      const moduleRef = await Test.createTestingModule({
        providers: [
          { provide: AdminRepository, useClass: SupabaseAdminRepository },
          { provide: SUPABASE_CLIENT, useValue: { auth: { admin } } },
        ],
      }).compile();
      return moduleRef.get(AdminRepository);
    }

    const users = (n: number, from = 0) =>
      Array.from({ length: n }, (_, i) => ({
        id: `user-${from + i}`,
        email: `user${from + i}@example.com`,
      }));

    it('finds the auth user holding an address in any case, across pages', async () => {
      const listUsers = jest
        .fn()
        .mockResolvedValueOnce({ data: { users: users(1000) }, error: null })
        .mockResolvedValueOnce({
          data: { users: [{ id: 'jane', email: 'Jane@Example.com' }] },
          error: null,
        });
      const repo = await buildWithAuth({ listUsers });

      await expect(
        repo.findAuthUserIdByEmail('jane@example.com'),
      ).resolves.toBe('jane');
      expect(listUsers.mock.calls).toEqual([
        [{ page: 1, perPage: 1000 }],
        [{ page: 2, perPage: 1000 }],
      ]);
    });

    it('returns null when no auth user holds the address, and 500 when listing fails', async () => {
      const listUsers = jest
        .fn()
        .mockResolvedValueOnce({ data: { users: users(3) }, error: null })
        .mockResolvedValueOnce({ data: null, error: { message: 'down' } });
      const repo = await buildWithAuth({ listUsers });

      await expect(
        repo.findAuthUserIdByEmail('nobody@example.com'),
      ).resolves.toBeNull();
      await expect(
        repo.findAuthUserIdByEmail('nobody@example.com'),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
    });

    it('sets the email as confirmed and maps GoTrue answers', async () => {
      const updateUserById = jest
        .fn()
        .mockResolvedValueOnce({ data: { user: {} }, error: null })
        .mockResolvedValueOnce({ data: null, error: { code: 'email_exists' } })
        .mockResolvedValueOnce({
          data: null,
          error: { code: 'validation_failed' },
        })
        .mockResolvedValueOnce({
          data: null,
          error: { code: 'unexpected_failure', message: 'Error updating user' },
        });
      const repo = await buildWithAuth({ updateUserById });

      await expect(repo.updateAuthEmail('u1', 'a@example.com')).resolves.toBe(
        'updated',
      );
      expect(updateUserById).toHaveBeenCalledWith('u1', {
        email: 'a@example.com',
        email_confirm: true,
      });
      await expect(repo.updateAuthEmail('u1', 'a@example.com')).resolves.toBe(
        'taken',
      );
      await expect(repo.updateAuthEmail('u1', 'a@example.com')).resolves.toBe(
        'invalid',
      );
      await expect(
        repo.updateAuthEmail('u1', 'a@example.com'),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
    });
    it('reads the auth email of a user, and 500 when GoTrue fails', async () => {
      const getUserById = jest
        .fn()
        .mockResolvedValueOnce({
          data: { user: { email: 'jane@example.com' } },
          error: null,
        })
        .mockResolvedValueOnce({
          data: { user: null },
          error: { message: 'x' },
        });
      const repo = await buildWithAuth({ getUserById });

      await expect(repo.findAuthEmail('u1')).resolves.toBe('jane@example.com');
      expect(getUserById).toHaveBeenCalledWith('u1');
      await expect(repo.findAuthEmail('u1')).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
    });
  });

  describe('instructor email change', () => {
    it('claims the instructor email only while it still holds the expected address', async () => {
      const { client, queries } = recordingSupabase({
        instructors: [
          { data: [{ id: 'i1' }], error: null },
          { data: [], error: null },
          { data: null, error: { message: 'down' } },
        ],
      });
      const repo = new SupabaseAdminRepository(client);

      await expect(
        repo.claimInstructorEmail('i1', 'Jane@example.com', 'new@example.com'),
      ).resolves.toBe(true);
      await expect(
        repo.claimInstructorEmail('i1', 'Jane@example.com', 'new@example.com'),
      ).resolves.toBe(false);
      await expect(
        repo.claimInstructorEmail('i1', 'Jane@example.com', 'new@example.com'),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(queries[0].ops).toEqual([
        ['update', { email: 'new@example.com' }],
        ['eq', 'id', 'i1'],
        ['eq', 'email', 'Jane@example.com'],
        ['select', 'id'],
      ]);
    });

    it('appends an audit row and fails loudly when it cannot', async () => {
      const { client, queries } = recordingSupabase({
        audit_log: [
          { data: null, error: null },
          { data: null, error: { message: 'down' } },
        ],
      });
      const repo = new SupabaseAdminRepository(client);
      const entry = {
        action: 'instructor.email_change' as const,
        actor: { userId: 'admin-1', role: 'admin' as const, userAgent: 'ua' },
        targetType: 'instructor' as const,
        targetId: 'i1',
        metadata: { status: 'started' },
      };

      await expect(repo.recordAudit(entry)).resolves.toBeUndefined();
      await expect(repo.recordAudit(entry)).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      expect(queries[0].ops).toEqual([
        [
          'insert',
          {
            actor_user_id: 'admin-1',
            actor_role: 'admin',
            action: 'instructor.email_change',
            target_type: 'instructor',
            target_id: 'i1',
            metadata: { status: 'started' },
            ip: null,
            user_agent: 'ua',
          },
        ],
      ]);
    });

    it('lists the newest audit rows for an action and target with their time', async () => {
      const { client, queries } = recordingSupabase({
        audit_log: [
          {
            data: [
              { metadata: { status: 'completed' }, inserted_at: 't2' },
              { metadata: null, inserted_at: 't1' },
            ],
            error: null,
          },
          { data: null, error: { message: 'down' } },
        ],
      });
      const repo = new SupabaseAdminRepository(client);

      await expect(
        repo.listAuditEntries('instructor.email_change', 'i1', 20),
      ).resolves.toEqual([
        { metadata: { status: 'completed' }, insertedAt: 't2' },
        { metadata: {}, insertedAt: 't1' },
      ]);
      await expect(
        repo.listAuditEntries('instructor.email_change', 'i1', 20),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(queries[0].ops).toEqual([
        ['select', 'metadata, inserted_at'],
        ['eq', 'action', 'instructor.email_change'],
        ['eq', 'target_id', 'i1'],
        ['order', 'inserted_at', { ascending: false }],
        ['limit', 20],
      ]);
    });
  });

  describe('listInstructorIdsAtLocation', () => {
    it('reads every instructor linked to the location key, page by page', async () => {
      const page = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({
          instructor_id: `i${from + i}`,
          teaching_locations: { key: 'teaching_location.moonstone' },
        }));
      const { client, queries } = recordingSupabase({
        instructors_teaching_locations: [
          { data: page(0, POSTGREST_MAX_ROWS), error: null },
          { data: page(POSTGREST_MAX_ROWS, 1), error: null },
        ],
      });

      const ids = await new SupabaseAdminRepository(
        client,
      ).listInstructorIdsAtLocation('teaching_location.moonstone');

      expect(ids.size).toBe(POSTGREST_MAX_ROWS + 1);
      expect(ids.has('i0')).toBe(true);
      expect(ids.has(`i${POSTGREST_MAX_ROWS}`)).toBe(true);
      expect(queries).toEqual(
        [0, 1].map((n) => ({
          table: 'instructors_teaching_locations',
          ops: [
            ['select', 'instructor_id, teaching_locations!inner(key)'],
            ['eq', 'teaching_locations.key', 'teaching_location.moonstone'],
            ['order', 'instructor_id', { ascending: true }],
            ['range', n * 1000, n * 1000 + 999],
          ],
        })),
      );
    });

    it('surfaces Supabase errors', async () => {
      const { client } = recordingSupabase({
        instructors_teaching_locations: {
          data: null,
          error: { message: 'boom' },
        },
      });

      await expect(
        new SupabaseAdminRepository(client).listInstructorIdsAtLocation(
          'teaching_location.moonstone',
        ),
      ).rejects.toThrow(
        'Failed to list instructors at a teaching location: boom',
      );
    });
  });

  describe('revokeSessions', () => {
    async function buildWithRpc(result: {
      data: unknown;
      error: { message: string } | null;
    }) {
      const rpc = jest.fn().mockResolvedValue(result);
      const moduleRef = await Test.createTestingModule({
        providers: [
          { provide: AdminRepository, useClass: SupabaseAdminRepository },
          { provide: SUPABASE_CLIENT, useValue: { rpc } },
        ],
      }).compile();
      return { repo: moduleRef.get(AdminRepository), rpc };
    }

    it('calls revoke_user_sessions for the user and returns the revoked count', async () => {
      const { repo, rpc } = await buildWithRpc({ data: 2, error: null });

      await expect(repo.revokeSessions('user-9')).resolves.toBe(2);
      expect(rpc).toHaveBeenCalledWith('revoke_user_sessions', {
        p_user_id: 'user-9',
      });
    });

    it('surfaces Supabase errors as 500', async () => {
      const { repo } = await buildWithRpc({
        data: null,
        error: { message: 'boom' },
      });

      await expect(repo.revokeSessions('user-9')).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
    });
  });

  describe('changeInstructorType', () => {
    async function buildWithRpc(result: {
      data: unknown;
      error: { message: string } | null;
    }) {
      const rpc = jest.fn().mockResolvedValue(result);
      const moduleRef = await Test.createTestingModule({
        providers: [
          { provide: AdminRepository, useClass: SupabaseAdminRepository },
          { provide: SUPABASE_CLIENT, useValue: { rpc } },
        ],
      }).compile();
      return { repo: moduleRef.get(AdminRepository), rpc };
    }

    it('calls set_instructor_type and returns its outcome', async () => {
      const { repo, rpc } = await buildWithRpc({
        data: { outcome: 'upcoming_classes', from: 'affiliated', count: 2 },
        error: null,
      });

      await expect(
        repo.changeInstructorType('i1', 'non_affiliated'),
      ).resolves.toMatchObject({ outcome: 'upcoming_classes', count: 2 });
      expect(rpc).toHaveBeenCalledWith('set_instructor_type', {
        p_instructor_id: 'i1',
        p_instructor_type: 'non_affiliated',
      });
    });

    it.each([
      ['an error', { data: null, error: { message: 'boom' } }],
      ['no result', { data: null, error: null }],
    ])('surfaces %s as 500', async (_label, result) => {
      const { repo } = await buildWithRpc(result);
      await expect(
        repo.changeInstructorType('i1', 'affiliated'),
      ).rejects.toBeInstanceOf(InternalServerErrorException);
    });
  });
});
