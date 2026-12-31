/**
 * Internal domain types for the Instructors module.
 * `*Row` types mirror DB column shapes (snake_case); the `InstructorProfile`
 * presenter type is the camelCase shape returned by `/me/instructor`.
 */

import type { InstructorType } from './instructor-type';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type PreferredLanguage = 'en' | 'zh-CN';
export type AdditionalPhotoSlot = 2 | 3;

/** Core `instructors` row (subset we read/return). */
export interface InstructorRow {
  id: string;
  auth_user_id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  display_name_en: string;
  display_name_zh: string | null;
  bio_en: string | null;
  bio_zh: string | null;
  bio_en_machine_translated: boolean;
  bio_zh_machine_translated: boolean;
  bio_en_translated_by: string | null;
  bio_zh_translated_by: string | null;
  bio_en_updated_at: string | null;
  bio_zh_updated_at: string | null;
  date_of_birth: string | null;
  profile_photo_url: string | null;
  photo_2_url: string | null;
  photo_3_url: string | null;
  min_student_age: number;
  display_order: number | null;
  preferred_language: PreferredLanguage;
  approval_status: ApprovalStatus;
  is_active: boolean;
  instructor_type: InstructorType;
  inserted_at: string;
  updated_at: string;
}

/** A linked reference row (teaching location / language / course level). */
export interface ReferenceRow {
  id: string;
  key: string;
  name: string;
}

export interface CertificationRow {
  org: 'csia' | 'casi';
  track: 'regular' | 'park' | 'carving';
  level: number;
  is_partial: boolean;
  partial_components: string[];
  achieved_on: string | null;
}

export interface TrainerStatusRow {
  discipline: 'ski' | 'snowboard';
  rookie_session_completed: boolean;
  trainer_exam_passed: boolean;
  trainer_level: number | null;
}

/** camelCase presenter returned to the instructor (self view). */
export interface InstructorProfile {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  legalName: string;
  displayNameEn: string;
  displayNameZh: string | null;
  bioEn: string | null;
  bioZh: string | null;
  bioEnMachineTranslated: boolean;
  bioZhMachineTranslated: boolean;
  bioEnTranslatedBy: string | null;
  bioZhTranslatedBy: string | null;
  bioEnUpdatedAt: string | null;
  bioZhUpdatedAt: string | null;
  dateOfBirth: string | null;
  preferredLanguage: PreferredLanguage;
  approvalStatus: ApprovalStatus;
  isActive: boolean;
  instructorType: InstructorType;
  profilePhotoUrl: string | null;
  photo2Url: string | null;
  photo3Url: string | null;
  minStudentAge: number;
  displayOrder: number | null;
  teachingLocations: Array<{ id: string; key: string; name: string }>;
  languages: Array<{ id: string; key: string; name: string }>;
  courseLevelsOffered: Array<{ id: string; key: string; name: string }>;
  certifications: Array<{
    org: 'csia' | 'casi';
    track: 'regular' | 'park' | 'carving';
    level: number;
    isPartial: boolean;
    partialComponents: string[];
    achievedOn: string | null;
    display: string;
  }>;
  trainerStatus: Array<{
    discipline: 'ski' | 'snowboard';
    rookieSessionCompleted: boolean;
    trainerExamPassed: boolean;
    trainerLevel: number | null;
    display: string | null;
  }>;
}

export interface InstructorCalendarStatus {
  connected: boolean;
}

/**
 * Snake_case JSONB patch handed to the `update_instructor_profile` RPC. Only
 * keys explicitly present are applied (omit = leave untouched; empty array =
 * clear the relation). See migration 210 + InstructorsService.buildPatch.
 */
export interface InstructorProfilePatch {
  display_name_en?: string;
  first_name?: string;
  last_name?: string;
  display_name_zh?: string | null;
  bio_en?: string | null;
  bio_zh?: string | null;
  bio_en_machine_translated?: boolean;
  bio_zh_machine_translated?: boolean;
  bio_en_translated_by?: string | null;
  bio_zh_translated_by?: string | null;
  /** Stamps both bio_*_updated_at with the same now(), even if unchanged. */
  bio_synced?: boolean;
  date_of_birth?: string | null;
  preferred_language?: PreferredLanguage;
  profile_photo_url?: string | null;
  min_student_age?: number;
  teaching_location_ids?: string[];
  language_ids?: string[];
  course_level_offered_ids?: string[];
  certifications?: Array<{
    org: string;
    track: string;
    level: number;
    is_partial: boolean;
    partial_components: string[];
    achieved_on: string | null;
  }>;
  trainer_status?: Array<{
    discipline: string;
    rookie_session_completed: boolean;
    trainer_exam_passed: boolean;
    trainer_level: number | null;
  }>;
}
