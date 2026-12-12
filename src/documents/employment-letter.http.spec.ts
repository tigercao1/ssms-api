import { PDFDocument } from '@cantoo/pdf-lib';
import { Logger } from '@nestjs/common';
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
  startDocumentsApp,
  UNVERIFIED_AUTH,
} from '../../test/helpers/documents-fakes';
import { firstPageImageCount } from '../../test/helpers/pdf-fixtures';
import { signaturePng } from '../../test/helpers/png-fixtures';
import {
  seasonsProviders,
  seasonsRepo,
} from '../../test/helpers/seasons-fakes';
import { pdftotext } from '../../test/helpers/pdf-render';
import { recordingAudit } from '../../test/helpers/public-pages-fakes';
import { AuditService } from '../audit/audit.service';
import { DocumentAssignmentsRepository } from './document-assignments.repository';
import { DocumentSubjectsRepository } from './document-subjects.repository';
import { DocumentTemplatesRepository } from './document-templates.repository';
import type { CertificationUploadRow } from './documents.types';
import { EmploymentLetterIssuesRepository } from './employment-letter-issues.repository';
import {
  EMPLOYMENT_LETTER_DISABLED,
  EMPLOYMENT_LETTER_FLAG,
  EMPLOYMENT_LETTER_NOT_ELIGIBLE,
  EmploymentLetterService,
  LEGAL_NAME_REQUIRED,
  LETTER_LIMIT_REACHED,
  LETTER_SIGNATURE,
  LETTER_SIGNATURE_INVALID,
  ONBOARDING_INCOMPLETE,
  REFERENCE_SECRET,
} from './employment-letter.service';
import {
  INSTRUCTOR_PROFILE_NOT_FOUND,
  MeDocumentsService,
} from './me-documents.service';
import { MeEmploymentLetterController } from './me-employment-letter.controller';
import { PdfWorkQueue } from './pdf-work-queue';

jest.setTimeout(30_000);

const UNUSED_LETTERS = {
  lettersPerSeason: 2,
  lettersRemaining: 2,
  issuedToday: false,
};

