import { createHash } from 'node:crypto';
import { PDFDocument } from '@cantoo/pdf-lib';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  certificationUploadRow,
  INSTRUCTOR_AUTH,
  INSTRUCTOR_USER_ID,
  InMemoryDocumentAssignmentsRepository,
  InMemoryDocumentSubjectsRepository,
  InMemoryDocumentTemplatesRepository,
  InMemoryEmploymentLetterIssuesRepository,
  InMemoryPrivateStorage,
  startDocumentsApp,
  UNVERIFIED_AUTH,
} from '../../test/helpers/documents-fakes';
import {
  ADA_ID,
  BO_ID,
  InMemoryEarningsStatementIssuesRepository,
  InMemoryPayrollRepository,
} from '../../test/helpers/payroll-fakes';
import { pdftotext } from '../../test/helpers/pdf-render';
import { recordingAudit } from '../../test/helpers/public-pages-fakes';
import {
  seasonsProviders,
  seasonsRepo,
} from '../../test/helpers/seasons-fakes';
import { AuditService } from '../audit/audit.service';
import { DocumentAssignmentsRepository } from '../documents/document-assignments.repository';
import { DocumentSubjectsRepository } from '../documents/document-subjects.repository';
import { DocumentTemplatesRepository } from '../documents/document-templates.repository';
import type { CertificationUploadRow } from '../documents/documents.types';
import { EmploymentLetterIssuesRepository } from '../documents/employment-letter-issues.repository';
import {
  EMPLOYMENT_LETTER_FLAG,
  EmploymentLetterService,
  ONBOARDING_INCOMPLETE,
  REFERENCE_SECRET,
} from '../documents/employment-letter.service';
import { MeDocumentsService } from '../documents/me-documents.service';
import { PdfWorkQueue } from '../documents/pdf-work-queue';
import { PrivateStorageClient } from '../documents/private-storage.client';
import {
  EARNINGS_STATEMENTS_DISABLED,
  EARNINGS_STATEMENTS_LEGAL_NAME_REQUIRED,
  EARNINGS_STATEMENTS_NOT_ELIGIBLE,
  EarningsStatementsService,
  type EarningsStatementsResponse,
  STATEMENT_NO_TAUGHT_LESSON,
  STATEMENT_OTHER_CURRENCY,
  STATEMENT_MISSING,
  STATEMENT_PERIOD_CHANGED,
  STATEMENT_PERIOD_NOT_FOUND,
} from './earnings-statements.service';
import {
  EarningsStatementIssuesRepository,
  type NewStatementIssue,
  type StatementIssueRow,
} from './earnings-statement-issues.repository';
import { MeEarningsStatementsController } from './me-earnings-statements.controller';
import { addDays } from './payroll-time';
import {
  type InstructorLineRow,
  PayrollRepository,
} from './payroll.repository';
import { PAYROLL_CLOCK, PayrollService } from './payroll.service';

jest.setTimeout(30_000);

const NOW = '2026-01-20T17:00:00Z';
const ACTOR = { userId: null };
const UNKNOWN_ID = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

const binary = (
  res: request.Response,
  done: (err: Error | null, body: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

async function build(env: Record<string, string>) {
  const repo = new InMemoryPayrollRepository();
  const issues = new InMemoryEarningsStatementIssuesRepository();
  const storage = new InMemoryPrivateStorage();
  let now = new Date(NOW);
  const subjects = new InMemoryDocumentSubjectsRepository();
  const templates = new InMemoryDocumentTemplatesRepository();
  const assignments = new InMemoryDocumentAssignmentsRepository(
    templates,
    subjects,
  );
  const app = await startDocumentsApp(
    Test.createTestingModule({
      controllers: [MeEarningsStatementsController],
      providers: [
        EarningsStatementsService,
        EmploymentLetterService,
        MeDocumentsService,
        PayrollService,
        PdfWorkQueue,
        ...seasonsProviders(seasonsRepo('2025/26', '2026/27'), () => now),
        { provide: PayrollRepository, useValue: repo },
        { provide: EarningsStatementIssuesRepository, useValue: issues },
        { provide: PrivateStorageClient, useValue: storage },
        { provide: DocumentSubjectsRepository, useValue: subjects },
        {
          provide: EmploymentLetterIssuesRepository,
          useValue: new InMemoryEmploymentLetterIssuesRepository(),
        },
        { provide: DocumentTemplatesRepository, useValue: templates },
        { provide: DocumentAssignmentsRepository, useValue: assignments },
        { provide: AuditService, useValue: recordingAudit() },
        { provide: PAYROLL_CLOCK, useValue: () => now },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => env[key],
            getOrThrow: (key: string) => env[key],
          },
        },
      ],
    }),
  );
  return {
    app,
    repo,
    issues,
    storage,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
    subjects,
    templates,
    assignments,
    payroll: app.get(PayrollService),
  };
}

