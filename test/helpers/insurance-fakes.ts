import { randomUUID } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import type { TestingModuleBuilder } from '@nestjs/testing';
import type { Request } from 'express';
import type { App } from 'supertest/types';
import { SupabaseAuthGuard } from '../../src/auth/supabase-auth.guard';
import {
  DatabaseError,
  PG_FOREIGN_KEY_VIOLATION,
} from '../../src/database/db-result';
import type { PageRequest, RowPage } from '../../src/database/pagination';
import {
  type AdminInsuranceRecordRow,
  type AdminInsuranceRequestRow,
  type GrantSeasonPassInput,
  type InsuranceInstructorRow,
  type InsuranceRecordFilter,
  type InsuranceRecordPatch,
  type InsuranceRecordRow,
  type InsuranceRequestRow,
  type InsuranceSummaryInstructorRow,
  LessonInsuranceRepository,
  type PaymentStatus,
  type RegisterInput,
  type RegisterOutcome,
  type RequestTransitionInput,
  type RequestTransitionOutcome,
  type SubmitRequestInput,
  type SubmitRequestOutcome,
} from '../../src/insurance/lesson-insurance.repository';
import {
  LessonWaiverRepository,
  type PeopleQuery,
  type PersonSignatureRow,
  type SetStudentPersonOutcome,
  type StudentPersonRow,
  WAIVER_EMAIL_CHECK_LIMITS,
  type WaiverEmailCheckOutcome,
} from '../../src/insurance/lesson-waiver.repository';
import {
  samePerson,
  studentNameKey,
  type StudentPerson,
} from '../../src/insurance/student-ref';
import type { SeasonRow } from '../../src/seasons/seasons.repository';

export const INSURANCE_ADMIN_ID = '7d0f8a1e-5b2c-4e3d-9a8b-1c2d3e4f5a6b';
export const ADA_AUTH = 'Bearer jwt-ada';
export const BO_AUTH = 'Bearer jwt-bo';
export const UNVERIFIED_AUTH = 'Bearer jwt-unverified';
export const ADMIN_AUTH = 'Bearer jwt-admin';
export const ADA_USER = 'a0000000-0000-4000-8000-0000000000ad';
export const BO_USER = 'b0000000-0000-4000-8000-0000000000b0';
export const ADA_INSTRUCTOR = 'a1000000-0000-4000-8000-0000000000ad';
export const BO_INSTRUCTOR = 'b1000000-0000-4000-8000-0000000000b0';
export const HILL_ID = 'c1000000-0000-4000-8000-00000000c001';
const CAP = 40000;
const MAX_LESSONS = 10;

type StoredRequest = Omit<InsuranceRequestRow, 'lessons'>;

function withoutInstructor<T extends { instructor: unknown }>(
  row: T,
): Omit<T, 'instructor'> {
  const copy: Partial<T> = { ...row };
  delete copy.instructor;
  return copy as Omit<T, 'instructor'>;
}

const USERS: Record<string, string> = {
  admin: INSURANCE_ADMIN_ID,
  ada: ADA_USER,
  bo: BO_USER,
  unverified: ADA_USER,
};

class FakeInsuranceJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const who = /^Bearer jwt-(\w+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!who || !USERS[who]) {
      throw new UnauthorizedException();
    }
    (req as Request & { user: unknown }).user = {
      sub: USERS[who],
      email: `${who}@example.com`,
      email_confirmed_at: who === 'unverified' ? null : '2026-01-01T00:00:00Z',
      app_metadata: who === 'admin' ? { role: 'admin' } : {},
    };
    return true;
  }
}

export async function startInsuranceApp(
  builder: TestingModuleBuilder,
): Promise<INestApplication<App>> {
  const moduleRef = await builder
    .overrideGuard(SupabaseAuthGuard)
    .useClass(FakeInsuranceJwtGuard)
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
  return app;
}

interface FakeInstructor extends InsuranceInstructorRow {
  authUserId: string;
  display_name_en: string;
  display_name_zh: string | null;
  email: string;
}

