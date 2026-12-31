import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  INSTRUCTOR_AUTH,
  INSTRUCTOR_USER_ID,
  InMemoryDocumentAssignmentsRepository,
  InMemoryDocumentSubjectsRepository,
  InMemoryDocumentTemplatesRepository,
  startDocumentsApp,
} from '../../test/helpers/documents-fakes';
import { InMemoryFormAdminRepository } from '../../test/helpers/form-signing-fakes';
import { recordingAudit } from '../../test/helpers/public-pages-fakes';
import {
  SEASON_2026,
  seasonsProviders,
} from '../../test/helpers/seasons-fakes';
import { AuditService } from '../audit/audit.service';
import { DocumentAssignmentsRepository } from './document-assignments.repository';
import { DocumentSubjectsRepository } from './document-subjects.repository';
import { DocumentTemplatesRepository } from './document-templates.repository';
import { FormAdminRepository } from './form-admin.repository';
import { MeDocumentsService } from './me-documents.service';
import { MeWaiverLinkController } from './me-waiver-link.controller';
import {
  MeWaiverLinkService,
  WAIVER_LINK_DEACTIVATED,
  WAIVER_LINK_ONBOARDING_INCOMPLETE,
  WAIVER_LINK_PENDING,
  WAIVER_LINK_REJECTED,
} from './me-waiver-link.service';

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
