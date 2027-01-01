import { lessonWaiver, waiverYearFirstDay } from './lesson-waiver-status';

describe('lessonWaiver', () => {
  it('starts the waiver year on July 1', () => {
    expect(waiverYearFirstDay('2027-01-10')).toBe('2026-07-01');
    expect(waiverYearFirstDay('2027-06-30')).toBe('2026-07-01');
    expect(waiverYearFirstDay('2027-07-01')).toBe('2027-07-01');
  });

  it('counts a waiver signed in the lesson’s waiver year on or before the lesson date, Toronto time', () => {
    expect(lessonWaiver(['2027-01-09T04:59:00Z'], '2027-01-08')).toEqual({
      status: 'signed',
      signedAt: '2027-01-09T04:59:00Z',
    });
    expect(lessonWaiver(['2026-07-01T04:00:00Z'], '2027-01-08').status).toBe(
      'signed',
    );
  });

  it('shows a waiver signed after the lesson as signed after the lesson', () => {
    expect(lessonWaiver(['2027-01-09T05:00:00Z'], '2027-01-08')).toEqual({
      status: 'signed_after_lesson',
      signedAt: '2027-01-09T05:00:00Z',
    });
  });

  it('needs a re-sign when the only waiver is from an earlier waiver year', () => {
    expect(
      lessonWaiver(
        ['2026-07-01T03:59:00Z', '2025-09-01T12:00:00Z'],
        '2027-01-08',
      ),
    ).toEqual({ status: 'needs_resign', signedAt: '2026-07-01T03:59:00Z' });
    expect(lessonWaiver(['2026-12-01T12:00:00Z'], '2027-07-01').status).toBe(
      'needs_resign',
    );
  });

  it('prefers the latest valid waiver and waits when there is none', () => {
    expect(
      lessonWaiver(
        [
          '2027-02-01T12:00:00Z',
          '2026-09-01T12:00:00Z',
          '2026-12-01T12:00:00Z',
        ],
        '2027-01-08',
      ),
    ).toEqual({ status: 'signed', signedAt: '2026-12-01T12:00:00Z' });
    expect(lessonWaiver([], '2027-01-08')).toEqual({
      status: 'waiting',
      signedAt: null,
    });
  });
});
