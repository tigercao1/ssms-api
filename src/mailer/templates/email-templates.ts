import { SCHOOL_TIME_ZONE } from '../../booking/booking-time';
import {
  interpolate,
  type EmailBookingDetailChangeCopy,
  type EmailButtonCopy,
  type EmailCopy,
  type MessageCatalog,
  type SupportedLanguage,
} from '../../i18n';
import type { Vars } from '../../i18n';
import type {
  BookingEmailVars,
  BookingLessonTime,
  BookingCustomerUpdatedVars,
  BookingDetailChanges,
  BookingUpdatedVars,
  EmailDocumentTitle,
  EmailTemplate,
  EmailTemplateVars,
} from '../mailer.types';

/** One language's worth of an email, as plain strings (escaped at layout time). */
export interface EmailBlocks {
  subject: string;
  preheader: string;
  heading: string;
  greeting: string | null;
  paragraphs: string[];
  code?: { label: string | null; value: string };
  button?: { label: string; url: string };
  /** A long identifier (e.g. a SHA-256) shown small and monospaced. */
  fingerprint?: { label: string; value: string };
  finePrint: string;
}

/** Values the preview samples build links from. */
export interface SampleContext {
  portalUrl: string;
}

export interface TemplateDefinition<T extends EmailTemplate> {
  build(
    catalog: MessageCatalog,
    vars: EmailTemplateVars[T],
    language: SupportedLanguage,
  ): EmailBlocks;
  sample(context: SampleContext): EmailTemplateVars[T];
}

type TemplateRegistry = { [T in EmailTemplate]: TemplateDefinition<T> };

const SAMPLE_CODE = '48291736';
const SAMPLE_NAME = 'Lin Wei';
const SAMPLE_SEASON = '2026/27';
const SAMPLE_VALID_DAYS = 30;

function toVars(vars: object): Vars {
  const out: Vars = {};
  for (const [key, value] of Object.entries(vars)) {
    if (typeof value === 'string' || typeof value === 'number') {
      out[key] = value;
    }
  }
  return out;
}

function fill(
  copy: EmailCopy,
  vars: object,
): Omit<EmailBlocks, 'greeting' | 'code' | 'button'> {
  const values = toVars(vars);
  return {
    subject: interpolate(copy.subject, values),
    preheader: interpolate(copy.preheader, values),
    heading: interpolate(copy.heading, values),
    paragraphs: copy.paragraphs.map((p) => interpolate(p, values)),
    finePrint: interpolate(copy.finePrint, values),
  };
}

function greet(catalog: MessageCatalog, name?: string | null): string {
  const trimmed = name?.trim();
  return trimmed
    ? interpolate(catalog.email.layout.greeting, { name: trimmed })
    : catalog.email.layout.greetingNoName;
}

function optionalCode(
  catalog: MessageCatalog,
  code?: string | null,
): EmailBlocks['code'] {
  const value = code?.trim();
  return value ? { label: catalog.email.layout.codeLabel, value } : undefined;
}

function documentTitle(
  document: EmailDocumentTitle,
  language: SupportedLanguage,
): string {
  const zh = document.titleZh?.trim();
  return language === 'zh-CN' && zh ? zh : document.titleEn;
}

function documentItem(
  catalog: MessageCatalog,
  document: EmailDocumentTitle,
  language: SupportedLanguage,
): string {
  const title = documentTitle(document, language);
  return document.kind
    ? interpolate(catalog.email.documents.listItem, {
        title,
        kind: catalog.email.documents.kinds[document.kind],
      })
    : title;
}

function documentList(
  catalog: MessageCatalog,
  copy: EmailCopy & { button: string },
  vars: EmailTemplateVars['documents.assigned'],
  language: SupportedLanguage,
): EmailBlocks {
  const blocks = fill(copy, { count: vars.documents.length });
  const [intro, ...rest] = blocks.paragraphs;
  return {
    ...blocks,
    greeting: greet(catalog, vars.displayName),
    paragraphs: [
      intro,
      ...vars.documents.map((d) => `• ${documentItem(catalog, d, language)}`),
      ...rest,
    ],
    button: { label: copy.button, url: vars.onboardingUrl },
  };
}

const SAMPLE_DOCUMENTS: EmailDocumentTitle[] = [
  { titleEn: 'Instructor agreement', titleZh: '教练协议', kind: 'sign' },
  { titleEn: 'Safety policy', titleZh: '安全守则', kind: 'read' },
];
const SAMPLE_SHA256 =
  '3b7e1f0c9a4d2e8b6f5a1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f';