export class InMemoryLessonInsuranceRepository extends LessonInsuranceRepository {
  readonly rows = new Map<string, AdminInsuranceRecordRow>();
  readonly instructors = new Map<string, FakeInstructor>();
  readonly idempotency = new Map<string, string>();
  readonly counters = new Map<string, number>();
  readonly locations = new Map<string, string>([[HILL_ID, 'CI Hill']]);
  readonly registerCalls: RegisterInput[] = [];
  readonly grantCalls: GrantSeasonPassInput[] = [];
  readonly requests = new Map<string, StoredRequest>();
  readonly requestIdempotency = new Map<string, string>();
  readonly submitCalls: SubmitRequestInput[] = [];
  readonly transitionCalls: RequestTransitionInput[] = [];
  grantFaultAfterInsert: Error | null = null;
  private tick = 0;

  constructor(
    private readonly seasons: () => SeasonRow[],
    private readonly now: () => Date = () => new Date(),
  ) {
    super();
  }

  addInstructor(
    authUserId: string,
    id: string,
    name: string,
    approval: InsuranceInstructorRow['approval_status'] = 'approved',
    nameZh: string | null = null,
  ): void {
    this.instructors.set(id, {
      id,
      authUserId,
      approval_status: approval,
      is_active: true,
      first_name: null,
      last_name: null,
      date_of_birth: null,
      instructor_type: 'affiliated',
      display_name_en: name,
      display_name_zh: nameZh,
      email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
    });
  }

  instructorByAuthUser(
    authUserId: string,
  ): Promise<InsuranceInstructorRow | null> {
    const found = [...this.instructors.values()].find(
      (i) => i.authUserId === authUserId,
    );
    return Promise.resolve(
      found
        ? {
            id: found.id,
            approval_status: found.approval_status,
            is_active: found.is_active,
            first_name: found.first_name,
            last_name: found.last_name,
            date_of_birth: found.date_of_birth,
            instructor_type: found.instructor_type,
          }
        : null,
    );
  }

  instructorById(id: string): Promise<InsuranceInstructorRow | null> {
    const found = this.instructors.get(id);
    return Promise.resolve(
      found
        ? {
            id: found.id,
            approval_status: found.approval_status,
            is_active: found.is_active,
            first_name: found.first_name,
            last_name: found.last_name,
            date_of_birth: found.date_of_birth,
            instructor_type: found.instructor_type,
          }
        : null,
    );
  }

  approvedInstructors(): Promise<InsuranceSummaryInstructorRow[]> {
    return Promise.resolve(
      [...this.instructors.values()]
        .filter((i) => i.approval_status === 'approved')
        .map(({ id, display_name_en, display_name_zh, email }) => ({
          id,
          display_name_en,
          display_name_zh,
          email,
        })),
    );
  }

