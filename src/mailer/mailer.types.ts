import type { SupportedLanguage } from '../i18n';

/**
 * Language an email is rendered in. `bilingual` renders the en block, a
 * divider, then the zh-CN block, with a `"<en> / <zh>"` subject. It is used when
 * the recipient has no instructor row (and so no `preferred_language`).
 */
export type EmailLanguage = SupportedLanguage | 'bilingual';

export const EMAIL_LANGUAGES: readonly EmailLanguage[] = [
  'en',
  'zh-CN',
  'bilingual',
];

/** Every transactional email the API can send. */
export type EmailTemplate =
  | 'approved'
  | 'rejected'
  | 'deactivated'
  | 'reactivated'
  | 'email_changed.old_address'
  | 'email_changed.new_address'
  | 'auth.confirm_signup'
  | 'auth.recovery'
  | 'auth.magic_link'
  | 'auth.invite'
  | 'auth.email_change'
  | 'auth.reauthentication'
  | 'auth.password_changed'
  | 'auth.email_changed'
  | 'auth.phone_changed'
  | 'auth.identity_linked'
  | 'auth.identity_unlinked'
  | 'auth.mfa_enrolled'
  | 'auth.mfa_unenrolled'
  | 'auth.generic'
  | 'invite.season'
  | 'invite.reminder'
  | 'certification.expiring'
  | 'certification.expired'
  | 'certification.rejected'
  | 'admin.instructor_pending'
  | 'documents.assigned'
  | 'documents.reminder'
  | 'documents.completed'
  | 'booking.confirmed.customer'
  | 'booking.confirmed.instructor'
  | 'booking.rescheduled.customer'
  | 'booking.rescheduled.instructor'
  | 'booking.updated.customer'
  | 'booking.updated.instructor'
  | 'booking.cancelled.customer'
  | 'booking.cancelled.instructor'
  | 'booking.reminder.customer'
  | 'booking.reminder.instructor';

interface GreetingVars {
  /** Recipient's display name for the greeting; omitted or blank → "Hi there". */
  displayName?: string | null;
}

interface InstructorTypeVars {
  nonAffiliated?: boolean;
}

interface InviteVars extends GreetingVars {
  /** Season label shown in copy, e.g. `2026/27`. */
  season: string;
  activateUrl: string;
  validDays: number;
}

/** A document title in both languages; zh-CN emails fall back to `titleEn`. */
export interface EmailDocumentTitle {
  titleEn: string;
  titleZh?: string | null;
  kind?: 'sign' | 'read';
}

interface DocumentListVars extends GreetingVars, InstructorTypeVars {
  documents: EmailDocumentTitle[];
  onboardingUrl: string;
}

interface CertificationExpiryVars extends GreetingVars, InstructorTypeVars {
  org: 'csia' | 'casi';
  track: 'regular' | 'park' | 'carving';
  level: number;
  /** Last valid day, YYYY-MM-DD. */
  validUntil: string;
  uploadUrl: string;
}

interface CertificationRejectedVars extends GreetingVars {
  org: 'csia' | 'casi';
  track: 'regular' | 'park' | 'carving';
  level: number | null;
  reason?: string | null;
  uploadUrl: string;
}

export interface BookingLessonTime {
  startsAt: string;
  endsAt: string;
}

export interface BookingEmailVars extends GreetingVars {
  lessonNameEn: string;
  lessonNameZh?: string | null;
  instructorNameEn: string;
  instructorNameZh?: string | null;
  customerNames: string[];
  location?: string | null;
  lessons: BookingLessonTime[];
  onGoogleCalendar?: boolean;
}

export interface BookingRescheduledVars extends BookingEmailVars {
  previous: BookingLessonTime[];
}

export interface BookingDetailChanges {
  lessonType?: { previousEn: string; previousZh: string | null };
}

export interface BookingUpdateChanges extends BookingDetailChanges {
  addedCustomers: string[];
  removedCustomers: string[];
}

export interface BookingCustomerUpdateChanges extends BookingDetailChanges {
  instructor?: { previousEn: string; previousZh: string | null };
}

export interface BookingUpdatedVars extends BookingEmailVars {
  changes: BookingUpdateChanges;
}

export interface BookingCustomerUpdatedVars extends BookingEmailVars {
  changes: BookingCustomerUpdateChanges;
}

