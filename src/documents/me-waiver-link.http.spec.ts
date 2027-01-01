import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  certificationUploadRow,
  INSTRUCTOR_AUTH,
  INSTRUCTOR_USER_ID,
  InMemoryDocumentAssignmentsRepository,
  InMemoryDocumentSubjectsRepository,
  InMemoryDocumentTemplatesRepository,
  startDocumentsApp,
  VIEWING_AUTH,
} from '../../test/helpers/documents-fakes';
import { InMemoryCustomersRepository } from '../../test/helpers/customers-fakes';
import { InMemoryFormAdminRepository } from '../../test/helpers/form-signing-fakes';
import { recordingAudit } from '../../test/helpers/public-pages-fakes';
import {
  SEASON_2026,
  seasonsProviders,
} from '../../test/helpers/seasons-fakes';
import { AuditService } from '../audit/audit.service';
import { CustomersRepository } from '../customers/customers.repository';
import { DocumentAssignmentsRepository } from './document-assignments.repository';
import { DocumentSubjectsRepository } from './document-subjects.repository';
import { DocumentTemplatesRepository } from './document-templates.repository';
import { FormAdminRepository } from './form-admin.repository';
import { MeDocumentsService } from './me-documents.service';
import { MeStudentSignaturesController } from './me-student-signatures.controller';
import { MeWaiverLinkController } from './me-waiver-link.controller';
import {
  MeWaiverLinkService,
  WAIVER_LINK_DEACTIVATED,
  WAIVER_LINK_ONBOARDING_INCOMPLETE,
  WAIVER_LINK_PENDING,
  WAIVER_LINK_REJECTED,
} from './me-waiver-link.service';
import { SignatureLookupsService } from './signature-lookups.service';

describe('GET /me/students/waiver-link', () => {
  let app: INestApplication<App>;
  let forms: InMemoryFormAdminRepository;
  let subjects: InMemoryDocumentSubjectsRepository;
  let templates: InMemoryDocumentTemplatesRepository;
  let assignments: InMemoryDocumentAssignmentsRepository;

  beforeEach(async () => {
    forms = new InMemoryFormAdminRepository();
    subjects = new InMemoryDocumentSubjectsRepository();
    templates = new InMemoryDocumentTemplatesRepository();
    assignments = new InMemoryDocumentAssignmentsRepository(templates);
    app = await startDocumentsApp(
      Test.createTestingModule({
        controllers: [MeWaiverLinkController],
        providers: [
          ...seasonsProviders(),
          MeWaiverLinkService,
          MeDocumentsService,
          { provide: FormAdminRepository, useValue: forms },
          { provide: DocumentSubjectsRepository, useValue: subjects },
          { provide: DocumentTemplatesRepository, useValue: templates },
          { provide: DocumentAssignmentsRepository, useValue: assignments },
          { provide: AuditService, useValue: recordingAudit() },
          { provide: ConfigService, useValue: { get: () => undefined } },
        ],
      }),
    );
  });

  afterEach(() => app.close());

  const getLink = () =>
    request(app.getHttpServer())
      .get('/me/students/waiver-link')
      .set('authorization', INSTRUCTOR_AUTH);

  it('returns the same opaque code on every request', async () => {
    const me = subjects.seedInstructor({ auth_user_id: INSTRUCTOR_USER_ID });

    const first = await getLink().expect(200);
    const second = await getLink().expect(200);

    expect(first.body).toEqual({ code: forms.waiverCodes.get(me.id) });
    expect(second.body).toEqual(first.body);
    expect((first.body as { code: string }).code).not.toContain(me.id);
  });

  it('shows an existing code but never creates one while an admin views as the instructor', async () => {
    const me = subjects.seedInstructor({ auth_user_id: INSTRUCTOR_USER_ID });
    const viewing = () =>
      request(app.getHttpServer())
        .get('/me/students/waiver-link')
        .set('authorization', VIEWING_AUTH);

    const before = await viewing().expect(404);
    expect(before.body).toMatchObject({ reason: 'not_created' });
    expect(forms.waiverCodes.size).toBe(0);

    const code = await forms.instructorWaiverCode(me.id);
    await viewing().expect(200, { code });
    expect(forms.waiverCodes.size).toBe(1);
  });

  it('gives each instructor their own code', async () => {
    const other = subjects.seedInstructor();
    const otherCode = await forms.instructorWaiverCode(other.id);
    subjects.seedInstructor({ auth_user_id: INSTRUCTOR_USER_ID });

    const res = await getLink().expect(200);

    expect((res.body as { code: string }).code).not.toBe(otherCode);
  });

  it('404s without an instructor profile', async () => {
    await getLink().expect(404);
    expect(forms.waiverCodes.size).toBe(0);
  });

  it.each([
    [
      'pending',
      { approval_status: 'pending' },
      'pending_approval',
      WAIVER_LINK_PENDING,
    ],
    [
      'rejected',
      { approval_status: 'rejected' },
      'rejected',
      WAIVER_LINK_REJECTED,
    ],
    ['inactive', { is_active: false }, 'deactivated', WAIVER_LINK_DEACTIVATED],
  ])(
    'refuses a %s instructor with the lesson insurance reason',
    async (_case, overrides, reason, message) => {
      subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        ...overrides,
      });

      await getLink().expect(403, { message, reason });
      expect(forms.waiverCodes.size).toBe(0);
    },
  );

  it('refuses an approved instructor with onboarding left to do', async () => {
    const me = subjects.seedInstructor({ auth_user_id: INSTRUCTOR_USER_ID });
    assignments.seed({
      template_id: templates.seed({}).id,
      subject_id: me.id,
      status: 'assigned',
      season: SEASON_2026.key,
    });

    await getLink().expect(403, {
      message: WAIVER_LINK_ONBOARDING_INCOMPLETE,
      reason: 'onboarding_incomplete',
    });
    expect(forms.waiverCodes.size).toBe(0);
  });
});