  register(input: RegisterInput): Promise<RegisterOutcome> {
    this.registerCalls.push(input);
    const idemKey = `${input.instructorId}|${input.idempotencyKey}`;
    const existing = this.idempotency.get(idemKey);
    if (existing) {
      return Promise.resolve({ outcome: 'existing', id: existing });
    }
    const season =
      input.kind === 'lesson'
        ? this.seasons().find(
            (s) =>
              s.starts_on <= input.lessonDate! &&
              input.lessonDate! <= s.ends_on,
          )
        : this.seasons().find((s) => s.key === input.seasonKey);
    if (!season) {
      return Promise.resolve({ outcome: 'no_season' });
    }
    if (input.locationId && !this.locations.has(input.locationId)) {
      return Promise.reject(
        new DatabaseError('register', PG_FOREIGN_KEY_VIOLATION, 'location'),
      );
    }
    const mine = [...this.rows.values()].filter(
      (r) =>
        r.instructor_id === input.instructorId &&
        r.season_key === season.key &&
        r.payment_status !== 'voided',
    );
    const owed = mine.reduce((sum, r) => sum + r.amount_cents, 0);
    let list: number;
    let amount: number;
    let coverage: InsuranceRecordRow['coverage'];
    let status: PaymentStatus = 'unpaid';
    if (input.kind === 'lesson') {
      list = 1000 * input.durationHours! * Math.min(input.students!.length, 4);
      if (owed >= CAP) {
        amount = 0;
        status = 'not_required';
        coverage = mine.some((r) => r.kind === 'season_pass')
          ? 'season_pass'
          : 'capped';
      } else if (owed + list >= CAP) {
        amount = CAP - owed;
        coverage = 'cap_top_up';
      } else {
        amount = list;
        coverage = 'per_lesson';
      }
    } else {
      if (mine.some((r) => r.kind === 'season_pass')) {
        return Promise.resolve({
          outcome: 'already_has_pass',
          season_key: season.key,
          owed_cents: owed,
        });
      }
      if (owed >= CAP) {
        return Promise.resolve({
          outcome: 'already_covered',
          season_key: season.key,
          owed_cents: owed,
        });
      }
      list = CAP;
      amount = CAP - owed;
      coverage = null;
    }
    const { now, number } = this.nextNumber();
    const instructor = this.instructors.get(input.instructorId)!;
    const lesson = input.kind === 'lesson';
    const row: AdminInsuranceRecordRow = {
      id: randomUUID(),
      instructor_id: input.instructorId,
      request_id: null,
      season_key: season.key,
      kind: input.kind,
      lesson_date: lesson ? input.lessonDate : null,
      duration_hours: lesson ? input.durationHours : null,
      location_id: lesson ? input.locationId : null,
      location_other: lesson ? input.locationOther : null,
      students: lesson ? input.students : null,
      student_count: lesson ? input.students!.length : null,
      list_cents: list,
      amount_cents: amount,
      coverage,
      payment_status: status,
      paid_on: null,
      paid_note: null,
      paid_by: null,
      voided_at: null,
      voided_reason: null,
      voided_by: null,
      voided_from_status: null,
      record_no: number,
      created_by: input.actor,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      location:
        lesson && input.locationId
          ? { name: this.locations.get(input.locationId)! }
          : null,
      instructor: {
        display_name_en: instructor.display_name_en,
        display_name_zh: instructor.display_name_zh,
        email: instructor.email,
      },
    };
    this.rows.set(row.id, row);
    this.idempotency.set(idemKey, row.id);
    return Promise.resolve({ outcome: 'created', id: row.id });
  }

  async grantSeasonPass(input: GrantSeasonPassInput): Promise<RegisterOutcome> {
    this.grantCalls.push(input);
    const rows = new Map(
      [...this.rows].map(([id, row]) => [id, structuredClone(row)]),
    );
    const idempotency = new Map(this.idempotency);
    const counters = new Map(this.counters);
    const tick = this.tick;
    try {
      const outcome = await this.register({
        instructorId: input.instructorId,
        kind: 'season_pass',
        seasonKey: input.seasonKey,
        lessonDate: null,
        durationHours: null,
        locationId: null,
        locationOther: null,
        students: null,
        idempotencyKey: input.idempotencyKey,
        actor: input.actor,
      });
      if (outcome.outcome === 'created') {
        if (this.grantFaultAfterInsert) {
          throw this.grantFaultAfterInsert;
        }
        if (input.paidOn) {
          Object.assign(this.rows.get(outcome.id)!, {
            payment_status: 'paid',
            paid_on: input.paidOn,
            paid_note: input.paidNote,
            paid_by: input.actor,
          });
        }
      }
      return outcome;
    } catch (error) {
      this.restore(this.rows, rows);
      this.restore(this.idempotency, idempotency);
      this.restore(this.counters, counters);
      this.tick = tick;
      throw error;
    }
  }

