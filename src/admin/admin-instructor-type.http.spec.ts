import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuditService } from '../audit/audit.service';
import type { AuditEntry } from '../audit/audit.types';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { DocumentOnboardingService } from '../documents/document-onboarding.service';
import { GoLiveService } from '../shopify-sync/go-live.service';
import { BIO_TRANSLATOR } from '../bio-translation/bio-translator.interface';
import { InstructorsService } from '../instructors/instructors.service';
import { MailerService } from '../mailer/mailer.service';
import { SeasonsService } from '../seasons/seasons.service';
import { AdminController } from './admin.controller';
import { AdminRepository } from './admin.repository';
import { AdminService } from './admin.service';
import type {
  AdminInstructorPatch,
  AdminInstructorRow,
  InstructorTypeChange,
} from './admin.types';

const ADMIN_ID = '7d0f8a1e-5b2c-4e3d-9a8b-1c2d3e4f5a6b';
const INSTRUCTOR_ID = '11111111-1111-4111-8111-111111111111';
const UNKNOWN_ID = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

class FakeJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const role = /^Bearer jwt-(\w+)$/.exec(
      req.headers.authorization ?? '',
    )?.[1];
    if (!role) {
      throw new UnauthorizedException();
    }
    (req as Request & { user: unknown }).user = {
      sub: role === 'admin' ? ADMIN_ID : 'user-1',
      app_metadata: { role },
    };
    return true;
  }
}