/** Variables each template needs, keyed by template. */
export interface EmailTemplateVars {
  approved: GreetingVars & InstructorTypeVars & { loginUrl: string };
  rejected: GreetingVars & InstructorTypeVars & { reason?: string | null };
  deactivated: GreetingVars & InstructorTypeVars;
  reactivated: GreetingVars & InstructorTypeVars & { loginUrl: string };
  'email_changed.old_address': GreetingVars & {
    oldEmail: string;
    newEmail: string;
  };
  'email_changed.new_address': GreetingVars & {
    newEmail: string;
    loginUrl: string;
  };
  'auth.confirm_signup': { confirmUrl: string; code?: string | null };
  'auth.recovery': { resetUrl: string; code?: string | null };
  'auth.magic_link': { signInUrl: string; code?: string | null };
  'auth.invite': { acceptUrl: string };
  'auth.email_change': {
    confirmUrl: string;
    newEmail: string;
    code?: string | null;
  };
  'auth.reauthentication': { code: string };
  'auth.password_changed': Record<string, never>;
  'auth.email_changed': { oldEmail: string; newEmail: string };
  'auth.phone_changed': Record<string, never>;
  'auth.identity_linked': { provider: string };
  'auth.identity_unlinked': { provider: string };
  'auth.mfa_enrolled': { factorType: string };
  'auth.mfa_unenrolled': { factorType: string };
  'auth.generic': { actionUrl?: string | null };
  'invite.season': InviteVars;
  'invite.reminder': InviteVars;
  'certification.expiring': CertificationExpiryVars;
  'certification.expired': CertificationExpiryVars;
  'certification.rejected': CertificationRejectedVars;
  'admin.instructor_pending': {
    instructorEmail: string;
    reviewUrl: string;
    instructorType?: 'affiliated' | 'non_affiliated';
  };
  'documents.assigned': DocumentListVars & {
    /** Sent on admin approval: opens with the approval instead of the plain intro. */
    approved?: boolean;
  };
  'documents.reminder': DocumentListVars;
  'documents.completed': GreetingVars & {
    document: EmailDocumentTitle;
    /** SHA-256 (hex) of the attached signed PDF. */
    sha256: string;
    /** Portal link for instructors; omitted for recipients without a login. */
    onboardingUrl?: string | null;
  };
  'booking.confirmed.customer': BookingEmailVars;
  'booking.confirmed.instructor': BookingEmailVars;
  'booking.rescheduled.customer': BookingRescheduledVars;
  'booking.rescheduled.instructor': BookingRescheduledVars;
  'booking.updated.customer': BookingCustomerUpdatedVars;
  'booking.updated.instructor': BookingUpdatedVars;
  'booking.cancelled.customer': BookingEmailVars;
  'booking.cancelled.instructor': BookingEmailVars;
  'booking.reminder.customer': BookingEmailVars;
  'booking.reminder.instructor': BookingEmailVars;
}

/**
 * `background`: retries, never throws, resolves to the outcome (callers `void`
 * it). `sync`: retries, then throws {@link EmailDeliveryError} when the email
 * was not sent — for callers where a user is waiting on the email.
 */
export type SendMode = 'background' | 'sync';

export interface SendEmailRequest<T extends EmailTemplate = EmailTemplate> {
  template: T;
  to: string;
  language: EmailLanguage;
  vars: EmailTemplateVars[T];
  mode: SendMode;
  instructorId?: string | null;
  authUserId?: string | null;
  /** Extra non-secret context stored on the `email_log` row. */
  metadata?: Record<string, unknown>;
  /** Provider idempotency key: repeats of the same key within 24 h send once. */
  idempotencyKey?: string;
  /** Files attached to the email; at most {@link MAX_ATTACHMENT_BYTES} in total. */
  attachments?: EmailAttachment[];
}

/** A file attached to an email. */
export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

/**
 * Total attachment size allowed per email, before base64. Resend caps an email
 * at 40 MB after base64 encoding, which inflates content by a third.
 */
export const MAX_ATTACHMENT_BYTES = 30 * 1024 * 1024;

/** Result of a send (for callers / tests / observability). */
export type SendOutcome = 'sent' | 'skipped' | 'failed';

/** Thrown by `MailerService.send` in `sync` mode when the email was not sent. */
export class EmailDeliveryError extends Error {
  constructor(
    readonly outcome: Exclude<SendOutcome, 'sent'>,
    message: string,
  ) {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

export class EmailRateLimitError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | null,
  ) {
    super(message);
    this.name = 'EmailRateLimitError';
  }
}

/** A fully-rendered email ready to hand to the {@link EmailSender}. */
export interface EmailMessage {
  to: string;
  subject: string;
  /** HTML body; omitted for a plain-text email. */
  html?: string;
  /** Plain-text body, or the alternative to `html`. */
  text: string;
  contentLanguage?: string;
  /** Overrides the sender's default From mailbox. */
  from?: string;
  /** Overrides the sender's default Reply-To address. */
  replyTo?: string;
  /** Sent as the provider's `Idempotency-Key` header when set. */
  idempotencyKey?: string;
  /** Abort the provider request after this many milliseconds. */
  timeoutMs?: number;
  attachments?: EmailAttachment[];
}

/** Email content before it is addressed. */
export type EmailContent = Omit<
  EmailMessage,
  'to' | 'from' | 'replyTo' | 'idempotencyKey' | 'attachments'
>;

export type RenderedEmail = EmailContent & { html: string };

export interface PlainTextEmailRequest {
  kind: string;
  to: string;
  subject: string;
  text: string;
  metadata?: Record<string, unknown>;
}
