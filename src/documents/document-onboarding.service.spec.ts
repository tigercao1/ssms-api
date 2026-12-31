import { Logger } from '@nestjs/common';
import {
  InMemoryDocumentAssignmentsRepository,
  InMemoryDocumentSubjectsRepository,
  InMemoryDocumentTemplatesRepository,
} from '../../test/helpers/documents-fakes';
import {
  flushBackground,
  RecordingMailer,
} from '../../test/helpers/mailer-fakes';
import { recordingAudit } from '../../test/helpers/public-pages-fakes';
import type { AuditService } from '../audit/audit.service';
import { DocumentNotificationsService } from './document-notifications.service';
import { DocumentOnboardingService } from './document-onboarding.service';

function setup() {
  const templates = new InMemoryDocumentTemplatesRepository();
  const subjects = new InMemoryDocumentSubjectsRepository();
  const assignments = new InMemoryDocumentAssignmentsRepository(
    templates,
    subjects,
  );
  const mailer = new RecordingMailer();
  const notifications = new DocumentNotificationsService(
    mailer.asService(),
    subjects,
  );
  const audit = recordingAudit();
  const service = new DocumentOnboardingService(
    templates,
    subjects,
    assignments,
    notifications,
    audit as unknown as AuditService,
  );
  const published = {
    source_key: 'templates/x/source.pdf',
    page_count: 1,
    status: 'live' as const,
    assign_to: 'all' as const,
    season: '2026/27',
  };
  const agreement = templates.seed({
    ...published,
    title_en: 'Agreement',
    sort_order: 1,
  });
  const policy = templates.seed({
    ...published,
    kind: 'read',
    title_en: 'Policy',
    required: false,
    sort_order: 2,
  });
  templates.seed({ ...published, title_en: 'No PDF yet', source_key: null });
  templates.seed({ ...published, title_en: 'Selected', assign_to: 'selected' });
  templates.seed({
    ...published,
    title_en: 'Draft',
    status: 'draft',
    assign_to: null,
    season: null,
  });
  templates.seed({ ...published, title_en: 'Retired', status: 'retired' });
  templates.seed({ ...published, title_en: 'Waiver', audience: 'customer' });
  const instructor = subjects.seedInstructor();
  return {
    service,
    templates,
    assignments,
    subjects,
    mailer,
    agreement,
    policy,
    instructor,
  };
}

