import {
  DEFAULT_ROLE,
  paidPeriods,
  statementRole,
  yearToDateCents,
} from './earnings-statements';
import type { InstructorLineRow, PayrollPeriodRow } from './payroll.repository';

const INSTRUCTOR = '2d8b6e3a-4c5f-4a7b-8c9d-0e1f2a3b4c5d';
let sequence = 0;

function period(
  startsOn: string,
  paidOn: string | null,
  status: PayrollPeriodRow['status'] = 'finalized',
): PayrollPeriodRow {
  return {
    id: `period-${startsOn}`,
    starts_on: startsOn,
    ends_on: `${startsOn}+13`,
    status,
    finalized_at: null,
    finalized_by: null,
    paid_on: paidOn,
  };
}

function line(
  owner: PayrollPeriodRow,
  overrides: Partial<InstructorLineRow> = {},
): InstructorLineRow {
  sequence += 1;
  return {
    id: `line-${String(sequence).padStart(3, '0')}`,
    period_id: owner.id,
    instructor_id: INSTRUCTOR,
    class_id: `class-${sequence}`,
    kind: 'class',
    description: 'Private 90',
    lesson_type_id: null,
    class_status: 'completed',
    starts_at: '2026-01-02T15:00:00.000Z',
    ends_at: '2026-01-02T16:30:00.000Z',
    customer_names: ['Ada L.'],
    minutes: 90,
    hourly_rate: '40.00',
    rate_unit: 'hour',
    currency: 'CAD',
    amount: '60.00',
    flags: [],
    created_at: `2026-01-10T00:00:${String(sequence % 60).padStart(2, '0')}Z`,
    lesson_type: null,
    period: owner,
    class: null,
    ...overrides,
  };
}

describe('paidPeriods', () => {
  it('groups finalized lines by period, newest payment first, and skips open periods', () => {
    const december = period('2025-12-15', '2026-01-02');
    const january = period('2025-12-29', '2026-01-16');
    const open = period('2026-01-12', null, 'open');
    const periods = paidPeriods([
      line(december),
      line(january),
      line(open),
      line(january, { kind: 'adjustment', class_id: null, amount: '-5.25' }),
    ]);
    expect(periods.map((p) => [p.id, p.paidOn, p.grossCents])).toEqual([
      [january.id, '2026-01-16', 5475],
      [december.id, '2026-01-02', 6000],
    ]);
  });

  it('totals the stored amounts and never recomputes rate times minutes', () => {
    const paid = period('2025-12-15', '2026-01-02');
    const [only] = paidPeriods([
      line(paid, { minutes: 90, hourly_rate: '40.00', amount: '61.10' }),
      line(paid, { minutes: 60, hourly_rate: '40.00', amount: '0.10' }),
      line(paid, { minutes: 60, hourly_rate: '40.00', amount: '0.20' }),
    ]);
    expect(only.grossCents).toBe(6140);
    expect(only.lines.map((l) => l.amountCents)).toEqual([6110, 10, 20]);
  });

  it('lists lessons by start time, then adjustments, without customer names', () => {
    const paid = period('2025-12-15', '2026-01-02');
    const [only] = paidPeriods([
      line(paid, {
        kind: 'adjustment',
        class_id: null,
        description: 'Clinic bonus',
        starts_at: null,
        minutes: null,
        hourly_rate: null,
        amount: '25.00',
      }),
      line(paid, {
        description: 'Group 60',
        starts_at: '2025-12-20T15:00:00.000Z',
        minutes: 60,
        hourly_rate: '200.00',
        rate_unit: 'day',
        amount: '200.00',
      }),
      line(paid, { starts_at: '2025-12-16T04:30:00.000Z' }),
    ]);
    expect(only.lines).toEqual([
      {
        date: '2025-12-15',
        description: 'Private 90',
        minutes: 90,
        rate: 40,
        rateUnit: 'hour',
        amountCents: 6000,
      },
      {
        date: '2025-12-20',
        description: 'Group 60',
        minutes: 60,
        rate: 200,
        rateUnit: 'day',
        amountCents: 20000,
      },
      {
        date: null,
        description: 'Clinic bonus',
        minutes: null,
        rate: null,
        rateUnit: null,
        amountCents: 2500,
      },
    ]);
  });

  it('flags a period with a line in another currency and keeps only its CAD lines', () => {
    const cad = period('2025-12-15', '2026-01-02');
    const mixed = period('2025-12-29', '2026-01-16');
    const periods = paidPeriods([
      line(cad),
      line(mixed, { amount: '100.00' }),
      line(mixed, {
        kind: 'adjustment',
        class_id: null,
        currency: 'USD',
        amount: '50.00',
      }),
    ]);
    expect(
      periods.map((p) => [
        p.id,
        p.currency,
        p.hasOtherCurrency,
        p.grossCents,
        p.lines.length,
      ]),
    ).toEqual([
      [mixed.id, 'CAD', true, 10000, 1],
      [cad.id, 'CAD', false, 6000, 1],
    ]);
  });
  it('marks a period as taught only when it has a CAD lesson paid for the first time', () => {
    const taught = period('2025-12-01', '2025-12-19');
    const adjustmentOnly = period('2025-12-15', '2026-01-02');
    const lateCancelOnly = period('2025-12-29', '2026-01-16');
    const otherCurrencyLesson = period('2026-01-12', '2026-01-30');
    const markerOnly = period('2026-01-26', '2026-02-13');
    const correctionOnly = period('2026-02-09', '2026-02-27');
    const adjustedOnly = period('2026-02-23', '2026-03-13');
    const lessonWithMarkers = period('2026-03-09', '2026-03-27');
    const reassignedLate = period('2026-03-23', '2026-04-10');
    const marker = { amount: '0.00', flags: ['already_paid'] };
    const correction = { amount: '-20.00', flags: ['late', 'correction'] };
    const adjustment = { kind: 'adjustment' as const, class_id: null };
    const periods = paidPeriods([
      line(taught),
      line(taught, adjustment),
      line(adjustmentOnly, adjustment),
      line(lateCancelOnly, {
        class_status: 'cancelled',
        amount: '-60.00',
        flags: ['late_cancel'],
      }),
      line(lateCancelOnly, {
        amount: '-60.00',
        flags: ['late_cancel', 'reassigned'],
      }),
      line(otherCurrencyLesson, { currency: 'USD' }),
      line(otherCurrencyLesson, adjustment),
      line(markerOnly, marker),
      line(correctionOnly, correction),
      line(adjustedOnly, {
        amount: '15.00',
        flags: ['adjusted', 'changed_length'],
      }),
      line(lessonWithMarkers),
      line(lessonWithMarkers, marker),
      line(lessonWithMarkers, correction),
      line(reassignedLate, { flags: ['late', 'reassigned'] }),
    ]);
    expect(periods.map((p) => [p.id, p.hasTaughtLesson])).toEqual([
      [reassignedLate.id, true],
      [lessonWithMarkers.id, true],
      [adjustedOnly.id, false],
      [correctionOnly.id, false],
      [markerOnly.id, false],
      [otherCurrencyLesson.id, false],
      [lateCancelOnly.id, false],
      [adjustmentOnly.id, false],
      [taught.id, true],
    ]);
  });
});

