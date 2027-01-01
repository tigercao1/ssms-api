import { readOnlyWhileViewingAs } from './read-only-client';
import { enterViewAs, runInViewAsScope } from './view-as-context';

function fakeClient() {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(`${name} ${JSON.stringify(args)}`);
      return { name };
    };
  const builder = {
    select: record('select'),
    insert: record('insert'),
    update: record('update'),
    upsert: record('upsert'),
    delete: record('delete'),
  };
  const bucket = {
    createSignedUrl: record('createSignedUrl'),
    upload: record('upload'),
    remove: record('remove'),
    createSignedUploadUrl: record('createSignedUploadUrl'),
  };
  const client = {
    supabaseUrl: 'http://localhost',
    from: (table: string) => {
      calls.push(`from ${table}`);
      return builder;
    },
    rpc: record('rpc'),
    schema: () => ({ from: () => builder, rpc: record('schema.rpc') }),
    storage: { from: () => bucket, createBucket: record('createBucket') },
    auth: {
      admin: {
        getUserById: record('getUserById'),
        updateUserById: record('updateUserById'),
        createUser: record('createUser'),
        generateLink: record('generateLink'),
      },
      signOut: record('signOut'),
    },
    functions: { invoke: record('invoke') },
    channel: record('channel'),
  };
  return { client: readOnlyWhileViewingAs(client), calls };
}

type Client = ReturnType<typeof fakeClient>['client'];

const IDENTITY = {
  sessionId: 's',
  actorUserId: 'a',
  targetUserId: 't',
  targetInstructorId: 'i',
};

function viewing<T>(fn: () => T): T {
  return runInViewAsScope(() => {
    enterViewAs(IDENTITY);
    return fn();
  });
}

const readOnly = {
  response: expect.objectContaining({ code: 'view_as_read_only' }) as unknown,
};

describe('readOnlyWhileViewingAs', () => {
  it('passes everything through outside a view-as request', () => {
    const { client, calls } = fakeClient();
    runInViewAsScope(() => {
      client.from('instructors').insert({ a: 1 });
      client.rpc('instructor_waiver_code', {});
      client.storage.from().upload('k');
      client.auth.admin.updateUserById('u', {});
    });
    client.from('instructors').delete();
    expect(calls).toEqual([
      'from instructors',
      'insert [{"a":1}]',
      'rpc ["instructor_waiver_code",{}]',
      'upload ["k"]',
      'updateUserById ["u",{}]',
      'from instructors',
      'delete []',
    ]);
  });

  it('allows reads while viewing as someone', () => {
    const { client, calls } = fakeClient();
    viewing(() => {
      expect(client.supabaseUrl).toBe('http://localhost');
      client.from('instructors').select('id');
      client.rpc('bio_ai_usage', { p_instructor_id: 'i' });
      client.schema().from().select('*');
      client.storage.from().createSignedUrl('k', 60);
      client.auth.admin.getUserById('u');
    });
    expect(calls).toEqual([
      'from instructors',
      'select ["id"]',
      'rpc ["bio_ai_usage",{"p_instructor_id":"i"}]',
      'select ["*"]',
      'createSignedUrl ["k",60]',
      'getUserById ["u"]',
    ]);
  });

  it.each([
    ['insert', (c: Client) => c.from('t').insert({})],
    ['update', (c: Client) => c.from('t').update({})],
    ['upsert', (c: Client) => c.from('t').upsert({})],
    ['delete', (c: Client) => c.from('t').delete()],
    ['a volatile rpc', (c: Client) => c.rpc('instructor_waiver_code', {})],
    ['an rpc in another schema', (c: Client) => c.schema().rpc('bio_ai_usage')],
    [
      'a write through another schema',
      (c: Client) => c.schema().from().insert({}),
    ],
    ['a storage upload', (c: Client) => c.storage.from().upload('k')],
    ['a storage remove', (c: Client) => c.storage.from().remove(['k'])],
    [
      'a signed upload url',
      (c: Client) => c.storage.from().createSignedUploadUrl('k'),
    ],
    ['a bucket change', (c: Client) => c.storage.createBucket('b')],
    ['a user update', (c: Client) => c.auth.admin.updateUserById('u', {})],
    ['a user creation', (c: Client) => c.auth.admin.createUser({})],
    ['a magic link', (c: Client) => c.auth.admin.generateLink({})],
    ['a sign-out', (c: Client) => c.auth.signOut()],
    ['an edge function', (c: Client) => c.functions.invoke('f')],
    ['a realtime channel', (c: Client) => c.channel('x')],
  ])('refuses %s while viewing as someone', (_name, act) => {
    const { client, calls } = fakeClient();
    expect(() => viewing(() => act(client))).toThrow(
      'Nothing can be changed while viewing as someone else',
    );
    expect(calls.filter((call) => !call.startsWith('from '))).toEqual([]);
  });

  it('keeps refusing in work a view-as request started in the background', async () => {
    const { client, calls } = fakeClient();
    const background = viewing(
      () =>
        new Promise<unknown>((resolve) =>
          setImmediate(() => {
            try {
              client.from('t').insert({});
              resolve('wrote');
            } catch (err) {
              resolve(err);
            }
          }),
        ),
    );
    await expect(background).resolves.toMatchObject(readOnly);
    expect(calls).toEqual(['from t']);
  });

  it('enters a view-as identity only once per request scope', () => {
    runInViewAsScope(() => {
      expect(enterViewAs(IDENTITY)).toBe(true);
      expect(enterViewAs({ ...IDENTITY, targetUserId: 'other' })).toBe(false);
    });
    expect(enterViewAs(IDENTITY)).toBe(false);
  });
});
