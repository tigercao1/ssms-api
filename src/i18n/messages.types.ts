/**
 * Shape of a UI/API message catalog (one per shipped language).
 *
 * v1 ships `en` (source of truth, see `en/`) and `zh-CN` (`zh-CN/`). Both files
 * are typed as {@link MessageCatalog}, so TypeScript guarantees zh-CN mirrors
 * every English key at compile time (satisfies T9.2 acceptance). Missing keys
 * fall back to English at runtime via the loader (see `index.ts`).
 *
 * Scope (per PORTAL_I18N_PLAN.md): instructor-portal UI strings + API error
 * messages returned to authenticated users, plus transactional notification copy
 * consumed by the Notifications module (T8.2). It does NOT cover reference-data
 * labels or public-API responses — those use the `key` + fallback pattern
 * documented in LOCALIZATION_EXAMPLE.md / LOCALIZATION_STRATEGY.md.
 */
export interface MessageCatalog {
  /** Generic, app-wide strings (brand, shared buttons, shared statuses). */
  common: CommonMessages;
  /** Auth / login / verification flow copy. */
  auth: AuthMessages;
  /** Instructor profile screen copy. */
  profile: ProfileMessages;
  /** Stable API/validation error messages keyed by error code. */
  error: ErrorMessages;
  /** Form validation copy (interpolation tokens in `{braces}`). */
  validation: ValidationMessages;
  /** Empty-state copy for lists/sections. */
  emptyState: EmptyStateMessages;
  /**
   * Transactional email copy (`email.*`), one block per `EmailTemplate` plus
   * the shared layout strings. Consumed by the mailer's template registry
   * (`src/mailer/templates`). `{token}` placeholders are filled from the
   * template's vars.
   */
  email: EmailMessages;
}

export interface CommonMessages {
  appName: string;
  portal: string;
  loading: string;
  save: string;
  cancel: string;
  edit: string;
  delete: string;
  confirm: string;
  back: string;
  next: string;
  submit: string;
  search: string;
  yes: string;
  no: string;
  /** Language switcher labels. */
  language: string;
  languageEnglish: string;
  languageChinese: string;
  /** Shared instructor status labels (UI display of approval_status). */
  statusPending: string;
  statusApproved: string;
  statusRejected: string;
  statusDeactivated: string;
}

export interface AuthMessages {
  signInTitle: string;
  signUpTitle: string;
  emailLabel: string;
  passwordLabel: string;
  signInButton: string;
  signUpButton: string;
  signOut: string;
  forgotPassword: string;
  verifyEmailTitle: string;
  verifyEmailBody: string;
  resendVerification: string;
  emailNotVerified: string;
}

export interface ProfileMessages {
  title: string;
  displayName: string;
  bio: string;
  bioPlaceholder: string;
  preferredLanguage: string;
  dateOfBirth: string;
  certifications: string;
  disciplines: string;
  teachingLocations: string;
  courseLevels: string;
  photo: string;
  uploadPhoto: string;
  saveSuccess: string;
  saveError: string;
}

export interface ErrorMessages {
  /** error.unauthorized */
  unauthorized: string;
  /** error.forbidden */
  forbidden: string;
  /** error.notFound */
  notFound: string;
  /** error.validation (generic 400) */
  validation: string;
  /** error.conflict */
  conflict: string;
  /** error.rateLimited */
  rateLimited: string;
  /** error.internal (500) */
  internal: string;
  /** error.emailNotVerified */
  emailNotVerified: string;
  /** error.profileNotApproved */
  profileNotApproved: string;
}

export interface ValidationMessages {
  required: string;
  email: string;
  /** Uses `{min}`. */
  minLength: string;
  /** Uses `{max}`. */
  maxLength: string;
  invalidDate: string;
  invalidLanguage: string;
  invalidUuid: string;
}

export interface EmptyStateMessages {
  noCertifications: string;
  noDisciplines: string;
  noLocations: string;
  noResults: string;
}

