import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { BIO_TRANSLATOR } from '../bio-translation/bio-translator.interface';
import type { BioTranslator } from '../bio-translation/bio-translator.interface';
import { resolveEmailLanguage } from '../mailer/email-language';
import { MailerService } from '../mailer/mailer.service';
import {
  formatCertification,
  formatTrainerStatus,
} from './cert-display.formatter';
import { InstructorsRepository } from './instructors.repository';
import {
  AdditionalPhotoSlot,
  InstructorCalendarStatus,
  InstructorProfile,
  InstructorProfilePatch,
  InstructorRow,
} from './instructors.types';
import { UpdateInstructorProfileDto } from './dto/update-instructor-profile.dto';
import { UpdateOwnInstructorProfileDto } from './dto/update-own-instructor-profile.dto';
import { instructorTypeFromMetadata } from './instructor-type';
import { legalNameOf } from './legal-name';
import { signupNamesFromMetadata } from './signup-names';
import { TRANSLATION_QUEUE } from './translation-queue.port';
import type {
  BioStateInput,
  TranslationQueuePort,
} from './translation-queue.port';

/** Postgres SQLSTATE classes that map to a 400 (client data problem). */
const CLIENT_ERROR_CODES = new Set([
  '23505', // unique_violation (duplicate (org, track))
  '23514', // check_violation (cert/trainer CHECK constraints)
  '23503', // foreign_key_violation (unknown reference id)
  '22007', // invalid_datetime_format
  '22008', // datetime_field_overflow
  '22P02', // invalid_text_representation (bad uuid / enum)
]);

interface PostgresError {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

function sameBio(
  next: string | null | undefined,
  current: string | null,
): boolean {
  return next !== undefined && (next ?? '') === (current ?? '');
}

function toIso(value: string | null | undefined): string | null {
  return value == null ? null : new Date(value).toISOString();
}

function bioStateOf(row: InstructorRow): BioStateInput {
  return {
    bioEn: row.bio_en,
    bioZh: row.bio_zh,
    bioEnMachineTranslated: row.bio_en_machine_translated,
    bioZhMachineTranslated: row.bio_zh_machine_translated,
  };
}

@Injectable()
export class InstructorsService {
  private readonly logger = new Logger(InstructorsService.name);

  constructor(
    private readonly repo: InstructorsRepository,
    @Inject(TRANSLATION_QUEUE)
    private readonly translationQueue: TranslationQueuePort,
    private readonly mailer: MailerService,
    @Inject(BIO_TRANSLATOR) private readonly translator: BioTranslator,
  ) {}

  /**
   * Get the caller's profile, creating a `pending` row on first verified
   * call and returning the same row idempotently thereafter. Creating the row
   * emails every admin (`admin.instructor_pending`) in the background.
   */
  async getOrCreateForUser(
    authUserId: string,
    email: string,
    userMetadata?: Record<string, unknown>,
  ): Promise<InstructorProfile> {
    const existing = await this.repo.findByAuthUserId(authUserId);
    if (existing) {
      return this.buildProfile(existing);
    }

    const created = await this.repo.insertPending(
      authUserId,
      email,
      signupNamesFromMetadata(userMetadata),
      instructorTypeFromMetadata(userMetadata),
    );
    if (created) {
      void this.notifyAdminsOfPending(created);
      return this.buildProfile(created);
    }

    // Lost an insert race against a concurrent first call — the row now exists.
    const raced = await this.repo.findByAuthUserId(authUserId);
    if (!raced) {
      // Extremely unlikely; surface rather than loop.
      throw new NotFoundException('Instructor profile could not be created');
    }
    return this.buildProfile(raced);
  }

  async getForUser(authUserId: string): Promise<InstructorProfile> {
    const row = await this.repo.findByAuthUserId(authUserId);
    if (!row) {
      throw new NotFoundException('Instructor profile not found');
    }
    return this.buildProfile(row);
  }

