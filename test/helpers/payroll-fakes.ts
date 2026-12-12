import {
  DatabaseError,
  PG_FOREIGN_KEY_VIOLATION,
} from '../../src/database/db-result';
import type { ClassStatus } from '../../src/lessons/lessons.types';
import type { RateUnit } from '../../src/lessons/pay-rates';
import type { PayRateRow } from '../../src/lessons/pay-rates.repository';
import {
  EarningsStatementIssuesRepository,
  type NewStatementIssue,
  type StatementIssueRow,
} from '../../src/payroll/earnings-statement-issues.repository';
import { daysBetween, localDate } from '../../src/payroll/payroll-time';
import {
  type AdjustmentInsert,
  type ApprovalStatus,
  type InstructorApprovalRow,
  type InstructorClassRow,
  type InstructorLineRow,
  type InstructorEmbed,
  type LateClassRow,
  type PayrollClassRow,
  type PayrollLineRow,
  PayrollRepository,
  type PayrollPeriodRow,
  type PayrollSettingsRow,
  type SnapshotLine,
} from '../../src/payroll/payroll.repository';

export const ADA_ID = '2d8b6e3a-4c5f-4a7b-8c9d-0e1f2a3b4c5d';
export const BO_ID = '3e9c7f4b-5d6a-4b8c-9d0e-1f2a3b4c5d6e';
export const PRIVATE_90 = '4fad8a5c-6e7b-4c9d-8e1f-2a3b4c5d6e7f';
export const GROUP_60 = '5abe9b6d-7f8c-4dae-9f2a-3b4c5d6e7f8a';

let sequence = 0;
export const nextPayrollId = () =>
  `00000000-0000-4000-9000-${String(++sequence).padStart(12, '0')}`;

const prerequisite = (detail: string) =>
  new DatabaseError('payroll', '55000', detail);

export class InMemoryPayrollRepository extends PayrollRepository {
  settingsRow: PayrollSettingsRow = {
    anchor_date: '2025-12-15',
    period_days: 14,
    updated_at: '2026-10-01T00:00:00.000Z',
  };
  periods: PayrollPeriodRow[] = [];
  lineRows: PayrollLineRow[] = [];
  classes: (PayrollClassRow & InstructorClassRow)[] = [];
  instructorUsers = new Map<string, InstructorApprovalRow>();
  rates: PayRateRow[] = [];
  instructorNames = new Map<string, InstructorEmbed>([
    [
      ADA_ID,
      {
        display_name_en: 'Ada Lin',
        display_name_zh: '林艾达',
        email: 'ada@example.com',
      },
    ],
    [
      BO_ID,
      {
        display_name_en: 'Bo Chen',
        display_name_zh: null,
        email: 'bo@example.com',
      },
    ],
  ]);
  lessonTypes = new Map<string, { name_en: string; name_zh: string | null }>([
    [PRIVATE_90, { name_en: 'Private 90', name_zh: '私教90分钟' }],
    [GROUP_60, { name_en: 'Group 60', name_zh: null }],
  ]);
  private clock = Date.parse('2026-10-10T00:00:00.000Z');