export interface EmailMessages {
  layout: EmailLayoutCopy;
  approved: EmailButtonCopy;
  rejected: EmailRejectedCopy;
  deactivated: EmailCopy;
  reactivated: EmailButtonCopy;
  emailChanged: {
    oldAddress: EmailCopy;
    newAddress: EmailButtonCopy;
  };
  auth: {
    confirmSignup: EmailButtonCopy;
    recovery: EmailButtonCopy;
    magicLink: EmailButtonCopy;
    invite: EmailButtonCopy;
    emailChange: EmailButtonCopy;
    reauthentication: EmailCopy;
    passwordChanged: EmailCopy;
    emailChanged: EmailCopy;
    phoneChanged: EmailCopy;
    identityLinked: EmailCopy;
    identityUnlinked: EmailCopy;
    mfaEnrolled: EmailCopy;
    mfaUnenrolled: EmailCopy;
    generic: EmailGenericCopy;
  };
  invite: {
    season: EmailButtonCopy;
    reminder: EmailButtonCopy;
  };
  certification: {
    /** Certification name per track; uses `{org}` and `{level}`. */
    labels: { regular: string; park: string; carving: string };
    unleveledLabels: { regular: string; park: string; carving: string };
    expiring: EmailButtonCopy;
    expired: EmailButtonCopy;
    rejected: EmailCertificationRejectedCopy;
  };
  admin: {
    /** Uses `{instructorEmail}` and `{instructorType}`. */
    instructorPending: EmailButtonCopy;
    instructorTypes: { affiliated: string; non_affiliated: string };
  };
  /** The same emails for a non-affiliated instructor, who does not teach for the club. */
  nonAffiliated: {
    approved: EmailButtonCopy;
    rejected: EmailRejectedCopy;
    deactivated: EmailCopy;
    reactivated: EmailButtonCopy;
    documentsAssigned: EmailButtonCopy;
    documentsAssignedOnApproval: EmailButtonCopy;
    documentsReminder: EmailButtonCopy;
    certificationExpiring: EmailButtonCopy;
    certificationExpired: EmailButtonCopy;
  };
  documents: {
    /** The first paragraph introduces the document list; `{count}` = documents. */
    assigned: EmailButtonCopy;
    /** `assigned` when sent on admin approval; `{count}` = documents. */
    assignedOnApproval: EmailButtonCopy;
    /** The first paragraph introduces the document list; `{count}` = documents. */
    reminder: EmailButtonCopy;
    /** Uses `{title}`; the button (portal link) is shown to instructors only. */
    completed: EmailDocumentCompletedCopy;
    listItem: string;
    kinds: { sign: string; read: string };
  };
  booking: {
    labels: EmailBookingLabels;
    confirmed: EmailBookingAudienceCopy;
    rescheduled: EmailBookingAudienceCopy;
    updated: {
      customer: EmailBookingCustomerUpdatedCopy;
      instructor: EmailBookingUpdatedCopy;
    };
    cancelled: EmailBookingAudienceCopy;
    reminder: EmailBookingAudienceCopy<EmailCopy>;
  };
}

export interface EmailBookingAudienceCopy<
  Instructor extends EmailCopy = EmailBookingInstructorCopy,
> {
  customer: EmailCopy;
  instructor: Instructor;
}

export interface EmailBookingInstructorCopy extends EmailCopy {
  googleCalendarFinePrint: string;
}

/** Change lines use `{names}` (added, removed) and `{previous}` (lessonType, instructor). */
export interface EmailBookingDetailChangeCopy extends EmailCopy {
  lessonType: string;
}

export interface EmailBookingUpdatedCopy
  extends EmailBookingDetailChangeCopy, EmailBookingInstructorCopy {
  added: string;
  removed: string;
}

export interface EmailBookingCustomerUpdatedCopy extends EmailBookingDetailChangeCopy {
  instructor: string;
  notSet: string;
}

export interface EmailBookingLabels {
  when: string;
  instructor: string;
  students: string;
  location: string;
  previously: string;
}

/** Strings shared by every email: greeting, sign-off, footer, link fallbacks. */
export interface EmailLayoutCopy {
  /** Uses `{name}`. */
  greeting: string;
  greetingNoName: string;
  signoffLead: string;
  signoffTeam: string;
  buttonFallback: string;
  /** Plain-text form of the button; uses `{label}` and `{url}`. */
  buttonLine: string;
  codeLabel: string;
  footerClub: string;
  footerQuestions: string;
}

/** Copy for one email: subject, inbox preview line, heading, body, fine print. */
export interface EmailCopy {
  subject: string;
  preheader: string;
  heading: string;
  paragraphs: string[];
  finePrint: string;
}

export interface EmailButtonCopy extends EmailCopy {
  button: string;
}

export interface EmailCertificationRejectedCopy extends EmailButtonCopy {
  reasonLabel: string;
}

export interface EmailGenericCopy extends EmailButtonCopy {
  /** Shown above the button, only when the email has a link. */
  linkParagraph: string;
}

export interface EmailDocumentCompletedCopy extends EmailButtonCopy {
  /** Label above the signed PDF's SHA-256. */
  fingerprintLabel: string;
}

export interface EmailRejectedCopy extends EmailCopy {
  reasonLabel: string;
  closing: string;
}

/** Languages shipped in v1. Mirrors the instructor profile `preferred_language`. */
export type SupportedLanguage = 'en' | 'zh-CN';

/** Default language when an instructor has no `preferred_language`. */
export const DEFAULT_LANGUAGE: SupportedLanguage = 'en';