type CertificationExpiryVars = EmailTemplateVars['certification.expiring'];

function certificationExpiryBlocks(
  catalog: MessageCatalog,
  copy: EmailButtonCopy,
  vars: CertificationExpiryVars,
): EmailBlocks {
  const certification = interpolate(
    catalog.email.certification.labels[vars.track],
    { org: vars.org.toUpperCase(), level: vars.level },
  );
  return {
    ...fill(copy, { ...vars, certification }),
    greeting: greet(catalog, vars.displayName),
    button: { label: copy.button, url: vars.uploadUrl },
  };
}

function sampleCertificationExpiry({
  portalUrl,
}: SampleContext): CertificationExpiryVars {
  return {
    displayName: SAMPLE_NAME,
    org: 'csia',
    track: 'regular',
    level: 2,
    validUntil: '2026-11-30',
    uploadUrl: `${portalUrl}/onboarding`,
  };
}

function certificationRejectedBlocks(
  catalog: MessageCatalog,
  vars: EmailTemplateVars['certification.rejected'],
): EmailBlocks {
  const copy = catalog.email.certification.rejected;
  const org = vars.org.toUpperCase();
  const certification =
    vars.level === null
      ? interpolate(catalog.email.certification.unleveledLabels[vars.track], {
          org,
        })
      : interpolate(catalog.email.certification.labels[vars.track], {
          org,
          level: vars.level,
        });
  const blocks = fill(copy, { certification });
  const [intro, ...rest] = blocks.paragraphs;
  const reason = vars.reason?.trim();
  return {
    ...blocks,
    greeting: greet(catalog, vars.displayName),
    paragraphs: [
      intro,
      ...(reason ? [`${copy.reasonLabel} ${reason}`] : []),
      ...rest,
    ],
    button: { label: copy.button, url: vars.uploadUrl },
  };
}

const BOOKING_FORMATS: Record<
  SupportedLanguage,
  [string, Intl.DateTimeFormatOptions]
> = {
  en: [
    'en-US',
    {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    },
  ],
  'zh-CN': ['zh-CN', { dateStyle: 'full', timeStyle: 'short' }],
};

type BookingKind = 'confirmed' | 'rescheduled' | 'cancelled' | 'reminder';
type BookingAudience = 'customer' | 'instructor';

function localized(
  en: string,
  zh: string | null | undefined,
  language: SupportedLanguage,
): string {
  const trimmed = zh?.trim();
  return language === 'zh-CN' && trimmed ? trimmed : en;
}

export function bookingTime(
  lesson: BookingLessonTime,
  language: SupportedLanguage,
): string {
  const [locale, options] = BOOKING_FORMATS[language];
  const format = new Intl.DateTimeFormat(locale, {
    ...options,
    timeZone: SCHOOL_TIME_ZONE,
  });
  return format.formatRange(new Date(lesson.startsAt), new Date(lesson.endsAt));
}

function bookingBlocks(
  catalog: MessageCatalog,
  copy: EmailCopy & { googleCalendarFinePrint?: string },
  audience: BookingAudience,
  vars: BookingEmailVars & { previous?: BookingLessonTime[] },
  language: SupportedLanguage,
  changes: string[] = [],
): EmailBlocks {
  const labels = catalog.email.booking.labels;
  const finePrint =
    (vars.onGoogleCalendar && copy.googleCalendarFinePrint) || copy.finePrint;
  const blocks = fill(
    { ...copy, finePrint },
    {
      lesson: localized(vars.lessonNameEn, vars.lessonNameZh, language),
      instructor: localized(
        vars.instructorNameEn,
        vars.instructorNameZh,
        language,
      ),
    },
  );
  const line = (lesson: BookingLessonTime) =>
    `• ${interpolate(labels.when, { time: bookingTime(lesson, language) })}`;
  const location = vars.location?.trim();
  const students = vars.customerNames.filter((n) => n.trim()).join(', ');
  const [intro, ...rest] = blocks.paragraphs;
  return {
    ...blocks,
    greeting: greet(catalog, vars.displayName),
    paragraphs: [
      intro,
      ...vars.lessons.map(line),
      ...(vars.previous?.length
        ? [labels.previously, ...vars.previous.map(line)]
        : []),
      ...changes,
      ...(audience === 'instructor' && students
        ? [`${labels.students} ${students}`]
        : []),
      ...(audience === 'customer'
        ? [
            `${labels.instructor} ${localized(vars.instructorNameEn, vars.instructorNameZh, language)}`,
          ]
        : []),
      ...(location ? [`${labels.location} ${location}`] : []),
      ...rest,
    ],
  };
}

