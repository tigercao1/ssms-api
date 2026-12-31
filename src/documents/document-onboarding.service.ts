import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AUDIT_ACTIONS, type AuditActor } from '../audit/audit.types';
import { DocumentAssignmentsRepository } from './document-assignments.repository';
import { DocumentNotificationsService } from './document-notifications.service';
import { DocumentSubjectsRepository } from './document-subjects.repository';
import { DocumentTemplatesRepository } from './document-templates.repository';
import type { AssignmentResult, GroupSyncChange } from './documents.types';

export interface AssignPublishedOptions {
  /** Open the email with the approval (admin approval only). */
  approved?: boolean;
  /** Who caused it, for the audit of archived assignments; the system otherwise. */
  actor?: AuditActor;
}

/**
 * Brings one instructor's group documents in line with their type and
 * approval (on admin approval, on activation of an already-approved
 * instructor, and on a type change): open assignments of documents published
 * to a group that no longer includes them are archived, and every `live`
 * template published to a group that includes them is assigned, each for its
 * own season, followed by one `documents.assigned` email listing the newly
 * assigned documents. Instructors who are not approved and active get
 * nothing new. Existing and completed assignments, and documents published
 * to selected people, are kept, so repeating it is safe. The database does both under a
 * lock on the instructor row, after re-reading their type.
 *
 * Never throws: activation and approval must succeed even when this fails,
 * so failures are logged and resolve to `null`.
 */
@Injectable()
export class DocumentOnboardingService {
  private readonly logger = new Logger(DocumentOnboardingService.name);

  constructor(
    private readonly templates: DocumentTemplatesRepository,
    private readonly subjects: DocumentSubjectsRepository,
    private readonly assignmentRows: DocumentAssignmentsRepository,
    private readonly notifications: DocumentNotificationsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Syncs the instructor's group documents. `approved: true` opens the email
   * with the approval. Resolves to the counts, or `null` when the instructor
   * is missing, not approved or inactive, or the sync failed.
   */
  async assignPublished(
    instructorId: string,
    options: AssignPublishedOptions = {},
  ): Promise<AssignmentResult | null> {
    return this.guard(instructorId, () => this.sync(instructorId, options));
  }

  /** {@link assignPublished} for the instructor whose `auth_user_id` is `authUserId`. */
  async assignPublishedForAuthUser(
    authUserId: string,
    options: AssignPublishedOptions = {},
  ): Promise<AssignmentResult | null> {
    return this.guard(`auth user ${authUserId}`, async () => {
      const instructor =
        await this.subjects.findInstructorByAuthUser(authUserId);
      if (!instructor) {
        this.logger.warn(
          `No instructor for auth user ${authUserId}; no documents assigned.`,
        );
        return null;
      }
      return this.sync(instructor.id, options);
    });
  }

  private async sync(
    instructorId: string,
    options: AssignPublishedOptions,
  ): Promise<AssignmentResult | null> {
    const changes = await this.assignmentRows.syncInstructorGroup(instructorId);
    const instructor = await this.subjects.findInstructor(instructorId);
    if (!instructor) {
      this.logger.warn(
        `Instructor ${instructorId} not found; no documents assigned.`,
      );
      return null;
    }
    for (const change of changes) {
      if (change.change === 'archived') {
        await this.recordArchive(instructorId, change, options.actor);
      }
    }
    if (instructor.approval_status !== 'approved' || !instructor.is_active) {
      return null;
    }
    const createdIds = new Set(
      changes
        .filter((change) => change.change === 'created')
        .map((change) => change.templateId),
    );
    const published = (
      await this.templates.listLiveForAll(
        'instructor',
        null,
        instructor.instructor_type,
      )
    ).filter((template) => template.source_key && template.season);
    const created = published.filter((template) => createdIds.has(template.id));
    if (created.length > 0) {
      const seasons = [...new Set(created.map((t) => t.season))];
      void this.notifications
        .sendAssigned(
          instructor,
          created,
          seasons.length === 1 ? seasons[0] : null,
          { approved: options.approved === true },
        )
        .catch((err: unknown) => {
          this.logger.error(
            `Could not email instructor ${instructor.id} their documents: ` +
              errorMessage(err),
          );
        });
    }
    return {
      created: createdIds.size,
      skipped: Math.max(published.length - createdIds.size, 0),
    };
  }

  private async recordArchive(
    instructorId: string,
    change: GroupSyncChange,
    actor: AuditActor | undefined,
  ): Promise<void> {
    await this.audit.record({
      action: AUDIT_ACTIONS.documentAssignmentArchive,
      actor: actor ? { ...actor, role: 'admin' } : { role: 'system' },
      targetType: 'document_assignment',
      targetId: change.assignmentId,
      metadata: {
        templateId: change.templateId,
        subjectType: 'instructor',
        subjectId: instructorId,
        season: change.season,
        reason: 'instructor_type',
      },
    });
  }

  private async guard(
    who: string,
    run: () => Promise<AssignmentResult | null>,
  ): Promise<AssignmentResult | null> {
    try {
      return await run();
    } catch (err) {
      this.logger.error(
        `Auto-assigning documents to ${who} failed: ${errorMessage(err)}`,
      );
      return null;
    }
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
