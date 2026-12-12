import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SeasonsService } from '../seasons/seasons.service';
import { DocumentSubjectsRepository } from './document-subjects.repository';
import { EmploymentLetterIssuesRepository } from './employment-letter-issues.repository';
import type { DocumentInstructorRow } from './documents.types';
import {
  decodeLetterSignature,
  fillEmploymentLetter,
  readEmploymentLetterTemplate,
  renderEmploymentLetter,
} from './employment-letter-pdf';
import { documentReference, ISSUER } from './letterhead';
import {
  INSTRUCTOR_PROFILE_NOT_FOUND,
  MeDocumentsService,
} from './me-documents.service';
import { PdfWorkQueue } from './pdf-work-queue';
import {
  type VerifiedCertification,
  verifiedCertifications,
} from './verified-certifications';

export const EMPLOYMENT_LETTER_FLAG = 'EMPLOYMENT_LETTER_ENABLED';
export const EMPLOYMENT_LETTER_DISABLED =
  'Letters of engagement are not available yet';
export const EMPLOYMENT_LETTER_NOT_ELIGIBLE =
  'Letters of engagement are only available to approved, active instructors';
export const LEGAL_NAME_REQUIRED =
  'Add your legal first and last name to your profile to get a letter of engagement';
export const ONBOARDING_INCOMPLETE =
  'Finish your onboarding documents and certificates to request this';
export const REFERENCE_SECRET = 'SUPABASE_SECRET_KEY';
export const LETTER_SIGNATURE = 'LETTER_SIGNATURE_PNG';
export const LETTER_SIGNATURE_INVALID =
  'The letter signature is not configured correctly';
export const LETTER_LIMIT_REACHED =
  'You have used both letters for this season';
export const LETTERS_PER_SEASON = 2;
export const NO_SEASON_KEY = 'no-season';

export type EmploymentLetterState =
  | 'disabled'
  | 'not_eligible'
  | 'onboarding_incomplete'
  | 'legal_name_missing'
  | 'limit_reached'
  | 'ready';

export interface EmploymentLetterUsage {
  lettersRemaining: number;
  issuedToday: boolean;
}

export interface EmploymentLetterStatus extends EmploymentLetterUsage {
  state: EmploymentLetterState;
  legalName: string | null;
  certifications: string[];
  lettersPerSeason: number;
}

export type InstructorEligibility =
  | {
      state: 'ready';
      instructor: DocumentInstructorRow;
      legalName: string;
      certifications: VerifiedCertification[];
    }
  | {
      state: 'legal_name_missing';
      instructor: DocumentInstructorRow;
      legalName: null;
      certifications: VerifiedCertification[];
    }
  | {
      state: 'disabled' | 'not_eligible' | 'onboarding_incomplete';
      legalName: null;
    };

export interface EmploymentLetterFile {
  filename: string;
  bytes: Uint8Array;
}

const LONG_DATE = new Intl.DateTimeFormat('en-CA', {
  dateStyle: 'long',
  timeZone: 'UTC',
});

export function longDate(isoDate: string): string {
  return LONG_DATE.format(new Date(`${isoDate}T00:00:00Z`));
}

export function strictLegalName(
  row: Pick<DocumentInstructorRow, 'first_name' | 'last_name'>,
): string | null {
  const first = row.first_name?.trim();
  const last = row.last_name?.trim();
  return first && last ? `${first} ${last}` : null;
}

export function certificationsParagraph(
  legalName: string,
  certifications: readonly VerifiedCertification[],
): string {
  if (certifications.length === 0) {
    return '';
  }
  const plural = certifications.length > 1 ? 's' : '';
  return [
    `${legalName} holds the following certification${plural}, verified by ${ISSUER.legalName} against the certificate${plural} on file:`,
    ...certifications.map(
      (cert) =>
        `${cert.label} (${cert.discipline} instructor), valid until ${longDate(cert.validUntil)}`,
    ),
  ].join('\n');
}

