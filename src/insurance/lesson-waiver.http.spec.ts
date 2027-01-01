import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  InMemoryDocumentAssignmentsRepository,
  InMemoryDocumentSubjectsRepository,
  InMemoryDocumentTemplatesRepository,
} from '../../test/helpers/documents-fakes';
import {
  ADA_AUTH,
  ADA_INSTRUCTOR,
  ADA_USER,
  ADMIN_AUTH,
  BO_AUTH,
  BO_INSTRUCTOR,
  BO_USER,
  InMemoryLessonInsuranceRepository,
  InMemoryLessonWaiverRepository,
  NOW,
  startInsuranceApp,
  TEST_SECRET_CONFIG,
} from '../../test/helpers/insurance-fakes';
import { recordingAudit } from '../../test/helpers/public-pages-fakes';
import {
  InMemorySeasonsRepository,
  SEASON_2026,
  seasonsProviders,
} from '../../test/helpers/seasons-fakes';
import { AuditService } from '../audit/audit.service';
import { DocumentAssignmentsRepository } from '../documents/document-assignments.repository';
import { DocumentSubjectsRepository } from '../documents/document-subjects.repository';
import { DocumentTemplatesRepository } from '../documents/document-templates.repository';
import { MeDocumentsService } from '../documents/me-documents.service';
import { AdminInsuranceController } from './admin-insurance.controller';
import {
  type AdminInsuranceRecordPage,
  AdminInsuranceService,
} from './admin-insurance.service';
import type { InsuranceRecord, InsuranceRequest } from './insurance.presenters';
import { LessonInsuranceRepository } from './lesson-insurance.repository';
import { LessonWaiverRepository } from './lesson-waiver.repository';
import {
  type DraftLessonStatus,
  EMAIL_CHECK_MIN_MS,
  type EmailCheckResult,
  LessonWaiverService,
  type StudentOption,
} from './lesson-waiver.service';
import { MeInsuranceController } from './me-insurance.controller';
import {
  MeInsuranceService,
  type MyInsurance,
  RECORD_VOIDED,
  UNKNOWN_STUDENT,
} from './me-insurance.service';

jest.setTimeout(30_000);

const RILEY = 'c0000000-0000-4000-8000-000000000001';
const FAMILY = 'c0000000-0000-4000-8000-000000000002';
const TWIN_A = 'c0000000-0000-4000-8000-000000000003';
const TWIN_B = 'c0000000-0000-4000-8000-000000000004';
const BO_STUDENT = 'c0000000-0000-4000-8000-000000000005';