  private nextNumber(): { now: Date; number: string } {
    const now = new Date(this.now().getTime() + this.tick++);
    const day = now
      .toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })
      .replace(/-/g, '');
    const no = (this.counters.get(day) ?? 0) + 1;
    this.counters.set(day, no);
    return { now, number: `INS-${day}-${String(no).padStart(4, '0')}` };
  }

  private seasonOn(date: string): SeasonRow | undefined {
    return this.seasons().find((s) => s.starts_on <= date && date <= s.ends_on);
  }

  async submitRequest(
    input: SubmitRequestInput,
  ): Promise<SubmitRequestOutcome> {
    this.submitCalls.push(input);
    const idemKey = `${input.instructorId}|${input.idempotencyKey}`;
    const existing = this.requestIdempotency.get(idemKey);
    if (existing) {
      return { outcome: 'existing', id: existing };
    }
    if (input.lessons.length > MAX_LESSONS) {
      return {
        outcome: 'too_many_lessons',
        lesson_count: input.lessons.length,
      };
    }
    let seasonKey = input.seasonKey;
    if (seasonKey && !this.seasons().some((s) => s.key === seasonKey)) {
      return { outcome: 'no_season' };
    }
    for (const [index, lesson] of input.lessons.entries()) {
      const season = this.seasonOn(lesson.lessonDate);
      if (!season) {
        return { outcome: 'no_season', lesson_index: index };
      }
      seasonKey ??= season.key;
      if (season.key !== seasonKey) {
        return {
          outcome: 'mixed_seasons',
          lesson_index: index,
          season_key: seasonKey,
        };
      }
    }
    const rows = new Map(
      [...this.rows].map(([id, row]) => [id, structuredClone(row)]),
    );
    const idempotency = new Map(this.idempotency);
    const counters = new Map(this.counters);
    const tick = this.tick;
    try {
      const { now, number } = this.nextNumber();
      const id = randomUUID();
      const lessonIds: string[] = [];
      for (const lesson of input.lessons) {
        const outcome = await this.register({
          instructorId: input.instructorId,
          kind: 'lesson',
          seasonKey: null,
          ...lesson,
          idempotencyKey: randomUUID(),
          actor: input.actor,
        });
        if (outcome.outcome !== 'created') {
          throw new Error(`lesson not created: ${outcome.outcome}`);
        }
        this.rows.get(outcome.id)!.request_id = id;
        lessonIds.push(outcome.id);
      }
      const total = lessonIds.reduce(
        (sum, lessonId) => sum + this.rows.get(lessonId)!.amount_cents,
        0,
      );
      this.requests.set(id, {
        id,
        instructor_id: input.instructorId,
        season_key: seasonKey!,
        request_no: number,
        payment_status: total > 0 ? 'unpaid' : 'not_required',
        total_cents: total,
        lesson_count: input.lessons.length,
        paid_on: null,
        paid_note: null,
        paid_by: null,
        voided_at: null,
        voided_reason: null,
        voided_by: null,
        voided_from_status: null,
        created_by: input.actor,
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
      });
      this.requestIdempotency.set(idemKey, id);
      return { outcome: 'created', id };
    } catch (error) {
      this.restore(this.rows, rows);
      this.restore(this.idempotency, idempotency);
      this.restore(this.counters, counters);
      this.tick = tick;
      throw error;
    }
  }

  private requestRow(stored: StoredRequest): AdminInsuranceRequestRow {
    const instructor = this.instructors.get(stored.instructor_id);
    return structuredClone({
      ...stored,
      lessons: [...this.rows.values()]
        .filter((r) => r.request_id === stored.id)
        .map((r) => withoutInstructor(r)),
      instructor: instructor
        ? {
            display_name_en: instructor.display_name_en,
            display_name_zh: instructor.display_name_zh,
            email: instructor.email,
          }
        : null,
    });
  }

  findRequest(id: string): Promise<AdminInsuranceRequestRow | null> {
    const stored = this.requests.get(id);
    return Promise.resolve(stored ? this.requestRow(stored) : null);
  }

  private matchingRequests(
    filter: InsuranceRecordFilter,
  ): AdminInsuranceRequestRow[] {
    return [...this.requests.values()]
      .filter(
        (r) =>
          r.season_key === filter.seasonKey &&
          (!filter.instructorId || r.instructor_id === filter.instructorId) &&
          (!filter.paymentStatus || r.payment_status === filter.paymentStatus),
      )
      .map((r) => this.requestRow(r));
  }

  requestsFor(
    instructorId: string,
    seasonKey: string,
  ): Promise<InsuranceRequestRow[]> {
    return Promise.resolve(
      this.matchingRequests({ seasonKey, instructorId }).map((r) =>
        withoutInstructor(r),
      ),
    );
  }

  readonly listRequestCalls: {
    filter: InsuranceRecordFilter;
    page: PageRequest;
  }[] = [];

  listRequests(
    filter: InsuranceRecordFilter,
    page: PageRequest,
  ): Promise<RowPage<AdminInsuranceRequestRow>> {
    this.listRequestCalls.push({ filter, page });
    const all = this.matchingRequests(filter).sort(
      (a, b) =>
        b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
    );
    return Promise.resolve({
      rows: all.slice(page.offset, page.offset + page.limit),
      total: all.length,
    });
  }

  transitionRequest(
    input: RequestTransitionInput,
  ): Promise<RequestTransitionOutcome> {
    this.transitionCalls.push(input);
    const request = this.requests.get(input.requestId);
    if (!request) {
      return Promise.resolve({ outcome: 'not_found' });
    }
    const from = request.payment_status;
    const lessons = [...this.rows.values()].filter(
      (r) => r.request_id === request.id,
    );
    const updated_at = this.now().toISOString();
    const paid = {
      payment_status: 'paid' as const,
      paid_on: input.paidOn,
      paid_note: input.note,
      paid_by: input.actor,
      updated_at,
    };
    const unpaid = {
      payment_status: 'unpaid' as const,
      paid_on: null,
      paid_note: null,
      paid_by: null,
      updated_at,
    };
    const voided = (status: Exclude<PaymentStatus, 'voided'>) => ({
      payment_status: 'voided' as const,
      voided_at: updated_at,
      voided_reason: input.reason,
      voided_by: input.actor,
      voided_from_status: status,
      updated_at,
    });
    if (input.action === 'mark_paid') {
      if (from !== 'unpaid') {
        return Promise.resolve({ outcome: 'conflict', from });
      }
      Object.assign(request, paid);
      lessons
        .filter((r) => r.payment_status === 'unpaid')
        .forEach((r) => Object.assign(r, paid));
    } else if (input.action === 'mark_unpaid') {
      if (from !== 'paid') {
        return Promise.resolve({ outcome: 'conflict', from });
      }
      Object.assign(request, unpaid);
      lessons
        .filter((r) => r.payment_status === 'paid')
        .forEach((r) => Object.assign(r, unpaid));
    } else {
      if (from === 'voided') {
        return Promise.resolve({ outcome: 'conflict', from });
      }
      Object.assign(request, voided(from));
      for (const r of lessons) {
        if (r.payment_status !== 'voided') {
          Object.assign(r, voided(r.payment_status));
        }
      }
    }
    return Promise.resolve({
      outcome: 'updated',
      from,
      to: request.payment_status,
      request: this.requestRow(request),
    });
  }

  private restore<K, V>(target: Map<K, V>, snapshot: Map<K, V>): void {
    target.clear();
    snapshot.forEach((value, key) => target.set(key, value));
  }

  private withRequest(row: AdminInsuranceRecordRow): AdminInsuranceRecordRow {
    const request = row.request_id ? this.requests.get(row.request_id) : null;
    return {
      ...structuredClone(row),
      request: request ? { request_no: request.request_no } : null,
    };
  }

  findRecord(id: string): Promise<AdminInsuranceRecordRow | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row ? this.withRequest(row) : null);
  }

  recordsFor(
    instructorId: string,
    seasonKey: string,
  ): Promise<InsuranceRecordRow[]> {
    return Promise.resolve(
      this.matching({ seasonKey, instructorId }).map((r) => {
        const copy: Partial<AdminInsuranceRecordRow> = structuredClone(r);
        delete copy.instructor;
        return copy as InsuranceRecordRow;
      }),
    );
  }

  seasonRecords(seasonKey: string): Promise<AdminInsuranceRecordRow[]> {
    return Promise.resolve(
      this.matching({ seasonKey }).map((r) => this.withRequest(r)),
    );
  }

  readonly listCalls: { filter: InsuranceRecordFilter; page: PageRequest }[] =
    [];

  listRecords(
    filter: InsuranceRecordFilter,
    page: PageRequest,
  ): Promise<RowPage<AdminInsuranceRecordRow>> {
    this.listCalls.push({ filter, page });
    const all = this.matching(filter).sort(
      (a, b) =>
        b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
    );
    return Promise.resolve({
      rows: all
        .slice(page.offset, page.offset + page.limit)
        .map((r) => this.withRequest(r)),
      total: all.length,
    });
  }

  updateIfStatus(
    id: string,
    from: PaymentStatus,
    patch: InsuranceRecordPatch,
  ): Promise<AdminInsuranceRecordRow | null> {
    const row = this.rows.get(id);
    if (!row || row.payment_status !== from) {
      return Promise.resolve(null);
    }
    const next = { ...row, ...patch };
    const keepsPayment =
      next.payment_status === 'paid' ||
      (next.payment_status === 'voided' && next.voided_from_status === 'paid');
    if (
      keepsPayment !== (next.paid_on !== null) ||
      (next.paid_on === null &&
        (next.paid_note !== null || next.paid_by !== null))
    ) {
      return Promise.reject(
        new Error(
          'violates check constraint lesson_insurance_records_paid_check',
        ),
      );
    }
    Object.assign(row, patch, { updated_at: this.now().toISOString() });
    return Promise.resolve(this.withRequest(row));
  }

  private matching(filter: InsuranceRecordFilter): AdminInsuranceRecordRow[] {
    return [...this.rows.values()].filter(
      (r) =>
        r.season_key === filter.seasonKey &&
        (!filter.instructorId || r.instructor_id === filter.instructorId) &&
        (!filter.paymentStatus || r.payment_status === filter.paymentStatus),
    );
  }
}