function makeRow(over: Partial<AdminInstructorRow> = {}): AdminInstructorRow {
  return {
    id: INSTRUCTOR_ID,
    auth_user_id: '22222222-2222-4222-8222-222222222222',
    email: 'jane@example.com',
    first_name: 'Jane',
    last_name: 'Doe',
    display_name_en: 'Jane',
    display_name_zh: null,
    bio_en: null,
    bio_zh: null,
    date_of_birth: null,
    profile_photo_url: null,
    min_student_age: 5,
    display_order: null,
    preferred_language: 'en',
    approval_status: 'approved',
    is_active: true,
    instructor_type: 'affiliated',
    inserted_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

async function build(initial: AdminInstructorRow = makeRow()) {
  const rows = new Map<string, AdminInstructorRow>([[initial.id, initial]]);
  const upcoming = new Map<string, number>();
  const typeCalls: [string, string][] = [];
  const raced: { change?: InstructorTypeChange } = {};
  const repo = {
    changeInstructorType: (
      id: string,
      instructorType: AdminInstructorRow['instructor_type'],
    ): Promise<InstructorTypeChange> => {
      typeCalls.push([id, instructorType]);
      if (raced.change) return Promise.resolve(raced.change);
      const row = rows.get(id);
      if (!row) return Promise.resolve({ outcome: 'not_found' });
      const count = upcoming.get(id) ?? 0;
      if (instructorType === 'non_affiliated' && count > 0) {
        return Promise.resolve({ outcome: 'upcoming_classes', count });
      }
      rows.set(id, { ...row, instructor_type: instructorType });
      return Promise.resolve({ outcome: 'updated' });
    },
    findInstructorById: (id: string) => Promise.resolve(rows.get(id) ?? null),
    updateInstructor: (id: string, patch: AdminInstructorPatch) => {
      const row = rows.get(id);
      if (!row) return Promise.resolve(null);
      const next = { ...row, ...patch };
      rows.set(id, next);
      return Promise.resolve(next);
    },
  };
  const audits: AuditEntry[] = [];
  const audit = {
    record: (entry: AuditEntry) => {
      audits.push(entry);
      return Promise.resolve();
    },
  };
  const synced: { id: string; options: unknown }[] = [];
  const onboarding = {
    assignPublished: (id: string, options: unknown) => {
      synced.push({ id, options });
      return Promise.resolve(null);
    },
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [AdminController],
    providers: [
      { provide: SeasonsService, useValue: {} },
      AdminService,
      { provide: AdminRepository, useValue: repo },
      { provide: InstructorsService, useValue: {} },
      { provide: MailerService, useValue: {} },
      { provide: DocumentOnboardingService, useValue: onboarding },
      {
        provide: GoLiveService,
        useValue: { stages: () => Promise.resolve(new Map()) },
      },
      { provide: BIO_TRANSLATOR, useValue: {} },
      { provide: AuditService, useValue: audit },
    ],
  })
    .overrideGuard(SupabaseAuthGuard)
    .useClass(FakeJwtGuard)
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
  return { app, rows, audits, upcoming, typeCalls, raced, synced };
}

describe('PATCH /admin/instructors/:id/type', () => {
  let ctx: Awaited<ReturnType<typeof build>>;
  const admin = 'Bearer jwt-admin';
  const url = (id = INSTRUCTOR_ID) => `/admin/instructors/${id}/type`;
  const http = () => request(ctx.app.getHttpServer());
  const setType = (instructorType: unknown, id = INSTRUCTOR_ID) =>
    http()
      .patch(url(id))
      .set('Authorization', admin)
      .set('User-Agent', 'jest')
      .send({ instructorType });

  afterEach(async () => {
    await ctx?.app.close();
  });

  it('needs an admin JWT and changes nothing otherwise', async () => {
    ctx = await build();
    await http()
      .patch(url())
      .send({ instructorType: 'non_affiliated' })
      .expect(401);
    await http()
      .patch(url())
      .set('Authorization', 'Bearer jwt-instructor')
      .send({ instructorType: 'non_affiliated' })
      .expect(403);
    expect(ctx.rows.get(INSTRUCTOR_ID)?.instructor_type).toBe('affiliated');
    expect(ctx.audits.some((a) => a.action === 'instructor.type_change')).toBe(
      false,
    );
  });

  it('makes an instructor non-affiliated, returns the admin record and audits it', async () => {
    ctx = await build();
    const res = await setType('non_affiliated').expect(200);

    expect(res.body).toMatchObject({
      id: INSTRUCTOR_ID,
      instructorType: 'non_affiliated',
      approvalStatus: 'approved',
    });
    expect(ctx.rows.get(INSTRUCTOR_ID)?.instructor_type).toBe('non_affiliated');
    expect(ctx.typeCalls).toEqual([[INSTRUCTOR_ID, 'non_affiliated']]);
    expect(ctx.audits).toEqual([
      {
        action: 'instructor.type_change',
        actor: { userId: ADMIN_ID, role: 'admin', userAgent: 'jest' },
        targetType: 'instructor',
        targetId: INSTRUCTOR_ID,
        metadata: { from: 'affiliated', to: 'non_affiliated' },
      },
    ]);
    expect(ctx.synced).toEqual([
      {
        id: INSTRUCTOR_ID,
        options: {
          actor: { userId: ADMIN_ID, role: 'admin', userAgent: 'jest' },
        },
      },
    ]);
  });

  it('makes a non-affiliated instructor affiliated', async () => {
    ctx = await build(makeRow({ instructor_type: 'non_affiliated' }));
    const res = await setType('affiliated').expect(200);

    expect(res.body).toMatchObject({ instructorType: 'affiliated' });
    expect(ctx.rows.get(INSTRUCTOR_ID)?.instructor_type).toBe('affiliated');
    expect(ctx.audits.map((a) => a.metadata)).toEqual([
      { from: 'non_affiliated', to: 'affiliated' },
    ]);
  });

  it.each(['affiliated', 'non_affiliated'] as const)(
    'treats setting the current type %s as a no-op without audit',
    async (type) => {
      ctx = await build(makeRow({ instructor_type: type }));
      ctx.upcoming.set(INSTRUCTOR_ID, 2);
      const res = await setType(type).expect(200);

      expect(res.body).toMatchObject({ instructorType: type });
      expect(ctx.audits).toEqual([]);
      expect(ctx.typeCalls).toEqual([]);
      expect(ctx.synced).toEqual([]);
    },
  );

  it('refuses with 409 upcoming_classes while they have upcoming classes', async () => {
    ctx = await build();
    ctx.upcoming.set(INSTRUCTOR_ID, 3);
    const res = await setType('non_affiliated').expect(409);

    expect(res.body).toMatchObject({
      statusCode: 409,
      reason: 'upcoming_classes',
      count: 3,
    });
    expect(ctx.rows.get(INSTRUCTOR_ID)?.instructor_type).toBe('affiliated');
    expect(ctx.audits).toEqual([]);
    expect(ctx.synced).toEqual([]);
  });

  it('refuses with 409 upcoming_classes when a class was booked after the profile was read', async () => {
    ctx = await build();
    ctx.raced.change = { outcome: 'upcoming_classes', count: 1 };
    const res = await setType('non_affiliated').expect(409);

    expect(res.body).toMatchObject({ reason: 'upcoming_classes', count: 1 });
    expect(ctx.audits).toEqual([]);
  });

  it('returns the record without auditing when another admin already set the type', async () => {
    ctx = await build();
    ctx.raced.change = { outcome: 'unchanged' };
    const res = await setType('non_affiliated').expect(200);

    expect(res.body).toMatchObject({ id: INSTRUCTOR_ID });
    expect(ctx.audits).toEqual([]);
  });

  it('returns 404 when the instructor is deleted before the change', async () => {
    ctx = await build();
    ctx.raced.change = { outcome: 'not_found' };
    await setType('non_affiliated').expect(404);
    expect(ctx.audits).toEqual([]);
  });

  it.each([
    ['missing', {}],
    ['unknown', { instructorType: 'contractor' }],
    ['null', { instructorType: null }],
    ['with extra fields', { instructorType: 'affiliated', isActive: false }],
  ])('rejects a body that is %s (400)', async (_label, body) => {
    ctx = await build();
    await http()
      .patch(url())
      .set('Authorization', admin)
      .send(body)
      .expect(400);
    expect(ctx.rows.get(INSTRUCTOR_ID)?.instructor_type).toBe('affiliated');
    expect(ctx.audits).toEqual([]);
  });

  it('returns 404 for an unknown instructor without auditing', async () => {
    ctx = await build();
    await setType('non_affiliated', UNKNOWN_ID).expect(404);
    expect(ctx.audits).toEqual([]);
  });

  it('rejects a malformed id (400)', async () => {
    ctx = await build();
    await setType('non_affiliated', 'not-a-uuid').expect(400);
  });
});
