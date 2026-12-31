import { ConfigService } from '@nestjs/config';
import { MailerConfig } from '../mailer.config';
import type { EmailTemplate, EmailTemplateVars } from '../mailer.types';
import { EmailRenderer } from './email-renderer';

const renderer = new EmailRenderer(
  new MailerConfig({
    get: (key: string) => ({ PORTAL_URL: 'https://portal.example.com' })[key],
  } as unknown as ConfigService),
);

const loginUrl = 'https://portal.example.com/login';
const documents = {
  documents: [
    { titleEn: 'Waiver', titleZh: '免责声明', kind: 'sign' as const },
  ],
  onboardingUrl: 'https://portal.example.com/onboarding',
};
const card = {
  org: 'csia' as const,
  track: 'regular' as const,
  level: 2,
  validUntil: '2026-11-30',
  uploadUrl: 'https://portal.example.com/onboarding',
};

const cases: {
  [T in EmailTemplate]?: Omit<EmailTemplateVars[T], 'nonAffiliated'>;
} = {
  approved: { displayName: 'Nora', loginUrl },
  rejected: { displayName: 'Nora', reason: null },
  deactivated: { displayName: 'Nora' },
  reactivated: { displayName: 'Nora', loginUrl },
  'documents.assigned': { displayName: 'Nora', ...documents },
  'documents.reminder': { displayName: 'Nora', ...documents },
  'certification.expiring': { displayName: 'Nora', ...card },
  'certification.expired': { displayName: 'Nora', ...card },
};

const AFFILIATION: Record<'en' | 'zh-CN', RegExp> = {
  en: /to the team|website|teach|instructor|scheduling/i,
  'zh-CN': /加入|网站|教练|教学|课程安排|第一节课/,
};

function textOf(
  template: EmailTemplate,
  language: 'en' | 'zh-CN',
  nonAffiliated: boolean,
  extra: object = {},
): string {
  const email = renderer.render(template, language, {
    ...cases[template],
    ...extra,
    nonAffiliated,
  });
  return `${email.subject}\n${email.text}`;
}

describe('emails to a non-affiliated instructor', () => {
  const templates = Object.keys(cases) as EmailTemplate[];

  it.each(
    templates.flatMap((template) =>
      (['en', 'zh-CN'] as const).map(
        (language) => [template, language] as const,
      ),
    ),
  )(
    '%s in %s never says they teach for us, are on the team or on the website',
    (template, language) => {
      expect(textOf(template, language, true)).not.toMatch(
        AFFILIATION[language],
      );
      expect(textOf(template, language, false)).toMatch(AFFILIATION[language]);
    },
  );

  it.each(['en', 'zh-CN'] as const)(
    'uses the approval wording for documents assigned on approval in %s',
    (language) => {
      const text = textOf('documents.assigned', language, true, {
        approved: true,
      });
      expect(text).not.toMatch(AFFILIATION[language]);
      expect(text).toContain(
        language === 'en' ? "You're approved" : '审核已通过',
      );
    },
  );
});

describe('admin email about a new pending instructor', () => {
  it.each([
    [
      'en',
      'non_affiliated',
      'Type: non-affiliated (does not teach for the school).',
    ],
    ['en', 'affiliated', 'Type: teaches for the school.'],
    ['zh-CN', 'non_affiliated', '类型：非本校教练（不在本校教课）。'],
    ['zh-CN', undefined, '类型：在本校教课。'],
  ] as const)('in %s states the type %s', (language, instructorType, line) => {
    const email = renderer.render('admin.instructor_pending', language, {
      instructorEmail: 'nora@example.com',
      reviewUrl: 'https://portal.example.com/admin/instructors/1',
      instructorType,
    });
    expect(email.text).toContain(line);
  });
});