export const NOW = '2026-10-15T16:00:00Z';

export const TEST_SECRET_CONFIG = {
  get: () => undefined,
  getOrThrow: (key: string) => {
    if (key !== 'SUPABASE_SECRET_KEY') {
      throw new Error(`No ${key} in tests`);
    }
    return 'test-secret-key';
  },
};

interface FakeWaiver {
  person: StudentPerson;
  email: string;
  studentName: string;
  signedAt: string;
  status: 'completed' | 'archived';
}

interface FakeCustomer {
  name: string;
  email: string | null;
  deleted: boolean;
}

const sameEmail = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.trim().toLowerCase() === b.trim().toLowerCase();

export class InMemoryLessonWaiverRepository extends LessonWaiverRepository {
  readonly lists = new Map<string, StudentPersonRow[]>();
  readonly waivers: FakeWaiver[] = [];
  readonly customers = new Map<string, FakeCustomer>();
  readonly emailChecks: {
    instructorId: string;
    email: string;
    matched: boolean;
  }[] = [];
  readonly peopleCalls: { instructorId: string; query: PeopleQuery }[] = [];

  constructor(private readonly insurance?: InMemoryLessonInsuranceRepository) {
    super();
  }

  addStudent(
    instructorId: string,
    customerId: string,
    name: string,
    nameKey: string | null = null,
    email: string | null = null,
  ): StudentPerson {
    if (nameKey === null) {
      this.customers.set(customerId, { name, email, deleted: false });
    }
    this.lists.set(instructorId, [
      ...(this.lists.get(instructorId) ?? []),
      { customer_id: customerId, name_key: nameKey, name },
    ]);
    return { customerId, nameKey };
  }