describe('GET /me/students/waiver-link and GET /me/students/signatures', () => {
  let app: INestApplication<App>;
  let subjects: InMemoryDocumentSubjectsRepository;
  let templates: InMemoryDocumentTemplatesRepository;
  let assignments: InMemoryDocumentAssignmentsRepository;

  beforeEach(async () => {
    subjects = new InMemoryDocumentSubjectsRepository();
    templates = new InMemoryDocumentTemplatesRepository();
    assignments = new InMemoryDocumentAssignmentsRepository(templates);
    app = await startDocumentsApp(
      Test.createTestingModule({
        controllers: [MeWaiverLinkController, MeStudentSignaturesController],
        providers: [
          ...seasonsProviders(),
          MeWaiverLinkService,
          SignatureLookupsService,
          MeDocumentsService,
          {
            provide: FormAdminRepository,
            useValue: new InMemoryFormAdminRepository(),
          },
          {
            provide: CustomersRepository,
            useValue: new InMemoryCustomersRepository(),
          },
          { provide: DocumentSubjectsRepository, useValue: subjects },
          { provide: DocumentTemplatesRepository, useValue: templates },
          { provide: DocumentAssignmentsRepository, useValue: assignments },
          { provide: AuditService, useValue: recordingAudit() },
          { provide: ConfigService, useValue: { get: () => undefined } },
        ],
      }),
    );
  });

  afterEach(() => app.close());

  const statusAndReason = async (path: string) => {
    const res = await request(app.getHttpServer())
      .get(path)
      .set('authorization', INSTRUCTOR_AUTH);
    return [res.status, (res.body as { reason?: string }).reason];
  };

  it.each([
    ['pending', { approval_status: 'pending' }, false, 'pending_approval'],
    ['rejected', { approval_status: 'rejected' }, false, 'rejected'],
    ['inactive', { is_active: false }, false, 'deactivated'],
    ['approved with a document left to do', {}, true, 'onboarding_incomplete'],
    [
      'non-affiliated and missing basics',
      { instructor_type: 'non_affiliated', date_of_birth: null },
      false,
      'onboarding_incomplete',
    ],
  ] as const)(
    'locks both with the same reason for a %s instructor',
    async (_case, overrides, openDocument, reason) => {
      const me = subjects.seedInstructor({
        auth_user_id: INSTRUCTOR_USER_ID,
        ...overrides,
      });
      if (openDocument) {
        assignments.seed({
          template_id: templates.seed({}).id,
          subject_id: me.id,
          status: 'assigned',
          season: SEASON_2026.key,
        });
      }

      expect(await statusAndReason('/me/students/waiver-link')).toEqual([
        403,
        reason,
      ]);
      expect(await statusAndReason('/me/students/signatures')).toEqual([
        403,
        reason,
      ]);
    },
  );

  it('lets only documents of their own group open both for a switched non-affiliated instructor', async () => {
    const me = subjects.seedInstructor({
      auth_user_id: INSTRUCTOR_USER_ID,
      instructor_type: 'non_affiliated',
      first_name: 'Nora',
      last_name: 'Field',
      date_of_birth: '1990-02-03',
    });
    subjects.certifications.set(me.id, [
      { org: 'csia', track: 'regular', level: 2 },
    ]);
    subjects.uploads.push(certificationUploadRow({ instructor_id: me.id }));
    const completed = (assign_group: 'affiliated' | 'everyone') =>
      assignments.seed({
        template_id: templates.seed({ assign_to: 'all', assign_group }).id,
        subject_id: me.id,
        status: 'completed',
        completed_at: '2026-11-01T00:00:00Z',
        season: SEASON_2026.key,
      });
    completed('affiliated');

    for (const path of [
      '/me/students/waiver-link',
      '/me/students/signatures',
    ]) {
      expect(await statusAndReason(path)).toEqual([
        403,
        'onboarding_incomplete',
      ]);
    }

    completed('everyone');

    for (const path of [
      '/me/students/waiver-link',
      '/me/students/signatures',
    ]) {
      expect(await statusAndReason(path)).toEqual([200, undefined]);
    }
  });

  it('opens both once onboarding is complete', async () => {
    subjects.seedInstructor({ auth_user_id: INSTRUCTOR_USER_ID });

    expect(await statusAndReason('/me/students/waiver-link')).toEqual([
      200,
      undefined,
    ]);
    expect(await statusAndReason('/me/students/signatures')).toEqual([
      200,
      undefined,
    ]);
  });
});