function bookingTemplate<T extends EmailTemplate>(
  kind: BookingKind,
  audience: BookingAudience,
  sample: () => EmailTemplateVars[T],
): TemplateDefinition<T> {
  return {
    build: (catalog, vars, language) =>
      bookingBlocks(
        catalog,
        catalog.email.booking[kind][audience],
        audience,
        vars as BookingEmailVars & { previous?: BookingLessonTime[] },
        language,
      ),
    sample,
  };
}

function detailChangeLines(
  copy: EmailBookingDetailChangeCopy,
  { lessonType }: BookingDetailChanges,
  language: SupportedLanguage,
): string[] {
  return [
    ...(lessonType
      ? [
          interpolate(copy.lessonType, {
            previous: localized(
              lessonType.previousEn,
              lessonType.previousZh,
              language,
            ),
          }),
        ]
      : []),
  ];
}

function bookingUpdatedBlocks(
  catalog: MessageCatalog,
  vars: BookingUpdatedVars,
  language: SupportedLanguage,
): EmailBlocks {
  const copy = catalog.email.booking.updated.instructor;
  const { addedCustomers, removedCustomers } = vars.changes;
  const names = (list: string[]) =>
    list
      .map((n) => n.trim())
      .filter((n) => n)
      .join(', ');
  const added = names(addedCustomers);
  const removed = names(removedCustomers);
  const changes = [
    ...(added ? [interpolate(copy.added, { names: added })] : []),
    ...(removed ? [interpolate(copy.removed, { names: removed })] : []),
    ...detailChangeLines(copy, vars.changes, language),
  ];
  return bookingBlocks(catalog, copy, 'instructor', vars, language, changes);
}

function bookingCustomerUpdatedBlocks(
  catalog: MessageCatalog,
  vars: BookingCustomerUpdatedVars,
  language: SupportedLanguage,
): EmailBlocks {
  const copy = catalog.email.booking.updated.customer;
  const { instructor } = vars.changes;
  const previousInstructor = instructor
    ? localized(instructor.previousEn, instructor.previousZh, language).trim()
    : '';
  const changes = [
    ...detailChangeLines(copy, vars.changes, language),
    ...(instructor
      ? [
          interpolate(copy.instructor, {
            previous: previousInstructor || copy.notSet,
          }),
        ]
      : []),
  ];
  return bookingBlocks(catalog, copy, 'customer', vars, language, changes);
}

function sampleBooking(audience: BookingAudience): BookingEmailVars {
  return {
    displayName: audience === 'customer' ? 'Mei' : SAMPLE_NAME,
    lessonNameEn: 'Private lesson (1 hour)',
    lessonNameZh: '私教课（1小时）',
    instructorNameEn: SAMPLE_NAME,
    instructorNameZh: '林伟',
    customerNames: ['Mei Wang', 'Leo Chen'],
    location: 'Blue Mountain',
    lessons: [
      {
        startsAt: '2026-12-12T15:00:00.000Z',
        endsAt: '2026-12-12T16:00:00.000Z',
      },
      {
        startsAt: '2026-12-19T15:00:00.000Z',
        endsAt: '2026-12-19T16:00:00.000Z',
      },
    ],
  };
}

function sampleUpdate(): BookingUpdatedVars {
  const booking = sampleBooking('instructor');
  return {
    ...booking,
    lessons: booking.lessons.slice(0, 1),
    changes: {
      addedCustomers: ['Leo Chen'],
      removedCustomers: ['Ann Li'],
    },
  };
}

function sampleCustomerUpdate(): BookingCustomerUpdatedVars {
  const booking = sampleBooking('customer');
  return {
    ...booking,
    customerNames: [],
    lessons: booking.lessons.slice(0, 1),
    changes: {
      lessonType: { previousEn: 'Group 2h', previousZh: '小组课2小时' },
      instructor: { previousEn: 'Ben Zhao', previousZh: '赵本' },
    },
  };
}

function sampleReschedule(audience: BookingAudience) {
  return {
    ...sampleBooking(audience),
    lessons: [
      {
        startsAt: '2026-12-13T18:00:00.000Z',
        endsAt: '2026-12-13T19:00:00.000Z',
      },
    ],
    previous: [
      {
        startsAt: '2026-12-12T15:00:00.000Z',
        endsAt: '2026-12-12T16:00:00.000Z',
      },
    ],
  };
}