  sign(
    person: StudentPerson,
    signedAt: string,
    email = 'family@example.com',
    studentName = '',
  ): FakeWaiver {
    const waiver: FakeWaiver = {
      person,
      email,
      studentName,
      signedAt,
      status: 'completed',
    };
    this.waivers.push(waiver);
    return waiver;
  }

  addCustomer(
    customerId: string,
    name: string,
    email: string | null,
    deleted = false,
  ): void {
    this.customers.set(customerId, { name, email, deleted });
  }

  unlist(instructorId: string, person: StudentPerson): void {
    this.lists.set(
      instructorId,
      (this.lists.get(instructorId) ?? []).filter(
        (row) =>
          !samePerson(
            { customerId: row.customer_id, nameKey: row.name_key },
            person,
          ),
      ),
    );
  }

  people(
    instructorId: string,
    query: PeopleQuery,
  ): Promise<StudentPersonRow[]> {
    this.peopleCalls.push({ instructorId, query });
    const rows = (this.lists.get(instructorId) ?? []).filter((row) => {
      const key = studentNameKey(row.name ?? '');
      if (query.nameKeys === null && query.customerIds === null) {
        return key.includes(studentNameKey(query.query ?? ''));
      }
      return (
        (query.nameKeys ?? []).includes(key) ||
        (query.customerIds ?? []).includes(row.customer_id)
      );
    });
    return Promise.resolve(
      [...rows]
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
        .slice(0, query.limit),
    );
  }

