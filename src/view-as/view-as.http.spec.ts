import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { listRoutes } from '../../test/helpers/http-routes';
import {
  ADMIN,
  OTHER_ADMIN,
  TARGET,
  TARGET_INSTRUCTOR,
  startViewAsApp,
  type ViewAsApp,
} from '../../test/helpers/view-as-app';
import { InstructorsService } from '../instructors/instructors.service';
import type { InstructorProfile } from '../instructors/instructors.types';

jest.setTimeout(60_000);

const READABLE_UNDER_VIEW_AS = [
  'GET /me/documents',
  'GET /me/documents/:assignmentId',
  'GET /me/documents/:assignmentId/signed-url',
  'GET /me/earnings-statements',
  'GET /me/employment-letter',
  'GET /me/go-live',
  'GET /me/instructor',
  'GET /me/instructor/bio/ai-usage',
  'GET /me/instructor/calendar',
  'GET /me/insurance',
  'GET /me/lessons',
  'GET /me/students/signatures',
  'GET /me/students/waiver-link',
];
const EXIT = 'DELETE /admin/view-as/:id';

const PROFILE = { id: TARGET_INSTRUCTOR } as InstructorProfile;
const READ_ONLY_MESSAGE =
  'Nothing can be changed while viewing as someone else';

function refusedAsReadOnly(res: request.Response): boolean {
  const body = JSON.stringify(res.body ?? null);
  return (
    res.status === 403 &&
    (body.includes('view_as_read_only') || body.includes(READ_ONLY_MESSAGE))
  );
}

