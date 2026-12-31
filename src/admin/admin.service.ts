import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BIO_TRANSLATOR,
  type BioLang,
  type BioTranslator,
} from '../bio-translation/bio-translator.interface';
import {
  type InstructorType,
  isNonAffiliated,
} from '../instructors/instructor-type';
import { InstructorsService } from '../instructors/instructors.service';
import type { UpdateInstructorProfileDto } from '../instructors/dto/update-instructor-profile.dto';
import type { InstructorProfile } from '../instructors/instructors.types';
import { AuditService } from '../audit/audit.service';
import { torontoToday } from '../documents/certification-validity';
import { DocumentOnboardingService } from '../documents/document-onboarding.service';
import { pageOffset } from '../database/pagination';
import { AUDIT_ACTIONS, type AuditActor } from '../audit/audit.types';
import { resolveEmailLanguage } from '../mailer/email-language';
import { MailerService } from '../mailer/mailer.service';
import type { EmailTemplateVars } from '../mailer/mailer.types';
import {
  GoLiveService,
  type InstructorSummary,
} from '../shopify-sync/go-live.service';
import {
  INSTRUCTOR_STAGES,
  type InstructorStage,
} from '../shopify-sync/instructor-stage';
import {
  hasNonAscii,
  INSTRUCTOR_EXPORT_COLUMNS,
  instructorExportCsv,
  instructorExportRow,
  MSL_LOCATION_KEY,
} from './admin-export-csv';
import { AdminRepository } from './admin.repository';
import {
  AdminInstructorListRecord,
  AdminInstructorListRow,
  AdminInstructorRecord,
  AdminInstructorRow,
  CreateReferenceInput,
  CurrentUserRoleRecord,
  DeletedReferenceRecord,
  InstructorStageCounts,
  ListInstructorsFilter,
  REFERENCE_SLUG_TO_TABLE,
  REFERENCE_TABLE_TO_JUNCTION,
  ReferencePatch,
  ReferenceRecord,
  ReferenceRow,
  ReferenceSlug,
  ReferenceUsage,
  UpdateReferenceInput,
  UserRole,
  UserRoleRecord,
} from './admin.types';
import { CreateReferenceDto } from './dto/create-reference.dto';
import { INSTRUCTOR_LIST_DEFAULT_LIMIT } from './dto/list-instructors-query.dto';

export interface AdminInstructorPage {
  instructors: AdminInstructorListRecord[];
  total: number;
}

export interface InstructorExportFile {
  filename: string;
  body: string;
  nonAsciiNames: number;
}

interface MatchingInstructor {
  row: AdminInstructorListRow;
  summary: InstructorSummary | undefined;
}

/** Postgres unique-violation — duplicate reference `key`. */
const PG_UNIQUE_VIOLATION = '23505';
const REFERENCE_TRANSLATION_TIMEOUT_MS = 8_000;
const REFERENCE_NAME_MAX_LENGTH = 200;
export const ENGLISH_NAME_REQUIRED =
  'English name required (translation unavailable)';

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

export function approvalTransitionError(
  from: string,
  to: 'approved' | 'rejected',
): string | null {
  const allowedFrom = to === 'approved' ? ['pending', 'rejected'] : ['pending'];
  if (allowedFrom.includes(from)) {
    return null;
  }
  return (
    `Cannot ${to === 'approved' ? 'approve' : 'reject'} an instructor ` +
    `in '${from}' state; only ` +
    `${allowedFrom.map((state) => `'${state}'`).join(' or ')} is allowed`
  );
}

