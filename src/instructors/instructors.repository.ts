import {
  Inject,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';
import {
  AdditionalPhotoSlot,
  CertificationRow,
  InstructorProfilePatch,
  InstructorRow,
  ReferenceRow,
  TrainerStatusRow,
} from './instructors.types';
import type { InstructorType } from './instructor-type';
import { SignupNames } from './signup-names';

/** Postgres unique-violation; surfaced when two first-calls race the insert. */
export const PG_UNIQUE_VIOLATION = '23505';

const AUTH_USERS_PAGE_SIZE = 1000;

/** An auth user with `app_metadata.role = 'admin'`, plus their instructor language if any. */
export interface AdminRecipient {
  authUserId: string;
  email: string;
  preferredLanguage: string | null;
}

/**
 * Data-access boundary for the Instructors module. Declared as an abstract
 * class so it doubles as a DI token and lets unit tests bind an in-memory fake
 * (TESTING_STRATEGY.md § Mocking pattern — repository fakes preferred).
 */
export abstract class InstructorsRepository {
  abstract findByAuthUserId(authUserId: string): Promise<InstructorRow | null>;
  abstract findById(id: string): Promise<InstructorRow | null>;
  /** Insert a fresh `pending` row. Returns null on unique-violation (race). */
  abstract insertPending(
    authUserId: string,
    email: string,
    names: SignupNames,
    instructorType: InstructorType,
  ): Promise<InstructorRow | null>;
  abstract getTeachingLocations(instructorId: string): Promise<ReferenceRow[]>;
  abstract getLanguages(instructorId: string): Promise<ReferenceRow[]>;
  abstract getCourseLevels(instructorId: string): Promise<ReferenceRow[]>;
  abstract getCertifications(instructorId: string): Promise<CertificationRow[]>;
  abstract getTrainerStatus(instructorId: string): Promise<TrainerStatusRow[]>;
  /** Apply the whole patch in a single DB transaction (T3.4 RPC). */
  abstract applyProfilePatch(
    instructorId: string,
    patch: InstructorProfilePatch,
  ): Promise<void>;
  abstract bumpProfilePhotoVersion(instructorId: string): Promise<void>;
  abstract setAdditionalPhoto(
    instructorId: string,
    slot: AdditionalPhotoSlot,
    url: string | null,
  ): Promise<void>;
  /** Every admin user with an email, via the Supabase admin API. */
  abstract listAdminRecipients(): Promise<AdminRecipient[]>;
  abstract hasCalendar(instructorId: string): Promise<boolean>;
}

const INSTRUCTOR_COLUMNS =
  'id, auth_user_id, email, first_name, last_name, ' +
  'display_name_en, display_name_zh, bio_en, bio_zh, ' +
  'bio_en_machine_translated, bio_zh_machine_translated, ' +
  'bio_en_translated_by, bio_zh_translated_by, ' +
  'bio_en_updated_at, bio_zh_updated_at, date_of_birth, ' +
  'profile_photo_url, photo_2_url, photo_3_url, preferred_language, ' +
  'approval_status, is_active, instructor_type, ' +
  'min_student_age, display_order, inserted_at, updated_at';

@Injectable()
export class SupabaseInstructorsRepository extends InstructorsRepository {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
  ) {
    super();
  }

  async findByAuthUserId(authUserId: string): Promise<InstructorRow | null> {
    const { data, error } = await this.supabase
      .from('instructors')
      .select(INSTRUCTOR_COLUMNS)
      .eq('auth_user_id', authUserId)
      .maybeSingle();
    if (error) {
      throw new InternalServerErrorException(
        `Failed to load instructor: ${error.message}`,
      );
    }
    return (data as unknown as InstructorRow | null) ?? null;
  }

  async findById(id: string): Promise<InstructorRow | null> {
    const { data, error } = await this.supabase
      .from('instructors')
      .select(INSTRUCTOR_COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) {
      throw new InternalServerErrorException(
        `Failed to load instructor: ${error.message}`,
      );
    }
    return (data as unknown as InstructorRow | null) ?? null;
  }

  async insertPending(
    authUserId: string,
    email: string,
    names: SignupNames,
    instructorType: InstructorType,
  ): Promise<InstructorRow | null> {
    const { data, error } = await this.supabase
      .from('instructors')
      .insert({
        auth_user_id: authUserId,
        email,
        instructor_type: instructorType,
        first_name: names.firstName,
        last_name: names.lastName,
        ...(names.displayNameEn === null
          ? {}
          : { display_name_en: names.displayNameEn }),
      })
      .select(INSTRUCTOR_COLUMNS)
      .single();
    if (error) {
      // Concurrent first-call already inserted the row — caller re-reads it.
      if (error.code === PG_UNIQUE_VIOLATION) {
        return null;
      }
      throw new InternalServerErrorException(
        `Failed to create instructor: ${error.message}`,
      );
    }
    return data as unknown as InstructorRow;
  }

  private async fetchRefs(
    junction: string,
    fkColumn: string,
    refTable: string,
    instructorId: string,
  ): Promise<ReferenceRow[]> {
    const { data, error } = await this.supabase
      .from(junction)
      .select(`${refTable}:${fkColumn} ( id, key, name, sort_order )`)
      .eq('instructor_id', instructorId);
    if (error) {
      throw new InternalServerErrorException(
        `Failed to load ${refTable}: ${error.message}`,
      );
    }
    const rows = (data ?? []) as unknown as Array<
      Record<
        string,
        { id: string; key: string; name: string; sort_order: number } | null
      >
    >;
    return rows
      .map((r) => r[refTable])
      .filter(
        (
          r,
        ): r is { id: string; key: string; name: string; sort_order: number } =>
          r != null,
      )
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ id, key, name }) => ({ id, key, name }));
  }

  getTeachingLocations(instructorId: string): Promise<ReferenceRow[]> {
    return this.fetchRefs(
      'instructors_teaching_locations',
      'teaching_location_id',
      'teaching_locations',
      instructorId,
    );
  }

  getLanguages(instructorId: string): Promise<ReferenceRow[]> {
    return this.fetchRefs(
      'instructors_languages',
      'language_id',
      'languages',
      instructorId,
    );
  }

  getCourseLevels(instructorId: string): Promise<ReferenceRow[]> {
    return this.fetchRefs(
      'instructors_course_levels_offered',
      'course_level_offered_id',
      'course_levels_offered',
      instructorId,
    );
  }

  async getCertifications(instructorId: string): Promise<CertificationRow[]> {
    const { data, error } = await this.supabase
      .from('instructor_certifications')
      .select('org, track, level, is_partial, partial_components, achieved_on')
      .eq('instructor_id', instructorId);
    if (error) {
      throw new InternalServerErrorException(
        `Failed to load certifications: ${error.message}`,
      );
    }
    return data ?? [];
  }

  async getTrainerStatus(instructorId: string): Promise<TrainerStatusRow[]> {
    const { data, error } = await this.supabase
      .from('instructor_trainer_status')
      .select(
        'discipline, rookie_session_completed, trainer_exam_passed, trainer_level',
      )
      .eq('instructor_id', instructorId);
    if (error) {
      throw new InternalServerErrorException(
        `Failed to load trainer status: ${error.message}`,
      );
    }
    return data ?? [];
  }

  async applyProfilePatch(
    instructorId: string,
    patch: InstructorProfilePatch,
  ): Promise<void> {
    // Single-transaction update + relation replacement (T3.4 migration 210).
    const { error } = await this.supabase.rpc('update_instructor_profile', {
      p_instructor_id: instructorId,
      p_patch: patch,
    });
    if (error) {
      throw error;
    }
  }

  async bumpProfilePhotoVersion(instructorId: string): Promise<void> {
    const { error } = await this.supabase.rpc('bump_profile_photo_version', {
      p_instructor_id: instructorId,
    });
    if (error) {
      throw new InternalServerErrorException(
        `Failed to bump profile photo version: ${error.message}`,
      );
    }
  }

  async setAdditionalPhoto(
    instructorId: string,
    slot: AdditionalPhotoSlot,
    url: string | null,
  ): Promise<void> {
    const { error } = await this.supabase
      .from('instructors')
      .update({
        [`photo_${slot}_url`]: url,
        [`photo_${slot}_version`]: new Date().toISOString(),
      })
      .eq('id', instructorId);
    if (error) {
      throw new InternalServerErrorException(
        `Failed to update photo ${slot}: ${error.message}`,
      );
    }
  }

  async hasCalendar(instructorId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .from('instructor_calendars')
      .select('instructor_id')
      .eq('instructor_id', instructorId)
      .maybeSingle();
    if (error) {
      throw new InternalServerErrorException(
        `Failed to load instructor calendar: ${error.message}`,
      );
    }
    return data !== null;
  }

  async listAdminRecipients(): Promise<AdminRecipient[]> {
    const admins: { id: string; email: string }[] = [];
    for (let page = 1; ; page++) {
      const { data, error } = await this.supabase.auth.admin.listUsers({
        page,
        perPage: AUTH_USERS_PAGE_SIZE,
      });
      if (error) {
        throw new InternalServerErrorException(
          `Failed to list users: ${error.message}`,
        );
      }
      for (const user of data.users) {
        if (user.app_metadata?.role === 'admin' && user.email) {
          admins.push({ id: user.id, email: user.email });
        }
      }
      if (data.users.length < AUTH_USERS_PAGE_SIZE) {
        break;
      }
    }
    if (admins.length === 0) {
      return [];
    }

    const { data, error } = await this.supabase
      .from('instructors')
      .select('auth_user_id, preferred_language')
      .in(
        'auth_user_id',
        admins.map((a) => a.id),
      );
    if (error) {
      throw new InternalServerErrorException(
        `Failed to load admin languages: ${error.message}`,
      );
    }
    const languages = new Map(
      (
        (data ?? []) as {
          auth_user_id: string;
          preferred_language: string | null;
        }[]
      ).map((row) => [row.auth_user_id, row.preferred_language]),
    );
    return admins.map((admin) => ({
      authUserId: admin.id,
      email: admin.email,
      preferredLanguage: languages.get(admin.id) ?? null,
    }));
  }
}
