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
    verified_partial: false,
    inserted_at: `2026-11-01T10:00:${String(sequence).padStart(2, '0')}Z`,
    ...overrides,
  };
}

describe('verifiedCertifications', () => {
  it('lists an approved, valid upload at its verified level', () => {
    expect(verifiedCertifications([upload()], TODAY)).toEqual([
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
      verifiedCertifications([upload({ valid_until: TODAY })], TODAY).map(
        (c) => c.label,
      ),
    ).toEqual(['CASI Level 2']);
  });

  it.each([
    ['pending', { review_status: 'pending' as const }],
    ['rejected', { review_status: 'rejected' as const }],
    ['expired', { valid_until: '2026-12-08' }],
    ['missing a verified level', { verified_level: null }],
  ])('leaves out an upload that is %s', (_label, overrides) => {
    expect(verifiedCertifications([upload(overrides)], TODAY)).toEqual([]);
  });

  it('lists nothing without an upload', () => {
    expect(verifiedCertifications([], TODAY)).toEqual([]);
  });

  it('judges only the current upload per org and track', () => {
    const older = upload({ verified_level: 3 });
    const newer = upload({ review_status: 'pending' });
    expect(verifiedCertifications([older, newer], TODAY)).toEqual([]);
  });

  it('marks a level verified as partial', () => {
    expect(
      verifiedCertifications(
        [upload({ org: 'csia', verified_level: 3, verified_partial: true })],
        TODAY,
      ),
    ).toMatchObject([
      { label: 'CSIA Level 3 Partial', isPartial: true, discipline: 'ski' },
    ]);
  });

  it('prints a level without a recorded partial flag as full', () => {
    expect(
      verifiedCertifications(
        [upload({ org: 'csia', verified_level: 3, verified_partial: null })],
        TODAY,
      ).map((c) => c.label),
    ).toEqual(['CSIA Level 3']);
  });

  it('puts the regular track first, then the highest level', () => {
    expect(
      verifiedCertifications(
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
