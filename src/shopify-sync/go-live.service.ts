import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { torontoToday } from '../documents/certification-validity';
import { DocumentSubjectsRepository } from '../documents/document-subjects.repository';
import {
  isOnboardingCompleteFor,
  lockFor,
  MeDocumentsService,
  toCertificationItems,
} from '../documents/me-documents.service';
import type {
  CertificationUploadRow,
  ChecklistItem,
  DocumentChecklistItem,
} from '../documents/documents.types';
import {
  type GoLiveDocument,
  type GoLiveHold,
  goLiveReadiness,
  type GoLiveReadiness,
  type GoLiveSnapshot,
  type GoLiveStatus,
  verifiedCertifications,
} from './go-live';
import {
  type InstructorStage,
  instructorStage,
  nonAffiliatedStage,
} from './instructor-stage';
import { InstructorSyncRepository } from './instructor-sync.repository';
import { isNonAffiliated } from '../instructors/instructor-type';
import {
  type InstructorShopifyState,
  type InstructorSnapshot,
  isApprovedAndActive,
  isVisible,
  type SyncCertRow,
  type SyncTrainerRow,
} from './instructor-sync.types';
import { LegacyRoster } from './legacy-roster';
import { storefrontBaseUrl } from './storefront-url';

export const DEFAULT_STOREFRONT_LIVE_BASE_URL =
  'https://ssnow.club/pages/our-team/';

export interface GoLiveAssessment {
  readiness: GoLiveReadiness;
  publishable: InstructorSnapshot;
  snapshot: GoLiveSnapshot;
}

export interface InstructorSummary {
  stage: InstructorStage | null;
  onboardingComplete: boolean;
  certifications: SyncCertRow[];
  trainers: SyncTrainerRow[];
}

function goLiveSnapshot(
  snapshot: InstructorSnapshot,
  certificationUploads: CertificationUploadRow[],
  documents: DocumentChecklistItem[],
): GoLiveSnapshot {
  return {
    ...snapshot,
    certificationUploads,
    documents: documents.filter(
      (item): item is typeof item & GoLiveDocument =>
        item.assignmentId !== null,
    ),
  };
}

function isLive(
  snapshot: InstructorSnapshot,
  state: InstructorShopifyState | null | undefined,
): boolean {
  return isVisible(snapshot.instructor) && state?.last_status === 'active';
}

function onboardingItems(
  snapshot: InstructorSnapshot,
  certificationUploads: CertificationUploadRow[],
  documents: DocumentChecklistItem[],
  today: string,
): ChecklistItem[] {
  return [
    ...documents,
    ...toCertificationItems(
      snapshot.certifications,
      certificationUploads,
      today,
      false,
    ),
  ];
}

@Injectable()
export class GoLiveService {
  private readonly logger = new Logger(GoLiveService.name);

  constructor(
    private readonly repo: InstructorSyncRepository,
    private readonly subjects: DocumentSubjectsRepository,
    private readonly documents: MeDocumentsService,
    private readonly config: ConfigService,
    private readonly legacy: LegacyRoster,
  ) {}

  async assess(
    instructorId: string,
    today = torontoToday(),
  ): Promise<GoLiveAssessment | null> {
    const snapshot = await this.repo.loadSnapshot(instructorId);
    if (!snapshot) {
      return null;
    }
    const [certificationUploads, documents] = await Promise.all([
      this.subjects.listCertificationUploads(instructorId),
      isVisible(snapshot.instructor)
        ? this.documents.onboardingDocuments(snapshot.instructor)
        : Promise.resolve([]),
    ]);
    const goLive = goLiveSnapshot(snapshot, certificationUploads, documents);
    return {
      readiness: goLiveReadiness(goLive, today),
      publishable: {
        ...snapshot,
        certifications: verifiedCertifications(goLive, today),
      },
      snapshot: goLive,
    };
  }