  private async notifyAdminsOfPending(row: InstructorRow): Promise<void> {
    try {
      const admins = await this.repo.listAdminRecipients();
      const reviewUrl = this.mailer.portalLink(`/admin/instructors/${row.id}`);
      await Promise.all(
        admins.map((admin) =>
          this.mailer.send({
            template: 'admin.instructor_pending',
            to: admin.email,
            language: resolveEmailLanguage(admin.preferredLanguage),
            vars: {
              instructorEmail: row.email,
              reviewUrl,
              instructorType: row.instructor_type,
            },
            mode: 'background',
            authUserId: admin.authUserId,
            metadata: { pendingInstructorId: row.id },
          }),
        ),
      );
    } catch (err) {
      this.logger.error(
        `Failed to notify admins of pending instructor ${row.id}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async getProfileById(instructorId: string): Promise<InstructorProfile> {
    const row = await this.repo.findById(instructorId);
    if (!row) {
      throw new NotFoundException('Instructor profile not found');
    }
    return this.buildProfile(row);
  }

  /**
   * T3.2 — Update the caller's own profile (resolved via JWT subject). Editable
   * in every approval_status; email is not part of the DTO so it stays immutable.
   * Bios are reviewed in the draft flow, so no background translation is queued.
   * Sending both bioEn and bioZh confirms both languages: both timestamps are
   * stamped together, even when a text is unchanged.
   */
  async updateOwnProfile(
    authUserId: string,
    dto: UpdateOwnInstructorProfileDto,
  ): Promise<InstructorProfile> {
    const instructor = await this.repo.findByAuthUserId(authUserId);
    if (!instructor) {
      throw new NotFoundException('Instructor profile not found');
    }
    return this.applyUpdate(instructor.id, dto, false, true);
  }

  async getCalendarStatus(
    authUserId: string,
  ): Promise<InstructorCalendarStatus> {
    const instructor = await this.repo.findByAuthUserId(authUserId);
    if (!instructor) {
      return { connected: false };
    }
    return { connected: await this.repo.hasCalendar(instructor.id) };
  }

  /**
   * T3.2 / T3.4 — Reusable transactional profile update by instructor id.
   *
   * Exported for reuse by the Admin module (A4 / T6.6 — admin edits any
   * instructor's profile). Applies the whole patch in one DB transaction
   * (update core row + replace relation rows) so partial writes are impossible,
   * then hands the before/after bios to the translation queue.
   */
  updateProfileById(
    instructorId: string,
    dto: UpdateInstructorProfileDto,
  ): Promise<InstructorProfile> {
    return this.applyUpdate(instructorId, dto, true);
  }

  private async applyUpdate(
    instructorId: string,
    dto: UpdateOwnInstructorProfileDto,
    enqueueTranslation: boolean,
    syncBothBios = false,
  ): Promise<InstructorProfile> {
    const existing = await this.repo.findById(instructorId);
    if (!existing) {
      throw new NotFoundException('Instructor profile not found');
    }

    const patch = this.buildPatch(dto);
    const bothBiosSent =
      patch.bio_en !== undefined && patch.bio_zh !== undefined;
    if (sameBio(patch.bio_en, existing.bio_en)) delete patch.bio_en;
    if (sameBio(patch.bio_zh, existing.bio_zh)) delete patch.bio_zh;
    if (dto.bioEnMachineTranslated === true && patch.bio_en) {
      patch.bio_en_machine_translated = true;
      patch.bio_en_translated_by = this.translator.modelId;
    }
    if (dto.bioZhMachineTranslated === true && patch.bio_zh) {
      patch.bio_zh_machine_translated = true;
      patch.bio_zh_translated_by = this.translator.modelId;
    }
    const bioTouched = patch.bio_en !== undefined || patch.bio_zh !== undefined;
    if (syncBothBios && bothBiosSent) patch.bio_synced = true;
    const before = bioStateOf(existing);
    try {
      await this.repo.applyProfilePatch(instructorId, patch);
    } catch (err) {
      throw this.toHttpError(err);
    }

    const updated = await this.repo.findById(instructorId);
    // Row was found above and updates never delete it; assert for the type.
    const profile = await this.buildProfile(updated ?? existing);
    // Only enqueue when a bio field was actually part of this update; the queue
    // then decides whether a translation is warranted.
    if (enqueueTranslation && bioTouched) {
      await this.translationQueue.enqueueForProfile({
        instructorId,
        before,
        after: bioStateOf(updated ?? existing),
      });
    }
    return profile;
  }

  /**
   * Translate the validated DTO into a snake_case JSONB patch, including ONLY
   * the keys the client actually sent (presence detected via hasOwnProperty).
   * Omitted keys are left untouched by the RPC; empty arrays clear relations.
   */
  bumpProfilePhotoVersion(instructorId: string): Promise<void> {
    return this.repo.bumpProfilePhotoVersion(instructorId);
  }

  async setAdditionalPhoto(
    instructorId: string,
    slot: AdditionalPhotoSlot,
    url: string | null,
  ): Promise<InstructorProfile> {
    const existing = await this.repo.findById(instructorId);
    if (!existing) {
      throw new NotFoundException('Instructor profile not found');
    }
    await this.repo.setAdditionalPhoto(instructorId, slot, url);
    return this.getProfileById(instructorId);
  }

  private buildPatch(dto: UpdateInstructorProfileDto): InstructorProfilePatch {
    const patch: InstructorProfilePatch = {};
    // A key counts as "present" only when it carries a real value. The global
    // ValidationPipe transforms the body into a class instance, which (per TS
    // class-field semantics) materializes every declared optional field as an
    // own property set to `undefined` — so `hasOwnProperty` alone would treat
    // omitted fields as present and clobber them (e.g. wiping profile_photo_url
    // to null on every profile save). JSON has no `undefined`, so an explicit
    // `null` (intentional clear) is still correctly detected as present.
    const has = (key: keyof UpdateInstructorProfileDto): boolean =>
      dto[key] !== undefined;

    if (has('displayNameEn')) patch.display_name_en = dto.displayNameEn;
    if (has('firstName')) patch.first_name = dto.firstName?.trim();
    if (has('lastName')) patch.last_name = dto.lastName?.trim();
    if (has('displayNameZh')) patch.display_name_zh = dto.displayNameZh ?? null;
    if (has('bioEn')) patch.bio_en = dto.bioEn ?? null;
    if (has('bioZh')) patch.bio_zh = dto.bioZh ?? null;
    if (has('dateOfBirth')) patch.date_of_birth = dto.dateOfBirth ?? null;
    if (has('preferredLanguage'))
      patch.preferred_language = dto.preferredLanguage;
    if (has('profilePhotoUrl'))
      patch.profile_photo_url = dto.profilePhotoUrl ?? null;
    if (has('minStudentAge')) patch.min_student_age = dto.minStudentAge;
    if (has('teachingLocationIds'))
      patch.teaching_location_ids = dto.teachingLocationIds ?? [];
    if (has('languageIds')) patch.language_ids = dto.languageIds ?? [];
    if (has('courseLevelOfferedIds'))
      patch.course_level_offered_ids = dto.courseLevelOfferedIds ?? [];

    if (has('certifications')) {
      patch.certifications = (dto.certifications ?? []).map((c) => ({
        org: c.org,
        track: c.track,
        level: c.level,
        is_partial: c.isPartial ?? false,
        partial_components: c.partialComponents ?? [],
        achieved_on: c.achievedOn ?? null,
      }));
    }

    if (has('trainerStatus')) {
      patch.trainer_status = (dto.trainerStatus ?? []).map((t) => ({
        discipline: t.discipline,
        rookie_session_completed: t.rookieSessionCompleted ?? false,
        trainer_exam_passed: t.trainerExamPassed ?? false,
        trainer_level: t.trainerLevel ?? null,
      }));
    }

    return patch;
  }

  /** Build the camelCase self-view profile, fanning out relation reads. */
  private async buildProfile(row: InstructorRow): Promise<InstructorProfile> {
    const [teachingLocations, languages, courseLevelsOffered, certs, trainers] =
      await Promise.all([
        this.repo.getTeachingLocations(row.id),
        this.repo.getLanguages(row.id),
        this.repo.getCourseLevels(row.id),
        this.repo.getCertifications(row.id),
        this.repo.getTrainerStatus(row.id),
      ]);

    return {
      id: row.id,
      email: row.email,
      firstName: row.first_name,
      lastName: row.last_name,
      legalName: legalNameOf(row),
      displayNameEn: row.display_name_en,
      displayNameZh: row.display_name_zh,
      bioEn: row.bio_en,
      bioZh: row.bio_zh,
      bioEnMachineTranslated: row.bio_en_machine_translated,
      bioZhMachineTranslated: row.bio_zh_machine_translated,
      bioEnTranslatedBy: row.bio_en_translated_by,
      bioZhTranslatedBy: row.bio_zh_translated_by,
      bioEnUpdatedAt: toIso(row.bio_en_updated_at),
      bioZhUpdatedAt: toIso(row.bio_zh_updated_at),
      dateOfBirth: row.date_of_birth,
      preferredLanguage: row.preferred_language,
      approvalStatus: row.approval_status,
      isActive: row.is_active,
      instructorType: row.instructor_type,
      profilePhotoUrl: row.profile_photo_url,
      photo2Url: row.photo_2_url,
      photo3Url: row.photo_3_url,
      minStudentAge: row.min_student_age,
      displayOrder: row.display_order,
      teachingLocations,
      languages,
      courseLevelsOffered,
      certifications: certs.map((c) => ({
        org: c.org,
        track: c.track,
        level: c.level,
        isPartial: c.is_partial,
        partialComponents: c.partial_components ?? [],
        achievedOn: c.achieved_on,
        display: formatCertification({
          org: c.org,
          track: c.track,
          level: c.level,
          isPartial: c.is_partial,
        }),
      })),
      trainerStatus: trainers.map((t) => ({
        discipline: t.discipline,
        rookieSessionCompleted: t.rookie_session_completed,
        trainerExamPassed: t.trainer_exam_passed,
        trainerLevel: t.trainer_level,
        display: formatTrainerStatus({
          discipline: t.discipline,
          trainerLevel: t.trainer_level,
        }),
      })),
    };
  }

  /** Map known Postgres constraint errors to 400; otherwise rethrow. */
  private toHttpError(err: unknown): Error {
    const pgErr = err as PostgresError;
    if (pgErr?.code && CLIENT_ERROR_CODES.has(pgErr.code)) {
      return new BadRequestException(pgErr.message ?? 'Invalid profile update');
    }
    // Custom RAISE EXCEPTION messages from the RPC default to a 400 too, since
    // they signal bad client input (e.g. duplicate (org, track)).
    if (pgErr?.code === 'P0001') {
      return new BadRequestException(pgErr.message ?? 'Invalid profile update');
    }
    return err instanceof Error ? err : new Error(String(err));
  }
}
