import type { VerifiedCertification } from '../documents/verified-certifications';
import type { RateUnit } from '../lessons/pay-rates';
import {
  ADJUSTED,
  ALREADY_PAID,
  CORRECTION,
  LATE_CANCEL,
} from './payroll-lines';
import { localDate } from './payroll-time';
import type { InstructorLineRow } from './payroll.repository';

export interface StatementLine {
  date: string | null;
  description: string;
  minutes: number | null;
  rate: number | null;
  rateUnit: RateUnit | null;
  amountCents: number;
}

export interface PaidPeriod {
  id: string;
  startsOn: string;
  endsOn: string;
  paidOn: string;
  finalizedAt: string;
  currency: string;
  hasOtherCurrency: boolean;
  hasTaughtLesson: boolean;
  grossCents: number;
  lines: StatementLine[];
}

export interface EarningsStatement extends PaidPeriod {
  number: string;
  issueDate: string;
  payeeName: string;
  payeeEmail: string;
  payeeRole: string;
  ytdYear: string;
  ytdCents: number;
}

export const DEFAULT_ROLE = 'Ski and snowboard instructor';
export const STATEMENT_CURRENCY = 'CAD';

export function statementRole(
  certifications: readonly Pick<
    VerifiedCertification,
    'discipline' | 'label'
  >[],
): string {
  if (certifications.length === 0) {
    return DEFAULT_ROLE;
  }
  return certifications
    .map(
      (cert) =>
        `${cert.discipline === 'ski' ? 'Ski' : 'Snowboard'} instructor, ${cert.label}`,
    )
    .join('; ');
}

export const toCents = (amount: number | string): number =>
  Math.round(Number(amount) * 100);

function toStatementLine(row: InstructorLineRow): StatementLine {
  if (row.kind === 'adjustment') {
    return {
      date: null,
      description: row.description ?? 'Adjustment',
      minutes: null,
      rate: null,
      rateUnit: null,
      amountCents: toCents(row.amount),
    };
  }
  return {
    date: row.starts_at ? localDate(row.starts_at) : null,
    description: row.description ?? 'Lesson',
    minutes: row.minutes,
    rate: row.hourly_rate === null ? null : Number(row.hourly_rate),
    rateUnit: row.rate_unit,
    amountCents: toCents(row.amount),
  };
}

const NOT_FIRST_PAYMENT = [LATE_CANCEL, ALREADY_PAID, CORRECTION, ADJUSTED];

function isTaughtLesson(row: InstructorLineRow): boolean {
  return (
    row.kind === 'class' &&
    !NOT_FIRST_PAYMENT.some((flag) => row.flags.includes(flag))
  );
}

function byLine(a: InstructorLineRow, b: InstructorLineRow): number {
  const rank = (row: InstructorLineRow) => (row.kind === 'class' ? 0 : 1);
  return (
    rank(a) - rank(b) ||
    (a.starts_at ?? '').localeCompare(b.starts_at ?? '') ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id)
  );
}

export function paidPeriods(rows: InstructorLineRow[]): PaidPeriod[] {
  const byPeriod = new Map<string, InstructorLineRow[]>();
  for (const row of rows) {
    if (row.period?.status === 'finalized' && row.period.paid_on) {
      byPeriod.set(row.period_id, [
        ...(byPeriod.get(row.period_id) ?? []),
        row,
      ]);
    }
  }
  return [...byPeriod.values()]
    .map((periodRows) => {
      const period = periodRows[0].period as NonNullable<
        InstructorLineRow['period']
      >;
      const statementRows = periodRows.filter(
        (row) => row.currency === STATEMENT_CURRENCY,
      );
      const lines = statementRows.sort(byLine).map(toStatementLine);
      return {
        id: period.id,
        startsOn: period.starts_on,
        endsOn: period.ends_on,
        paidOn: period.paid_on as string,
        finalizedAt: period.finalized_at as string,
        currency: STATEMENT_CURRENCY,
        hasOtherCurrency: statementRows.length < periodRows.length,
        hasTaughtLesson: statementRows.some(isTaughtLesson),
        grossCents: lines.reduce((sum, line) => sum + line.amountCents, 0),
        lines,
      };
    })
    .sort(
      (a, b) =>
        b.paidOn.localeCompare(a.paidOn) ||
        b.startsOn.localeCompare(a.startsOn),
    );
}

export function yearToDateCents(
  periods: PaidPeriod[],
  period: PaidPeriod,
): number {
  const year = period.paidOn.slice(0, 4);
  return periods
    .filter(
      (other) =>
        other.paidOn.slice(0, 4) === year &&
        (other.paidOn < period.paidOn ||
          (other.paidOn === period.paidOn &&
            other.startsOn <= period.startsOn)),
    )
    .reduce((sum, other) => sum + other.grossCents, 0);
}