  async stages(
    instructorIds: readonly string[],
    today = torontoToday(),
  ): Promise<Map<string, InstructorStage>> {
    const summaries = await this.summaries(instructorIds, today);
    return new Map(
      [...summaries].flatMap(([id, { stage }]) =>
        stage === null ? [] : [[id, stage] as const],
      ),
    );
  }

  async summaries(
    instructorIds: readonly string[],
    today = torontoToday(),
  ): Promise<Map<string, InstructorSummary>> {
    const snapshots = await this.repo.loadSnapshots(instructorIds);
    const found = [...snapshots.keys()];
    const instructorsWhere = (
      keep: (snapshot: InstructorSnapshot) => boolean,
    ) =>
      [...snapshots.values()]
        .filter(keep)
        .map((snapshot) => snapshot.instructor);
    const idsWhere = (keep: (snapshot: InstructorSnapshot) => boolean) =>
      instructorsWhere(keep).map((instructor) => instructor.id);
    const [uploads, documents, states] = await Promise.all([
      this.subjects.listCertificationUploadsFor(found),
      this.documents.onboardingDocumentsFor(
        instructorsWhere((snapshot) =>
          isApprovedAndActive(snapshot.instructor),
        ),
      ),
      this.repo.getStates(
        idsWhere((snapshot) => isVisible(snapshot.instructor)),
      ),
    ]);
    return new Map(
      [...snapshots].map(([id, snapshot]) => {
        const instructorUploads = uploads.get(id) ?? [];
        const instructorDocuments = documents.get(id) ?? [];
        const goLive = goLiveSnapshot(
          snapshot,
          instructorUploads,
          instructorDocuments,
        );
        const items = onboardingItems(
          snapshot,
          instructorUploads,
          instructorDocuments,
          today,
        );
        return [
          id,
          {
            stage: isNonAffiliated(snapshot.instructor)
              ? nonAffiliatedStage(goLive, items, today)
              : instructorStage(
                  goLive,
                  goLiveReadiness(goLive, today),
                  isLive(snapshot, states.get(id)),
                  today,
                ),
            onboardingComplete:
              lockFor(snapshot.instructor) === null &&
              isOnboardingCompleteFor(snapshot.instructor, items),
            certifications: snapshot.certifications,
            trainers: snapshot.trainers,
          },
        ];
      }),
    );
  }

  async mine(authUserId: string): Promise<GoLiveStatus> {
    const instructor = await this.documents.instructorFor(authUserId);
    return this.status(instructor.id);
  }

  async status(
    instructorId: string,
    today = torontoToday(),
  ): Promise<GoLiveStatus> {
    const [assessment, state] = await Promise.all([
      this.assess(instructorId, today),
      this.repo.getState(instructorId),
    ]);
    if (!assessment) {
      throw new NotFoundException(`Instructor ${instructorId} not found`);
    }
    const live = isLive(assessment.publishable, state);
    const handle = state?.shopify_handle ?? null;
    return {
      live,
      stage: instructorStage(
        assessment.snapshot,
        assessment.readiness,
        live,
        today,
      ),
      ready: assessment.readiness.ready,
      liveUrl: live && handle ? `${this.liveBaseUrl()}${handle}` : null,
      missing: assessment.readiness.missing,
      certifications: assessment.readiness.certifications,
      hold: assessment.readiness.ready
        ? await this.hold(assessment.publishable, state)
        : null,
    };
  }

  private async hold(
    snapshot: InstructorSnapshot,
    state: InstructorShopifyState | null,
  ): Promise<GoLiveHold | null> {
    try {
      return await this.legacy.holdFor(snapshot.instructor, state);
    } catch (err) {
      this.logger.warn(
        `Could not check legacy pairing for ${snapshot.instructor.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private liveBaseUrl(): string {
    return storefrontBaseUrl(
      this.config,
      'STOREFRONT_LIVE_BASE_URL',
      DEFAULT_STOREFRONT_LIVE_BASE_URL,
    );
  }
}
