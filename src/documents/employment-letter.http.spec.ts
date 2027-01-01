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
import {
  EMPLOYMENT_LETTER_DISABLED,
  EMPLOYMENT_LETTER_FLAG,
  EMPLOYMENT_LETTER_NOT_ELIGIBLE,
  EMPLOYMENT_LETTER_NOT_FOR_NON_AFFILIATED,
  EmploymentLetterService,
  LEGAL_NAME_REQUIRED,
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
  const app = await startDocumentsApp(
    Test.createTestingModule({
      controllers: [MeEmploymentLetterController],
      providers: [
        EmploymentLetterService,
        MeDocumentsService,
        PdfWorkQueue,
        ...seasonsProviders(seasonsRepo('2025/26', '2026/27')),
        { provide: DocumentSubjectsRepository, useValue: subjects },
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
    ] as const)(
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

    it.each([
      ['approved and active', {}],
      ['deactivated', { is_active: false }],
    ] as const)(
      'refuses a non-affiliated instructor who is %s with reason non_affiliated',
      async (_label, overrides) => {
        const alice = ctx.subjects.seedInstructor({
          auth_user_id: INSTRUCTOR_USER_ID,
          first_name: 'Alice',
          last_name: 'Wang',
          instructor_type: 'non_affiliated',
          ...overrides,
        });
        ctx.assign(alice.id, 'completed');

        const status = await ctx
          .http()
          .get('/me/employment-letter')
          .set('Authorization', INSTRUCTOR_AUTH)
          .expect(200);
        expect(status.body).toEqual({
          state: 'not_eligible',
          legalName: null,
          certifications: [],
        });
        const res = await ctx
          .http()
          .get('/me/employment-letter/letter.pdf')
          .set('Authorization', INSTRUCTOR_AUTH)
          .expect(403);
        expect(res.body).toMatchObject({
          message: EMPLOYMENT_LETTER_NOT_FOR_NON_AFFILIATED,
          reason: 'non_affiliated',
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

    it('is ready once an approved card records its partial flag, also after the profile is saved again', async () => {
      const alice = ctx.subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        first_name: 'Alice',
        last_name: 'Wang',
      });
      ctx.completeOnboarding(alice.id);
      const upload = certificationUploadRow({
        instructor_id: alice.id,
        reviewed_at: '2026-09-01T12:00:00.000Z',
        verified_level: 3,
        verified_partial: null,
      });
      ctx.subjects.uploads.push(upload);
      const saveProfile = () =>
        ctx.subjects.certifications.set(alice.id, [
          { org: 'csia', track: 'regular', level: 3, is_partial: true },
        ]);
      const expectReady = async () => {
        const status = await ctx
          .http()
          .get('/me/employment-letter')
          .set('Authorization', INSTRUCTOR_AUTH)
          .expect(200);
        expect(status.body).toEqual({
          state: 'ready',
          legalName: 'Alice Wang',
          certifications: ['CSIA Level 3 Partial'],
        });
      };
      saveProfile();
      await expectOnboardingIncomplete();

      upload.verified_partial = true;
      await expectReady();

      saveProfile();
      await expectReady();
    });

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