describe('yearToDateCents', () => {
  it('sums periods paid in the same calendar year up to and including this one', () => {
    const periods = paidPeriods([
      line(period('2025-12-01', '2025-12-19'), { amount: '100.00' }),
      line(period('2025-12-15', '2026-01-02'), { amount: '10.00' }),
      line(period('2025-12-29', '2026-01-16'), { amount: '20.00' }),
      line(period('2026-01-12', '2026-01-30'), { amount: '40.00' }),
    ]);
    const byStart = (startsOn: string) =>
      periods.find((p) => p.startsOn === startsOn)!;
    expect(yearToDateCents(periods, byStart('2025-12-01'))).toBe(10000);
    expect(yearToDateCents(periods, byStart('2025-12-15'))).toBe(1000);
    expect(yearToDateCents(periods, byStart('2025-12-29'))).toBe(3000);
    expect(yearToDateCents(periods, byStart('2026-01-12'))).toBe(7000);
  });

  it('sums only CAD lines when another period was paid in another currency', () => {
    const periods = paidPeriods([
      line(period('2025-12-15', '2026-01-02'), { amount: '10.00' }),
      line(period('2025-12-29', '2026-01-16'), {
        currency: 'USD',
        amount: '500.00',
      }),
      line(period('2026-01-12', '2026-01-30'), { amount: '40.00' }),
    ]);
    const byStart = (startsOn: string) =>
      periods.find((p) => p.startsOn === startsOn)!;
    expect(yearToDateCents(periods, byStart('2026-01-12'))).toBe(5000);
  });

  it('orders periods paid on the same day by their start date', () => {
    const periods = paidPeriods([
      line(period('2025-12-15', '2026-01-16'), { amount: '10.00' }),
      line(period('2025-12-29', '2026-01-16'), { amount: '20.00' }),
    ]);
    const [later, earlier] = periods;
    expect(later.startsOn).toBe('2025-12-29');
    expect(yearToDateCents(periods, earlier)).toBe(1000);
    expect(yearToDateCents(periods, later)).toBe(3000);
  });
});

describe('statementRole', () => {
  it('reads "Ski and snowboard instructor" without a verified certification', () => {
    expect(statementRole([])).toBe(DEFAULT_ROLE);
    expect(DEFAULT_ROLE).toBe('Ski and snowboard instructor');
  });

  it('names the discipline of each certification, in the given order', () => {
    expect(
      statementRole([
        { discipline: 'ski', label: 'CSIA Level 3' },
        { discipline: 'snowboard', label: 'CASI Level 2' },
      ]),
    ).toBe('Ski instructor, CSIA Level 3; Snowboard instructor, CASI Level 2');
  });
});