describe('View as over HTTP', () => {
  let ctx: ViewAsApp;
  const http = () => request(ctx.app.getHttpServer());
  let getForUser: jest.SpyInstance;
  let getOrCreate: jest.SpyInstance;

  beforeAll(async () => {
    ctx = await startViewAsApp();
  });

  afterAll(() => ctx.close());

  beforeEach(() => {
    ctx.reset();
    getForUser = jest
      .spyOn(InstructorsService.prototype, 'getForUser')
      .mockResolvedValue(PROFILE);
    getOrCreate = jest
      .spyOn(InstructorsService.prototype, 'getOrCreateForUser')
      .mockResolvedValue(PROFILE);
  });

  afterEach(() => {
    getForUser.mockRestore();
    getOrCreate.mockRestore();
  });

  const meAs = (sessionId: string, auth = ctx.adminJwt()) =>
    http()
      .get('/me/instructor')
      .set('Authorization', auth)
      .set('X-View-As', sessionId);

  const expectEnded = (res: request.Response) => {
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'view_as_ended' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(getForUser).not.toHaveBeenCalled();
    expect(getOrCreate).not.toHaveBeenCalled();
  };

  describe('default deny', () => {
    const concrete = (path: string) => path.replace(/:\w+/g, randomUUID());
    const send = (method: string, path: string, sessionId: string) =>
      http()
        [method.toLowerCase() as 'get']('/' + concrete(path).slice(1))
        .set('Authorization', ctx.adminJwt())
        .set('X-View-As', sessionId);

    it('answers only the marked GET handlers and the exit route under X-View-As', async () => {
      const routes = listRoutes(ctx.app);
      expect(routes.length).toBeGreaterThan(200);
      const answered: string[] = [];
      for (const route of routes) {
        const [method, path] = route.split(' ');
        const session = ctx.startSession();
        const res = await send(method, path, session.id);
        expect(res.headers['cache-control']).toBe('no-store');
        if (refusedAsReadOnly(res)) {
          continue;
        }
        answered.push(route);
      }
      expect(answered.sort()).toEqual([...READABLE_UNDER_VIEW_AS, EXIT].sort());
      expect(ctx.writes).toEqual([]);
    });

    it('refuses HEAD on every marked GET handler', async () => {
      for (const route of READABLE_UNDER_VIEW_AS) {
        const session = ctx.startSession();
        const res = await http()
          .head(concrete(route.split(' ')[1]))
          .set('Authorization', ctx.adminJwt())
          .set('X-View-As', session.id);
        expect({ route, status: res.status }).toEqual({ route, status: 403 });
      }
      expect(getForUser).not.toHaveBeenCalled();
    });

    it('refuses method override headers and parameters', async () => {
      const session = ctx.startSession();
      for (const header of [
        'X-HTTP-Method-Override',
        'X-HTTP-Method',
        'X-Method-Override',
      ]) {
        const res = await meAs(session.id).set(header, 'PATCH');
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ code: 'view_as_read_only' });
      }
      const res = await http()
        .get('/me/instructor?_method=PATCH')
        .set('Authorization', ctx.adminJwt())
        .set('X-View-As', session.id);
      expect(res.body).toMatchObject({ code: 'view_as_read_only' });
      expect(getForUser).not.toHaveBeenCalled();
    });

    it('runs no handler on OPTIONS', async () => {
      const session = ctx.startSession();
      const res = await http()
        .options('/me/instructor')
        .set('Authorization', ctx.adminJwt())
        .set('X-View-As', session.id);
      expect(res.status).not.toBe(200);
      expect(getForUser).not.toHaveBeenCalled();
      expect(ctx.rpcCalls).toEqual([]);
    });

    it('refuses an empty or repeated header', async () => {
      const session = ctx.startSession();
      expectEnded(await meAs(''));
      const twice = await http()
        .get('/me/instructor')
        .set('Authorization', ctx.adminJwt())
        .set('X-View-As', [session.id, session.id]);
      expectEnded(twice);
    });
  });

  describe('a live session', () => {
    it('reads as the viewed person, without creating anything', async () => {
      const session = ctx.startSession();
      const res = await meAs(session.id).expect(200);
      expect(res.body).toEqual({ id: TARGET_INSTRUCTOR });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(getForUser).toHaveBeenCalledWith(TARGET);
      expect(getOrCreate).not.toHaveBeenCalled();
      expect(ctx.writes).toEqual([]);
      expect(ctx.audit.entries).toEqual([]);
    });

    it('still reads as the admin without the header', async () => {
      await http()
        .get('/me/instructor')
        .set('Authorization', ctx.adminJwt())
        .expect(200);
      expect(getOrCreate).toHaveBeenCalledWith(
        ADMIN,
        expect.any(String),
        undefined,
      );
      expect(getForUser).not.toHaveBeenCalled();
    });

    it('refuses writes with view_as_read_only, including admin routes', async () => {
      const session = ctx.startSession();
      for (const [method, path] of [
        ['patch', '/me/instructor'],
        ['post', '/me/bug-reports'],
        ['get', '/admin/instructors'],
        ['get', '/admin/view-as'],
        ['post', '/admin/view-as'],
        ['get', '/me/employment-letter/letter.pdf'],
        ['get', '/me/earnings-statements/statement.pdf'],
        ['get', '/reference/languages'],
      ] as const) {
        const res = await http()
          [method](path)
          .set('Authorization', ctx.adminJwt())
          .set('X-View-As', session.id)
          .send({});
        const { code } = res.body as { code?: string };
        expect({ path, status: res.status, code }).toEqual({
          path,
          status: 403,
          code: 'view_as_read_only',
        });
      }
      expect(ctx.audit.entries).toEqual([]);
    });
  });

  describe('refuses the header and never falls back to the admin', () => {
    it('without a login', async () => {
      const session = ctx.startSession();
      const res = await http()
        .get('/me/instructor')
        .set('X-View-As', session.id);
      expect(res.status).toBe(401);
      expect(getForUser).not.toHaveBeenCalled();
      expect(getOrCreate).not.toHaveBeenCalled();
    });

    it('from a non-admin login, even the viewed person', async () => {
      const session = ctx.startSession();
      expectEnded(await meAs(session.id, ctx.targetJwt()));
    });

    it("with another admin's session id", async () => {
      const session = ctx.startSession();
      ctx.users.get(OTHER_ADMIN)!.email = 'viewer@example.com';
      expectEnded(await meAs(session.id, ctx.otherAdminJwt()));
    });

    it('from another sign-in of the same admin', async () => {
      const session = ctx.startSession();
      expectEnded(
        await meAs(session.id, ctx.jwt(ADMIN, randomUUID(), 'admin')),
      );
    });

    it('for an ended, expired, unknown or malformed session', async () => {
      expectEnded(await meAs(ctx.startSession({ ended: true }).id));
      expectEnded(await meAs(ctx.startSession({ expired: true }).id));
      expectEnded(await meAs(randomUUID()));
      expectEnded(await meAs('not-a-session'));
      expectEnded(await meAs(`${ctx.startSession().id}x`));
    });

    it('when the env var no longer lists the admin or is empty', async () => {
      const session = ctx.startSession();
      ctx.env.admins = 'someone-else@example.com';
      expectEnded(await meAs(session.id));
      ctx.env.admins = '';
      expectEnded(await meAs(session.id));
    });

    it('when the admin lost the role, was banned or is unverified', async () => {
      const session = ctx.startSession();
      const admin = ctx.users.get(ADMIN)!;
      admin.app_metadata = {};
      expectEnded(await meAs(session.id));
      admin.app_metadata = { role: 'admin' };
      admin.banned_until = '2999-01-01T00:00:00Z';
      expectEnded(await meAs(session.id));
      delete admin.banned_until;
      admin.email_confirmed_at = null;
      expectEnded(await meAs(session.id));
      admin.email_confirmed_at = '2026-01-01T00:00:00Z';
      expectEnded(
        await meAs(session.id, ctx.jwt(ADMIN, randomUUID(), undefined)),
      );
    });

    it('when the viewed person became an admin or was deleted', async () => {
      const session = ctx.startSession();
      ctx.users.get(TARGET)!.app_metadata = { role: 'admin' };
      expectEnded(await meAs(session.id));
      ctx.users.delete(TARGET);
      expectEnded(await meAs(session.id));
    });

    it('for a session aimed at the admin themselves', async () => {
      const session = ctx.startSession({ targetUser: ADMIN });
      expectEnded(await meAs(session.id));
    });
  });

  describe('admin endpoints', () => {
    const allowed = (auth = ctx.adminJwt(), query = '') =>
      http().get(`/admin/view-as${query}`).set('Authorization', auth);

    it('says who may use it, comparing emails case-insensitively', async () => {
      await allowed().expect(200, { allowed: true });
      await allowed(
        ctx.adminJwt(),
        `?instructorId=${TARGET_INSTRUCTOR}`,
      ).expect(200, { allowed: true });
      await allowed(ctx.otherAdminJwt()).expect(200, { allowed: false });
      await allowed(ctx.targetJwt()).expect(403);
    });

    it('is not allowed on an admin or on the admin themselves', async () => {
      ctx.users.get(TARGET)!.app_metadata = { role: 'admin' };
      await allowed(
        ctx.adminJwt(),
        `?instructorId=${TARGET_INSTRUCTOR}`,
      ).expect(200, { allowed: false });
      ctx.users.get(TARGET)!.app_metadata = {};
      ctx.rows.instructor!.auth_user_id = ADMIN;
      await allowed(
        ctx.adminJwt(),
        `?instructorId=${TARGET_INSTRUCTOR}`,
      ).expect(200, { allowed: false });
    });

    it('starts a session, audits it, and ends it only for its admin', async () => {
      const started = await http()
        .post('/admin/view-as')
        .set('Authorization', ctx.adminJwt())
        .set('User-Agent', 'portal')
        .send({ instructorId: TARGET_INSTRUCTOR })
        .expect(201);
      expect(started.body).toEqual({
        sessionId: expect.any(String) as unknown,
        expiresAt: expect.any(String) as unknown,
        instructor: {
          id: TARGET_INSTRUCTOR,
          name: 'Vera Viewed',
          email: 'viewed@example.com',
        },
      });
      const { sessionId } = started.body as { sessionId: string };
      expect(ctx.audit.entries).toEqual([
        expect.objectContaining({
          action: 'view_as.start',
          actor: { userId: ADMIN, role: 'admin', userAgent: 'portal' },
          targetType: 'instructor',
          targetId: TARGET_INSTRUCTOR,
        }),
      ]);
      await meAs(sessionId).expect(200);

      await http()
        .delete(`/admin/view-as/${sessionId}`)
        .set('Authorization', ctx.otherAdminJwt())
        .expect(204);
      await meAs(sessionId).expect(200);

      await http()
        .delete(`/admin/view-as/${sessionId}`)
        .set('Authorization', ctx.adminJwt())
        .set('X-View-As', sessionId)
        .expect(204);
      expect(ctx.audit.entries.map((entry) => entry.action)).toEqual([
        'view_as.start',
        'view_as.end',
      ]);
      getForUser.mockClear();
      expectEnded(await meAs(sessionId));
    });

    it('refuses to start for admins not listed, unknown people and admins', async () => {
      const start = (auth: string, instructorId = TARGET_INSTRUCTOR) =>
        http()
          .post('/admin/view-as')
          .set('Authorization', auth)
          .send({ instructorId });
      const denied = await start(ctx.otherAdminJwt()).expect(403);
      expect(denied.body).toMatchObject({ code: 'view_as_not_allowed' });
      await start(ctx.targetJwt()).expect(403);
      ctx.users.get(TARGET)!.app_metadata = { role: 'admin' };
      const admin = await start(ctx.adminJwt()).expect(403);
      expect(admin.body).toMatchObject({ code: 'view_as_target_not_allowed' });
      ctx.rows.instructor = null;
      await start(ctx.adminJwt(), randomUUID()).expect(404);
      expect(ctx.sessions.size).toBe(0);
      expect(
        ctx.audit.entries.filter((entry) => entry.action.startsWith('view_as')),
      ).toEqual([]);
    });

    it('refuses admin API tokens', async () => {
      const res = await http()
        .get('/admin/view-as')
        .set('Authorization', `Bearer ssms_pat_${'a'.repeat(43)}`);
      expect([401, 403]).toContain(res.status);
    });
  });
});