describe('DocumentOnboardingService', () => {
  let errorLog: jest.SpyInstance;
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('assigns every live template published to all, required or not, and emails them once', async () => {
    const ctx = setup();
    await expect(
      ctx.service.assignPublished(ctx.instructor.id),
    ).resolves.toEqual({ created: 2, skipped: 0 });
    expect(
      [...ctx.assignments.rows.values()].map((r) => [
        r.template_id,
        r.subject_id,
        r.season,
      ]),
    ).toEqual([
      [ctx.agreement.id, ctx.instructor.id, '2026/27'],
      [ctx.policy.id, ctx.instructor.id, '2026/27'],
    ]);
    await flushBackground();
    expect(ctx.mailer.sent).toHaveLength(1);
    expect(ctx.mailer.sent[0]).toMatchObject({
      template: 'documents.assigned',
      to: ctx.instructor.email,
      vars: { approved: false },
      metadata: {
        templateIds: [ctx.agreement.id, ctx.policy.id],
        season: '2026/27',
        approved: false,
      },
    });
  });

  it('assigns each template for its own season and opens the email with the approval', async () => {
    const ctx = setup();
    const lastSeason = ctx.templates.seed({
      source_key: 'templates/y/source.pdf',
      status: 'live',
      assign_to: 'all',
      season: '2025/26',
      title_en: 'Handbook',
      sort_order: 3,
    });
    await expect(
      ctx.service.assignPublished(ctx.instructor.id, { approved: true }),
    ).resolves.toEqual({ created: 3, skipped: 0 });
    expect(
      [...ctx.assignments.rows.values()].find(
        (r) => r.template_id === lastSeason.id,
      )?.season,
    ).toBe('2025/26');
    await flushBackground();
    expect(ctx.mailer.sent).toHaveLength(1);
    expect(ctx.mailer.sent[0]).toMatchObject({
      vars: { approved: true },
      metadata: { season: null, approved: true },
    });
  });

  it.each(['pending', 'rejected'])(
    'assigns nothing to a %s instructor',
    async (approval) => {
      const ctx = setup();
      const pending = ctx.subjects.seedInstructor({
        approval_status: approval,
      });
      await expect(ctx.service.assignPublished(pending.id)).resolves.toBeNull();
      await expect(
        ctx.service.assignPublishedForAuthUser(pending.auth_user_id),
      ).resolves.toBeNull();
      await flushBackground();
      expect(ctx.assignments.rows.size).toBe(0);
      expect(ctx.mailer.sent).toHaveLength(0);
    },
  );

  it('assigns a live read document published to all and lists it in the email on approval and on activation', async () => {
    const ctx = setup();
    const activated = ctx.subjects.seedInstructor({
      email: 'activated@example.com',
    });
    await ctx.service.assignPublished(ctx.instructor.id, { approved: true });
    await ctx.service.assignPublishedForAuthUser(activated.auth_user_id);
    await flushBackground();
    for (const instructor of [ctx.instructor, activated]) {
      expect(
        [...ctx.assignments.rows.values()].some(
          (r) =>
            r.template_id === ctx.policy.id && r.subject_id === instructor.id,
        ),
      ).toBe(true);
    }
    expect(
      ctx.mailer
        .sentOf('documents.assigned')
        .map((m) => [m.to, m.vars.approved, m.vars.documents]),
    ).toEqual([
      [
        ctx.instructor.email,
        true,
        [
          { titleEn: 'Agreement', titleZh: null, kind: 'sign' },
          { titleEn: 'Policy', titleZh: null, kind: 'read' },
        ],
      ],
      [
        'activated@example.com',
        false,
        [
          { titleEn: 'Agreement', titleZh: null, kind: 'sign' },
          { titleEn: 'Policy', titleZh: null, kind: 'read' },
        ],
      ],
    ]);
  });

  it('is idempotent: a repeat assigns nothing and sends no email', async () => {
    const ctx = setup();
    await ctx.service.assignPublished(ctx.instructor.id);
    await flushBackground();
    await expect(
      ctx.service.assignPublished(ctx.instructor.id),
    ).resolves.toEqual({ created: 0, skipped: 2 });
    await flushBackground();
    expect(ctx.assignments.rows.size).toBe(2);
    expect(ctx.mailer.sent).toHaveLength(1);
  });

  it('emails only the newly assigned templates', async () => {
    const ctx = setup();
    ctx.assignments.seed({
      template_id: ctx.agreement.id,
      subject_id: ctx.instructor.id,
      season: '2026/27',
    });
    await expect(
      ctx.service.assignPublished(ctx.instructor.id),
    ).resolves.toEqual({ created: 1, skipped: 1 });
    await flushBackground();
    expect(ctx.mailer.sent[0].metadata).toEqual({
      templateIds: [ctx.policy.id],
      season: '2026/27',
      approved: false,
    });
  });

  it('resolves the instructor from the auth user', async () => {
    const ctx = setup();
    await expect(
      ctx.service.assignPublishedForAuthUser(ctx.instructor.auth_user_id),
    ).resolves.toEqual({ created: 2, skipped: 0 });
    await expect(
      ctx.service.assignPublishedForAuthUser('nobody'),
    ).resolves.toBeNull();
    await expect(
      ctx.service.assignPublished('00000000-0000-4000-8000-000000000000'),
    ).resolves.toBeNull();
  });

  it('logs a failed sync and resolves null', async () => {
    const ctx = setup();
    jest
      .spyOn(ctx.assignments, 'syncInstructorGroup')
      .mockRejectedValueOnce(new Error('lock timeout'));
    await expect(
      ctx.service.assignPublished(ctx.instructor.id),
    ).resolves.toBeNull();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('lock timeout'),
    );
  });

  describe('groups', () => {
    const groupSetup = () => {
      const ctx = setup();
      const base = {
        source_key: 'templates/g/source.pdf',
        page_count: 1,
        status: 'live' as const,
        assign_to: 'all' as const,
        season: '2026/27',
      };
      const everyone = ctx.templates.seed({
        ...base,
        title_en: 'Everyone',
        assign_group: 'everyone',
        sort_order: 4,
      });
      const theirs = ctx.templates.seed({
        ...base,
        title_en: 'Theirs',
        assign_group: 'non_affiliated',
        sort_order: 5,
      });
      const picked = ctx.templates.seed({
        ...base,
        title_en: 'Picked',
        assign_to: 'selected',
        sort_order: 6,
      });
      return { ...ctx, everyone, theirs, picked };
    };
    const held = (ctx: ReturnType<typeof groupSetup>, instructorId: string) =>
      [...ctx.assignments.rows.values()]
        .filter((r) => r.subject_id === instructorId)
        .map((r) => [ctx.templates.rows.get(r.template_id)!.title_en, r.status])
        .sort();

    it('assigns a non-affiliated instructor only the documents of groups that include them', async () => {
      const ctx = groupSetup();
      const theirs = ctx.subjects.seedInstructor({
        instructor_type: 'non_affiliated',
      });
      await expect(ctx.service.assignPublished(theirs.id)).resolves.toEqual({
        created: 2,
        skipped: 0,
      });
      expect(held(ctx, theirs.id)).toEqual([
        ['Everyone', 'assigned'],
        ['Theirs', 'assigned'],
      ]);
      await flushBackground();
      expect(ctx.mailer.sent[0]).toMatchObject({
        vars: { nonAffiliated: true },
      });
    });

    it('on a type change archives open documents of the old group, keeps completed and hand-picked ones, and assigns the new group', async () => {
      const ctx = groupSetup();
      const audit = jest.spyOn(
        (ctx.service as unknown as { audit: AuditService }).audit,
        'record',
      );
      await ctx.service.assignPublished(ctx.instructor.id);
      const agreement = [...ctx.assignments.rows.values()].find(
        (r) => r.template_id === ctx.agreement.id,
      )!;
      ctx.assignments.rows.set(agreement.id, {
        ...agreement,
        status: 'completed',
        completed_at: '2026-10-01T00:00:00Z',
      });
      ctx.assignments.seed({
        template_id: ctx.picked.id,
        subject_id: ctx.instructor.id,
        season: '2026/27',
      });
      ctx.subjects.instructors.set(ctx.instructor.id, {
        ...ctx.instructor,
        instructor_type: 'non_affiliated',
      });

      await expect(
        ctx.service.assignPublished(ctx.instructor.id, {
          actor: { userId: 'admin-1' },
        }),
      ).resolves.toEqual({ created: 1, skipped: 1 });
      expect(held(ctx, ctx.instructor.id)).toEqual([
        ['Agreement', 'completed'],
        ['Everyone', 'assigned'],
        ['Picked', 'assigned'],
        ['Policy', 'archived'],
        ['Theirs', 'assigned'],
      ]);
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'document_assignment.archive',
          actor: { userId: 'admin-1', role: 'admin' },
          metadata: expect.objectContaining({
            templateId: ctx.policy.id,
            reason: 'instructor_type',
          }) as unknown,
        }),
      );

      ctx.subjects.instructors.set(ctx.instructor.id, {
        ...ctx.instructor,
        instructor_type: 'affiliated',
      });
      await ctx.service.assignPublished(ctx.instructor.id);
      expect(held(ctx, ctx.instructor.id)).toEqual([
        ['Agreement', 'completed'],
        ['Everyone', 'assigned'],
        ['Picked', 'assigned'],
        ['Policy', 'archived'],
        ['Policy', 'assigned'],
        ['Theirs', 'archived'],
      ]);
    });

    it('archives the old group for an instructor who is not approved, without assigning anything', async () => {
      const ctx = groupSetup();
      const rejected = ctx.subjects.seedInstructor({
        approval_status: 'rejected',
        instructor_type: 'non_affiliated',
      });
      ctx.assignments.seed({
        template_id: ctx.agreement.id,
        subject_id: rejected.id,
        season: '2026/27',
      });
      await expect(
        ctx.service.assignPublished(rejected.id),
      ).resolves.toBeNull();
      expect(held(ctx, rejected.id)).toEqual([['Agreement', 'archived']]);
    });

    it('a type change on a deactivated instructor assigns and emails nothing, and reactivation assigns their group', async () => {
      const ctx = groupSetup();
      const inactive = ctx.subjects.seedInstructor({
        is_active: false,
        instructor_type: 'non_affiliated',
      });
      ctx.assignments.seed({
        template_id: ctx.agreement.id,
        subject_id: inactive.id,
        season: '2026/27',
      });

      await expect(
        ctx.service.assignPublished(inactive.id),
      ).resolves.toBeNull();
      await flushBackground();
      expect(held(ctx, inactive.id)).toEqual([['Agreement', 'archived']]);
      expect(ctx.mailer.sent).toEqual([]);

      ctx.subjects.instructors.set(inactive.id, {
        ...inactive,
        is_active: true,
      });
      await expect(ctx.service.assignPublished(inactive.id)).resolves.toEqual({
        created: 2,
        skipped: 0,
      });
      await flushBackground();
      expect(held(ctx, inactive.id)).toEqual([
        ['Agreement', 'archived'],
        ['Everyone', 'assigned'],
        ['Theirs', 'assigned'],
      ]);
      expect(ctx.mailer.sent).toHaveLength(1);
    });
  });

  it('never throws: a failed lookup or email is logged and resolves null', async () => {
    const ctx = setup();
    jest
      .spyOn(ctx.templates, 'listLiveForAll')
      .mockRejectedValueOnce(new Error('db down'));
    await expect(
      ctx.service.assignPublished(ctx.instructor.id),
    ).resolves.toBeNull();
    jest
      .spyOn(ctx.subjects, 'findInstructorByAuthUser')
      .mockRejectedValueOnce('weird');
    await expect(
      ctx.service.assignPublishedForAuthUser('x'),
    ).resolves.toBeNull();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('db down'));

    jest.spyOn(ctx.mailer, 'send').mockRejectedValueOnce(new Error('smtp'));
    const next = ctx.subjects.seedInstructor({ email: 'next@example.com' });
    await expect(ctx.service.assignPublished(next.id)).resolves.toEqual({
      created: 2,
      skipped: 0,
    });
    await flushBackground();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('smtp'));
  });
});
