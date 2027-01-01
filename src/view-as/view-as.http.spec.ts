import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { listRoutes } from '../../test/helpers/http-routes';
import {
  ADMIN,
  ADMIN_SESSION,
  OTHER_ADMIN,
  TARGET,
  TARGET_INSTRUCTOR,
  startViewAsApp,
  type ViewAsApp,
} from '../../test/helpers/view-as-app';
import { InstructorsService } from '../instructors/instructors.service';
import type { InstructorProfile } from '../instructors/instructors.types';
import { enterViewAs, runInViewAsScope } from './view-as-context';
import { ViewAsService } from './view-as.service';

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
  'GET /me/insurance/students',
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

    it("with another admin's session id, without ending it", async () => {
      const session = ctx.startSession();
      ctx.env.admins = `${ADMIN},${OTHER_ADMIN}`;
      expectEnded(await meAs(session.id, ctx.otherAdminJwt()));
      expect(ctx.ends).toEqual([]);
    });

    it('from another sign-in of the same admin, without ending it', async () => {
      const session = ctx.startSession();
      expectEnded(
        await meAs(session.id, ctx.jwt(ADMIN, randomUUID(), 'admin')),
      );
      expectEnded(
        await meAs(session.id, ctx.jwt(ADMIN, randomUUID(), undefined)),
      );
      expect(ctx.ends).toEqual([]);
    });

    it('for an ended, expired, unknown or malformed session', async () => {
      expectEnded(await meAs(ctx.startSession({ ended: true }).id));
      expectEnded(await meAs(ctx.startSession({ expired: true }).id));
      expectEnded(await meAs(randomUUID()));
      expectEnded(await meAs('not-a-session'));
      expectEnded(await meAs(`${ctx.startSession().id}x`));
    });

    it('for a session aimed at the admin themselves', async () => {
      const session = ctx.startSession({ targetUser: ADMIN });
      expectEnded(await meAs(session.id));
    });
  });

  describe('records the end of a session the first time a refusal notices it', () => {
    const refusedWith = async (
      change: () => void,
      session = ctx.startSession(),
    ) => {
      change();
      expectEnded(await meAs(session.id));
      expectEnded(await meAs(session.id));
      return ctx.ends.filter((end) => end.id === session.id);
    };

    it('when it expired', async () => {
      const session = ctx.startSession({ expired: true });
      expect(await refusedWith(() => undefined, session)).toEqual([
        { id: session.id, reason: 'expired' },
      ]);
    });

    it('when its sign-in ended elsewhere', async () => {
      const session = ctx.startSession({ signedOut: true });
      expect(await refusedWith(() => undefined, session)).toEqual([
        { id: session.id, reason: 'signed_out' },
      ]);
    });

    it('as permission_lost when the sign-in ended because the admin lost the role', async () => {
      const session = ctx.startSession({ signedOut: true });
      expect(
        await refusedWith(() => {
          ctx.users.get(ADMIN)!.app_metadata = {};
        }, session),
      ).toEqual([{ id: session.id, reason: 'permission_lost' }]);
    });

    it('as signed_out when the admin check is unavailable after a sign-out', async () => {
      const session = ctx.startSession({ signedOut: true });
      ctx.failures.auth = true;
      expectEnded(await meAs(session.id));
      expect(ctx.ends).toEqual([{ id: session.id, reason: 'signed_out' }]);
    });

    it('when the env var no longer lists the admin or is empty', async () => {
      const reasons = [
        ...(await refusedWith(() => {
          ctx.env.admins = OTHER_ADMIN;
        })),
        ...(await refusedWith(() => {
          ctx.env.admins = '';
        })),
      ].map((end) => end.reason);
      expect(reasons).toEqual(['permission_lost', 'permission_lost']);
    });

    it('when the admin lost the role, was banned or is unverified', async () => {
      const admin = ctx.users.get(ADMIN)!;
      const reasons = [
        ...(await refusedWith(() => {
          admin.app_metadata = {};
        })),
        ...(await refusedWith(() => {
          admin.app_metadata = { role: 'admin' };
          admin.banned_until = '2999-01-01T00:00:00Z';
        })),
        ...(await refusedWith(() => {
          delete admin.banned_until;
          admin.email_confirmed_at = null;
        })),
      ].map((end) => end.reason);
      expect(reasons).toEqual([
        'permission_lost',
        'permission_lost',
        'permission_lost',
      ]);
    });

    it('when the viewed person became an admin, was deleted or moved to another login', async () => {
      const reasons = [
        ...(await refusedWith(() => {
          ctx.users.get(TARGET)!.app_metadata = { role: 'admin' };
        })),
        ...(await refusedWith(() => {
          ctx.users.delete(TARGET);
        })),
        ...(await refusedWith(() => {
          ctx.rows.instructor!.auth_user_id = OTHER_ADMIN;
        })),
      ].map((end) => end.reason);
      expect(reasons).toEqual([
        'target_changed',
        'target_changed',
        'target_changed',
      ]);
    });

    it('once when refusals arrive together', async () => {
      const session = ctx.startSession({ expired: true });
      const results = await Promise.all(
        Array.from({ length: 10 }, () => meAs(session.id)),
      );
      results.forEach(expectEnded);
      expect(ctx.ends).toEqual([{ id: session.id, reason: 'expired' }]);
    });

    it('still refuses with view_as_ended when recording the end fails', async () => {
      const session = ctx.startSession({ expired: true });
      ctx.failures.end = true;
      expectEnded(await meAs(session.id));
      expect(ctx.ends).toEqual([]);
    });

    it('outside the read-only scope of the request', async () => {
      const session = ctx.startSession({ expired: true });
      const service = ctx.app.get(ViewAsService);
      await expect(
        runInViewAsScope(() => {
          enterViewAs({
            sessionId: randomUUID(),
            actorUserId: ADMIN,
            targetUserId: TARGET,
            targetInstructorId: TARGET_INSTRUCTOR,
          });
          return service.resolve(session.id, {
            sub: ADMIN,
            session_id: ADMIN_SESSION,
            app_metadata: { role: 'admin' },
          });
        }),
      ).rejects.toMatchObject({ response: { code: 'view_as_ended' } });
      expect(ctx.ends).toEqual([{ id: session.id, reason: 'expired' }]);
    });
  });

  describe('admin endpoints', () => {
    const allowed = (auth = ctx.adminJwt(), query = '') =>
      http().get(`/admin/view-as${query}`).set('Authorization', auth);

    it('says who may use it, comparing user ids case-insensitively', async () => {
      ctx.env.admins = ` ${ADMIN.toUpperCase()} `;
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
      ]);
      expect(ctx.ends).toEqual([{ id: sessionId, reason: 'exit' }]);
      getForUser.mockClear();
      expectEnded(await meAs(sessionId));
      await http()
        .delete(`/admin/view-as/${sessionId}`)
        .set('Authorization', ctx.adminJwt())
        .expect(204);
      expect(ctx.ends).toHaveLength(1);
    });

    it('records the expiry the portal noticed', async () => {
      const session = ctx.startSession();
      await http()
        .delete(`/admin/view-as/${session.id}?reason=expired`)
        .set('Authorization', ctx.adminJwt())
        .expect(204);
      expect(ctx.ends).toEqual([{ id: session.id, reason: 'expired' }]);
    });

    it('records a sign-out as the reason when the portal says so, and nothing else', async () => {
      const session = ctx.startSession();
      await http()
        .delete(`/admin/view-as/${session.id}?reason=replaced`)
        .set('Authorization', ctx.adminJwt())
        .expect(400);
      await http()
        .delete(`/admin/view-as/${session.id}?reason=signed_out`)
        .set('Authorization', ctx.adminJwt())
        .set('X-View-As', session.id)
        .expect(204);
      expect(ctx.ends).toEqual([{ id: session.id, reason: 'signed_out' }]);
    });

    it('keeps one open session per admin, ending the previous one as replaced', async () => {
      const start = () =>
        http()
          .post('/admin/view-as')
          .set('Authorization', ctx.adminJwt())
          .send({ instructorId: TARGET_INSTRUCTOR })
          .expect(201);
      const first = (await start()).body as { sessionId: string };
      const second = (await start()).body as { sessionId: string };
      expect(ctx.ends).toEqual([{ id: first.sessionId, reason: 'replaced' }]);
      expectEnded(await meAs(first.sessionId));
      await meAs(second.sessionId).expect(200);
      expect(ctx.ends).toHaveLength(1);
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

    it('refuses an unlisted admin whose account was moved onto a listed address', async () => {
      const moved = ctx.users.get(OTHER_ADMIN)!;
      moved.email = ctx.users.get(ADMIN)!.email;
      moved.email_confirmed_at = '2026-12-31T00:00:00Z';
      const res = await http()
        .post('/admin/view-as')
        .set('Authorization', ctx.otherAdminJwt())
        .send({ instructorId: TARGET_INSTRUCTOR });
      expect(res.status).toBe(403);
      expect(ctx.sessions.size).toBe(0);
    });

    it('refuses admin API tokens', async () => {
      const res = await http()
        .get('/admin/view-as')
        .set('Authorization', `Bearer ssms_pat_${'a'.repeat(43)}`);
      expect([401, 403]).toContain(res.status);
    });
  });
});