interface PostgresError {
  code?: string;
  message?: string;
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly repo: AdminRepository,
    /**
     * Reused for T6.6 — admin edits any instructor's profile through the same
     * transactional update path as self-service (`updateProfileById`), so the
     * RPC, validation and bio-translation enqueue all behave identically.
     */
    private readonly instructors: InstructorsService,
    private readonly audit: AuditService,
    /**
     * Transactional email on approve / reject / deactivate / reactivate.
     * Sent in background mode: it resolves (never rejects) to a `SendOutcome`
     * and a failure never rolls back the admin transition or bubbles to the client.
     */
    private readonly mailer: MailerService,
    @Inject(BIO_TRANSLATOR) private readonly translator: BioTranslator,
    private readonly onboarding: DocumentOnboardingService,
    private readonly goLive: GoLiveService,
  ) {}

  /**
   * Fires an instructor status email in background mode without letting a
   * mailer failure surface to the caller. The mailer already retries, logs to
   * `email_log` and audits `notification.failure`.
   */
  private notifyInstructor<
    T extends 'approved' | 'rejected' | 'deactivated' | 'reactivated',
  >(
    row: AdminInstructorRow,
    template: T,
    vars: Omit<EmailTemplateVars[T], 'displayName'>,
  ): void {
    void this.mailer
      .send({
        template,
        to: row.email,
        language: resolveEmailLanguage(row.preferred_language),
        vars: {
          ...vars,
          displayName: row.display_name_en,
          nonAffiliated: isNonAffiliated(row),
        } as EmailTemplateVars[T],
        mode: 'background',
        instructorId: row.id,
        authUserId: row.auth_user_id,
      })
      .catch(() => undefined);
  }

  /** T6.3 — list every instructor, optionally narrowed by status / active. */
  async listInstructors(
    filter: ListInstructorsFilter,
    page?: number,
    limit?: number,
  ): Promise<AdminInstructorPage> {
    const size = limit ?? INSTRUCTOR_LIST_DEFAULT_LIMIT;
    const paging =
      page === undefined && limit === undefined
        ? undefined
        : { limit: size, offset: pageOffset(page ?? 1, size) };
    const { stages: wanted, onboarding, ...rowFilter } = filter;
    if (paging && !wanted?.length && !onboarding) {
      const { rows, total } = await this.repo.listInstructors(
        rowFilter,
        paging,
      );
      const stages = await this.goLive.stages(rows.map((row) => row.id));
      return {
        instructors: rows.map((row) =>
          this.toListRecord(row, stages.get(row.id)),
        ),
        total,
      };
    }
    const matching = await this.matchingInstructors(filter);
    const pageRows = paging
      ? matching.slice(paging.offset, paging.offset + paging.limit)
      : matching;
    return {
      instructors: pageRows.map(({ row, summary }) =>
        this.toListRecord(row, summary?.stage),
      ),
      total: matching.length,
    };
  }

  async exportInstructors(
    filter: ListInstructorsFilter,
    actor?: AuditActor,
  ): Promise<InstructorExportFile> {
    const [matching, mslInstructorIds] = await Promise.all([
      this.matchingInstructors(filter),
      this.repo.listInstructorIdsAtLocation(MSL_LOCATION_KEY),
    ]);
    const rows = matching.map(({ row, summary }) =>
      instructorExportRow(row, summary, mslInstructorIds.has(row.id)),
    );
    const nonAsciiNames = rows.filter((row) => hasNonAscii(row.name)).length;
    await this.audit.record({
      action: AUDIT_ACTIONS.instructorExport,
      actor: { ...actor, role: 'admin' },
      targetType: 'instructor',
      targetId: null,
      metadata: {
        columns: INSTRUCTOR_EXPORT_COLUMNS,
        filters: {
          status: filter.status ?? null,
          active: filter.isActive ?? null,
          calendarConnected: filter.calendarConnected ?? null,
          search: Boolean(filter.q),
          stages: filter.stages ?? [],
          onboarding: filter.onboarding ?? null,
          instructorType: filter.instructorType ?? null,
        },
        rowCount: rows.length,
        nonAsciiNames,
      },
    });
    return {
      filename: `instructors-${torontoToday()}.csv`,
      body: instructorExportCsv(rows),
      nonAsciiNames,
    };
  }

  private async matchingInstructors(
    filter: ListInstructorsFilter,
  ): Promise<MatchingInstructor[]> {
    const { stages: wanted, onboarding, ...rowFilter } = filter;
    const rows = await this.repo.listAllInstructors(rowFilter);
    const summaries = await this.goLive.summaries(rows.map((row) => row.id));
    return rows
      .map((row) => ({ row, summary: summaries.get(row.id) }))
      .filter(
        ({ summary }) =>
          (!wanted?.length ||
            (summary?.stage != null && wanted.includes(summary.stage))) &&
          (onboarding === undefined ||
            (summary?.onboardingComplete === true) ===
              (onboarding === 'complete')),
      );
  }

  async instructorStageCounts(): Promise<InstructorStageCounts> {
    const rows = await this.repo.listAllInstructors({});
    const stages = [
      ...(await this.goLive.stages(rows.map((row) => row.id))).values(),
    ];
    return Object.fromEntries(
      INSTRUCTOR_STAGES.map((stage) => [
        stage,
        stages.filter((s) => s === stage).length,
      ]),
    ) as InstructorStageCounts;
  }

  /** Fetch a single instructor's core record (admin detail). */
  async getInstructor(id: string): Promise<AdminInstructorRecord> {
    const row = await this.repo.findInstructorById(id);
    if (!row) {
      throw new NotFoundException('Instructor not found');
    }
    return this.toRecord(row);
  }

  async getInstructorProfile(id: string): Promise<InstructorProfile> {
    return this.instructors.getProfileById(id);
  }

  async getUserRole(authUserId: string): Promise<CurrentUserRoleRecord> {
    const current = await this.repo.getUserRole(authUserId);
    if (!current.found) {
      throw new NotFoundException('User not found');
    }
    return { role: current.role ?? 'instructor' };
  }

  /**
   * T6.4 — approve / reject a pending instructor, or re-approve a rejected
   * one. Valid transitions only: `pending → approved`, `rejected → approved`
   * and `pending → rejected`. Anything else is a 4xx.
   *
   * On success appends an `instructor.approve` / `instructor.reject` row to
   * `audit_log` (T6.8); `reason` is carried into the audit metadata (and the
   * rejection email — T8.1). Approval also assigns every published onboarding
   * document for its season; that never fails the approval. When it assigns
   * anything, the documents email (opening with the approval) replaces the
   * plain approval email, so the instructor gets one email either way.
   */
  async setApprovalStatus(
    id: string,
    status: 'approved' | 'rejected',
    reason?: string,
    actor?: AuditActor,
  ): Promise<AdminInstructorRecord> {
    const current = await this.repo.findInstructorById(id);
    if (!current) {
      throw new NotFoundException('Instructor not found');
    }
    const transitionError = approvalTransitionError(
      current.approval_status,
      status,
    );
    if (transitionError) {
      throw new BadRequestException(transitionError);
    }

    const updated = await this.repo.updateInstructor(id, {
      approval_status: status,
    });
    if (!updated) {
      throw new NotFoundException('Instructor not found');
    }

    await this.audit.record({
      action:
        status === 'approved'
          ? AUDIT_ACTIONS.instructorApprove
          : AUDIT_ACTIONS.instructorReject,
      actor: { ...actor, role: 'admin' },
      targetType: 'instructor',
      targetId: id,
      metadata: {
        from: current.approval_status,
        to: status,
        reason: reason ?? null,
      },
    });

    // Fire-and-forget notification (approved / rejected). Failures are
    // audited by the mailer and MUST NOT roll back the transition.
    if (status === 'approved') {
      const assigned = await this.onboarding.assignPublished(id, {
        approved: true,
        actor,
      });
      if (!assigned?.created) {
        this.notifyInstructor(updated, 'approved', {
          loginUrl: this.mailer.portalLink('/login'),
        });
      }
    } else {
      this.notifyInstructor(updated, 'rejected', { reason: reason ?? null });
    }

    return this.toRecord(updated);
  }

  /**
   * T6.5 — activate / deactivate. Deactivation (`is_active = false`) removes
   * the instructor from the public API (which filters on `is_active = true`).
   * Allowed from any approval state. Reactivating an approved instructor also
   * assigns the published onboarding documents they do not hold yet.
   */
  async setActive(
    id: string,
    isActive: boolean,
    actor?: AuditActor,
  ): Promise<AdminInstructorRecord> {
    const current = await this.repo.findInstructorById(id);
    if (!current) {
      throw new NotFoundException('Instructor not found');
    }

    const updated = await this.repo.updateInstructor(id, {
      is_active: isActive,
    });
    if (!updated) {
      throw new NotFoundException('Instructor not found');
    }

    await this.audit.record({
      action: isActive
        ? AUDIT_ACTIONS.instructorActivate
        : AUDIT_ACTIONS.instructorDeactivate,
      actor: { ...actor, role: 'admin' },
      targetType: 'instructor',
      targetId: id,
      metadata: { from: current.is_active, to: isActive },
    });

    if (!isActive && current.is_active) {
      this.notifyInstructor(updated, 'deactivated', {});
    } else if (isActive && !current.is_active) {
      this.notifyInstructor(updated, 'reactivated', {
        loginUrl: this.mailer.portalLink('/login'),
      });
      if (updated.approval_status === 'approved') {
        await this.onboarding.assignPublished(id, { actor });
      }
    }

    return this.toRecord(updated);
  }

  /**
   * Switches an instructor between `affiliated` and `non_affiliated`. Setting
   * the current type is a no-op without audit. Switching to `non_affiliated`
   * is refused with 409 `upcoming_classes` while they have a scheduled class
   * that has not ended. The row update queues the Shopify sync, which takes a
   * non-affiliated instructor off the storefront; their group documents are
   * then synced to the new type (open assignments of the old group archived,
   * the new group's live documents assigned when approved).
   */
  async setInstructorType(
    id: string,
    instructorType: InstructorType,
    actor?: AuditActor,
  ): Promise<AdminInstructorRecord> {
    const current = await this.repo.findInstructorById(id);
    if (!current) {
      throw new NotFoundException('Instructor not found');
    }
    if (current.instructor_type === instructorType) {
      return this.toRecord(current);
    }

    const change = await this.repo.changeInstructorType(id, instructorType);
    if (change.outcome === 'upcoming_classes') {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        reason: 'upcoming_classes',
        count: change.count,
        message:
          'Reassign or cancel their upcoming classes before making them non-affiliated',
      });
    }
    const updated =
      change.outcome === 'not_found'
        ? null
        : await this.repo.findInstructorById(id);
    if (!updated) {
      throw new NotFoundException('Instructor not found');
    }
    if (change.outcome === 'unchanged') {
      return this.toRecord(updated);
    }

    await this.audit.record({
      action: AUDIT_ACTIONS.instructorTypeChange,
      actor: { ...actor, role: 'admin' },
      targetType: 'instructor',
      targetId: id,
      metadata: { from: current.instructor_type, to: instructorType },
    });
    await this.onboarding.assignPublished(id, { actor });

    return this.toRecord(updated);
  }

  async setDisplayOrder(
    id: string,
    displayOrder: number | null,
    actor?: AuditActor,
  ): Promise<AdminInstructorRecord> {
    const current = await this.repo.findInstructorById(id);
    if (!current) {
      throw new NotFoundException('Instructor not found');
    }

    const updated = await this.repo.updateInstructor(id, {
      display_order: displayOrder,
    });
    if (!updated) {
      throw new NotFoundException('Instructor not found');
    }

    await this.audit.record({
      action: AUDIT_ACTIONS.instructorDisplayOrderUpdate,
      actor: { ...actor, role: 'admin' },
      targetType: 'instructor',
      targetId: id,
      metadata: { from: current.display_order, to: displayOrder },
    });

    return this.toRecord(updated);
  }

  /**
   * T6.6 — full edit of any instructor's profile. Delegates to the reusable
   * transactional updater exported by InstructorsService, returning the same
   * rich `InstructorProfile` presenter the self-service route returns.
   */
  async updateProfile(
    id: string,
    dto: UpdateInstructorProfileDto,
  ): Promise<InstructorProfile> {
    return this.instructors.updateProfileById(id, dto);
  }

  /**
   * v1.x — promote / demote a user by setting the server-only
   * `app_metadata.role` (ADMIN_ROLE_PLAN.md). Writes a single `user.role_change`
   * audit row on an actual change; a no-op (already that role) is idempotent and
   * un-audited. A demotion from admin also revokes the user's sessions. An admin
   * cannot change their own role (avoids self-lockout).
   */
  async setUserRole(
    authUserId: string,
    role: UserRole,
    actor?: AuditActor,
  ): Promise<UserRoleRecord> {
    if (actor?.userId && actor.userId === authUserId) {
      throw new BadRequestException('You cannot change your own role');
    }

    const current = await this.repo.getUserRole(authUserId);
    if (!current.found) {
      throw new NotFoundException('User not found');
    }

    const previousRole = current.role;
    if (previousRole === role) {
      return { userId: authUserId, role, previousRole, changed: false };
    }

    await this.repo.setUserRole(authUserId, role);

    const metadata: Record<string, unknown> = { from: previousRole, to: role };
    let revokeFailure: { error: unknown } | null = null;
    if (previousRole === 'admin') {
      try {
        metadata.sessionsRevoked = await this.repo.revokeSessions(authUserId);
      } catch (error) {
        metadata.sessionsRevoked = null;
        revokeFailure = { error };
      }
    }

    await this.audit.record({
      action: AUDIT_ACTIONS.userRoleChange,
      actor: { ...actor, role: 'admin' },
      targetType: 'user',
      targetId: authUserId,
      metadata,
    });

    if (revokeFailure) {
      throw revokeFailure.error;
    }

    return { userId: authUserId, role, previousRole, changed: true };
  }

  /**
   * T6.7 — append a row to a reference (lookup) table. Validates the slug,
   * applies column defaults, and maps a duplicate `key` to a 409.
   */
  async addReference(
    slug: ReferenceSlug,
    dto: CreateReferenceDto,
  ): Promise<ReferenceRecord> {
    const table = REFERENCE_SLUG_TO_TABLE[slug];
    if (!table) {
      // Defensive — the controller validates the slug, but keep the invariant.
      throw new BadRequestException(`Unknown reference type '${slug}'`);
    }

    const name = blankToNull(dto.name);
    const nameZh = blankToNull(dto.nameZh);
    if (name === null && nameZh === null) {
      throw new BadRequestException('Provide name or nameZh');
    }
    const input: CreateReferenceInput = {
      key: dto.key,
      name: name ?? '',
      nameZh,
      nameEnTranslatedBy: null,
      nameZhTranslatedBy: null,
      sortOrder: dto.sortOrder ?? 0,
      isActive: dto.isActive ?? true,
    };
    if (name === null) {
      const translated = await this.translateName(nameZh!, 'zh-CN', 'en');
      if (translated === null) {
        throw new UnprocessableEntityException(ENGLISH_NAME_REQUIRED);
      }
      input.name = translated;
      input.nameEnTranslatedBy = this.translator.modelId;
    } else if (nameZh === null) {
      input.nameZh = await this.translateName(name, 'en', 'zh-CN');
      input.nameZhTranslatedBy =
        input.nameZh === null ? null : this.translator.modelId;
    }

    try {
      const row = await this.repo.insertReference(table, input);
      return this.toReferenceRecord(row);
    } catch (err) {
      const pgErr = err as PostgresError;
      if (pgErr?.code === PG_UNIQUE_VIOLATION) {
        throw new ConflictException(
          `A '${slug}' entry with key '${dto.key}' already exists`,
        );
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  async listReferences(slug: ReferenceSlug): Promise<ReferenceRecord[]> {
    const rows = await this.repo.listReferences(REFERENCE_SLUG_TO_TABLE[slug]);
    return rows.map((row) => this.toReferenceRecord(row));
  }

  async updateReference(
    slug: ReferenceSlug,
    id: string,
    input: UpdateReferenceInput,
    actor?: AuditActor,
  ): Promise<ReferenceRecord> {
    if (
      input.name === undefined &&
      input.nameZh === undefined &&
      input.sortOrder === undefined &&
      input.isActive === undefined
    ) {
      throw new BadRequestException(
        'Provide at least one of name, nameZh, sortOrder, isActive',
      );
    }

    const table = REFERENCE_SLUG_TO_TABLE[slug];
    const current = await this.findReferenceOrThrow(slug, id);
    const patch = await this.buildReferencePatch(current, input);
    const updated = await this.repo.updateReference(table, id, patch);
    if (!updated) {
      throw this.referenceNotFound(slug, id);
    }

    const from: Record<string, unknown> = {};
    const to: Record<string, unknown> = {};
    for (const column of Object.keys(patch) as (keyof ReferencePatch)[]) {
      from[column] = current[column];
      to[column] = updated[column];
    }
    await this.audit.record({
      action: AUDIT_ACTIONS.referenceUpdate,
      actor: { ...actor, role: 'admin' },
      targetType: 'reference',
      targetId: id,
      metadata: { table, key: updated.key, from, to },
    });

    return this.toReferenceRecord(updated);
  }

  private async buildReferencePatch(
    current: ReferenceRow,
    input: UpdateReferenceInput,
  ): Promise<ReferencePatch> {
    const patch: ReferencePatch = {};
    const nameZh =
      input.nameZh === undefined ? undefined : blankToNull(input.nameZh);
    const nameEdited = input.name !== undefined && input.name !== current.name;
    const nameZhEdited = nameZh !== undefined && nameZh !== current.name_zh;
    if (input.name !== undefined) patch.name = input.name;
    if (nameEdited) patch.name_en_translated_by = null;
    if (nameZh !== undefined) patch.name_zh = nameZh;
    if (nameZhEdited) patch.name_zh_translated_by = null;
    if (input.sortOrder !== undefined) patch.sort_order = input.sortOrder;
    if (input.isActive !== undefined) patch.is_active = input.isActive;

    if (
      nameEdited &&
      !nameZhEdited &&
      (current.name_zh === null || current.name_zh_translated_by !== null)
    ) {
      const translated = await this.translateName(input.name!, 'en', 'zh-CN');
      if (translated !== null) {
        patch.name_zh = translated;
        patch.name_zh_translated_by = this.translator.modelId;
      }
    } else if (
      nameZhEdited &&
      !nameEdited &&
      nameZh !== null &&
      current.name_en_translated_by !== null
    ) {
      const translated = await this.translateName(nameZh, 'zh-CN', 'en');
      if (translated !== null) {
        patch.name = translated;
        patch.name_en_translated_by = this.translator.modelId;
      }
    }
    return patch;
  }

  private async translateName(
    text: string,
    from: BioLang,
    to: BioLang,
  ): Promise<string | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const translated = await Promise.race([
        this.translator.translate({
          text,
          from,
          to,
          kind: 'reference-name',
          timeoutMs: REFERENCE_TRANSLATION_TIMEOUT_MS,
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('timed out')),
            REFERENCE_TRANSLATION_TIMEOUT_MS,
          );
        }),
      ]);
      const name = blankToNull(translated);
      return name !== null && name.length <= REFERENCE_NAME_MAX_LENGTH
        ? name
        : null;
    } catch (err) {
      this.logger.warn(
        `Reference name translation ${from} -> ${to} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async getReferenceUsage(
    slug: ReferenceSlug,
    id: string,
  ): Promise<ReferenceUsage> {
    await this.findReferenceOrThrow(slug, id);
    const instructorCount = await this.repo.countReferenceLinks(
      REFERENCE_TABLE_TO_JUNCTION[REFERENCE_SLUG_TO_TABLE[slug]],
      id,
    );
    return { instructorCount };
  }

  async deleteReference(
    slug: ReferenceSlug,
    id: string,
    actor?: AuditActor,
  ): Promise<DeletedReferenceRecord> {
    const table = REFERENCE_SLUG_TO_TABLE[slug];
    await this.findReferenceOrThrow(slug, id);
    const removedLinkCount = await this.repo.countReferenceLinks(
      REFERENCE_TABLE_TO_JUNCTION[table],
      id,
    );
    const deleted = await this.repo.deleteReference(table, id);
    if (!deleted) {
      throw this.referenceNotFound(slug, id);
    }

    await this.audit.record({
      action: AUDIT_ACTIONS.referenceDelete,
      actor: { ...actor, role: 'admin' },
      targetType: 'reference',
      targetId: id,
      metadata: {
        table,
        key: deleted.key,
        name: deleted.name,
        removedLinkCount,
      },
    });

    return { ...this.toReferenceRecord(deleted), removedLinkCount };
  }

  private async findReferenceOrThrow(
    slug: ReferenceSlug,
    id: string,
  ): Promise<ReferenceRow> {
    const row = await this.repo.findReferenceById(
      REFERENCE_SLUG_TO_TABLE[slug],
      id,
    );
    if (!row) {
      throw this.referenceNotFound(slug, id);
    }
    return row;
  }

  private referenceNotFound(
    slug: ReferenceSlug,
    id: string,
  ): NotFoundException {
    return new NotFoundException(`No '${slug}' entry with id '${id}'`);
  }

  private toListRecord(
    row: AdminInstructorListRow,
    stage: InstructorStage | null | undefined,
  ): AdminInstructorListRecord {
    const { instructor_calendars: calendar, ...instructor } = row;
    return {
      ...this.toRecord(instructor),
      calendarConnected: calendar !== null,
      stage: stage ?? null,
    };
  }

  private toRecord(row: AdminInstructorRow): AdminInstructorRecord {
    return {
      id: row.id,
      authUserId: row.auth_user_id,
      email: row.email,
      firstName: row.first_name,
      lastName: row.last_name,
      displayNameEn: row.display_name_en,
      displayNameZh: row.display_name_zh,
      bioEn: row.bio_en,
      bioZh: row.bio_zh,
      dateOfBirth: row.date_of_birth,
      profilePhotoUrl: row.profile_photo_url,
      minStudentAge: row.min_student_age,
      displayOrder: row.display_order,
      preferredLanguage: row.preferred_language,
      approvalStatus: row.approval_status,
      isActive: row.is_active,
      instructorType: row.instructor_type,
      insertedAt: row.inserted_at,
      updatedAt: row.updated_at,
    };
  }

  private toReferenceRecord(row: ReferenceRow): ReferenceRecord {
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      nameZh: row.name_zh,
      nameEnTranslatedBy: row.name_en_translated_by,
      nameZhTranslatedBy: row.name_zh_translated_by,
      sortOrder: row.sort_order,
      isActive: row.is_active,
    };
  }
}