@Injectable()
export class EmploymentLetterService {
  private readonly logger = new Logger(EmploymentLetterService.name);
  private signatureBytes: Promise<Uint8Array | null> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly subjects: DocumentSubjectsRepository,
    private readonly seasons: SeasonsService,
    private readonly pdfQueue: PdfWorkQueue,
    private readonly onboarding: MeDocumentsService,
    private readonly issues: EmploymentLetterIssuesRepository,
  ) {}

  isEnabled(): boolean {
    return this.config.get<string>(EMPLOYMENT_LETTER_FLAG)?.trim() === 'true';
  }

  async eligibility(authUserId: string): Promise<InstructorEligibility> {
    if (!this.isEnabled()) {
      return { state: 'disabled', legalName: null };
    }
    const instructor = await this.findInstructor(authUserId);
    if (!instructor.is_active || instructor.approval_status !== 'approved') {
      return { state: 'not_eligible', legalName: null };
    }
    const today = this.seasons.today();
    const lock = await this.onboarding.onboardingLockFor(instructor, today);
    if (lock !== null) {
      return { state: 'onboarding_incomplete', legalName: null };
    }
    const certifications = await this.verifiedCertifications(
      instructor.id,
      today,
    );
    if (certifications.length === 0) {
      return { state: 'onboarding_incomplete', legalName: null };
    }
    const legalName = strictLegalName(instructor);
    return legalName
      ? { state: 'ready', instructor, legalName, certifications }
      : {
          state: 'legal_name_missing',
          instructor,
          legalName: null,
          certifications,
        };
  }

  async status(authUserId: string): Promise<EmploymentLetterStatus> {
    const eligibility = await this.eligibility(authUserId);
    const certifications =
      'certifications' in eligibility ? eligibility.certifications : [];
    const usage =
      'instructor' in eligibility
        ? await this.usage(eligibility.instructor.id)
        : { lettersRemaining: LETTERS_PER_SEASON, issuedToday: false };
    const limitReached =
      eligibility.state === 'ready' &&
      usage.lettersRemaining === 0 &&
      !usage.issuedToday;
    return {
      state: limitReached ? 'limit_reached' : eligibility.state,
      legalName: eligibility.legalName,
      certifications: certifications.map((cert) => cert.label),
      lettersPerSeason: LETTERS_PER_SEASON,
      ...usage,
    };
  }

  async verifiedCertifications(
    instructorId: string,
    today: string,
  ): Promise<VerifiedCertification[]> {
    const uploads = await this.subjects.listCertificationUploads(instructorId);
    return verifiedCertifications(uploads, today);
  }

  referenceSecret(): string {
    return this.config.getOrThrow<string>(REFERENCE_SECRET);
  }

  async generate(authUserId: string): Promise<EmploymentLetterFile> {
    const eligibility = await this.eligibility(authUserId);
    switch (eligibility.state) {
      case 'disabled':
        throw new NotFoundException(EMPLOYMENT_LETTER_DISABLED);
      case 'not_eligible':
        throw new ForbiddenException(EMPLOYMENT_LETTER_NOT_ELIGIBLE);
      case 'onboarding_incomplete':
        throw new ForbiddenException(ONBOARDING_INCOMPLETE);
      case 'legal_name_missing':
        throw new ConflictException(LEGAL_NAME_REQUIRED);
    }
    const { instructor, legalName, certifications } = eligibility;
    const today = this.seasons.today();
    const [season, signature] = await Promise.all([
      this.seasons.current(),
      this.signature(),
    ]);
    const reference = documentReference(
      this.referenceSecret(),
      'SSL',
      today,
      instructor.id,
    );
    const issue = await this.issues.issue(
      {
        instructorId: instructor.id,
        seasonKey: season?.key ?? NO_SEASON_KEY,
        issuedOn: today,
        reference,
      },
      LETTERS_PER_SEASON,
    );
    if (!issue.allowed) {
      throw new HttpException(
        LETTER_LIMIT_REACHED,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const text = fillEmploymentLetter(await readEmploymentLetterTemplate(), {
      legal_name: legalName,
      issue_date: longDate(today),
      reference,
      season: season?.key ?? '—',
      season_start: season ? longDate(season.starts_on) : '—',
      season_end: season ? longDate(season.ends_on) : '—',
      email: instructor.email,
      certifications: certificationsParagraph(legalName, certifications),
    });
    const bytes = await this.pdfQueue.run(() =>
      renderEmploymentLetter(text, reference, signature),
    );
    return { filename: `letter-of-engagement-${today}.pdf`, bytes };
  }

  private async usage(instructorId: string): Promise<EmploymentLetterUsage> {
    const season = await this.seasons.current();
    const dates = await this.issues.issuedDates(
      instructorId,
      season?.key ?? NO_SEASON_KEY,
    );
    return {
      lettersRemaining: Math.max(LETTERS_PER_SEASON - dates.length, 0),
      issuedToday: dates.includes(this.seasons.today()),
    };
  }

  private async signature(): Promise<Uint8Array | null> {
    this.signatureBytes ??= decodeLetterSignature(
      this.config.get<string>(LETTER_SIGNATURE),
    );
    try {
      return await this.signatureBytes;
    } catch (err) {
      this.logger.error(
        `${LETTER_SIGNATURE} is invalid: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new InternalServerErrorException(LETTER_SIGNATURE_INVALID);
    }
  }

  private async findInstructor(
    authUserId: string,
  ): Promise<DocumentInstructorRow> {
    const instructor = await this.subjects.findInstructorByAuthUser(authUserId);
    if (!instructor) {
      throw new NotFoundException(INSTRUCTOR_PROFILE_NOT_FOUND);
    }
    return instructor;
  }
}