  private tick(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  addClass(input: {
    instructorId?: string;
    lessonTypeId?: string | null;
    startsAt: string;
    minutes?: number;
    status?: ClassStatus;
    customers?: [string | null, string | null][];
    location?: string | null;
  }): PayrollClassRow & InstructorClassRow {
    const instructorId = input.instructorId ?? ADA_ID;
    const lessonTypeId =
      input.lessonTypeId === undefined ? PRIVATE_90 : input.lessonTypeId;
    const row: PayrollClassRow & InstructorClassRow = {
      id: nextPayrollId(),
      instructor_id: instructorId,
      lesson_type_id: lessonTypeId,
      starts_at: new Date(input.startsAt).toISOString(),
      ends_at: new Date(
        Date.parse(input.startsAt) + (input.minutes ?? 90) * 60_000,
      ).toISOString(),
      status: input.status ?? 'completed',
      instructor: this.instructorNames.get(instructorId) ?? null,
      lesson_type: lessonTypeId
        ? (this.lessonTypes.get(lessonTypeId) ?? null)
        : null,
      participants: (input.customers ?? []).map(([first, last]) => ({
        customer: { first_name: first, last_name: last },
      })),
      location: input.location ? { name: input.location } : null,
    };
    this.classes.push(row);
    return row;
  }

  addRate(input: {
    lessonTypeId?: string;
    instructorId?: string | null;
    hourlyRate: number | string;
    rateUnit?: RateUnit;
    from: string;
    to?: string | null;
    currency?: string;
  }): void {
    this.rates.push({
      id: nextPayrollId(),
      lesson_type_id: input.lessonTypeId ?? PRIVATE_90,
      instructor_id: input.instructorId ?? null,
      hourly_rate: input.hourlyRate,
      rate_unit: input.rateUnit ?? 'hour',
      currency: input.currency ?? 'CAD',
      effective_from: input.from,
      effective_to: input.to ?? null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
  }

  addInstructorUser(
    authUserId: string,
    instructorId: string,
    approvalStatus: ApprovalStatus,
    isActive = true,
  ): void {
    this.instructorUsers.set(authUserId, {
      id: instructorId,
      approval_status: approvalStatus,
      is_active: isActive,
    });
  }

  private isFinalized(periodId: string): boolean {
    return this.periods.some(
      (p) => p.id === periodId && p.status === 'finalized',
    );
  }

  settings(): Promise<PayrollSettingsRow> {
    return Promise.resolve({ ...this.settingsRow });
  }

  setAnchor(anchorDate: string): Promise<void> {
    if (this.periods.some((p) => p.status === 'finalized')) {
      throw prerequisite('a payroll period is finalized');
    }
    const misaligned = (p: PayrollPeriodRow) =>
      daysBetween(anchorDate, p.starts_on) % 14 !== 0;
    const doomed = new Set(this.periods.filter(misaligned).map((p) => p.id));
    if (this.lineRows.some((l) => doomed.has(l.period_id))) {
      throw prerequisite('payroll adjustments exist');
    }
    this.periods = this.periods.filter((p) => !doomed.has(p.id));
    this.settingsRow = { ...this.settingsRow, anchor_date: anchorDate };
    return Promise.resolve();
  }

  hasFinalizedPeriod(): Promise<boolean> {
    return Promise.resolve(this.periods.some((p) => p.status === 'finalized'));
  }

  ensurePeriods(
    periods: { starts_on: string; ends_on: string }[],
  ): Promise<PayrollPeriodRow[]> {
    for (const period of periods) {
      if (!this.periods.some((p) => p.starts_on === period.starts_on)) {
        this.periods.push({
          id: nextPayrollId(),
          ...period,
          status: 'open',
          finalized_at: null,
          finalized_by: null,
          paid_on: null,
        });
      }
    }
    const wanted = new Set(periods.map((p) => p.starts_on));
    return Promise.resolve(
      this.periods
        .filter((p) => wanted.has(p.starts_on))
        .sort((a, b) => a.starts_on.localeCompare(b.starts_on))
        .map((p) => ({ ...p })),
    );
  }

  findPeriod(id: string): Promise<PayrollPeriodRow | null> {
    const period = this.periods.find((p) => p.id === id);
    return Promise.resolve(period ? { ...period } : null);
  }

  classesBetween(from: string, to: string): Promise<PayrollClassRow[]> {
    return Promise.resolve(
      this.classes.filter(
        (c) =>
          Date.parse(c.starts_at) >= Date.parse(from) &&
          Date.parse(c.starts_at) < Date.parse(to) &&
          c.status !== 'cancelled',
      ),
    );
  }

  ratesFor(lessonTypeIds: string[]): Promise<PayRateRow[]> {
    return Promise.resolve(
      this.rates.filter((r) => lessonTypeIds.includes(r.lesson_type_id)),
    );
  }

  lines(periodId: string): Promise<PayrollLineRow[]> {
    return Promise.resolve(
      this.lineRows
        .filter((l) => l.period_id === periodId)
        .map((l) => ({ ...l })),
    );
  }

  currentPeriod(today: string): Promise<PayrollPeriodRow | null> {
    const period = this.periods
      .filter((p) => p.status === 'open' && p.ends_on >= today)
      .sort((a, b) => a.starts_on.localeCompare(b.starts_on))[0];
    return Promise.resolve(period ? { ...period } : null);
  }

  owedFor(
    c: PayrollClassRow,
    lines: PayrollLineRow[],
  ): { currency: string; cents: number; needsRate: boolean } {
    const minutes = Math.max(
      0,
      Math.round((Date.parse(c.ends_at) - Date.parse(c.starts_at)) / 60_000),
    );
    const paidAt = lines.find(
      (l) =>
        l.instructor_id === c.instructor_id &&
        l.lesson_type_id === c.lesson_type_id &&
        !l.flags.includes('already_paid'),
    );
    const date = localDate(c.starts_at);
    const effective = this.rates.filter(
      (r) =>
        r.lesson_type_id === c.lesson_type_id &&
        r.effective_from <= date &&
        (r.effective_to === null || date <= r.effective_to),
    );
    const rate = paidAt
      ? {
          hourly_rate: paidAt.hourly_rate,
          rate_unit: paidAt.rate_unit,
          currency: paidAt.currency,
        }
      : (effective.find((r) => r.instructor_id === c.instructor_id) ??
        effective.find((r) => r.instructor_id === null));
    if (!rate) return { currency: 'CAD', cents: 0, needsRate: true };
    if (rate.hourly_rate === null) {
      return { currency: rate.currency, cents: 0, needsRate: false };
    }
    const rateCents = Math.round(Number(rate.hourly_rate) * 100);
    return {
      currency: rate.currency,
      needsRate: false,
      cents:
        rate.rate_unit === 'day'
          ? rateCents
          : Math.round((rateCents * minutes) / 60),
    };
  }

  unsettledClassIds(): Promise<string[]> {
    const cents = (amount: string | number) => Math.round(Number(amount) * 100);
    const ids = this.classes
      .filter((c) => {
        const lines = this.lineRows.filter(
          (l) => l.kind === 'class' && l.class_id === c.id,
        );
        const net = new Map<string, number>();
        for (const l of lines) {
          const key = `${l.instructor_id}|${l.currency}`;
          net.set(key, (net.get(key) ?? 0) + cents(l.amount));
        }
        const active = c.status !== 'cancelled';
        const reversals = [...net].some(
          ([key, amount]) =>
            amount !== 0 && (!active || !key.startsWith(`${c.instructor_id}|`)),
        );
        if (reversals) return true;
        if (!active) return false;
        const paid = lines.some(
          (l) =>
            l.instructor_id === c.instructor_id &&
            !l.flags.includes('already_paid'),
        );
        if (paid) {
          const owed = this.owedFor(c, lines);
          return (
            owed.needsRate ||
            [...net].some(
              ([key, amount]) =>
                key.startsWith(`${c.instructor_id}|`) &&
                key !== `${c.instructor_id}|${owed.currency}` &&
                amount !== 0,
            ) ||
            (net.get(`${c.instructor_id}|${owed.currency}`) ?? 0) !== owed.cents
          );
        }
        const date = localDate(c.starts_at);
        return this.periods.some(
          (p) =>
            p.status === 'finalized' &&
            p.starts_on <= date &&
            date <= p.ends_on,
        );
      })
      .map((c) => c.id);
    return Promise.resolve(ids);
  }

  classesByIds(ids: string[]): Promise<LateClassRow[]> {
    return Promise.resolve(
      this.classes.filter((c) => ids.includes(c.id)).map((c) => ({ ...c })),
    );
  }

  classLines(classIds: string[]): Promise<PayrollLineRow[]> {
    return Promise.resolve(
      this.lineRows
        .filter(
          (l) =>
            l.kind === 'class' &&
            l.class_id !== null &&
            classIds.includes(l.class_id),
        )
        .map((l) => ({ ...l })),
    );
  }

  insertAdjustment(input: AdjustmentInsert): Promise<PayrollLineRow> {
    if (this.isFinalized(input.period_id)) {
      throw prerequisite('payroll period is finalized');
    }
    if (!this.instructorNames.has(input.instructor_id)) {
      throw new DatabaseError(
        'create payroll adjustment',
        PG_FOREIGN_KEY_VIOLATION,
        'instructor_id',
      );
    }
    const row: PayrollLineRow = {
      id: nextPayrollId(),
      period_id: input.period_id,
      instructor_id: input.instructor_id,
      class_id: null,
      kind: 'adjustment',
      description: input.description,
      lesson_type_id: null,
      class_status: null,
      starts_at: null,
      ends_at: null,
      customer_names: [],
      minutes: null,
      hourly_rate: null,
      rate_unit: 'hour',
      currency: input.currency,
      amount: input.amount.toFixed(2),
      flags: [],
      created_at: this.tick(),
      instructor: this.instructorNames.get(input.instructor_id) ?? null,
      lesson_type: null,
    };
    this.lineRows.push(row);
    return Promise.resolve({ ...row });
  }

  deleteAdjustment(
    periodId: string,
    id: string,
  ): Promise<PayrollLineRow | null> {
    const row = this.lineRows.find(
      (l) => l.id === id && l.period_id === periodId && l.kind === 'adjustment',
    );
    if (!row) {
      return Promise.resolve(null);
    }
    if (this.isFinalized(periodId)) {
      throw prerequisite('payroll period is finalized');
    }
    this.lineRows = this.lineRows.filter((l) => l !== row);
    return Promise.resolve({ ...row });
  }

  finalize(
    periodId: string,
    lines: SnapshotLine[],
    actor: string | null,
    paidOn: string,
  ): Promise<void> {
    const period = this.periods.find((p) => p.id === periodId);
    if (!period) {
      throw new DatabaseError('finalize', 'P0002', 'payroll period not found');
    }
    if (period.status !== 'open') {
      throw prerequisite('payroll period is finalized');
    }
    const keys = lines.map(
      (l) => `${l.class_id}|${l.instructor_id}|${l.currency}`,
    );
    if (new Set(keys).size !== keys.length) {
      throw new DatabaseError(
        'finalize',
        '23505',
        'duplicate payroll line for a class and instructor',
      );
    }
    if (lines.some((l) => l.minutes < 0 && !l.flags.includes('adjusted'))) {
      throw new DatabaseError(
        'finalize',
        '23514',
        'payroll_lines_minutes_check',
      );
    }
    this.lineRows = this.lineRows.filter(
      (l) => !(l.period_id === periodId && l.kind === 'class'),
    );
    for (const line of lines) {
      this.lineRows.push({
        id: nextPayrollId(),
        period_id: periodId,
        kind: 'class',
        ...line,
        hourly_rate:
          line.hourly_rate === null ? null : String(line.hourly_rate),
        amount: line.amount.toFixed(2),
        created_at: this.tick(),
        instructor: this.instructorNames.get(line.instructor_id) ?? null,
        lesson_type: line.lesson_type_id
          ? {
              name_zh:
                this.lessonTypes.get(line.lesson_type_id)?.name_zh ?? null,
            }
          : null,
      });
    }
    period.status = 'finalized';
    period.finalized_at = this.tick();
    period.finalized_by = actor;
    period.paid_on = paidOn;
    return Promise.resolve();
  }

  reopen(periodId: string): Promise<void> {
    const period = this.periods.find((p) => p.id === periodId);
    if (!period) {
      throw new DatabaseError('reopen', 'P0002', 'payroll period not found');
    }
    if (period.status !== 'finalized') {
      throw prerequisite('payroll period is not finalized');
    }
    period.status = 'open';
    period.finalized_at = null;
    period.finalized_by = null;
    period.paid_on = null;
    this.lineRows = this.lineRows.filter(
      (l) => !(l.period_id === periodId && l.kind === 'class'),
    );
    return Promise.resolve();
  }

  setPaidOn(
    periodId: string,
    paidOn: string,
  ): Promise<PayrollPeriodRow | null> {
    const period = this.periods.find(
      (p) => p.id === periodId && p.status === 'finalized',
    );
    if (period) {
      period.paid_on = paidOn;
    }
    return Promise.resolve(period ? { ...period } : null);
  }

  instructorByAuthUser(
    authUserId: string,
  ): Promise<InstructorApprovalRow | null> {
    const row = this.instructorUsers.get(authUserId);
    return Promise.resolve(row ? { ...row } : null);
  }

  classesForInstructor(instructorId: string): Promise<InstructorClassRow[]> {
    return Promise.resolve(
      this.classes
        .filter(
          (c) => c.instructor_id === instructorId && c.status !== 'cancelled',
        )
        .sort(
          (a, b) =>
            a.starts_at.localeCompare(b.starts_at) || a.id.localeCompare(b.id),
        )
        .map((c) => ({ ...c })),
    );
  }

  linesForInstructor(instructorId: string): Promise<InstructorLineRow[]> {
    return Promise.resolve(
      this.lineRows
        .filter((l) => l.instructor_id === instructorId)
        .map((l) => {
          const period = this.periods.find((p) => p.id === l.period_id);
          const cls = this.classes.find((c) => c.id === l.class_id);
          return {
            ...l,
            period: period ? { ...period } : null,
            class: cls
              ? { location: cls.location, participants: cls.participants }
              : null,
          };
        }),
    );
  }

  periodsStartingOn(startsOn: string[]): Promise<PayrollPeriodRow[]> {
    return Promise.resolve(
      this.periods
        .filter((p) => startsOn.includes(p.starts_on))
        .map((p) => ({ ...p })),
    );
  }
}

export class InMemoryEarningsStatementIssuesRepository extends EarningsStatementIssuesRepository {
  readonly rows = new Map<string, StatementIssueRow>();

  forInstructor(instructorId: string): Promise<StatementIssueRow[]> {
    return Promise.resolve(
      [...this.rows.entries()]
        .filter(([key]) => key.startsWith(`${instructorId}|`))
        .map(([, row]) => ({ ...row })),
    );
  }

  issue(issue: NewStatementIssue): Promise<StatementIssueRow | null> {
    const key = `${issue.instructorId}|${issue.periodId}`;
    const stored = this.rows.get(key);
    if (
      !stored ||
      Date.parse(stored.period_finalized_at) <
        Date.parse(issue.periodFinalizedAt)
    ) {
      this.rows.set(key, {
        period_id: issue.periodId,
        statement_no: issue.statementNo,
        issued_on: issue.issuedOn,
        period_finalized_at: issue.periodFinalizedAt,
        object_key: issue.objectKey,
        sha256: issue.sha256,
      });
    }
    const row = this.rows.get(key) as StatementIssueRow;
    return Promise.resolve(
      Date.parse(row.period_finalized_at) ===
        Date.parse(issue.periodFinalizedAt)
        ? { ...row }
        : null,
    );
  }
}

export interface PayrollFakeResult {
  data: unknown;
  error: { message: string; code?: string } | null;
  count?: number | null;
}

export interface PayrollRecordedCall {
  target: string;
  ops: [string, ...unknown[]][];
}

export function recordingPayrollSupabase(
  results: Record<string, PayrollFakeResult | PayrollFakeResult[]> = {},
) {
  const calls: PayrollRecordedCall[] = [];
  const next = (key: string): PayrollFakeResult => {
    const entry = results[key];
    if (Array.isArray(entry)) {
      return entry.shift() ?? { data: null, error: null };
    }
    return entry ?? { data: null, error: null };
  };
  const builderFor = (key: string, call: PayrollRecordedCall) => {
    const builder: Record<string, unknown> = {
      then: (
        resolve: (r: PayrollFakeResult) => unknown,
        reject: (e: unknown) => void,
      ) => Promise.resolve(next(key)).then(resolve, reject),
    };
    for (const op of [
      'select',
      'eq',
      'neq',
      'in',
      'gte',
      'lt',
      'limit',
      'order',
      'range',
      'insert',
      'upsert',
      'update',
      'delete',
      'single',
      'maybeSingle',
    ]) {
      builder[op] = (...args: unknown[]) => {
        call.ops.push([op, ...args]);
        return builder;
      };
    }
    return builder;
  };
  const client = {
    from(table: string) {
      const call: PayrollRecordedCall = { target: table, ops: [] };
      calls.push(call);
      return builderFor(table, call);
    },
    rpc(fn: string, args: unknown) {
      const call: PayrollRecordedCall = {
        target: `rpc:${fn}`,
        ops: [['args', args]],
      };
      calls.push(call);
      return builderFor(`rpc:${fn}`, call);
    },
  };
  return { client: client as never, calls };
}
