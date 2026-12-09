import type { InstructorCertificationRow } from './documents.types';
import {
  type VerifiableUpload,
  verifiedCertifications,
} from './verified-certifications';

const TODAY = '2026-12-09';

let sequence = 0;

function upload(overrides: Partial<VerifiableUpload> = {}): VerifiableUpload {
  sequence += 1;
  return {
    id: `upload-${sequence}`,
    org: 'casi',
    track: 'regular',
    review_status: 'approved',
    valid_until: '2027-11-30',
    verified_level: 2,
    inserted_at: `2026-11-01T10:00:${String(sequence).padStart(2, '0')}Z`,
    ...overrides,
  };
}

function cert(
  overrides: Partial<InstructorCertificationRow> = {},
): InstructorCertificationRow {
  return {
    org: 'casi',
    track: 'regular',
    level: 2,
    is_partial: false,
    ...overrides,
  };
}

describe('verifiedCertifications', () => {
  it('lists an approved, valid upload at its verified level', () => {
    expect(verifiedCertifications([cert()], [upload()], TODAY)).toEqual([
      {
        org: 'casi',
        track: 'regular',
        level: 2,
        isPartial: false,
        discipline: 'snowboard',
        validUntil: '2027-11-30',
        label: 'CASI Level 2',
      },
    ]);
  });

  it('lists an upload that is expiring but still valid on the day', () => {
    expect(
      verifiedCertifications(
        [cert()],
        [upload({ valid_until: TODAY })],
        TODAY,
      ).map((c) => c.label),
    ).toEqual(['CASI Level 2']);
  });

  it.each([
    ['pending', { review_status: 'pending' as const }],
    ['rejected', { review_status: 'rejected' as const }],
    ['expired', { valid_until: '2026-12-08' }],
    ['missing a verified level', { verified_level: null }],
  ])('leaves out an upload that is %s', (_label, overrides) => {
    expect(
      verifiedCertifications([cert()], [upload(overrides)], TODAY),
    ).toEqual([]);
  });

  it('leaves out a self-reported certification without an upload', () => {
    expect(
      verifiedCertifications(
        [cert({ level: 4 }), cert({ org: 'csia', level: 3 })],
        [],
        TODAY,
      ),
    ).toEqual([]);
  });

  it('judges only the current upload per org and track', () => {
    const older = upload({ verified_level: 3 });
    const newer = upload({ review_status: 'pending' });
    expect(verifiedCertifications([cert()], [older, newer], TODAY)).toEqual([]);
  });

  it('prints the verified level, never the self-reported one', () => {
    expect(
      verifiedCertifications(
        [cert({ level: 4 })],
        [upload({ verified_level: 2 })],
        TODAY,
      ).map((c) => c.label),
    ).toEqual(['CASI Level 2']);
  });

  it('marks a level the instructor holds only partially', () => {
    expect(
      verifiedCertifications(
        [cert({ org: 'csia', level: 3, is_partial: true })],
        [upload({ org: 'csia', verified_level: 3 })],
        TODAY,
      ),
    ).toMatchObject([
      { label: 'CSIA Level 3 Partial', isPartial: true, discipline: 'ski' },
    ]);
  });

  it('does not mark a verified level below the partial one', () => {
    expect(
      verifiedCertifications(
        [cert({ org: 'csia', level: 3, is_partial: true })],
        [upload({ org: 'csia', verified_level: 2 })],
        TODAY,
      ).map((c) => c.label),
    ).toEqual(['CSIA Level 2']);
  });

  it('puts the regular track first, then the highest level', () => {
    expect(
      verifiedCertifications(
        [],
        [
          upload({ org: 'csia', track: 'park', verified_level: 2 }),
          upload({ org: 'casi', verified_level: 2 }),
          upload({ org: 'csia', verified_level: 3 }),
          upload({ org: 'casi', track: 'carving', verified_level: 1 }),
        ],
        TODAY,
      ).map((c) => c.label),
    ).toEqual([
      'CSIA Level 3',
      'CASI Level 2',
      'CSIA Park Level 2',
      'CASI Carving Level 1',
    ]);
  });
});