describe('earnings statements (HTTP)', () => {
  let ctx: Awaited<ReturnType<typeof build>>;
  const http = () => request(ctx.app.getHttpServer());
  const list = () =>
    http().get('/me/earnings-statements').set('Authorization', INSTRUCTOR_AUTH);
  const pdf = (periods: string) =>
    http()
      .get(`/me/earnings-statements/statement.pdf?periods=${periods}`)
      .set('Authorization', INSTRUCTOR_AUTH);

  const finalize = async (startsOn: string, paidOn: string) => {
    const [period] = await ctx.repo.ensurePeriods([
      { starts_on: startsOn, ends_on: addDays(startsOn, 13) },
    ]);
    await ctx.payroll.finalize(period.id, { paidOn }, ACTOR);
    return period;
  };

  const assign = (status: 'assigned' | 'completed', required = true) =>
    ctx.assignments.seed({
      template_id: ctx.templates.seed({ required }).id,
      subject_id: ADA_ID,
      season: null,
      status,
    });

  const seedInstructor = (
    overrides: object = {},
    { verified = true }: { verified?: boolean } = {},
  ) => {
    assign('completed');
    assign('assigned', false);
    if (verified) {
      ctx.subjects.uploads.push(
        certificationUploadRow({
          instructor_id: ADA_ID,
          org: 'casi',
          verified_level: 2,
          verified_partial: false,
          valid_until: '2027-11-30',
        }),
      );
    }
    return ctx.subjects.seedInstructor({
      id: ADA_ID,
      auth_user_id: INSTRUCTOR_USER_ID,
      email: 'ada@example.com',
      first_name: 'Ada',
      last_name: 'Lin',
      ...overrides,
    });
  };

  afterEach(async () => {
    await ctx.app.close();
  });

  describe('with the flag off', () => {
    beforeEach(async () => {
      ctx = await build({});
      seedInstructor();
    });

    it('reports the feature as disabled and does not render', async () => {
      expect((await list().expect(200)).body).toEqual({
        state: 'disabled',
        periods: [],
      });
      const res = await pdf(UNKNOWN_ID).expect(404);
      expect(res.body).toMatchObject({ message: EARNINGS_STATEMENTS_DISABLED });
    });
  });

  describe('with the flag on', () => {
    let december: { id: string };
    let january: { id: string };
    let open: { id: string };

    beforeEach(async () => {
      ctx = await build({
        [EMPLOYMENT_LETTER_FLAG]: 'true',
        [REFERENCE_SECRET]: 'reference-secret',
      });
      ctx.repo.addRate({ hourlyRate: 40, from: '2025-01-01' });
      const customers: [string, string][] = [['Zed', 'Customer']];
      ctx.repo.addClass({ startsAt: '2025-12-20T15:00:00Z', customers });
      ctx.repo.addClass({ startsAt: '2026-01-05T15:00:00Z', customers });
      ctx.repo.addClass({
        startsAt: '2026-01-06T15:00:00Z',
        instructorId: BO_ID,
      });
      ctx.repo.addClass({ startsAt: '2026-01-14T15:00:00Z' });
      december = await finalize('2025-12-15', '2025-12-31');
      [january] = await ctx.repo.ensurePeriods([
        { starts_on: '2025-12-29', ends_on: '2026-01-11' },
      ]);
      await ctx.payroll.addAdjustment(
        january.id,
        { instructorId: ADA_ID, description: 'Clinic bonus', amount: 25.5 },
        ACTOR,
      );
      january = await finalize('2025-12-29', '2026-01-16');
      [open] = await ctx.repo.ensurePeriods([
        { starts_on: '2026-01-12', ends_on: '2026-01-25' },
      ]);
    });

    it('lists the instructor’s paid periods, newest first, with gross from stored amounts', async () => {
      seedInstructor();
      ctx.repo.lineRows.find(
        (l) => l.period_id === december.id && l.instructor_id === ADA_ID,
      )!.amount = '61.10';
      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body).toEqual({
        state: 'ready',
        periods: [
          {
            id: january.id,
            startsOn: '2025-12-29',
            endsOn: '2026-01-11',
            paidOn: '2026-01-16',
            issuedOn: null,
            gross: 85.5,
            currency: 'CAD',
          },
          {
            id: december.id,
            startsOn: '2025-12-15',
            endsOn: '2025-12-28',
            paidOn: '2025-12-31',
            issuedOn: null,
            gross: 61.1,
            currency: 'CAD',
          },
        ],
      });
    });

    it('renders one statement per chosen period with the year-to-date of its payment year', async () => {
      seedInstructor({ display_name_en: 'Ada Nickname' });
      const res = await pdf(`${january.id},${december.id}`)
        .buffer(true)
        .parse(binary)
        .expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="earnings-statement-2025-12-15_2026-01-11.pdf"',
      );
      const bytes = new Uint8Array(res.body as Buffer);
      expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2);
      const [first, second] = (await pdftotext(bytes))
        .split('\f')
        .filter((page) => page.trim() !== '')
        .map((page) => page.replace(/\s+/g, ' '));
      expect(first).toContain('Ada Lin');
      expect(first).toContain('ada@example.com');
      expect(first).toContain('Role: Snowboard instructor, CASI Level 2');
      expect(first).toMatch(/SSE-20251215-[0-9A-F]{6}/);
      expect(first).toContain('Issue date January 20, 2026');
      expect(first).toContain('Pay period Dec 15, 2025 to Dec 28, 2025');
      expect(first).toContain('Year-to-date gross (2025) $60.00');
      expect(second).toContain('Pay period Dec 29, 2025 to Jan 11, 2026');
      expect(second).toContain('Payment date January 16, 2026');
      expect(second).toContain('Clinic bonus $25.50');
      expect(second).toContain(
        'Gross earnings $85.50 Income tax withheld $0.00 CPP contributions $0.00 EI premiums $0.00 Net paid $85.50 Year-to-date gross (2026) $85.50',
      );
      for (const page of [first, second]) {
        expect(page).not.toMatch(/employ|full-time/i);
        expect(page).not.toContain('Zed');
        expect(page).not.toContain('Nickname');
        expect(page).not.toContain('Bo Chen');
      }
    });

    it('names the role from the certifications verified on the issue date', async () => {
      seedInstructor();
      ctx.subjects.certifications.set(ADA_ID, [
        { org: 'casi', track: 'regular', level: 2, is_partial: false },
        { org: 'csia', track: 'regular', level: 3, is_partial: true },
      ]);
      ctx.subjects.uploads.push(
        certificationUploadRow({
          instructor_id: ADA_ID,
          org: 'casi',
          verified_level: 2,
          verified_partial: false,
          valid_until: '2027-11-30',
        }),
        certificationUploadRow({
          instructor_id: ADA_ID,
          org: 'casi',
          track: 'carving',
          verified_level: 1,
          verified_partial: null,
          valid_until: '2027-11-30',
        }),
        certificationUploadRow({
          instructor_id: ADA_ID,
          org: 'csia',
          verified_level: 3,
          verified_partial: true,
          valid_until: '2026-01-20',
        }),
        certificationUploadRow({
          instructor_id: ADA_ID,
          org: 'csia',
          track: 'park',
          review_status: 'pending',
          verified_level: 1,
        }),
      );
      const res = await pdf(december.id).buffer(true).parse(binary).expect(200);
      const text = (
        await pdftotext(new Uint8Array(res.body as Buffer))
      ).replace(/\s+/g, ' ');
      expect(text).toContain(
        'Role: Ski instructor, CSIA Level 3 Partial; Snowboard instructor, CASI Level 2',
      );
      expect(text).not.toMatch(/Park|Carving/);
    });

    it('uses a stable statement number per period and instructor', async () => {
      seedInstructor();
      const number = async () =>
        /(SSE-20251215-[0-9A-F]{6})/.exec(
          await pdftotext(
            new Uint8Array(
              (await pdf(december.id).buffer(true).parse(binary).expect(200))
                .body as Buffer,
            ),
          ),
        )?.[1];
      const first = await number();
      expect(first).toBeDefined();
      expect(await number()).toBe(first);
    });

    const download = async (periods: string) =>
      new Uint8Array(
        (await pdf(periods).buffer(true).parse(binary).expect(200))
          .body as Buffer,
      );
    const details = async (bytes: Uint8Array) => {
      const text = (await pdftotext(bytes)).replace(/\s+/g, ' ');
      return {
        number: /(SSE-\d{8}-[0-9A-F]{6})/.exec(text)?.[1],
        issueDate: /Issue date (\w+ \d+, \d{4})/.exec(text)?.[1],
      };
    };

    it('keeps the issue date and number, byte for byte, on a later download', async () => {
      seedInstructor();
      const first = await download(december.id);
      const issue = await details(first);
      expect(issue.number).toMatch(/^SSE-20251215-[0-9A-F]{6}$/);
      expect(issue.issueDate).toBe('January 20, 2026');
      const pdfDoc = await PDFDocument.load(first, {
        updateMetadata: false,
      });
      expect(pdfDoc.getCreationDate()).toEqual(
        new Date('2026-01-20T00:00:00Z'),
      );
      expect(pdfDoc.getModificationDate()).toEqual(
        new Date('2026-01-20T00:00:00Z'),
      );

      ctx.setNow('2026-03-02T17:00:00Z');
      expect(Buffer.from(await download(december.id))).toEqual(
        Buffer.from(first),
      );
      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.map((p) => [p.id, p.issuedOn])).toEqual([
        [january.id, null],
        [december.id, '2026-01-20'],
      ]);
    });

    it('issues each period on its own date when downloaded together later', async () => {
      seedInstructor();
      const december1 = await details(await download(december.id));
      ctx.setNow('2026-03-02T17:00:00Z');
      const [first, second] = (
        await pdftotext(await download(`${january.id},${december.id}`))
      )
        .split('\f')
        .filter((page) => page.trim() !== '')
        .map((page) => page.replace(/\s+/g, ' '));
      expect(first).toContain(december1.number);
      expect(first).toContain('Issue date January 20, 2026');
      expect(second).toContain('Issue date March 2, 2026');
    });

    it('issues a new statement after the period is reopened and finalized again', async () => {
      seedInstructor();
      const before = await details(await download(december.id));
      await ctx.payroll.reopen(december.id, ACTOR);
      ctx.setNow('2026-02-10T17:00:00Z');
      await ctx.payroll.finalize(december.id, { paidOn: '2026-02-06' }, ACTOR);

      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.find((p) => p.id === december.id)?.issuedOn).toBe(
        null,
      );
      const after = await details(await download(december.id));
      expect(after.issueDate).toBe('February 10, 2026');
      expect(after.number).toMatch(/^SSE-20251215-[0-9A-F]{6}$/);
      expect(after.number).not.toBe(before.number);
      ctx.setNow('2026-02-11T17:00:00Z');
      expect(await details(await download(december.id))).toEqual(after);
    });

    it('stores the issued statement and serves those bytes again', async () => {
      seedInstructor();
      const first = await download(december.id);
      const [issue] = await ctx.issues.forInstructor(ADA_ID);
      expect(issue.object_key).toMatch(
        new RegExp(
          `^earnings-statements/${ADA_ID}/${december.id}/${issue.statement_no}-[0-9a-f-]{36}-${issue.sha256}\\.pdf$`,
        ),
      );
      expect(issue.sha256).toBe(
        createHash('sha256').update(first).digest('hex'),
      );
      expect(ctx.storage.objects.get(issue.object_key)?.body).toEqual(
        Buffer.from(first),
      );
      ctx.setNow('2026-03-02T17:00:00Z');
      expect(Buffer.from(await download(december.id))).toEqual(
        Buffer.from(first),
      );
    });

    it('keeps an issued statement when the legal name changes', async () => {
      const instructor = seedInstructor();
      const first = await download(december.id);
      instructor.first_name = 'Grace';
      const second = await download(december.id);
      expect(Buffer.from(second)).toEqual(Buffer.from(first));
      expect(await pdftotext(second)).toContain('Ada Lin');
    });

    it('keeps an issued statement when the payment date is edited', async () => {
      seedInstructor();
      const first = await download(december.id);
      await ctx.payroll.updatePaidOn(december.id, '2026-01-02', ACTOR);
      const second = await download(december.id);
      expect(Buffer.from(second)).toEqual(Buffer.from(first));
      expect(await pdftotext(second)).toContain('December 31, 2025');
    });

    it('keeps an issued statement when the certifications change', async () => {
      seedInstructor();
      const first = await download(december.id);
      ctx.subjects.uploads.push(
        certificationUploadRow({
          instructor_id: ADA_ID,
          org: 'csia',
          verified_level: 3,
          verified_partial: false,
          valid_until: '2027-11-30',
        }),
      );
      const second = await download(december.id);
      expect(Buffer.from(second)).toEqual(Buffer.from(first));
      expect(await pdftotext(second)).not.toContain('CSIA');
    });

    it('assembles several issued periods from their stored statements, the same bytes each time', async () => {
      seedInstructor();
      const decemberAlone = await download(december.id);
      ctx.setNow('2026-03-02T17:00:00Z');
      const januaryAlone = await download(january.id);
      ctx.setNow('2026-03-05T17:00:00Z');
      const both = await download(`${january.id},${december.id}`);
      expect(
        Buffer.from(await download(`${december.id},${january.id}`)),
      ).toEqual(Buffer.from(both));
      const pages = async (bytes: Uint8Array) =>
        (await pdftotext(bytes))
          .split('\f')
          .filter((page) => page.trim() !== '');
      expect(await pages(both)).toEqual([
        ...(await pages(decemberAlone)),
        ...(await pages(januaryAlone)),
      ]);
      const merged = await PDFDocument.load(both, { updateMetadata: false });
      expect(merged.getCreationDate()).toEqual(
        new Date('2026-03-02T00:00:00Z'),
      );
      expect(merged.getModificationDate()).toEqual(
        new Date('2026-03-02T00:00:00Z'),
      );
    });

    const linesReader = () => {
      const repo = ctx.repo;
      const original = repo.linesForInstructor.bind(repo) as (
        instructorId: string,
      ) => Promise<InstructorLineRow[]>;
      return original;
    };

    const refinalizeDecember = async (description: string) => {
      await ctx.payroll.reopen(december.id, ACTOR);
      await ctx.payroll.addAdjustment(
        december.id,
        { instructorId: ADA_ID, description, amount: 100 },
        ACTOR,
      );
      await ctx.payroll.finalize(december.id, { paidOn: '2026-02-06' }, ACTOR);
    };

    it('records the version it read when the period is finalized again before any issue', async () => {
      seedInstructor();
      const readLines = linesReader();
      const original = (await ctx.repo.findPeriod(december.id))!.finalized_at;
      jest
        .spyOn(ctx.repo, 'linesForInstructor')
        .mockImplementationOnce(async (instructorId) => {
          const old = await readLines(instructorId);
          await refinalizeDecember('Corrected pay');
          return old;
        });
      const raced = await download(december.id);
      expect(await pdftotext(raced)).not.toContain('Corrected pay');
      const [issue] = await ctx.issues.forInstructor(ADA_ID);
      expect(issue.period_finalized_at).toBe(original);
      expect(await details(raced)).toMatchObject({
        number: issue.statement_no,
      });

      const next = await download(december.id);
      expect(await pdftotext(next)).toContain('Corrected pay');
      expect((await details(next)).number).not.toBe(issue.statement_no);
    });

    const raceDownloads = (times: number) => {
      const readLines = linesReader();
      let races = 0;
      let racing = false;
      jest
        .spyOn(ctx.repo, 'linesForInstructor')
        .mockImplementation(async (instructorId) => {
          const old = await readLines(instructorId);
          if (!racing && races < times) {
            races += 1;
            racing = true;
            await refinalizeDecember(`Corrected pay ${races}`);
            await download(december.id);
            racing = false;
          }
          return old;
        });
    };

    it('retries with fresh payroll data when another download records a newer finalization first', async () => {
      seedInstructor();
      raceDownloads(1);
      const raced = await download(december.id);
      const text = await pdftotext(raced);
      expect(text).toContain('Corrected pay 1');
      const [issue] = await ctx.issues.forInstructor(ADA_ID);
      expect(issue.period_finalized_at).toBe(
        (await ctx.repo.findPeriod(december.id))!.finalized_at,
      );
      expect(text).toContain(issue.statement_no);
      expect(Buffer.from(await download(december.id))).toEqual(
        Buffer.from(raced),
      );
      expect([...ctx.storage.objects.keys()]).toEqual([issue.object_key]);
    });

    it('refuses with 409 when the period is finalized again on the retry too', async () => {
      seedInstructor();
      raceDownloads(2);
      const res = await pdf(december.id).expect(409);
      expect(res.body).toMatchObject({ message: STATEMENT_PERIOD_CHANGED });
      const [issue] = await ctx.issues.forInstructor(ADA_ID);
      expect(issue.period_finalized_at).toBe(
        (await ctx.repo.findPeriod(december.id))!.finalized_at,
      );
      expect([...ctx.storage.objects.keys()]).toEqual([issue.object_key]);
    });

    it('replaces the stored statement and deletes the old object after a new finalization', async () => {
      seedInstructor();
      await download(december.id);
      const [before] = await ctx.issues.forInstructor(ADA_ID);
      await ctx.payroll.reopen(december.id, ACTOR);
      ctx.setNow('2026-02-10T17:00:00Z');
      await ctx.payroll.finalize(december.id, { paidOn: '2026-02-06' }, ACTOR);
      const after = await download(december.id);
      const [issue] = await ctx.issues.forInstructor(ADA_ID);
      expect(issue.object_key).not.toBe(before.object_key);
      expect(ctx.storage.deleted).toEqual([before.object_key]);
      expect([...ctx.storage.objects.keys()]).toEqual([issue.object_key]);
      expect(ctx.storage.objects.get(issue.object_key)?.body).toEqual(
        Buffer.from(after),
      );
    });

    it('keeps the winning statement when a stale first download straddles an unchanged same-day finalization', async () => {
      seedInstructor();
      const originalIssue = ctx.issues.issue.bind(ctx.issues) as (
        issue: NewStatementIssue,
      ) => Promise<StatementIssueRow | null>;
      let staleKey = '';
      jest
        .spyOn(ctx.issues, 'issue')
        .mockImplementationOnce(async (staleDraft) => {
          staleKey = staleDraft.objectKey;
          await ctx.payroll.reopen(december.id, ACTOR);
          await ctx.payroll.finalize(
            december.id,
            { paidOn: '2025-12-31' },
            ACTOR,
          );
          await download(december.id);
          return originalIssue(staleDraft);
        });
      const raced = await download(december.id);
      const [winner] = await ctx.issues.forInstructor(ADA_ID);
      expect(winner.object_key).not.toBe(staleKey);
      expect(ctx.storage.objects.has(staleKey)).toBe(false);
      expect(ctx.storage.objects.has(winner.object_key)).toBe(true);
      expect([...ctx.storage.objects.keys()]).toEqual([winner.object_key]);
      expect(Buffer.from(raced)).toEqual(
        ctx.storage.objects.get(winner.object_key)?.body,
      );
      expect(Buffer.from(await download(december.id))).toEqual(
        Buffer.from(raced),
      );
    });

    it('answers 500 when a recorded statement is missing from storage', async () => {
      seedInstructor();
      await download(december.id);
      const [issue] = await ctx.issues.forInstructor(ADA_ID);
      await ctx.storage.delete(issue.object_key);
      const res = await pdf(december.id).expect(500);
      expect(res.body).toMatchObject({ message: STATEMENT_MISSING });
    });

    it('refuses to serve a stored statement whose bytes no longer match', async () => {
      seedInstructor();
      await download(december.id);
      const [issue] = await ctx.issues.forInstructor(ADA_ID);
      ctx.storage.seed(issue.object_key, new Uint8Array([1, 2, 3]));
      await pdf(december.id).expect(500);
    });

    it('follows an admin change to the payment date', async () => {
      seedInstructor();
      await ctx.payroll.updatePaidOn(december.id, '2026-01-02', ACTOR);
      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.map((p) => [p.id, p.paidOn])).toEqual([
        [january.id, '2026-01-16'],
        [december.id, '2026-01-02'],
      ]);
      const text = await pdftotext(
        new Uint8Array(
          (await pdf(january.id).buffer(true).parse(binary).expect(200))
            .body as Buffer,
        ),
      );
      expect(text.replace(/\s+/g, ' ')).toContain(
        'Year-to-date gross (2026) $145.50',
      );
    });

    it.each([
      ['no periods', ''],
      ['a malformed id', 'not-a-uuid'],
      [
        'more than 26 periods',
        Array.from(
          { length: 27 },
          (_, i) => `5e6f7a8b-9c0d-4e1f-8a2b-${String(i).padStart(12, '0')}`,
        ).join(','),
      ],
    ])('rejects %s', async (_label, periods) => {
      seedInstructor();
      await pdf(periods).expect(400);
    });

    it('leaves out and refuses periods with earnings in another currency, and keeps them out of the year to date', async () => {
      seedInstructor();
      const [usdOnly] = await ctx.repo.ensurePeriods([
        { starts_on: '2025-12-01', ends_on: '2025-12-14' },
      ]);
      await ctx.payroll.addAdjustment(
        usdOnly.id,
        {
          instructorId: ADA_ID,
          description: 'US clinic',
          amount: 500,
          currency: 'USD',
        },
        ACTOR,
      );
      await ctx.payroll.finalize(usdOnly.id, { paidOn: '2026-01-02' }, ACTOR);
      for (const [currency, amount] of [
        ['CAD', 100],
        ['USD', 50],
      ] as const) {
        await ctx.payroll.addAdjustment(
          open.id,
          { instructorId: ADA_ID, description: 'Bonus', amount, currency },
          ACTOR,
        );
      }
      await ctx.payroll.finalize(open.id, { paidOn: '2026-01-30' }, ACTOR);

      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.map((p) => p.id)).toEqual([january.id, december.id]);
      for (const ids of [open.id, usdOnly.id, `${january.id},${open.id}`]) {
        const refused = await pdf(ids).expect(409);
        expect(refused.body).toMatchObject({
          message: STATEMENT_OTHER_CURRENCY,
        });
      }
      const res = await pdf(january.id).buffer(true).parse(binary).expect(200);
      const text = (
        await pdftotext(new Uint8Array(res.body as Buffer))
      ).replace(/\s+/g, ' ');
      expect(text).toContain('Year-to-date gross (2026) $85.50');
      expect(text).not.toContain('US clinic');
    });

    it('leaves out and refuses a period with only adjustments, and keeps it in the year to date', async () => {
      seedInstructor();
      const [adjustmentOnly] = await ctx.repo.ensurePeriods([
        { starts_on: '2025-12-01', ends_on: '2025-12-14' },
      ]);
      await ctx.payroll.addAdjustment(
        adjustmentOnly.id,
        { instructorId: ADA_ID, description: 'Training day', amount: 40 },
        ACTOR,
      );
      await ctx.payroll.finalize(
        adjustmentOnly.id,
        { paidOn: '2026-01-02' },
        ACTOR,
      );

      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.map((p) => p.id)).toEqual([january.id, december.id]);
      for (const ids of [
        adjustmentOnly.id,
        `${january.id},${adjustmentOnly.id}`,
      ]) {
        const refused = await pdf(ids).expect(409);
        expect(refused.body).toMatchObject({
          message: STATEMENT_NO_TAUGHT_LESSON,
        });
      }
      const res = await pdf(january.id).buffer(true).parse(binary).expect(200);
      const text = (
        await pdftotext(new Uint8Array(res.body as Buffer))
      ).replace(/\s+/g, ' ');
      expect(text).toContain('Clinic bonus $25.50');
      expect(text).toContain('Year-to-date gross (2026) $125.50');
      expect(text).not.toContain('Training day');
    });

    it('leaves out and refuses a period with only a late cancellation', async () => {
      seedInstructor();
      for (const cls of ctx.repo.classes) {
        if (cls.instructor_id === ADA_ID) {
          cls.status = 'cancelled';
        }
      }
      await ctx.payroll.finalize(open.id, { paidOn: '2026-01-30' }, ACTOR);
      expect(
        ctx.repo.lineRows
          .filter((l) => l.period_id === open.id)
          .map((l) => [l.kind, l.amount, l.flags]),
      ).toEqual([
        ['class', expect.anything(), ['late_cancel']],
        ['class', expect.anything(), ['late_cancel']],
      ]);

      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.map((p) => p.id)).toEqual([january.id, december.id]);
      const refused = await pdf(open.id).expect(409);
      expect(refused.body).toMatchObject({
        message: STATEMENT_NO_TAUGHT_LESSON,
      });
    });

    const moveToOpenPeriod = (cls: { starts_at: string; ends_at: string }) => {
      cls.starts_at = '2026-01-15T15:00:00.000Z';
      cls.ends_at = '2026-01-15T16:30:00.000Z';
    };

    it('leaves out and refuses a period whose only lesson was already paid in another period', async () => {
      seedInstructor();
      const [paidInDecember, , unpaid] = ctx.repo.classes.filter(
        (c) => c.instructor_id === ADA_ID,
      );
      moveToOpenPeriod(paidInDecember);
      unpaid.status = 'cancelled';
      await ctx.payroll.finalize(open.id, { paidOn: '2026-01-30' }, ACTOR);
      expect(
        ctx.repo.lineRows
          .filter((l) => l.period_id === open.id)
          .map((l) => [l.kind, l.amount, l.flags]),
      ).toEqual([['class', '0.00', ['already_paid']]]);

      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.map((p) => p.id)).toEqual([january.id, december.id]);
      const refused = await pdf(open.id).expect(409);
      expect(refused.body).toMatchObject({
        message: STATEMENT_NO_TAUGHT_LESSON,
      });
    });

    it('leaves out a period with only corrections, lists one with a lesson besides them, and keeps both in the year to date', async () => {
      seedInstructor();
      const [paidInDecember] = ctx.repo.classes.filter(
        (c) => c.instructor_id === ADA_ID,
      );
      moveToOpenPeriod(paidInDecember);
      await ctx.payroll.finalize(open.id, { paidOn: '2026-01-30' }, ACTOR);
      const correctionOnly = await finalize('2025-12-01', '2026-01-02');
      const template = ctx.repo.lineRows.find(
        (l) => l.period_id === december.id && l.instructor_id === ADA_ID,
      )!;
      for (const period of [correctionOnly, open]) {
        ctx.repo.lineRows.push({
          ...template,
          id: `correction-${period.id}`,
          period_id: period.id,
          amount: '-20.00',
          flags: ['late', 'correction'],
        });
      }
      expect(
        ctx.repo.lineRows
          .filter((l) => l.period_id === open.id)
          .map((l) => [l.amount, l.flags]),
      ).toEqual([
        ['60.00', []],
        ['0.00', ['already_paid']],
        ['-20.00', ['late', 'correction']],
      ]);

      const body = (await list().expect(200))
        .body as EarningsStatementsResponse;
      expect(body.periods.map((p) => [p.id, p.gross])).toEqual([
        [open.id, 40],
        [january.id, 85.5],
        [december.id, 60],
      ]);
      const refused = await pdf(correctionOnly.id).expect(409);
      expect(refused.body).toMatchObject({
        message: STATEMENT_NO_TAUGHT_LESSON,
      });
      const res = await pdf(`${january.id},${open.id}`)
        .buffer(true)
        .parse(binary)
        .expect(200);
      const text = (
        await pdftotext(new Uint8Array(res.body as Buffer))
      ).replace(/\s+/g, ' ');
      expect(text).toContain('Year-to-date gross (2026) $65.50');
      expect(text).toContain('Year-to-date gross (2026) $105.50');
    });

    it('refuses periods that are open, unknown or have nothing for this instructor', async () => {
      seedInstructor();
      await ctx.payroll.reopen(january.id, ACTOR);
      for (const id of [open.id, UNKNOWN_ID, january.id]) {
        const res = await pdf(`${december.id},${id}`).expect(404);
        expect(res.body).toMatchObject({ message: STATEMENT_PERIOD_NOT_FOUND });
      }
      ctx.subjects.instructors.clear();
      ctx.subjects.seedInstructor({
        id: BO_ID,
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Bo',
        last_name: 'Chen',
      });
      ctx.subjects.uploads.push(
        certificationUploadRow({
          instructor_id: BO_ID,
          org: 'csia',
          verified_level: 1,
          verified_partial: false,
        }),
      );
      await pdf(december.id).expect(404);
    });

    it.each([
      ['pending', { approval_status: 'pending' }, 403, 'not_eligible'],
      ['deactivated', { is_active: false }, 403, 'not_eligible'],
      ['missing a legal name', { last_name: null }, 409, 'legal_name_missing'],
    ] as const)(
      'refuses an instructor who is %s',
      async (_label, overrides, status, state) => {
        seedInstructor(overrides);
        expect((await list().expect(200)).body).toEqual({
          state,
          periods: [],
        });
        const res = await pdf(december.id).expect(status);
        expect(res.body).toMatchObject({
          message:
            status === 403
              ? EARNINGS_STATEMENTS_NOT_ELIGIBLE
              : EARNINGS_STATEMENTS_LEGAL_NAME_REQUIRED,
        });
      },
    );

    const expectOnboardingIncomplete = async () => {
      expect((await list().expect(200)).body).toEqual({
        state: 'onboarding_incomplete',
        periods: [],
      });
      const res = await pdf(december.id).expect(403);
      expect(res.body).toMatchObject({ message: ONBOARDING_INCOMPLETE });
    };

    it('refuses an instructor with a required document left', async () => {
      seedInstructor();
      assign('assigned');

      await expectOnboardingIncomplete();
    });

    it.each<[string, Partial<CertificationUploadRow>[]]>([
      ['missing', []],
      ['rejected', [{ review_status: 'rejected' }]],
      ['awaiting review', [{ review_status: 'pending' }]],
      ['expired', [{ valid_until: '2026-01-19' }]],
    ])(
      'refuses an instructor whose certification upload is %s',
      async (_label, uploads) => {
        seedInstructor();
        ctx.subjects.certifications.set(ADA_ID, [
          { org: 'csia', track: 'regular', level: 2, is_partial: false },
        ]);
        ctx.subjects.uploads.push(
          ...uploads.map((overrides) =>
            certificationUploadRow({
              instructor_id: ADA_ID,
              verified_level: 2,
              verified_partial: false,
              ...overrides,
            }),
          ),
        );

        await expectOnboardingIncomplete();
      },
    );

    it.each<[string, Partial<CertificationUploadRow>[]]>([
      ['no certification', []],
      ['only a pending upload', [{ review_status: 'pending' }]],
      ['only a rejected upload', [{ review_status: 'rejected' }]],
      ['only an expired upload', [{ valid_until: '2026-01-19' }]],
      ['only an approval with no verified level', [{ verified_level: null }]],
      [
        'only an approval with no recorded partial flag',
        [{ verified_partial: null }],
      ],
    ])(
      'asks for onboarding when the instructor has %s',
      async (_label, uploads) => {
        seedInstructor({}, { verified: false });
        ctx.subjects.uploads.push(
          ...uploads.map((overrides) =>
            certificationUploadRow({
              instructor_id: ADA_ID,
              verified_level: 2,
              verified_partial: false,
              ...overrides,
            }),
          ),
        );

        await expectOnboardingIncomplete();
      },
    );

    it('asks for onboarding ahead of the legal name', async () => {
      seedInstructor({ last_name: null });
      assign('assigned');

      await expectOnboardingIncomplete();
    });

    it.each([
      ['pending', { approval_status: 'pending' }],
      ['deactivated', { is_active: false }],
    ])(
      'keeps a %s instructor not eligible ahead of incomplete onboarding',
      async (_label, overrides) => {
        seedInstructor(overrides);
        assign('assigned');
        expect((await list().expect(200)).body).toEqual({
          state: 'not_eligible',
          periods: [],
        });
        const res = await pdf(december.id).expect(403);
        expect(res.body).toMatchObject({
          message: EARNINGS_STATEMENTS_NOT_ELIGIBLE,
        });
      },
    );

    it('requires a verified email and a token', async () => {
      seedInstructor();
      await http()
        .get('/me/earnings-statements')
        .set('Authorization', UNVERIFIED_AUTH)
        .expect(403);
      await http()
        .get(`/me/earnings-statements/statement.pdf?periods=${december.id}`)
        .set('Authorization', UNVERIFIED_AUTH)
        .expect(403);
      await http().get('/me/earnings-statements').expect(401);
    });
  });
});