async function build() {
  const seasons = new InMemorySeasonsRepository([
    SEASON_2026,
    { key: '2027/28', starts_on: '2027-05-01', ends_on: '2028-04-30' },
  ]);
  const now = () => new Date(NOW);
  const repo = new InMemoryLessonInsuranceRepository(
    () => [...seasons.rows.values()],
    now,
  );
  repo.addInstructor(ADA_USER, ADA_INSTRUCTOR, 'Ada Lovelace');
  repo.addInstructor(BO_USER, BO_INSTRUCTOR, 'Bo Zhang');
  const waivers = new InMemoryLessonWaiverRepository(repo);
  const templates = new InMemoryDocumentTemplatesRepository();
  const subjects = new InMemoryDocumentSubjectsRepository();
  const app = await startInsuranceApp(
    Test.createTestingModule({
      controllers: [MeInsuranceController, AdminInsuranceController],
      providers: [
        ...seasonsProviders(seasons, now),
        MeInsuranceService,
        AdminInsuranceService,
        MeDocumentsService,
        LessonWaiverService,
        { provide: DocumentTemplatesRepository, useValue: templates },
        {
          provide: DocumentAssignmentsRepository,
          useValue: new InMemoryDocumentAssignmentsRepository(
            templates,
            subjects,
          ),
        },
        { provide: DocumentSubjectsRepository, useValue: subjects },
        { provide: LessonInsuranceRepository, useValue: repo },
        { provide: LessonWaiverRepository, useValue: waivers },
        { provide: AuditService, useValue: recordingAudit() },
        { provide: ConfigService, useValue: TEST_SECRET_CONFIG },
      ],
    }),
  );
  const riley = waivers.addStudent(ADA_INSTRUCTOR, RILEY, 'Riley Student');
  waivers.sign(
    riley,
    '2026-09-02T15:00:00Z',
    'riley@example.com',
    'Riley Student',
  );
  const kidOne = waivers.addStudent(
    ADA_INSTRUCTOR,
    FAMILY,
    'Kid One',
    'kid one',
  );
  const kidTwo = waivers.addStudent(
    ADA_INSTRUCTOR,
    FAMILY,
    'Kid Two',
    'kid two',
  );
  waivers.sign(kidOne, '2026-10-01T15:00:00Z', 'family@example.com', 'Kid One');
  const twinA = waivers.addStudent(ADA_INSTRUCTOR, TWIN_A, 'Sam Twin');
  const twinB = waivers.addStudent(ADA_INSTRUCTOR, TWIN_B, 'Sam Twin');
  waivers.sign(twinA, '2026-10-02T15:00:00Z', 'twin-a@example.com', 'Sam Twin');
  const boStudent = waivers.addStudent(BO_INSTRUCTOR, BO_STUDENT, 'Bo Pupil');
  waivers.sign(
    boStudent,
    '2026-10-03T15:00:00Z',
    'bo-pupil@example.com',
    'Bo Pupil',
  );
  return { app, repo, waivers, riley, kidOne, kidTwo, twinA, twinB };
}

