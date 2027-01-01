import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { sign } from 'jsonwebtoken';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { AuditService } from '../../src/audit/audit.service';
import { SUPABASE_CLIENT } from '../../src/database/supabase-client.token';
import { readOnlyWhileViewingAs } from '../../src/view-as/read-only-client';
import { ViewAsRepository } from '../../src/view-as/view-as.repository';
import { ViewAsService } from '../../src/view-as/view-as.service';
import { recordingAudit } from './public-pages-fakes';

export const ADMIN = '7d0f8a1e-5b2c-4e3d-9a8b-1c2d3e4f5a6b';
export const ADMIN_SESSION = '0b6f2a3e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';
export const OTHER_ADMIN = '8e1f9b2f-6c3d-4f4e-8b9c-2d3e4f5a6b7c';
export const OTHER_ADMIN_SESSION = '1c7a3b4f-2d5e-4f6a-9b0c-1d2e3f4a5b6c';
export const TARGET = '9f2a0c3a-7d4e-4a5f-9cad-3e4f5a6b7c8d';
export const TARGET_INSTRUCTOR = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
export const TARGET_SESSION = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
export const ALLOWED_ADMIN_IDS = ADMIN;

export interface FakeUser {
  id: string;
  email: string;
  email_confirmed_at: string | null;
  app_metadata: { role?: string };
  user_metadata?: Record<string, unknown>;
  banned_until?: string;
  deleted_at?: string;
}

export interface FakeViewAsSession {
  id: string;
  actor: string;
  actorSession: string;
  targetUser: string;
  targetInstructor: string;
  ended: boolean;
  expired: boolean;
  signedOut?: boolean;
  endReason?: string;
}

type Result = { data: unknown; error: null };

function chain(result: Result, writes: string[], table: string): unknown {
  const handler: ProxyHandler<object> = {
    get(_target, prop) {
      if (prop === 'then') {
        return (resolve: (value: Result) => unknown) => resolve(result);
      }
      return (...args: unknown[]) => {
        if (
          typeof prop === 'string' &&
          ['insert', 'update', 'upsert', 'delete'].includes(prop)
        ) {
          writes.push(`${prop} ${table} ${JSON.stringify(args[0] ?? null)}`);
        }
        return proxy;
      };
    },
  };
  const proxy: object = new Proxy({}, handler);
  return proxy;
}