  signatures(people: readonly StudentPerson[]): Promise<PersonSignatureRow[]> {
    return Promise.resolve(
      people.flatMap((p) =>
        this.waivers
          .filter(
            (w) =>
              w.status === 'completed' &&
              (p.nameKey === null
                ? this.countsForCustomer(w, p.customerId)
                : samePerson(p, w.person) ||
                  (w.person.customerId === p.customerId &&
                    studentNameKey(w.studentName) === p.nameKey)),
          )
          .map((w) => ({
            customer_id: p.customerId,
            name_key: p.nameKey,
            signed_at: w.signedAt,
          })),
      ),
    );
  }

  private countsForCustomer(waiver: FakeWaiver, customerId: string): boolean {
    const customer = this.customers.get(customerId);
    if (!customer) {
      return false;
    }
    const key = studentNameKey(customer.name);
    const subject = this.customers.get(waiver.person.customerId);
    const ambiguous = [...this.customers].some(
      ([id, other]) =>
        id !== customerId &&
        !other.deleted &&
        sameEmail(other.email, customer.email) &&
        studentNameKey(other.name) === key,
    );
    return (
      !ambiguous &&
      studentNameKey(waiver.studentName) === key &&
      (waiver.person.customerId === customerId ||
        sameEmail(waiver.email, customer.email) ||
        sameEmail(subject?.email ?? null, customer.email))
    );
  }

  emailCheck(
    instructorId: string,
    email: string,
    name: string,
  ): Promise<WaiverEmailCheckOutcome> {
    const used = this.emailChecks.filter(
      (c) => c.instructorId === instructorId,
    ).length;
    if (used >= WAIVER_EMAIL_CHECK_LIMITS.perInstructor) {
      return Promise.resolve({ outcome: 'limited' });
    }
    const match = this.waivers
      .filter(
        (w) =>
          w.status === 'completed' &&
          w.email.toLowerCase() === email.trim().toLowerCase() &&
          studentNameKey(w.studentName) === studentNameKey(name),
      )
      .sort((a, b) => b.signedAt.localeCompare(a.signedAt))[0];
    this.emailChecks.push({ instructorId, email, matched: Boolean(match) });
    if (!match) {
      return Promise.resolve({ outcome: 'no_match' });
    }
    const key = studentNameKey(match.studentName);
    const subject = match.person.customerId;
    if (
      !(this.lists.get(instructorId) ?? []).some(
        (row) =>
          row.customer_id === subject &&
          (row.name_key === null
            ? this.countsForCustomer(match, subject)
            : row.name_key === key),
      )
    ) {
      this.addStudent(instructorId, subject, match.studentName, key);
    }
    return Promise.resolve({
      outcome: 'matched',
      customer_id: match.person.customerId,
      name_key: key,
      name: match.studentName,
    });
  }

  setStudentPerson(
    instructorId: string,
    recordId: string,
    studentId: string,
    person: StudentPerson,
  ): Promise<SetStudentPersonOutcome> {
    const row = this.insurance?.rows.get(recordId);
    if (!row || row.instructor_id !== instructorId || row.kind !== 'lesson') {
      return Promise.resolve({ outcome: 'not_found' });
    }
    if (row.payment_status === 'voided') {
      return Promise.resolve({ outcome: 'voided' });
    }
    if (!(row.students ?? []).some((s) => s.id === studentId)) {
      return Promise.resolve({ outcome: 'no_student' });
    }
    row.students = (row.students ?? []).map((s) => {
      if (s.id !== studentId) return s;
      return {
        id: s.id,
        name: s.name,
        customerId: person.customerId,
        ...(person.nameKey && { nameKey: person.nameKey }),
      };
    });
    return Promise.resolve({ outcome: 'updated', id: recordId });
  }
}
