import type {
  DocumentAssignmentRow,
  DocumentTemplateRow,
} from './documents.types';
import {
  goLiveFor,
  INSTRUCTOR_ID,
  InMemorySyncRepository,
  snapshotOf,
  verifiedUpload,
} from '../../test/helpers/shopify-sync-fakes';

const AUTH_USER_ID = '33333333-3333-4333-8333-333333333333';
const TODAY = '2026-12-31';

function build(instructorType: 'affiliated' | 'non_affiliated') {
  const repo = new InMemorySyncRepository();
  const basics = {
    first_name: 'Nora',
    last_name: 'Field',
    date_of_birth: '1990-02-03',
    instructor_type: instructorType,
  };
  repo.snapshots.set(
    INSTRUCTOR_ID,
    snapshotOf({
      instructor: basics,
      certifications: [
        { org: 'csia', track: 'regular', level: 2, is_partial: false },
      ],
    }),
  );
  const goLive = goLiveFor(repo);
  const instructor = goLive.subjects.seedInstructor({
    id: INSTRUCTOR_ID,
    auth_user_id: AUTH_USER_ID,
    ...basics,
  });
  goLive.subjects.certifications.set(INSTRUCTOR_ID, [
    { org: 'csia', track: 'regular', level: 2 },
  ]);
  goLive.subjects.uploads.push(verifiedUpload('csia', 'regular', 2));

  const holds = (
    template: Partial<DocumentTemplateRow>,
    status: DocumentAssignmentRow['status'],
  ) => {
    const row = goLive.templates.seed({
      title_en: `${template.assign_to}/${template.assign_group}`,
      source_key: 'k',
      ...template,
    });
    goLive.assignments.seed({
      template_id: row.id,
      subject_id: INSTRUCTOR_ID,
      status,
      completed_at: status === 'completed' ? '2026-11-01T00:00:00Z' : null,
    });
    return row;
  };

  const outcome = async () => {
    const checklist = await goLive.documents.checklist(AUTH_USER_ID, TODAY);
    const lock = await goLive.documents.onboardingLockFor(instructor, TODAY);
    const summary = (
      await goLive.service.summaries([INSTRUCTOR_ID], TODAY)
    ).get(INSTRUCTOR_ID);
    return {
      complete: checklist.complete,
      missingBasics: checklist.missingBasics,
      documents: checklist.items
        .filter((item) => item.type === 'document')
        .map((item) => item.titleEn),
      lock,
      stage: summary?.stage,
      onboardingComplete: summary?.onboardingComplete,
    };
  };

  return { holds, outcome };
}

const OURS = { assign_to: 'all', assign_group: 'affiliated' } as const;

describe('documents that apply to a non-affiliated person', () => {
  it('a completed "Our instructors" document of a switched person unlocks nothing', async () => {
    const ctx = build('non_affiliated');
    ctx.holds(OURS, 'completed');

    await expect(ctx.outcome()).resolves.toEqual({
      complete: false,
      missingBasics: ['documents'],
      documents: [],
      lock: 'onboarding_incomplete',
      stage: 'onboarding',
      onboardingComplete: false,
    });
  });

  it.each([
    ['everyone', { assign_to: 'all', assign_group: 'everyone' }],
    ['non-affiliated', { assign_to: 'all', assign_group: 'non_affiliated' }],
    ['hand-picked', { assign_to: 'selected', assign_group: 'affiliated' }],
  ] as const)(
    'a completed %s document unlocks every check alike, next to a completed ours one',
    async (_label, template) => {
      const ctx = build('non_affiliated');
      ctx.holds(OURS, 'completed');
      ctx.holds(template, 'completed');

      await expect(ctx.outcome()).resolves.toEqual({
        complete: true,
        missingBasics: [],
        documents: [`${template.assign_to}/${template.assign_group}`],
        lock: null,
        stage: null,
        onboardingComplete: true,
      });
    },
  );

  it('an open applicable document keeps every check locked', async () => {
    const ctx = build('non_affiliated');
    ctx.holds(OURS, 'completed');
    ctx.holds({ assign_to: 'all', assign_group: 'non_affiliated' }, 'assigned');

    await expect(ctx.outcome()).resolves.toEqual({
      complete: false,
      missingBasics: [],
      documents: ['all/non_affiliated'],
      lock: 'onboarding_incomplete',
      stage: 'onboarding',
      onboardingComplete: false,
    });
  });

  it('an affiliated person keeps every document they hold', async () => {
    const ctx = build('affiliated');
    ctx.holds(OURS, 'completed');
    ctx.holds(
      { assign_to: 'all', assign_group: 'non_affiliated' },
      'completed',
    );

    const outcome = await ctx.outcome();

    expect(outcome).toMatchObject({
      complete: true,
      missingBasics: [],
      documents: ['all/affiliated', 'all/non_affiliated'],
      lock: null,
      onboardingComplete: true,
    });
  });
});