const SAMPLE_SUPABASE_URL = 'https://example.supabase.co';

function sampleVerifyUrl(context: SampleContext, type: string): string {
  const redirectTo = encodeURIComponent(`${context.portalUrl}/login`);
  return `${SAMPLE_SUPABASE_URL}/auth/v1/verify?token=sample-token-hash&type=${type}&redirect_to=${redirectTo}`;
}

/**
 * Every {@link EmailTemplate}: how its vars become content blocks (copy from
 * the i18n catalog, `email.*`) and the sample vars the admin preview uses.
 */
export const EMAIL_TEMPLATES: TemplateRegistry = {
  approved: {
    build: (catalog, vars) => {
      const copy = vars.nonAffiliated
        ? catalog.email.nonAffiliated.approved
        : catalog.email.approved;
      return {
        ...fill(copy, vars),
        greeting: greet(catalog, vars.displayName),
        button: { label: copy.button, url: vars.loginUrl },
      };
    },
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      loginUrl: `${portalUrl}/login`,
    }),
  },
  rejected: {
    build: (catalog, vars) => {
      const copy = vars.nonAffiliated
        ? catalog.email.nonAffiliated.rejected
        : catalog.email.rejected;
      const blocks = fill(copy, vars);
      const reason = vars.reason?.trim();
      return {
        ...blocks,
        greeting: greet(catalog, vars.displayName),
        paragraphs: [
          ...blocks.paragraphs,
          ...(reason ? [`${copy.reasonLabel} ${reason}`] : []),
          copy.closing,
        ],
      };
    },
    sample: () => ({
      displayName: SAMPLE_NAME,
      reason:
        'Please add your current CSIA or CASI certification so we can verify your level.',
    }),
  },
  deactivated: {
    build: (catalog, vars) => ({
      ...fill(
        vars.nonAffiliated
          ? catalog.email.nonAffiliated.deactivated
          : catalog.email.deactivated,
        vars,
      ),
      greeting: greet(catalog, vars.displayName),
    }),
    sample: () => ({ displayName: SAMPLE_NAME }),
  },
  reactivated: {
    build: (catalog, vars) => {
      const copy = vars.nonAffiliated
        ? catalog.email.nonAffiliated.reactivated
        : catalog.email.reactivated;
      return {
        ...fill(copy, vars),
        greeting: greet(catalog, vars.displayName),
        button: { label: copy.button, url: vars.loginUrl },
      };
    },
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      loginUrl: `${portalUrl}/login`,
    }),
  },
  'email_changed.old_address': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.emailChanged.oldAddress, vars),
      greeting: greet(catalog, vars.displayName),
    }),
    sample: () => ({
      displayName: SAMPLE_NAME,
      oldEmail: 'lin.wei@example.com',
      newEmail: 'lin.wei@example.org',
    }),
  },
  'email_changed.new_address': {
    build: (catalog, vars) => {
      const copy = catalog.email.emailChanged.newAddress;
      return {
        ...fill(copy, vars),
        greeting: greet(catalog, vars.displayName),
        button: { label: copy.button, url: vars.loginUrl },
      };
    },
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      newEmail: 'lin.wei@example.org',
      loginUrl: `${portalUrl}/login`,
    }),
  },
  'auth.confirm_signup': {
    build: (catalog, vars) => {
      const copy = catalog.email.auth.confirmSignup;
      return {
        ...fill(copy, vars),
        greeting: null,
        button: { label: copy.button, url: vars.confirmUrl },
        code: optionalCode(catalog, vars.code),
      };
    },
    sample: (context) => ({
      confirmUrl: sampleVerifyUrl(context, 'signup'),
    }),
  },
  'auth.recovery': {
    build: (catalog, vars) => {
      const copy = catalog.email.auth.recovery;
      return {
        ...fill(copy, vars),
        greeting: null,
        button: { label: copy.button, url: vars.resetUrl },
        code: optionalCode(catalog, vars.code),
      };
    },
    sample: (context) => ({
      resetUrl: sampleVerifyUrl(context, 'recovery'),
    }),
  },
  'auth.magic_link': {
    build: (catalog, vars) => {
      const copy = catalog.email.auth.magicLink;
      return {
        ...fill(copy, vars),
        greeting: null,
        button: { label: copy.button, url: vars.signInUrl },
        code: optionalCode(catalog, vars.code),
      };
    },
    sample: (context) => ({
      signInUrl: sampleVerifyUrl(context, 'magiclink'),
    }),
  },
  'auth.invite': {
    build: (catalog, vars) => {
      const copy = catalog.email.auth.invite;
      return {
        ...fill(copy, vars),
        greeting: null,
        button: { label: copy.button, url: vars.acceptUrl },
      };
    },
    sample: (context) => ({ acceptUrl: sampleVerifyUrl(context, 'invite') }),
  },
  'auth.email_change': {
    build: (catalog, vars) => {
      const copy = catalog.email.auth.emailChange;
      return {
        ...fill(copy, vars),
        greeting: null,
        button: { label: copy.button, url: vars.confirmUrl },
        code: optionalCode(catalog, vars.code),
      };
    },
    sample: (context) => ({
      confirmUrl: sampleVerifyUrl(context, 'email_change'),
      newEmail: 'lin.wei@example.com',
    }),
  },
  'auth.reauthentication': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.reauthentication, vars),
      greeting: null,
      code: { label: null, value: vars.code },
    }),
    sample: () => ({ code: SAMPLE_CODE }),
  },
  'auth.password_changed': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.passwordChanged, vars),
      greeting: null,
    }),
    sample: () => ({}),
  },
  'auth.email_changed': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.emailChanged, vars),
      greeting: null,
    }),
    sample: () => ({
      oldEmail: 'lin.wei@example.com',
      newEmail: 'lin.wei@example.org',
    }),
  },
  'auth.phone_changed': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.phoneChanged, vars),
      greeting: null,
    }),
    sample: () => ({}),
  },
  'auth.identity_linked': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.identityLinked, vars),
      greeting: null,
    }),
    sample: () => ({ provider: 'google' }),
  },
  'auth.identity_unlinked': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.identityUnlinked, vars),
      greeting: null,
    }),
    sample: () => ({ provider: 'google' }),
  },
  'auth.mfa_enrolled': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.mfaEnrolled, vars),
      greeting: null,
    }),
    sample: () => ({ factorType: 'totp' }),
  },
  'auth.mfa_unenrolled': {
    build: (catalog, vars) => ({
      ...fill(catalog.email.auth.mfaUnenrolled, vars),
      greeting: null,
    }),
    sample: () => ({ factorType: 'totp' }),
  },
  'auth.generic': {
    build: (catalog, vars) => {
      const copy = catalog.email.auth.generic;
      const blocks = fill(copy, vars);
      const url = vars.actionUrl?.trim();
      if (!url) {
        return { ...blocks, greeting: null };
      }
      return {
        ...blocks,
        greeting: null,
        paragraphs: [...blocks.paragraphs, copy.linkParagraph],
        button: { label: copy.button, url },
      };
    },
    sample: (context) => ({
      actionUrl: sampleVerifyUrl(context, 'signup'),
    }),
  },
  'invite.season': {
    build: (catalog, vars) => {
      const copy = catalog.email.invite.season;
      return {
        ...fill(copy, vars),
        greeting: greet(catalog, vars.displayName),
        button: { label: copy.button, url: vars.activateUrl },
      };
    },
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      season: SAMPLE_SEASON,
      activateUrl: `${portalUrl}/activate?t=sample-token`,
      validDays: SAMPLE_VALID_DAYS,
    }),
  },
  'invite.reminder': {
    build: (catalog, vars) => {
      const copy = catalog.email.invite.reminder;
      return {
        ...fill(copy, vars),
        greeting: greet(catalog, vars.displayName),
        button: { label: copy.button, url: vars.activateUrl },
      };
    },
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      season: SAMPLE_SEASON,
      activateUrl: `${portalUrl}/activate?t=sample-token`,
      validDays: SAMPLE_VALID_DAYS,
    }),
  },
  'certification.expiring': {
    build: (catalog, vars) =>
      certificationExpiryBlocks(
        catalog,
        vars.nonAffiliated
          ? catalog.email.nonAffiliated.certificationExpiring
          : catalog.email.certification.expiring,
        vars,
      ),
    sample: sampleCertificationExpiry,
  },
  'certification.expired': {
    build: (catalog, vars) =>
      certificationExpiryBlocks(
        catalog,
        vars.nonAffiliated
          ? catalog.email.nonAffiliated.certificationExpired
          : catalog.email.certification.expired,
        vars,
      ),
    sample: sampleCertificationExpiry,
  },
  'certification.rejected': {
    build: certificationRejectedBlocks,
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      org: 'csia',
      track: 'regular',
      level: 2,
      reason: 'The photo is blurry; please upload a clear scan of the card.',
      uploadUrl: `${portalUrl}/onboarding`,
    }),
  },
  'admin.instructor_pending': {
    build: (catalog, vars) => {
      const copy = catalog.email.admin.instructorPending;
      return {
        ...fill(copy, {
          ...vars,
          instructorType:
            catalog.email.admin.instructorTypes[
              vars.instructorType ?? 'affiliated'
            ],
        }),
        greeting: greet(catalog),
        button: { label: copy.button, url: vars.reviewUrl },
      };
    },
    sample: ({ portalUrl }) => ({
      instructorEmail: 'lin.wei@example.com',
      reviewUrl: `${portalUrl}/admin/instructors/3f6c2a9e-8d41-4b7a-9c55-2e1f0b7d4a10`,
    }),
  },
  'documents.assigned': {
    build: (catalog, vars, language) =>
      documentList(
        catalog,
        vars.nonAffiliated
          ? vars.approved
            ? catalog.email.nonAffiliated.documentsAssignedOnApproval
            : catalog.email.nonAffiliated.documentsAssigned
          : vars.approved
            ? catalog.email.documents.assignedOnApproval
            : catalog.email.documents.assigned,
        vars,
        language,
      ),
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      documents: SAMPLE_DOCUMENTS,
      onboardingUrl: `${portalUrl}/onboarding`,
    }),
  },
  'documents.reminder': {
    build: (catalog, vars, language) =>
      documentList(
        catalog,
        vars.nonAffiliated
          ? catalog.email.nonAffiliated.documentsReminder
          : catalog.email.documents.reminder,
        vars,
        language,
      ),
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      documents: SAMPLE_DOCUMENTS,
      onboardingUrl: `${portalUrl}/onboarding`,
    }),
  },
  'documents.completed': {
    build: (catalog, vars, language) => {
      const copy = catalog.email.documents.completed;
      const url = vars.onboardingUrl?.trim();
      const blocks = fill(copy, {
        title: documentTitle(vars.document, language),
      });
      return {
        ...blocks,
        greeting: greet(catalog, vars.displayName),
        fingerprint: { label: copy.fingerprintLabel, value: vars.sha256 },
        ...(url ? { button: { label: copy.button, url } } : {}),
      };
    },
    sample: ({ portalUrl }) => ({
      displayName: SAMPLE_NAME,
      document: SAMPLE_DOCUMENTS[0],
      sha256: SAMPLE_SHA256,
      onboardingUrl: `${portalUrl}/onboarding`,
    }),
  },
  'booking.confirmed.customer': bookingTemplate('confirmed', 'customer', () =>
    sampleBooking('customer'),
  ),
  'booking.confirmed.instructor': bookingTemplate(
    'confirmed',
    'instructor',
    () => sampleBooking('instructor'),
  ),
  'booking.rescheduled.customer': bookingTemplate(
    'rescheduled',
    'customer',
    () => sampleReschedule('customer'),
  ),
  'booking.rescheduled.instructor': bookingTemplate(
    'rescheduled',
    'instructor',
    () => sampleReschedule('instructor'),
  ),
  'booking.updated.customer': {
    build: bookingCustomerUpdatedBlocks,
    sample: sampleCustomerUpdate,
  },
  'booking.updated.instructor': {
    build: bookingUpdatedBlocks,
    sample: sampleUpdate,
  },
  'booking.cancelled.customer': bookingTemplate('cancelled', 'customer', () =>
    sampleBooking('customer'),
  ),
  'booking.cancelled.instructor': bookingTemplate(
    'cancelled',
    'instructor',
    () => sampleBooking('instructor'),
  ),
  'booking.reminder.customer': bookingTemplate('reminder', 'customer', () => ({
    ...sampleBooking('customer'),
    customerNames: [],
    lessons: sampleBooking('customer').lessons.slice(0, 1),
  })),
  'booking.reminder.instructor': bookingTemplate(
    'reminder',
    'instructor',
    () => ({
      ...sampleBooking('instructor'),
      lessons: sampleBooking('instructor').lessons.slice(0, 1),
    }),
  ),
};

/** Every template name, in registry order. */
export const EMAIL_TEMPLATE_NAMES = Object.keys(
  EMAIL_TEMPLATES,
) as EmailTemplate[];

export function isEmailTemplate(value: string): value is EmailTemplate {
  return Object.hasOwn(EMAIL_TEMPLATES, value);
}
