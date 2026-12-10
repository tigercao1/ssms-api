import {
  formatCertification,
  type TrainerDiscipline,
} from '../instructors/cert-display.formatter';
import {
  certificationState,
  currentUploads,
  isCertificationSatisfied,
} from './certification-validity';
import type {
  CertificationUploadRow,
  CertOrg,
  CertTrack,
} from './documents.types';

export interface VerifiedCertification {
  org: CertOrg;
  track: CertTrack;
  level: number;
  isPartial: boolean;
  discipline: TrainerDiscipline;
  validUntil: string;
  label: string;
}

export type VerifiableUpload = Pick<
  CertificationUploadRow,
  | 'id'
  | 'org'
  | 'track'
  | 'review_status'
  | 'valid_until'
  | 'verified_level'
  | 'verified_partial'
  | 'inserted_at'
>;

const DISCIPLINE: Record<CertOrg, TrainerDiscipline> = {
  csia: 'ski',
  casi: 'snowboard',
};

function byTrackThenLevel(
  a: VerifiedCertification,
  b: VerifiedCertification,
): number {
  return (
    Number(b.track === 'regular') - Number(a.track === 'regular') ||
    b.level - a.level ||
    a.org.localeCompare(b.org) ||
    a.track.localeCompare(b.track)
  );
}

export function verifiedCertifications(
  uploads: readonly VerifiableUpload[],
  today: string,
): VerifiedCertification[] {
  const current = currentUploads(
    uploads.map((upload) => ({ ...upload, insertedAt: upload.inserted_at })),
  );
  const verified: VerifiedCertification[] = [];
  for (const upload of current.values()) {
    const level = upload.verified_level;
    const isPartial = upload.verified_partial;
    const state = certificationState(
      { reviewStatus: upload.review_status, validUntil: upload.valid_until },
      today,
    );
    if (
      upload.review_status !== 'approved' ||
      level == null ||
      isPartial == null ||
      !isCertificationSatisfied(state)
    ) {
      continue;
    }
    verified.push({
      org: upload.org,
      track: upload.track,
      level,
      isPartial,
      discipline: DISCIPLINE[upload.org],
      validUntil: upload.valid_until,
      label: formatCertification({
        org: upload.org,
        track: upload.track,
        level,
        isPartial,
      }),
    });
  }
  return verified.sort(byTrackThenLevel);
}