describe('lesson waiver status', () => {
  let ctx: Awaited<ReturnType<typeof build>>;
  const http = () => request(ctx.app.getHttpServer());

  beforeEach(async () => {
    ctx = await build();
  });
  afterEach(() => ctx.app.close());

  const suggest = async (q: string, date?: string, auth = ADA_AUTH) =>
    (
      await http()
        .get('/me/insurance/students')
        .query(date ? { q, date } : { q })
        .set('Authorization', auth)
        .expect(200)
    ).body as StudentOption[];
  const refOf = async (name: string, auth = ADA_AUTH) =>
    (await suggest(name, undefined, auth)).find((s) => s.name === name)!.ref;
  const draftStatus = async (lessons: object[], auth = ADA_AUTH) =>
    (
      await http()
        .post('/me/insurance/waiver-status')
        .set('Authorization', auth)
        .send({ lessons })
        .expect(200)
    ).body as DraftLessonStatus[];
  const submit = (
    lessons: object[],
    idempotencyKey: string = randomUUID(),
    auth = ADA_AUTH,
  ) =>
    http()
      .post('/me/insurance/requests')
      .set('Authorization', auth)
      .send({ lessons, idempotencyKey });
  const submitted = async (lessons: object[], key?: string) =>
    (await submit(lessons, key).expect(201)).body as InsuranceRequest;
  const overview = async () =>
    (
      await http()
        .get('/me/insurance')
        .set('Authorization', ADA_AUTH)
        .expect(200)
    ).body as MyInsurance;
  const lessonOf = (lessonDate: string, students: object[]) => ({
    lessonDate,
    durationHours: 1,
    students,
  });
  const statuses = (record: InsuranceRecord) =>
    record.students.map((s) => [s.name, s.waiver]);

  describe('GET /me/insurance/students', () => {
    it('suggests only the caller’s own students with the status for the lesson date', async () => {
      expect(await suggest('ri', '2027-01-10')).toEqual([
        {
          ref: expect.stringMatching(/^s1\./) as unknown,
          name: 'Riley Student',
          waiver: 'signed',
          signedAt: '2026-09-02T15:00:00Z',
        },
      ]);
      expect((await suggest('ri', '2027-07-05'))[0].waiver).toBe(
        'needs_resign',
      );
      expect(await suggest('bo')).toEqual([]);
      expect(
        (await suggest('bo', undefined, BO_AUTH)).map((s) => s.name),
      ).toEqual(['Bo Pupil']);
    });

    it('waits for two letters and keeps ids out of the reference', async () => {
      expect(await suggest('r')).toEqual([]);
      const options = await suggest('kid');
      expect(options.map((o) => [o.name, o.waiver])).toEqual([
        ['Kid One', 'signed'],
        ['Kid Two', 'waiting'],
      ]);
      expect(options[0].ref).not.toEqual(options[1].ref);
      for (const option of options) {
        expect(option.ref).not.toContain(FAMILY);
        expect(
          Buffer.from(option.ref.slice(3), 'base64url').toString('latin1'),
        ).not.toContain('kid');
      }
    });
  });

  describe('POST /me/insurance/waiver-status', () => {
    it('resolves picks, exact names, shared names and unknown names', async () => {
      const [lesson] = await draftStatus([
        {
          lessonDate: '2027-01-10',
          students: [
            { name: 'Riley Student', ref: await refOf('Riley Student') },
            { name: '  kid   ONE ' },
            { name: 'Sam Twin' },
            { name: 'Someone New' },
            { name: '' },
          ],
        },
      ]);
      expect(lesson.students.map((s) => [s.match, s.waiver])).toEqual([
        ['picked', 'signed'],
        ['name', 'signed'],
        ['ambiguous', 'waiting'],
        ['none', 'waiting'],
        ['none', 'waiting'],
      ]);
      expect(lesson.waiversComplete).toBe(false);
    });

    it('ignores a reference that was tampered with or belongs to another instructor', async () => {
      const bo = await refOf('Bo Pupil', BO_AUTH);
      const riley = await refOf('Riley Student');
      const [lesson] = await draftStatus([
        {
          lessonDate: '2027-01-10',
          students: [
            { name: 'Bo Pupil', ref: bo },
            { name: 'Riley Student', ref: riley.slice(0, -2) + 'AA' },
            { name: 'Twin', ref: 'not-a-ref' },
          ],
        },
      ]);
      expect(lesson.students.map((s) => [s.match, s.waiver, s.ref])).toEqual([
        ['none', 'waiting', null],
        ['name', 'signed', riley],
        ['none', 'waiting', null],
      ]);
    });

    it('uses the pick to tell two students with the same name apart', async () => {
      const [a, b] = (await suggest('sam twin')).map((s) => s.ref);
      const [lesson] = await draftStatus([
        {
          lessonDate: '2027-01-10',
          students: [
            { name: 'Sam Twin', ref: a },
            { name: 'Sam Twin', ref: b },
          ],
        },
      ]);
      expect(lesson.students.map((s) => s.waiver).sort()).toEqual([
        'signed',
        'waiting',
      ]);
    });
  });

  describe('submitting', () => {
    it('submits with an unsigned student and turns Signed once they sign, without editing', async () => {
      const request = await submitted([
        lessonOf('2027-01-10', [
          { name: 'Riley Student' },
          { name: 'Jordan Sample' },
        ]),
      ]);
      expect(request.totalCents).toBe(2000);
      expect(statuses(request.lessons[0])).toEqual([
        ['Riley Student', 'signed'],
        ['Jordan Sample', 'waiting'],
      ]);
      expect(request.waiversComplete).toBe(false);

      const jordan = ctx.waivers.addStudent(
        ADA_INSTRUCTOR,
        'c0000000-0000-4000-8000-0000000000aa',
        'Jordan Sample',
        'jordan sample',
      );
      ctx.waivers.sign(jordan, '2027-01-05T15:00:00Z');
      const after = (await overview()).requests[0];
      expect(statuses(after.lessons[0])).toEqual([
        ['Riley Student', 'signed'],
        ['Jordan Sample', 'signed'],
      ]);
      expect([after.waiversComplete, after.totalCents]).toEqual([true, 2000]);
    });

    it('accepts the old portal’s name and waiverConfirmed and works out the status from the name', async () => {
      const request = await submitted([
        lessonOf('2027-01-10', [
          { name: 'Riley Student', waiverConfirmed: true },
          { name: 'Kid Two', waiverConfirmed: true },
        ]),
      ]);
      expect(
        request.lessons[0].students.map((s) => [s.waiver, s.waiverConfirmed]),
      ).toEqual([
        ['signed', true],
        ['waiting', false],
      ]);
    });

    it('counts a waiver signed one minute before midnight Toronto time on the lesson date', async () => {
      const kidTwo = ctx.kidTwo;
      const request = await submitted([
        lessonOf('2027-01-08', [{ name: 'Kid Two' }]),
        lessonOf('2027-01-09', [{ name: 'Kid Two' }]),
      ]);
      ctx.waivers.sign(kidTwo, '2027-01-09T04:59:00Z');
      const [onTheDay, nextDay] = (await overview()).requests[0].lessons;
      expect([onTheDay.students[0].waiver, nextDay.students[0].waiver]).toEqual(
        ['signed', 'signed'],
      );
      ctx.waivers.waivers.pop();
      ctx.waivers.sign(kidTwo, '2027-01-09T05:01:00Z');
      const [late, next] = (await overview()).requests[0].lessons;
      expect(late.students[0]).toMatchObject({
        waiver: 'signed_after_lesson',
        signedAt: '2027-01-09T05:01:00Z',
      });
      expect(late.waiversComplete).toBe(false);
      expect(next.students[0].waiver).toBe('signed');
      expect(request.id).toBe((await overview()).requests[0].id);
    });

    it('needs a new waiver for a lesson in the next waiver year', async () => {
      const request = await submitted([
        lessonOf('2027-06-30', [{ name: 'Riley Student' }]),
        lessonOf('2027-07-01', [{ name: 'Riley Student' }]),
      ]);
      expect(request.lessons.map((l) => l.students[0].waiver)).toEqual([
        'signed',
        'needs_resign',
      ]);
    });

    it('shows a signature archived afterwards truthfully', async () => {
      await submitted([lessonOf('2027-01-10', [{ name: 'Kid One' }])]);
      expect((await overview()).requests[0].lessons[0].students[0].waiver).toBe(
        'signed',
      );
      ctx.waivers.waivers.find((w) => w.person === ctx.kidOne)!.status =
        'archived';
      expect((await overview()).requests[0].lessons[0].students[0].waiver).toBe(
        'waiting',
      );
    });

    it('keeps a stable identity per student for the same name twice and the same student in several lessons', async () => {
      const request = await submitted([
        lessonOf('2027-01-10', [{ name: 'Sam Twin' }, { name: 'Sam Twin' }]),
        lessonOf('2027-01-11', [{ name: 'Sam Twin' }]),
      ]);
      const ids = request.lessons.flatMap((l) => l.students.map((s) => s.id));
      expect(new Set(ids).size).toBe(3);
      expect(
        request.lessons.flatMap((l) => l.students.map((s) => s.match)),
      ).toEqual(['ambiguous', 'ambiguous', 'ambiguous']);
      const [a] = (await suggest('sam twin')).map((s) => s.ref);
      const lesson = request.lessons[0];
      const picked = (
        await http()
          .post(
            `/me/insurance/records/${lesson.id}/students/${lesson.students[1].id}/pick`,
          )
          .set('Authorization', ADA_AUTH)
          .send({ ref: a })
          .expect(200)
      ).body as InsuranceRecord;
      expect(picked.students.map((s) => [s.id, s.match, s.waiver])).toEqual([
        [lesson.students[0].id, 'ambiguous', 'waiting'],
        [lesson.students[1].id, 'picked', 'signed'],
      ]);
      const other = (await overview()).requests[0].lessons[1];
      expect(other.students[0].match).toBe('ambiguous');
    });

    it('returns the same request for a duplicate submit', async () => {
      const key = randomUUID();
      const first = await submitted(
        [lessonOf('2027-01-10', [{ name: 'Jo' }])],
        key,
      );
      const again = (
        await submit([lessonOf('2027-01-10', [{ name: 'Jo' }])], key).expect(
          200,
        )
      ).body as InsuranceRequest;
      expect(again.id).toBe(first.id);
      expect(again.lessons[0].students[0].id).toBe(
        first.lessons[0].students[0].id,
      );
      expect(ctx.repo.rows.size).toBe(1);
    });

    it('shows a record from before this release as confirmed by the instructor', async () => {
      const request = await submitted([
        lessonOf('2027-01-10', [{ name: 'Old Timer' }]),
      ]);
      const row = ctx.repo.rows.get(request.lessons[0].id)!;
      row.students = [{ name: 'Old Timer', waiverConfirmed: true }];
      const lesson = (await overview()).requests[0].lessons[0];
      expect(lesson.students).toEqual([
        {
          id: null,
          name: 'Old Timer',
          waiverConfirmed: true,
          waiver: 'confirmed_by_instructor',
          signedAt: null,
          ref: null,
          match: 'legacy',
        },
      ]);
      expect(lesson.waiversComplete).toBe(true);
    });
  });

  describe('a class student signed only by their own name on the waiver', () => {
    const DAN = 'c0000000-0000-4000-8000-0000000000d1';
    const KIM = 'c0000000-0000-4000-8000-0000000000d2';
    const LIA = 'c0000000-0000-4000-8000-0000000000d3';
    const MAX = 'c0000000-0000-4000-8000-0000000000d4';
    const ANN = 'c0000000-0000-4000-8000-0000000000d5';
    const WU = 'c0000000-0000-4000-8000-0000000000d6';
    const ZOE = 'c0000000-0000-4000-8000-0000000000d7';
    const NIA = 'c0000000-0000-4000-8000-0000000000d8';
    const DEL_OLD = 'c0000000-0000-4000-8000-0000000000d9';
    const DEL = 'c0000000-0000-4000-8000-0000000000da';
    const AMY = 'c0000000-0000-4000-8000-0000000000db';
    const AMY_TWIN = 'c0000000-0000-4000-8000-0000000000dc';
    const signed = '2026-12-01T15:00:00Z';

    beforeEach(() => {
      const w = ctx.waivers;
      const student = (id: string, name: string, email: string) =>
        w.addStudent(ADA_INSTRUCTOR, id, name, null, email);
      const dan = student(DAN, 'Dan Rowe', 'fam@example.com');
      student(KIM, 'Kim Rowe', 'fam@example.com');
      w.sign(dan, signed, 'fam@example.com', 'Kim Rowe');
      const lia = student(LIA, 'Lia Sib', 'Sib@example.com');
      student(MAX, 'Max Sib', 'sib@example.com');
      w.sign(lia, signed, 'SIB@example.com ', 'Lia Sib');
      w.sign(
        student(ANN, 'Ann Lee', 'ann@example.com'),
        signed,
        'ann@example.com',
        '  ANN   lee ',
      );
      w.sign(
        student(WU, 'Wu Wide', 'wu@example.com'),
        signed,
        'wu@example.com',
        'Ｗｕ Ｗｉｄｅ',
      );
      w.sign(
        student(ZOE, 'Zoe Acc', 'zoe@example.com'),
        signed,
        'zoe@example.com',
        'Zoë Acc',
      );
      w.sign(
        student(NIA, 'Nia None', 'nia@example.com'),
        signed,
        'nia@example.com',
        '',
      );
      w.addCustomer(DEL_OLD, 'Del Old', 'del@example.com', true);
      student(DEL, 'Del Old', 'del@example.com');
      w.sign(
        { customerId: DEL_OLD, nameKey: null },
        signed,
        'del@example.com',
        'Del Old',
      );
      const amy = student(AMY, 'Amy Same', 'amy@example.com');
      w.addCustomer(AMY_TWIN, 'Amy Same', 'AMY@example.com');
      w.sign(amy, signed, 'amy@example.com', 'Amy Same');
    });

    const names = [
      'Dan Rowe',
      'Kim Rowe',
      'Lia Sib',
      'Max Sib',
      'Ann Lee',
      'Wu Wide',
      'Zoe Acc',
      'Nia None',
      'Del Old',
      'Amy Same',
    ];
    const expected = [
      ['Dan Rowe', 'waiting'],
      ['Kim Rowe', 'signed'],
      ['Lia Sib', 'signed'],
      ['Max Sib', 'waiting'],
      ['Ann Lee', 'signed'],
      ['Wu Wide', 'waiting'],
      ['Zoe Acc', 'waiting'],
      ['Nia None', 'waiting'],
      ['Del Old', 'signed'],
      ['Amy Same', 'waiting'],
    ];

    it('does not count a waiver signed for someone else under the same email', async () => {
      const [lesson] = await draftStatus([
        {
          lessonDate: '2027-01-10',
          students: names.map((name) => ({ name })),
        },
      ]);
      expect(lesson.students.map((s) => [s.name, s.waiver])).toEqual(expected);
      expect(lesson.waiversComplete).toBe(false);

      const options = await suggest('rowe', '2027-01-10');
      expect(options.map((o) => [o.name, o.waiver])).toEqual([
        ['Dan Rowe', 'waiting'],
        ['Kim Rowe', 'signed'],
      ]);
    });

    it('keeps a submitted lesson uncovered and lists it as missing a waiver', async () => {
      const request = await submitted([
        lessonOf(
          '2027-01-10',
          names.map((name) => ({ name })),
        ),
      ]);
      expect(statuses(request.lessons[0])).toEqual(expected);
      expect(request.waiversComplete).toBe(false);
      const page = (
        await http()
          .get('/admin/insurance/records')
          .query({ waiver: 'missing' })
          .set('Authorization', ADMIN_AUTH)
          .expect(200)
      ).body as AdminInsuranceRecordPage;
      expect(page.records.map((r) => r.id)).toEqual([request.lessons[0].id]);
    });

    it('refuses the email check for a guardian or a waiver without a participant name', async () => {
      for (const [email, name] of [
        ['fam@example.com', 'Dan Rowe'],
        ['nia@example.com', 'Nia None'],
      ]) {
        expect(
          (
            await http()
              .post('/me/insurance/waiver-check')
              .set('Authorization', ADA_AUTH)
              .send({ email, name, date: '2027-01-10' })
              .expect(200)
          ).body,
        ).toEqual({ matched: false, student: null });
      }
    });

    it('answers the email check for a signed class student with that student', async () => {
      const found = (
        await http()
          .post('/me/insurance/waiver-check')
          .set('Authorization', ADA_AUTH)
          .send({
            email: 'ann@example.com',
            name: 'ann lee',
            date: '2027-01-10',
          })
          .expect(200)
      ).body as EmailCheckResult;
      const options = await suggest('ann lee', '2027-01-10');
      expect(options.map((o) => [o.ref, o.name, o.waiver])).toEqual([
        [found.student!.ref, 'Ann Lee', 'signed'],
      ]);
    });

    it('lets the instructor find a student who shares a name and an email by the email check', async () => {
      const found = (
        await http()
          .post('/me/insurance/waiver-check')
          .set('Authorization', ADA_AUTH)
          .send({
            email: 'amy@example.com',
            name: 'Amy Same',
            date: '2027-01-10',
          })
          .expect(200)
      ).body as EmailCheckResult;
      expect(found.student).toEqual(
        expect.objectContaining({ name: 'Amy Same', waiver: 'signed' }),
      );
      const [lesson] = await draftStatus([
        {
          lessonDate: '2027-01-10',
          students: [
            { name: 'Amy Same' },
            { name: 'Amy Same', ref: found.student!.ref },
          ],
        },
      ]);
      expect(lesson.students.map((s) => [s.match, s.waiver])).toEqual([
        ['ambiguous', 'waiting'],
        ['picked', 'signed'],
      ]);
    });
  });

  describe('POST /me/insurance/records/:id/students/:studentId/pick', () => {
    const pick = (
      recordId: string,
      studentId: string,
      ref: string,
      auth = ADA_AUTH,
    ) =>
      http()
        .post(`/me/insurance/records/${recordId}/students/${studentId}/pick`)
        .set('Authorization', auth)
        .send({ ref });

    it('changes only who the student is, even on a paid lesson', async () => {
      const request = await submitted([
        lessonOf('2027-01-10', [{ name: 'Rily' }]),
      ]);
      await http()
        .post(`/admin/insurance/requests/${request.id}/mark-paid`)
        .set('Authorization', ADMIN_AUTH)
        .send({})
        .expect(200);
      const lesson = request.lessons[0];
      const before = { ...ctx.repo.rows.get(lesson.id)! };
      const res = await pick(
        lesson.id,
        lesson.students[0].id!,
        await refOf('Riley Student'),
      ).expect(200);
      const record = res.body as InsuranceRecord;
      expect(record.students[0]).toMatchObject({
        id: lesson.students[0].id,
        name: 'Rily',
        match: 'picked',
        waiver: 'signed',
      });
      expect(record).toMatchObject({
        paymentStatus: 'paid',
        lessonDate: before.lesson_date,
        durationHours: before.duration_hours,
        studentCount: before.student_count,
        amountCents: before.amount_cents,
        waiversComplete: true,
      });
    });

    it('refuses another instructor’s student, a voided lesson and an unknown student', async () => {
      const request = await submitted([
        lessonOf('2027-01-10', [{ name: 'Rily' }]),
      ]);
      const lesson = request.lessons[0];
      const studentId = lesson.students[0].id!;
      await pick(lesson.id, studentId, await refOf('Bo Pupil', BO_AUTH)).expect(
        400,
        {
          statusCode: 400,
          code: 'unknown_student',
          message: UNKNOWN_STUDENT,
        },
      );
      await pick(lesson.id, studentId, 'garbage').expect(400);
      await pick(lesson.id, randomUUID(), await refOf('Riley Student')).expect(
        404,
      );
      await pick(
        lesson.id,
        studentId,
        await refOf('Bo Pupil', BO_AUTH),
        BO_AUTH,
      ).expect(404);
      const stale = await refOf('Kid One');
      ctx.waivers.unlist(ADA_INSTRUCTOR, ctx.kidOne);
      await pick(lesson.id, studentId, stale).expect(400);
      await http()
        .post(`/admin/insurance/requests/${request.id}/void`)
        .set('Authorization', ADMIN_AUTH)
        .send({ reason: 'Duplicate' })
        .expect(200);
      await pick(lesson.id, studentId, await refOf('Kid Two')).expect(409, {
        statusCode: 409,
        code: 'record_voided',
        message: RECORD_VOIDED,
      });
    });
  });

  describe('POST /me/insurance/waiver-check', () => {
    const check = (email: string, name: string, auth = ADA_AUTH) =>
      http()
        .post('/me/insurance/waiver-check')
        .set('Authorization', auth)
        .send({ email, name, date: '2027-01-10' });

    it('adds a student found by email and name to the instructor’s own list', async () => {
      const outside = {
        customerId: 'c0000000-0000-4000-8000-0000000000bb',
        nameKey: 'casey demo',
      };
      ctx.waivers.sign(
        outside,
        '2026-11-30T15:00:00Z',
        'casey.family@example.com',
        'Casey Demo',
      );
      expect(await suggest('casey')).toEqual([]);
      const res = await check(
        ' Casey.Family@example.com ',
        'casey  demo',
      ).expect(200);
      const body = res.body as EmailCheckResult;
      expect(body).toEqual({
        matched: true,
        student: {
          ref: expect.any(String) as unknown,
          name: 'Casey Demo',
          waiver: 'signed',
          signedAt: '2026-11-30T15:00:00Z',
        },
      });
      expect((await suggest('casey')).map((s) => s.ref)).toEqual([
        body.student!.ref,
      ]);
    });

    it('answers the same for an unknown email and a known email with another name', async () => {
      const unknown = await check('nobody@example.com', 'Kid One').expect(200);
      const wrongName = await check('family@example.com', 'Kid Nine').expect(
        200,
      );
      expect(unknown.body).toEqual({ matched: false, student: null });
      expect(wrongName.body).toEqual(unknown.body);
      expect(Object.keys(wrongName.headers).sort()).toEqual(
        Object.keys(unknown.headers).sort(),
      );
    });

    it('takes about the same time found or not', async () => {
      const timed = async (email: string, name: string) => {
        const started = Date.now();
        await check(email, name).expect(200);
        return Date.now() - started;
      };
      const found = await timed('family@example.com', 'Kid One');
      const missing = await timed('nobody@example.com', 'Kid One');
      expect(found).toBeGreaterThanOrEqual(EMAIL_CHECK_MIN_MS - 5);
      expect(missing).toBeGreaterThanOrEqual(EMAIL_CHECK_MIN_MS - 5);
      expect(Math.abs(found - missing)).toBeLessThan(150);
    });

    it('limits each instructor and logs every check', async () => {
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          check(`x${i}@example.com`, 'X').expect(200),
        ),
      );
      await check('family@example.com', 'Kid One').expect(429);
      await check('family@example.com', 'Kid One', BO_AUTH).expect(200);
      expect(ctx.waivers.emailChecks).toHaveLength(11);
    });

    it('rejects a malformed email', async () => {
      await check('not-an-email', 'Kid One').expect(400);
    });
  });

  describe('admin', () => {
    it('lists lessons with a missing waiver, soonest first, without voided ones', async () => {
      const later = await submitted([
        lessonOf('2027-02-01', [{ name: 'Nobody Yet' }]),
      ]);
      const sooner = await submitted([
        lessonOf('2027-01-12', [{ name: 'Kid Two' }]),
      ]);
      await submitted([lessonOf('2027-01-11', [{ name: 'Riley Student' }])]);
      const voided = await submitted([
        lessonOf('2027-01-10', [{ name: 'Gone' }]),
      ]);
      await http()
        .post(`/admin/insurance/requests/${voided.id}/void`)
        .set('Authorization', ADMIN_AUTH)
        .send({ reason: 'Duplicate' })
        .expect(200);
      const page = (
        await http()
          .get('/admin/insurance/records')
          .query({ waiver: 'missing' })
          .set('Authorization', ADMIN_AUTH)
          .expect(200)
      ).body as AdminInsuranceRecordPage;
      expect(page.total).toBe(2);
      expect(page.records.map((r) => r.id)).toEqual([
        sooner.lessons[0].id,
        later.lessons[0].id,
      ]);
      ctx.waivers.sign(ctx.kidTwo, '2027-01-02T15:00:00Z');
      const after = (
        await http()
          .get('/admin/insurance/requests')
          .set('Authorization', ADMIN_AUTH)
          .expect(200)
      ).body as { requests: InsuranceRequest[] };
      const kid = after.requests.find((r) => r.id === sooner.id)!;
      expect(kid.lessons[0].students[0].waiver).toBe('signed');
      expect(kid.waiversComplete).toBe(true);
    });
  });
});