const binary = (
  res: request.Response,
  done: (err: Error | null, body: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

async function start(env: Record<string, string>) {
  const subjects = new InMemoryDocumentSubjectsRepository();
  const templates = new InMemoryDocumentTemplatesRepository();
  const assignments = new InMemoryDocumentAssignmentsRepository(
    templates,
    subjects,
  );
  const issues = new InMemoryEmploymentLetterIssuesRepository();
  let now = new Date('2026-10-15T16:00:00Z');
  const app = await startDocumentsApp(
    Test.createTestingModule({
      controllers: [MeEmploymentLetterController],
      providers: [
        EmploymentLetterService,
        MeDocumentsService,
        PdfWorkQueue,
        ...seasonsProviders(
          seasonsRepo('2025/26', '2026/27', '2027/28'),
          () => now,
        ),
        { provide: DocumentSubjectsRepository, useValue: subjects },
        { provide: EmploymentLetterIssuesRepository, useValue: issues },
        { provide: DocumentTemplatesRepository, useValue: templates },
        { provide: DocumentAssignmentsRepository, useValue: assignments },
        { provide: AuditService, useValue: recordingAudit() },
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
  const assign = (
    instructorId: string,
    status: 'assigned' | 'completed',
    required = true,
  ) =>
    assignments.seed({
      template_id: templates.seed({ required }).id,
      subject_id: instructorId,
      season: null,
      status,
    });
  const completeOnboarding = (instructorId: string) => {
    assign(instructorId, 'completed');
    assign(instructorId, 'assigned', false);
  };
  const verifyCertification = (instructorId: string) =>
    subjects.uploads.push(
      certificationUploadRow({
        instructor_id: instructorId,
        org: 'casi',
        verified_level: 2,
        verified_partial: false,
        valid_until: '2027-11-30',
      }),
    );
  return {
    app,
    subjects,
    issues,
    setToday: (isoDate: string) => {
      now = new Date(`${isoDate}T16:00:00Z`);
    },
    assign,
    completeOnboarding,
    verifyCertification,
    http: () => request(app.getHttpServer()),
  };
}

describe('employment letter (HTTP)', () => {
  let ctx: Awaited<ReturnType<typeof start>>;

  afterEach(async () => {
    await ctx.app.close();
  });

  describe('with the flag off', () => {
    beforeEach(async () => {
      ctx = await start({});
      ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang-Li',
      });
    });

    it('reports the feature as disabled', async () => {
      const res = await ctx
        .http()
        .get('/me/employment-letter')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(200);
      expect(res.body).toEqual({
        state: 'disabled',
        legalName: null,
        certifications: [],
        ...UNUSED_LETTERS,
      });
    });

    it('does not generate a letter', async () => {
      const res = await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(404);
      expect(res.body).toMatchObject({ message: EMPLOYMENT_LETTER_DISABLED });
    });

    it('treats any value other than "true" as off', async () => {
      await ctx.app.close();
      ctx = await start({ [EMPLOYMENT_LETTER_FLAG]: 'yes' });
      const res = await ctx
        .http()
        .get('/me/employment-letter')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(200);
      expect(res.body).toMatchObject({ state: 'disabled' });
    });
  });

  describe('with the flag on', () => {
    beforeEach(async () => {
      ctx = await start({
        [EMPLOYMENT_LETTER_FLAG]: ' true ',
        [REFERENCE_SECRET]: 'reference-secret',
      });
    });

    it('generates a PDF with the legal name, issue date and current season', async () => {
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: ' Alice ',
        last_name: 'Wang-Li',
        display_name_en: 'Ally',
        email: 'alice@example.com',
      });
      ctx.completeOnboarding(alice.id);
      ctx.verifyCertification(alice.id);

      const status = await ctx
        .http()
        .get('/me/employment-letter')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(200);
      expect(status.body).toEqual({
        state: 'ready',
        legalName: 'Alice Wang-Li',
        certifications: ['CASI Level 2'],
        ...UNUSED_LETTERS,
      });

      const res = await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', INSTRUCTOR_AUTH)
        .buffer(true)
        .parse(binary)
        .expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="letter-of-engagement-2026-10-15.pdf"',
      );
      expect(res.headers['cache-control']).toBe('no-store');
      const bytes = new Uint8Array(res.body as Buffer);
      expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
      expect(await firstPageImageCount(bytes)).toBe(1);
      const text = (await pdftotext(bytes)).replace(/\s+/g, ' ');
      expect(text).toContain('Alice Wang-Li');
      expect(text).not.toContain('Ally');
      expect(text).toContain('October 15, 2026');
      expect(text).toContain(
        '2026/27 season (November 1, 2026 to April 30, 2027)',
      );
      expect(text).not.toContain('{{');
      expect(text).not.toContain('alice@example.com');
      expect(text).not.toMatch(/employ|full-time/i);
      const reference = /Reference: (SSL-20261015-[0-9A-F]{6})/.exec(text)?.[1];
      expect(reference).toBeDefined();
      expect(text).toContain(
        `Issued electronically by Serendipity Snow Inc. Reference ${reference}.`,
      );
    });

    const letterText = async () =>
      (
        await pdftotext(
          new Uint8Array(
            (
              await ctx
                .http()
                .get('/me/employment-letter/letter.pdf')
                .set('Authorization', INSTRUCTOR_AUTH)
                .buffer(true)
                .parse(binary)
                .expect(200)
            ).body as Buffer,
          ),
        )
      ).replace(/\s+/g, ' ');

    it('lists only verified certifications, at the verified level', async () => {
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang',
      });
      ctx.subjects.certifications.set(alice.id, [
        { org: 'casi', track: 'regular', level: 3, is_partial: false },
        { org: 'csia', track: 'regular', level: 3, is_partial: true },
      ]);
      ctx.completeOnboarding(alice.id);
      ctx.subjects.uploads.push(
        certificationUploadRow({
          instructor_id: alice.id,
          org: 'casi',
          verified_level: 2,
          verified_partial: false,
          valid_until: '2027-11-30',
        }),
        certificationUploadRow({
          instructor_id: alice.id,
          org: 'csia',
          verified_level: 3,
          verified_partial: true,
          valid_until: '2026-10-20',
        }),
        certificationUploadRow({
          instructor_id: alice.id,
          org: 'csia',
          track: 'park',
          review_status: 'pending',
          verified_level: 2,
        }),
        certificationUploadRow({
          instructor_id: alice.id,
          org: 'casi',
          track: 'park',
          review_status: 'rejected',
          verified_level: 1,
        }),
        certificationUploadRow({
          instructor_id: alice.id,
          org: 'csia',
          track: 'carving',
          verified_level: 1,
          valid_until: '2026-10-14',
        }),
      );

      const status = await ctx
        .http()
        .get('/me/employment-letter')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(200);
      expect(status.body).toEqual({
        state: 'ready',
        legalName: 'Alice Wang',
        certifications: ['CSIA Level 3 Partial', 'CASI Level 2'],
        ...UNUSED_LETTERS,
      });
      const text = await letterText();
      expect(text).toContain(
        'https://www.mountstlouis.com/partnered-clubs-and-groups/. Alice Wang holds the following certifications, verified by Serendipity Snow Inc. against the certificates on file: CSIA Level 3 Partial (ski instructor), valid until October 20, 2026 CASI Level 2 (snowboard instructor), valid until November 30, 2027 For verification',
      );
      expect(text).not.toMatch(/Park|Carving|CASI Level 3/);
      expect(text).not.toMatch(/employ|full-time/i);
    });

    it('lists a single certification in the singular', async () => {
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang',
      });
      ctx.subjects.uploads.push(
        certificationUploadRow({
          instructor_id: alice.id,
          org: 'casi',
          verified_level: 2,
          verified_partial: false,
          valid_until: '2027-11-30',
        }),
      );

      expect(await letterText()).toContain(
        'Alice Wang holds the following certification, verified by Serendipity Snow Inc. against the certificate on file: CASI Level 2 (snowboard instructor), valid until November 30, 2027',
      );
    });

    it('gives each instructor a stable reference for the day', async () => {
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang',
      });
      ctx.verifyCertification(alice.id);
      const download = async () =>
        /Reference: (\S+)/.exec(
          await pdftotext(
            new Uint8Array(
              (
                await ctx
                  .http()
                  .get('/me/employment-letter/letter.pdf')
                  .set('Authorization', INSTRUCTOR_AUTH)
                  .buffer(true)
                  .parse(binary)
                  .expect(200)
              ).body as Buffer,
            ),
          ),
        )?.[1];

      const first = await download();
      expect(await download()).toBe(first);
      ctx.subjects.instructors.delete(alice.id);
      const again = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang',
      });
      ctx.verifyCertification(again.id);
      expect(await download()).not.toBe(first);
    });

    describe('issuance limit', () => {
      const status = async () =>
        (
          await ctx
            .http()
            .get('/me/employment-letter')
            .set('Authorization', INSTRUCTOR_AUTH)
            .expect(200)
        ).body as Record<string, unknown>;
      const reference = async () =>
        /Reference: (\S+)/.exec(await letterText())?.[1];
      const seedAlice = (
        names = { first_name: 'Alice', last_name: 'Wang' },
      ) => {
        const alice = ctx.subjects.seedInstructor({
          auth_user_id: INSTRUCTOR_USER_ID,
          ...names,
        });
        ctx.verifyCertification(alice.id);
        return alice;
      };

      it('refuses a third issue date in the season with 429', async () => {
        seedAlice();
        await reference();
        ctx.setToday('2026-11-20');
        await reference();
        expect(await status()).toMatchObject({
          state: 'ready',
          lettersPerSeason: 2,
          lettersRemaining: 0,
          issuedToday: true,
        });

        ctx.setToday('2026-12-01');
        expect(await status()).toEqual({
          state: 'limit_reached',
          legalName: 'Alice Wang',
          certifications: ['CASI Level 2'],
          lettersPerSeason: 2,
          lettersRemaining: 0,
          issuedToday: false,
        });
        const res = await ctx
          .http()
          .get('/me/employment-letter/letter.pdf')
          .set('Authorization', INSTRUCTOR_AUTH)
          .expect(429);
        expect(res.body).toMatchObject({ message: LETTER_LIMIT_REACHED });
        expect(ctx.issues.rows.map((row) => row.issuedOn)).toEqual([
          '2026-10-15',
          '2026-11-20',
        ]);
      });

      it('does not count a same-day re-download and returns the same reference', async () => {
        const alice = seedAlice();
        const first = await reference();
        expect(await status()).toMatchObject({
          state: 'ready',
          lettersRemaining: 1,
          issuedToday: true,
        });
        expect(await reference()).toBe(first);
        expect(await status()).toMatchObject({ lettersRemaining: 1 });
        expect(ctx.issues.rows).toEqual([
          {
            instructorId: alice.id,
            seasonKey: '2026/27',
            issuedOn: '2026-10-15',
            reference: first,
          },
        ]);
      });

      it('still serves a date already issued once the season is used up', async () => {
        seedAlice();
        const first = await reference();
        ctx.setToday('2026-11-20');
        await reference();
        ctx.setToday('2026-10-15');
        expect(await status()).toMatchObject({
          state: 'ready',
          lettersRemaining: 0,
          issuedToday: true,
        });
        expect(await reference()).toBe(first);
      });

      it('resets the count in a new season', async () => {
        seedAlice();
        await reference();
        ctx.setToday('2026-11-20');
        await reference();
        ctx.setToday('2027-05-15');
        expect(await status()).toMatchObject({
          state: 'ready',
          lettersRemaining: 2,
          issuedToday: false,
        });
        await reference();
        expect(ctx.issues.rows.map((row) => row.seasonKey)).toEqual([
          '2026/27',
          '2026/27',
          '2027/28',
        ]);
      });

      const download = () =>
        ctx
          .http()
          .get('/me/employment-letter/letter.pdf')
          .set('Authorization', INSTRUCTOR_AUTH);

      it('does not use up a letter when the render fails, so the next day still works', async () => {
        seedAlice();
        await reference();
        ctx.setToday('2026-11-20');
        jest
          .spyOn(ctx.app.get(PdfWorkQueue), 'run')
          .mockRejectedValueOnce(new Error('transient render failure'));
        await download().expect(500);
        expect(ctx.issues.rows.map((row) => row.issuedOn)).toEqual([
          '2026-10-15',
        ]);
        expect(await status()).toMatchObject({
          state: 'ready',
          lettersRemaining: 1,
          issuedToday: false,
        });

        ctx.setToday('2026-11-21');
        expect(await reference()).toMatch(/^SSL-20261121-/);
        expect(ctx.issues.rows.map((row) => row.issuedOn)).toEqual([
          '2026-10-15',
          '2026-11-21',
        ]);
      });

      it('renders before recording and discards the render when the limit refuses it', async () => {
        seedAlice();
        await reference();
        ctx.setToday('2026-11-20');
        await reference();
        ctx.setToday('2026-12-01');
        const run = jest.spyOn(ctx.app.get(PdfWorkQueue), 'run');
        const issue = jest.spyOn(ctx.issues, 'issue');
        const res = await download().expect(429);
        expect(res.body).toMatchObject({ message: LETTER_LIMIT_REACHED });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.invocationCallOrder[0]).toBeLessThan(
          issue.mock.invocationCallOrder[0],
        );
        expect(ctx.issues.rows).toHaveLength(2);
      });

      it('asks for the legal name ahead of the limit', async () => {
        const alice = seedAlice({ first_name: 'Alice', last_name: null });
        for (const issuedOn of ['2026-10-01', '2026-10-02']) {
          ctx.issues.rows.push({
            instructorId: alice.id,
            seasonKey: '2026/27',
            issuedOn,
            reference: 'SSL-X',
          });
        }
        expect(await status()).toMatchObject({
          state: 'legal_name_missing',
          lettersRemaining: 0,
        });
        await ctx
          .http()
          .get('/me/employment-letter/letter.pdf')
          .set('Authorization', INSTRUCTOR_AUTH)
          .expect(409);
      });
    });

    it.each([
      ['no names', { first_name: null, last_name: null }],
      ['no last name', { first_name: 'Alice', last_name: null }],
      ['a blank first name', { first_name: '  ', last_name: 'Wang' }],
    ])('asks for the legal name when there are %s', async (_label, names) => {
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        display_name_en: 'Ally',
        ...names,
      });
      ctx.verifyCertification(alice.id);

      const status = await ctx
        .http()
        .get('/me/employment-letter')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(200);
      expect(status.body).toEqual({
        state: 'legal_name_missing',
        legalName: null,
        certifications: ['CASI Level 2'],
        ...UNUSED_LETTERS,
      });
      const res = await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(409);
      expect(res.body).toMatchObject({ message: LEGAL_NAME_REQUIRED });
    });

    it.each([
      ['pending', { approval_status: 'pending' }],
      ['rejected', { approval_status: 'rejected' }],
      ['deactivated', { is_active: false }],
    ])(
      'refuses a %s instructor ahead of incomplete onboarding',
      async (_label, overrides) => {
        const alice = ctx.subjects.seedInstructor({
          auth_user_id: INSTRUCTOR_USER_ID,
          first_name: 'Alice',
          last_name: 'Wang',
          ...overrides,
        });
        ctx.assign(alice.id, 'assigned');

        const status = await ctx
          .http()
          .get('/me/employment-letter')
          .set('Authorization', INSTRUCTOR_AUTH)
          .expect(200);
        expect(status.body).toEqual({
          state: 'not_eligible',
          legalName: null,
          certifications: [],
          ...UNUSED_LETTERS,
        });
        const res = await ctx
          .http()
          .get('/me/employment-letter/letter.pdf')
          .set('Authorization', INSTRUCTOR_AUTH)
          .expect(403);
        expect(res.body).toMatchObject({
          message: EMPLOYMENT_LETTER_NOT_ELIGIBLE,
        });
      },
    );

    const expectOnboardingIncomplete = async () => {
      const status = await ctx
        .http()
        .get('/me/employment-letter')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(200);
      expect(status.body).toEqual({
        state: 'onboarding_incomplete',
        legalName: null,
        certifications: [],
        ...UNUSED_LETTERS,
      });
      const res = await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(403);
      expect(res.body).toMatchObject({ message: ONBOARDING_INCOMPLETE });
    };

    it('refuses an instructor with a required document left', async () => {
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang',
      });
      ctx.completeOnboarding(alice.id);
      ctx.assign(alice.id, 'assigned');

      await expectOnboardingIncomplete();
    });

    it.each<[string, Partial<CertificationUploadRow>[]]>([
      ['missing', []],
      ['rejected', [{ review_status: 'rejected' }]],
      ['awaiting review', [{ review_status: 'pending' }]],
      ['expired', [{ valid_until: '2026-10-14' }]],
    ])(
      'refuses an instructor whose certification upload is %s',
      async (_label, uploads) => {
        const alice = ctx.subjects.seedInstructor({
          auth_user_id: INSTRUCTOR_USER_ID,
          first_name: 'Alice',
          last_name: 'Wang',
        });
        ctx.completeOnboarding(alice.id);
        ctx.subjects.certifications.set(alice.id, [
          { org: 'csia', track: 'regular', level: 2, is_partial: false },
        ]);
        ctx.subjects.uploads.push(
          ...uploads.map((overrides) =>
            certificationUploadRow({
              instructor_id: alice.id,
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
      ['only an expired upload', [{ valid_until: '2026-10-14' }]],
      ['only an approval with no verified level', [{ verified_level: null }]],
      [
        'only an approval with no recorded partial flag',
        [{ verified_partial: null }],
      ],
    ])(
      'asks for onboarding when the instructor has %s',
      async (_label, uploads) => {
        const alice = ctx.subjects.seedInstructor({
          auth_user_id: INSTRUCTOR_USER_ID,
          first_name: 'Alice',
          last_name: 'Wang',
        });
        ctx.completeOnboarding(alice.id);
        ctx.subjects.uploads.push(
          ...uploads.map((overrides) =>
            certificationUploadRow({
              instructor_id: alice.id,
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
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: null,
        last_name: null,
      });
      ctx.assign(alice.id, 'assigned');

      await expectOnboardingIncomplete();
    });

    it('answers 404 when the caller has no instructor profile', async () => {
      const res = await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(404);
      expect(res.body).toMatchObject({ message: INSTRUCTOR_PROFILE_NOT_FOUND });
    });

    it('requires a verified email', async () => {
      await ctx
        .http()
        .get('/me/employment-letter')
        .set('Authorization', UNVERIFIED_AUTH)
        .expect(403);
      await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', UNVERIFIED_AUTH)
        .expect(403);
    });

    it('requires a token', async () => {
      await ctx.http().get('/me/employment-letter').expect(401);
    });
  });

  describe('with a signature configured', () => {
    const withSignature = async (signature: string) => {
      ctx = await start({
        [EMPLOYMENT_LETTER_FLAG]: 'true',
        [REFERENCE_SECRET]: 'reference-secret',
        [LETTER_SIGNATURE]: signature,
      });
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang',
      });
      ctx.verifyCertification(alice.id);
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('draws the signature image on the letter', async () => {
      await withSignature(signaturePng(300, 100).toString('base64'));

      const res = await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', INSTRUCTOR_AUTH)
        .buffer(true)
        .parse(binary)
        .expect(200);
      expect(
        await firstPageImageCount(new Uint8Array(res.body as Buffer)),
      ).toBe(2);
    });

    it('fails with a logged 500 when the signature is not a PNG', async () => {
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      await withSignature(Buffer.from('%PDF-1.7').toString('base64'));

      const res = await ctx
        .http()
        .get('/me/employment-letter/letter.pdf')
        .set('Authorization', INSTRUCTOR_AUTH)
        .expect(500);
      expect(res.body).toMatchObject({ message: LETTER_SIGNATURE_INVALID });
      expect(logged).toHaveBeenCalledWith(
        `${LETTER_SIGNATURE} is invalid: not a PNG`,
      );
    });
  });
});