export async function startViewAsApp() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const jwksBody = JSON.stringify({
    keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'ES256' }],
  });
  const jwks = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(jwksBody);
  });
  await new Promise<void>((resolve) => jwks.listen(0, '127.0.0.1', resolve));
  const { port } = jwks.address() as AddressInfo;
  const previousJwks = process.env.SUPABASE_JWKS_URL;
  process.env.SUPABASE_JWKS_URL = `http://127.0.0.1:${port}/jwks.json`;

  const users = new Map<string, FakeUser>();
  const sessions = new Map<string, FakeViewAsSession>();
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const userLookups: string[] = [];
  const writes: string[] = [];
  const ends: { id: string; reason: string }[] = [];
  const env = { admins: ALLOWED_ADMIN_IDS };
  const failures = { end: false, auth: false };
  const endSession = (session: FakeViewAsSession, reason: string) => {
    session.ended = true;
    session.endReason = session.expired ? 'expired' : reason;
    ends.push({ id: session.id, reason: session.endReason });
  };
  const stateOf = (session: FakeViewAsSession, actorSession: unknown) => {
    if (session.ended) return 'ended';
    if (session.expired) return 'expired';
    if (session.signedOut) return 'signed_out';
    if (session.actorSession !== actorSession) return 'other_sign_in';
    if (rows.instructor?.auth_user_id !== session.targetUser) {
      return 'target_changed';
    }
    return 'live';
  };
  const rows = {
    instructor: {
      id: TARGET_INSTRUCTOR,
      auth_user_id: TARGET,
      email: 'viewed@example.com',
      first_name: 'Vera',
      last_name: 'Viewed',
      display_name_en: null,
    } as Record<string, unknown> | null,
  };

  const rpcResult = (name: string, args: Record<string, unknown>): unknown => {
    switch (name) {
      case 'session_is_active':
        return true;
      case 'view_as_session': {
        const session = sessions.get(args.p_session_id as string);
        return session && session.actor === args.p_actor_user_id
          ? [
              {
                target_user_id: session.targetUser,
                target_instructor_id: session.targetInstructor,
                expires_at: new Date(Date.now() + 60_000).toISOString(),
                state: stateOf(session, args.p_actor_session_id),
              },
            ]
          : [];
      }
      case 'start_view_as_session': {
        for (const open of sessions.values()) {
          if (open.actor === args.p_actor_user_id && !open.ended) {
            endSession(
              open,
              open.signedOut
                ? 'signed_out'
                : rows.instructor?.auth_user_id !== open.targetUser
                  ? 'target_changed'
                  : 'replaced',
            );
          }
        }
        const id = randomUUID();
        sessions.set(id, {
          id,
          actor: args.p_actor_user_id as string,
          actorSession: args.p_actor_session_id as string,
          targetUser: TARGET,
          targetInstructor: args.p_instructor_id as string,
          ended: false,
          expired: false,
        });
        return [
          {
            id,
            target_user_id: TARGET,
            expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          },
        ];
      }
      case 'end_view_as_session': {
        if (failures.end) {
          throw new Error('end failed');
        }
        const session = sessions.get(args.p_session_id as string);
        if (
          !session ||
          session.ended ||
          session.actor !== args.p_actor_user_id
        ) {
          return false;
        }
        endSession(session, args.p_reason as string);
        return true;
      }
      default:
        return null;
    }
  };

  const supabase = readOnlyWhileViewingAs({
    from: (table: string) =>
      chain(
        {
          data: table === 'instructors' ? rows.instructor : null,
          error: null,
        },
        writes,
        table,
      ),
    rpc: (name: string, args: Record<string, unknown> = {}) => {
      rpcCalls.push({ name, args });
      return chain({ data: rpcResult(name, args), error: null }, writes, name);
    },
    storage: {
      from: () => ({
        getPublicUrl: () => ({ data: { publicUrl: 'http://localhost/x' } }),
      }),
    },
    auth: {
      admin: {
        getUserById: (id: string) => {
          userLookups.push(id);
          if (failures.auth) {
            return Promise.reject(new Error('auth down'));
          }
          const user = users.get(id);
          return Promise.resolve(
            user
              ? { data: { user }, error: null }
              : {
                  data: { user: null },
                  error: { status: 404, message: 'User not found' },
                },
          );
        },
      },
    },
  });
  const audit = recordingAudit();

  jest.spyOn(Logger.prototype, 'log').mockImplementation();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  jest.spyOn(Logger.prototype, 'error').mockImplementation();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(SUPABASE_CLIENT)
    .useValue(supabase)
    .overrideProvider(AuditService)
    .useValue(audit)
    .overrideProvider(ViewAsService)
    .useFactory({
      factory: (repo: ViewAsRepository) =>
        new ViewAsService(
          { get: () => env.admins } as unknown as ConfigService,
          repo,
          audit as unknown as AuditService,
          supabase as never,
        ),
      inject: [ViewAsRepository],
    })
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.listen(0, '127.0.0.1');

  const jwt = (
    sub: string,
    sessionId: string,
    role: string | undefined,
    extra: Record<string, unknown> = {},
  ) =>
    `Bearer ${sign(
      {
        sub,
        aud: 'authenticated',
        email: `${sub.slice(0, 4)}@example.com`,
        email_confirmed_at: '2026-01-01T00:00:00Z',
        session_id: sessionId,
        app_metadata: role ? { role } : {},
        ...extra,
      },
      privateKey,
      { algorithm: 'ES256', keyid: 'k', expiresIn: 300 },
    )}`;

  const startSession = (overrides: Partial<FakeViewAsSession> = {}) => {
    const session: FakeViewAsSession = {
      id: randomUUID(),
      actor: ADMIN,
      actorSession: ADMIN_SESSION,
      targetUser: TARGET,
      targetInstructor: TARGET_INSTRUCTOR,
      ended: false,
      expired: false,
      ...overrides,
    };
    sessions.set(session.id, session);
    return session;
  };

  return {
    app,
    users,
    sessions,
    rpcCalls,
    userLookups,
    writes,
    ends,
    failures,
    audit,
    env,
    rows,
    startSession,
    adminJwt: () => jwt(ADMIN, ADMIN_SESSION, 'admin'),
    otherAdminJwt: () => jwt(OTHER_ADMIN, OTHER_ADMIN_SESSION, 'admin'),
    targetJwt: () => jwt(TARGET, TARGET_SESSION, undefined),
    jwt,
    reset(): void {
      users.clear();
      sessions.clear();
      rpcCalls.length = 0;
      userLookups.length = 0;
      writes.length = 0;
      ends.length = 0;
      failures.end = false;
      failures.auth = false;
      audit.entries.length = 0;
      env.admins = ALLOWED_ADMIN_IDS;
      rows.instructor = {
        id: TARGET_INSTRUCTOR,
        auth_user_id: TARGET,
        email: 'viewed@example.com',
        first_name: 'Vera',
        last_name: 'Viewed',
        display_name_en: null,
      };
      users.set(ADMIN, {
        id: ADMIN,
        email: 'Viewer@Example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
        app_metadata: { role: 'admin' },
      });
      users.set(OTHER_ADMIN, {
        id: OTHER_ADMIN,
        email: 'other-admin@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
        app_metadata: { role: 'admin' },
      });
      users.set(TARGET, {
        id: TARGET,
        email: 'viewed@example.com',
        email_confirmed_at: '2026-01-02T00:00:00Z',
        app_metadata: {},
      });
    },
    async close(): Promise<void> {
      await app.close();
      await new Promise((resolve) => jwks.close(resolve));
      process.env.SUPABASE_JWKS_URL = previousJwks;
    },
  };
}

export type ViewAsApp = Awaited<ReturnType<typeof startViewAsApp>>;
