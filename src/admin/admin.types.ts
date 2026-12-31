/**
 * Internal domain types for the Admin module.
 * `*Row` types mirror DB column shapes (snake_case); the `Admin*Record`
 * presenter types are the camelCase shapes returned by `/admin/*`.
 */

import type { InstructorType } from '../instructors/instructor-type';
import type { InstructorStage } from '../shopify-sync/instructor-stage';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type PreferredLanguage = 'en' | 'zh-CN';
/** Roles an admin can assign via `app_metadata.role` (server-set only). */
export type UserRole = 'admin' | 'instructor';

/** Current auth-user role state, as read from the Supabase Admin API. */
export interface AuthUserRole {
  found: boolean;
  /** `null` when the user has no explicit role (treated as a plain instructor). */
  role: UserRole | null;
}

export type AuthEmailUpdate = 'updated' | 'taken' | 'invalid';

export interface AuditRecord {
  metadata: Record<string, unknown>;
  insertedAt: string;
}

export interface CurrentUserRoleRecord {
  role: UserRole;
}

/** Result of a role change returned to the admin caller. */
export interface UserRoleRecord {
  userId: string;
  role: UserRole;
  previousRole: UserRole | null;
  /** `false` when the user already held the requested role (no-op, no audit). */
  changed: boolean;
}

/** Core `instructors` row as read by the admin surface. */
export interface AdminInstructorRow {
  id: string;
  auth_user_id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  display_name_en: string;
  display_name_zh: string | null;
  bio_en: string | null;
  bio_zh: string | null;
  date_of_birth: string | null;
  profile_photo_url: string | null;
  min_student_age: number;
  display_order: number | null;
  preferred_language: PreferredLanguage;
  approval_status: ApprovalStatus;
  is_active: boolean;
  instructor_type: InstructorType;
  inserted_at: string;
  updated_at: string;
}

export interface AdminInstructorListRow extends AdminInstructorRow {
  instructor_calendars: { instructor_id: string } | null;
}

/** camelCase presenter returned to admins for list/detail/transition results. */
export interface AdminInstructorRecord {
  id: string;
  authUserId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  displayNameEn: string;
  displayNameZh: string | null;
  bioEn: string | null;
  bioZh: string | null;
  dateOfBirth: string | null;
  profilePhotoUrl: string | null;
  minStudentAge: number;
  displayOrder: number | null;
  preferredLanguage: PreferredLanguage;
  approvalStatus: ApprovalStatus;
  isActive: boolean;
  instructorType: InstructorType;
  insertedAt: string;
  updatedAt: string;
}

export interface AdminInstructorListRecord extends AdminInstructorRecord {
  calendarConnected: boolean;
  stage: InstructorStage | null;
}

export type InstructorStageCounts = Record<InstructorStage, number>;

export const ONBOARDING_FILTERS = ['complete', 'incomplete'] as const;
export type OnboardingFilter = (typeof ONBOARDING_FILTERS)[number];

/** Optional narrowing applied to `GET /admin/instructors`. */
export interface ListInstructorsFilter {
  status?: ApprovalStatus;
  isActive?: boolean;
  calendarConnected?: boolean;
  q?: string;
  stages?: InstructorStage[];
  onboarding?: OnboardingFilter;
  instructorType?: InstructorType;
}

/** Mutable core columns an admin transition can write. */
export interface AdminInstructorPatch {
  approval_status?: ApprovalStatus;
  is_active?: boolean;
  display_order?: number | null;
}

export type InstructorTypeChange =
  | { outcome: 'not_found' | 'unchanged' | 'updated' }
  | { outcome: 'upcoming_classes'; count: number };

/**
 * Reference (lookup) tables an admin can append rows to (T6.7). Keyed by the
 * URL slug used on `POST /admin/reference/:type`; value is the physical table.
 * Single source of truth for the slug↔table mapping in this module.
 */
export const REFERENCE_SLUG_TO_TABLE = {
  'teaching-locations': 'teaching_locations',
  languages: 'languages',
  'course-levels-offered': 'course_levels_offered',
  'exam-preparations': 'exam_preparations',
} as const;

export type ReferenceSlug = keyof typeof REFERENCE_SLUG_TO_TABLE;

export type ReferenceTable = (typeof REFERENCE_SLUG_TO_TABLE)[ReferenceSlug];

export interface ReferenceJunction {
  table: string;
  column: string;
}

export const REFERENCE_TABLE_TO_JUNCTION: Record<
  ReferenceTable,
  ReferenceJunction
> = {
  teaching_locations: {
    table: 'instructors_teaching_locations',
    column: 'teaching_location_id',
  },
  languages: { table: 'instructors_languages', column: 'language_id' },
  course_levels_offered: {
    table: 'instructors_course_levels_offered',
    column: 'course_level_offered_id',
  },
  exam_preparations: {
    table: 'instructors_exam_preparations',
    column: 'exam_preparation_id',
  },
};

export const REFERENCE_SLUGS = Object.keys(
  REFERENCE_SLUG_TO_TABLE,
) as ReferenceSlug[];

/** DB row shape shared by every reference table. */
export interface ReferenceRow {
  id: string;
  key: string;
  name: string;
  name_zh: string | null;
  name_en_translated_by: string | null;
  name_zh_translated_by: string | null;
  sort_order: number;
  is_active: boolean;
}

/** camelCase presenter for a created reference row. */
export interface ReferenceRecord {
  id: string;
  key: string;
  name: string;
  nameZh: string | null;
  nameEnTranslatedBy: string | null;
  nameZhTranslatedBy: string | null;
  sortOrder: number;
  isActive: boolean;
}

/** Validated payload for inserting a reference row. */
export interface CreateReferenceInput {
  key: string;
  name: string;
  nameZh: string | null;
  nameEnTranslatedBy: string | null;
  nameZhTranslatedBy: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface UpdateReferenceInput {
  name?: string;
  nameZh?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

export interface ReferencePatch {
  name?: string;
  name_zh?: string | null;
  name_en_translated_by?: string | null;
  name_zh_translated_by?: string | null;
  sort_order?: number;
  is_active?: boolean;
}

export interface ReferenceUsage {
  instructorCount: number;
}

export interface DeletedReferenceRecord extends ReferenceRecord {
  removedLinkCount: number;
}
