import {
  BOOKING_EMAIL_PACING,
  BookingEmailQueue,
} from '../../src/booking/booking-email-queue';
import {
  type BatchRowCommit,
  type BatchRowKey,
  type BatchRowRecord,
  type BookingCustomerRow,
  type BookingInstructorRow,
  type BookingLessonTypeRow,
  type BookingLocationRow,
  BookingRepository,
  type BookingSettingsRow,
  type BookingSettingsWrite,
  type BusyClassRow,
  type CalendarLinkRow,
  type ClassBooking,
  type ClassNoticeRow,
  type ClassRebooking,
  type EventDeletionRow,
  type SeriesBooking,
  type SyncCandidateRow,
  type SyncFinish,
  type SyncResult,
} from '../../src/booking/booking.repository';
import {
  BookingRemindersRepository,
  type ReminderClaim,
  type ReminderClassRow,
  type ReminderOutcome,
  type ReminderSettingsRow,
  type ReminderSettingsWrite,
  type StaleReminderClaim,
} from '../../src/booking/booking-reminders.repository';
import { classEventId } from '../../src/booking/calendar-sync.service';
import { DatabaseError } from '../../src/database/db-result';
import { GoogleApiError } from '../../src/google/google.errors';
import type {
  FreeBusyResult,
  GoogleCalendar,
  GoogleEventInput,
} from '../../src/google/google.types';
import type { GoogleCalendarClient } from '../../src/google/google-calendar.client';
import type { ClassRow } from '../../src/lessons/classes.repository';
import type { ClassStatus } from '../../src/lessons/lessons.types';

export const IMMEDIATE_BOOKING_EMAILS = [
  BookingEmailQueue,
  {
    provide: BOOKING_EMAIL_PACING,
    useValue: { intervalMs: 0, concurrency: Number.POSITIVE_INFINITY },
  },
];

export const AMY_ID = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';
export const BEN_ID = '1b2c3d4e-5f6a-4b7c-9d8e-9f0a1b2c3d4e';
export const CAL_ID = '2c3d4e5f-6a7b-4c8d-8e9f-0a1b2c3d4e5f';
export const DEV_ID = '3d4e5f6a-7b8c-4d9e-9f0a-1b2c3d4e5f6a';
export const EVA_ID = '4e5f6a7b-8c9d-4e0f-8a1b-2c3d4e5f6a7b';
export const PRIVATE_1H = '5f6a7b8c-9d0e-4f1a-9b2c-3d4e5f6a7b8c';
export const GROUP_90 = '6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d';
export const RETIRED_TYPE = '7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
export const MEI_ID = '8c9d0e1f-2a3b-4c4d-8e5f-6a7b8c9d0e1f';
export const LEO_ID = '9d0e1f2a-3b4c-4d5e-9f6a-7b8c9d0e1f2a';
export const BLUE_ID = 'ae1f2a3b-4c5d-4e6f-8a7b-8c9d0e1f2a3b';

export const AMY_CAL = 'amy@group.calendar.google.com';
export const BEN_CAL = 'ben@group.calendar.google.com';
export const CAL_CAL = 'cal@group.calendar.google.com';
export const DEV_CAL = 'dev@group.calendar.google.com';

let sequence = 0;
const nextEventId = () => `ev${String(++sequence).padStart(6, '0')}`;

export function bookingSupabase(
  results: Record<string, { data: unknown; error: unknown } | undefined> = {},
) {
  const queries: { table: string; ops: unknown[][] }[] = [];
  const rpcs: { name: string; args: unknown }[] = [];
  const builder = (key: string, ops: unknown[][]) => {
    const b: Record<string, unknown> = {
      then: (resolve: (r: unknown) => unknown) =>
        Promise.resolve(results[key] ?? { data: null, error: null }).then(
          resolve,
        ),
    };
    for (const op of [
      'select',
      'eq',
      'neq',
      'in',
      'gt',
      'lt',
      'lte',
      'order',
      'range',
      'upsert',
      'limit',
      'update',
      'delete',
      'maybeSingle',
    ]) {
      b[op] = (...args: unknown[]) => {
        ops.push([op, ...args]);
        return b;
      };
    }
    return b;
  };
  const client = {
    from(table: string) {
      const query = { table, ops: [] as unknown[][] };
      queries.push(query);
      return builder(table, query.ops);
    },
    rpc(name: string, args: unknown) {
      rpcs.push({ name, args });
      return Promise.resolve(
        results[`rpc:${name}`] ?? { data: null, error: null },
      );
    },
  };
  return { client: client as never, queries, rpcs };
}

export function fakeBookingGoogle(
  options: {
    connected?: boolean;
    calendars?: GoogleCalendar[];
  } = {},
) {
  const busy = new Map<string, { start: string; end: string }[]>();
  const calendarErrors = new Map<string, string>();
  const isConnected = jest.fn(() => Promise.resolve(options.connected ?? true));
  const listCalendars = jest.fn(() =>
    Promise.resolve(
      options.calendars ?? [
        { id: AMY_CAL, summary: 'Amy', accessRole: 'owner' },
        { id: BEN_CAL, summary: 'Ben', accessRole: 'writer' },
        { id: DEV_CAL, summary: 'Dev', accessRole: 'reader' },
      ],
    ),
  );
  const freeBusy = jest.fn(
    (
      ids: string[],
      timeMin: string,
      timeMax: string,
    ): Promise<FreeBusyResult> =>
      Promise.resolve({
        timeMin,
        timeMax,
        calendars: ids.map((id) => ({
          id,
          busy: (busy.get(id) ?? [])
            .filter((b) => b.start < timeMax && b.end > timeMin)
            .map((b) => ({
              start: b.start < timeMin ? timeMin : b.start,
              end: b.end > timeMax ? timeMax : b.end,
            })),
          errors: calendarErrors.has(id)
            ? [{ domain: 'calendar', reason: calendarErrors.get(id)! }]
            : [],
        })),
      }),
  );
  const events = new Map<string, GoogleEventInput>();
  const key = (calendarId: string, eventId: string) =>
    `${calendarId}/${eventId}`;
  const toEvent = (eventId: string, event: GoogleEventInput) => ({
    id: eventId,
    status: 'confirmed',
    htmlLink: null,
    summary: event.summary ?? null,
    start: event.start ?? null,
    end: event.end ?? null,
    ssmsClassId: event.ssmsClassId ?? null,
  });
  const insertEvent = jest.fn(
    (
      calendarId: string,
      event: GoogleEventInput,
      options: { eventId?: string } = {},
    ) => {
      const eventId = options.eventId ?? nextEventId();
      if (events.has(key(calendarId, eventId))) {
        return Promise.reject(
          new GoogleApiError(409, 'duplicate', 'Event id already exists'),
        );
      }
      events.set(key(calendarId, eventId), event);
      return Promise.resolve(toEvent(eventId, event));
    },
  );
  const patchEvent = jest.fn(
    (calendarId: string, eventId: string, event: GoogleEventInput) => {
      const current = events.get(key(calendarId, eventId));
      if (!current) {
        return Promise.reject(new GoogleApiError(404, 'notFound', 'Not Found'));
      }
      const merged = { ...current, ...event };
      events.set(key(calendarId, eventId), merged);
      return Promise.resolve(toEvent(eventId, merged));
    },
  );
  const deleteEvent = jest.fn((calendarId: string, eventId: string) => {
    events.delete(key(calendarId, eventId));
    return Promise.resolve();
  });
  return {
    client: {
      isConnected,
      listCalendars,
      freeBusy,
      insertEvent,
      patchEvent,
      deleteEvent,
    } as unknown as GoogleCalendarClient,
    busy,
    calendarErrors,
    events,
    isConnected,
    listCalendars,
    freeBusy,
    insertEvent,
    patchEvent,
    deleteEvent,
  };
}

type FakeInstructor = BookingInstructorRow & {
  email: string | null;
  preferred_language: string;
};

type FakeClass = ClassRow & {
  series_id: string | null;
  customer_ids: string[];
  ics_sequence: number;
  send_emails: boolean;
  starts_at_set_at: string;
};

const instructor = (
  id: string,
  name: string,
  overrides: Partial<FakeInstructor> = {},
): FakeInstructor => ({
  id,
  display_name_en: name,
  display_name_zh: null,
  approval_status: 'approved',
  is_active: true,
  instructor_type: 'affiliated',
  email: `${name.toLowerCase()}@example.com`,
  preferred_language: 'en',
  ...overrides,
});

const ICS_FIELDS = [
  'starts_at',
  'ends_at',
  'instructor_id',
  'location_id',
  'lesson_type_id',
  'status',
] as const;

export class InMemoryBookingRepository extends BookingRepository {
  settings: BookingSettingsRow = {
    day_start_time: '08:00:00',
    day_end_time: '18:00:00',
    slot_minutes: 30,
    weekday_overrides: {},
    updated_at: '2026-10-01T00:00:00.000Z',
  };
  savedBy: (string | null)[] = [];
  instructors: FakeInstructor[] = [
    instructor(AMY_ID, 'Amy', {
      display_name_zh: '艾米',
      preferred_language: 'zh-CN',
    }),
    instructor(BEN_ID, 'Ben'),
    instructor(CAL_ID, 'Cal'),
    instructor(DEV_ID, 'Dev'),
    instructor(EVA_ID, 'Eva', { is_active: false }),
  ];
  links: CalendarLinkRow[] = [
    {
      instructor_id: AMY_ID,
      google_calendar_id: AMY_CAL,
    },
    {
      instructor_id: BEN_ID,
      google_calendar_id: BEN_CAL,
    },
    {
      instructor_id: CAL_ID,
      google_calendar_id: CAL_CAL,
    },
    {
      instructor_id: DEV_ID,
      google_calendar_id: DEV_CAL,
    },
  ];
  lessonTypes: BookingLessonTypeRow[] = [
    {
      id: PRIVATE_1H,
      name_en: 'Private 1h',
      name_zh: '私教1小时',
      duration_min: 60,
      active: true,
    },
    {
      id: GROUP_90,
      name_en: 'Group 90',
      name_zh: null,
      duration_min: 90,
      active: true,
    },
    {
      id: RETIRED_TYPE,
      name_en: 'Retired',
      name_zh: null,
      duration_min: 60,
      active: false,
    },
  ];
  customers: (BookingCustomerRow & { email: string | null })[] = [
    {
      id: MEI_ID,
      first_name: 'Mei',
      last_name: 'Wang',
      phone: '+1 647 555 0100',
      email: 'mei@example.com',
    },
    {
      id: LEO_ID,
      first_name: 'Leo',
      last_name: 'Chen',
      phone: null,
      email: null,
    },
  ];
  locations: BookingLocationRow[] = [{ id: BLUE_ID, name: 'Blue Mountain' }];
  classes: FakeClass[] = [];
  series: SeriesBooking[] = [];
  deletions: EventDeletionRow[] = [];
  batchRows: (BatchRowRecord & { batch_id: string })[] = [];
  failNext?: DatabaseError;
  now: () => number = () => Date.parse('2026-12-10T17:00:00.000Z');
  private tick = 0;
  private deletionSeq = 0;

  getSettings(): Promise<BookingSettingsRow> {
    return Promise.resolve({ ...this.settings });
  }

  saveSettings(
    write: BookingSettingsWrite,
    userId: string | null,
  ): Promise<BookingSettingsRow> {
    this.savedBy.push(userId);
    this.settings = {
      day_start_time: `${write.day_start_time}:00`,
      day_end_time: `${write.day_end_time}:00`,
      slot_minutes: write.slot_minutes,
      weekday_overrides: write.weekday_overrides,
      updated_at: '2026-10-02T00:00:00.000Z',
    };
    return this.getSettings();
  }

  listInstructors(ids?: string[]): Promise<BookingInstructorRow[]> {
    return Promise.resolve(
      this.instructors
        .filter((i) =>
          ids
            ? ids.includes(i.id)
            : i.is_active &&
              i.approval_status === 'approved' &&
              i.instructor_type === 'affiliated',
        )
        .map(
          ({
            id,
            display_name_en,
            display_name_zh,
            approval_status,
            is_active,
            instructor_type,
          }) => ({
            id,
            display_name_en,
            display_name_zh,
            approval_status,
            is_active,
            instructor_type,
          }),
        ),
    );
  }

  listCalendarLinks(instructorIds: string[]): Promise<CalendarLinkRow[]> {
    return Promise.resolve(
      this.links.filter((l) => instructorIds.includes(l.instructor_id)),
    );
  }

  findLessonType(id: string): Promise<BookingLessonTypeRow | null> {
    return Promise.resolve(this.lessonTypes.find((t) => t.id === id) ?? null);
  }

  findCustomers(ids: string[]): Promise<BookingCustomerRow[]> {
    return Promise.resolve(this.customers.filter((c) => ids.includes(c.id)));
  }

  findLocation(id: string): Promise<BookingLocationRow | null> {
    return Promise.resolve(this.locations.find((l) => l.id === id) ?? null);
  }

  findClasses(ids: string[]): Promise<ClassRow[]> {
    return Promise.resolve(
      this.classes
        .filter((c) => ids.includes(c.id))
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
        .map((c) => this.hydrate(c)),
    );
  }

  findClassNotices(ids: string[]): Promise<ClassNoticeRow[]> {
    return Promise.resolve(
      this.classes
        .filter((c) => ids.includes(c.id))
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
        .map((c) => this.notice(c)),
    );
  }

  busyClasses(
    instructorIds: string[],
    from: string,
    to: string,
  ): Promise<BusyClassRow[]> {
    return Promise.resolve(
      this.classes
        .filter(
          (c) =>
            instructorIds.includes(c.instructor_id) &&
            c.status !== 'cancelled' &&
            Date.parse(c.starts_at) < Date.parse(to) &&
            Date.parse(c.ends_at) > Date.parse(from),
        )
        .map(({ id, instructor_id, starts_at, ends_at }) => ({
          id,
          instructor_id,
          starts_at,
          ends_at,
        })),
    );
  }

  lastClassForCustomer(customerId: string): Promise<ClassRow | null> {
    const row = this.classes
      .filter(
        (c) => c.status !== 'cancelled' && c.customer_ids.includes(customerId),
      )
      .sort((a, b) => b.starts_at.localeCompare(a.starts_at))[0];
    return Promise.resolve(row ? this.hydrate(row) : null);
  }

  bookClasses(
    series: SeriesBooking | null,
    classes: ClassBooking[],
  ): Promise<void> {
    this.throwIfFailing();
    for (const c of classes) {
      this.assertFree(c.instructor_id, c.starts_at, c.ends_at, null);
    }
    if (series) {
      this.series.push(series);
    }
    for (const c of classes) {
      this.classes.push(
        this.seed({
          id: c.id,
          instructor_id: c.instructor_id,
          lesson_type_id: c.lesson_type_id,
          location_id: c.location_id,
          starts_at: c.starts_at,
          ends_at: c.ends_at,
          status: c.status,
          google_calendar_id: c.google_calendar_id,
          google_sync_status: c.google_calendar_id ? 'pending' : 'ok',
          notes: c.notes,
          series_id: series?.id ?? null,
          customer_ids: c.customer_ids,
          send_emails: c.send_emails,
          starts_at_set_at: new Date(this.now()).toISOString(),
          updated_at: this.stamp(),
        }),
      );
    }
    return Promise.resolve();
  }

  findBatchRows(batchId: string): Promise<BatchRowRecord[]> {
    return Promise.resolve(
      this.batchRows
        .filter((r) => r.batch_id === batchId)
        .sort((a, b) => a.row_index - b.row_index)
        .map(({ row_index, payload_hash, class_id }) => ({
          row_index,
          payload_hash,
          class_id,
        })),
    );
  }

  async bookBatchRow(
    key: BatchRowKey,
    booking: ClassBooking,
  ): Promise<BatchRowCommit> {
    const existing = this.batchRows.find(
      (r) => r.batch_id === key.batch_id && r.row_index === key.row_index,
    );
    if (existing) {
      return {
        outcome: 'existing',
        row: {
          row_index: existing.row_index,
          payload_hash: existing.payload_hash,
          class_id: existing.class_id,
        },
      };
    }
    await this.bookClasses(null, [booking]);
    const row = {
      row_index: key.row_index,
      payload_hash: key.payload_hash,
      class_id: booking.id,
    };
    this.batchRows.push({ batch_id: key.batch_id, ...row });
    return { outcome: 'created', row };
  }

  rebookClass(
    id: string,
    rebooking: ClassRebooking,
    customerIds: string[] | null,
  ): Promise<void> {
    this.throwIfFailing();
    this.assertFree(
      rebooking.instructor_id,
      rebooking.starts_at,
      rebooking.ends_at,
      id,
    );
    const row = this.classes.find(
      (c) => c.id === id && c.status !== 'cancelled',
    );
    if (!row) {
      throw new DatabaseError('move class', 'P0002', 'not found or cancelled');
    }
    const before = { ...row };
    const calendar = rebooking.google_calendar_id;
    const drop =
      row.google_calendar_id !== null && row.google_calendar_id !== calendar;
    if (drop) {
      this.queueDeletion(
        row.google_calendar_id!,
        row.google_event_id ?? classEventId(row.id, row.google_event_seq),
        row.id,
      );
      row.google_event_id = null;
      row.google_event_seq += 1;
    }
    Object.assign(row, rebooking);
    if (row.starts_at !== before.starts_at) {
      row.starts_at_set_at = new Date(this.now()).toISOString();
    }
    if (calendar !== null || drop) {
      this.markPending(row);
    }
    if (customerIds) {
      row.customer_ids = customerIds;
    }
    this.bumpIcs(before, row);
    this.bumpMembership(before, row);
    row.updated_at = this.stamp();
    return Promise.resolve();
  }

  setClassStatus(id: string, status: ClassStatus): Promise<void> {
    this.throwIfFailing();
    const row = this.classes.find((c) => c.id === id);
    if (!row) {
      throw new DatabaseError('set class status', 'P0002', 'not found');
    }
    if (row.status === 'cancelled' && status !== 'cancelled') {
      this.assertFree(row.instructor_id, row.starts_at, row.ends_at, id);
    }
    if (status === 'cancelled' && row.status !== 'cancelled') {
      const drop = row.google_calendar_id !== null;
      if (drop) {
        this.queueDeletion(
          row.google_calendar_id!,
          row.google_event_id ?? classEventId(row.id, row.google_event_seq),
          row.id,
        );
        row.google_event_seq += 1;
      }
      row.google_event_id = null;
      this.markPending(row);
      row.google_sync_status = drop ? 'pending' : 'ok';
    } else if (row.status === 'cancelled' && status !== 'cancelled') {
      this.markPending(row);
      row.google_sync_status = row.google_calendar_id ? 'pending' : 'ok';
    }
    const before = { ...row };
    row.status = status;
    this.bumpIcs(before, row);
    row.updated_at = this.stamp();
    return Promise.resolve();
  }

  finishSync(
    id: string,
    version: string,
    result: SyncResult,
  ): Promise<SyncFinish> {
    this.throwIfFailing();
    const row = this.classes.find((c) => c.id === id);
    if (result.eventId !== null) {
      if (
        row &&
        row.status !== 'cancelled' &&
        row.google_calendar_id === result.calendarId &&
        (row.google_event_id ?? result.eventId) === result.eventId
      ) {
        row.google_event_id = result.eventId;
      } else {
        this.queueDeletion(result.calendarId!, result.eventId, row ? id : null);
      }
    }
    if (!row) {
      return Promise.resolve('missing');
    }
    if (row.updated_at !== version) {
      return Promise.resolve('stale');
    }
    if (result.error === null) {
      row.google_sync_status = 'ok';
      row.google_sync_error = null;
      row.google_sync_attempts = 0;
      row.google_synced_at = new Date(this.now()).toISOString();
    } else {
      row.google_sync_status = 'failed';
      row.google_sync_error = result.error;
      row.google_sync_attempts += 1;
    }
    row.updated_at = this.stamp();
    return Promise.resolve(result.error === null ? 'ok' : 'failed');
  }

  classDeletions(classId: string): Promise<EventDeletionRow[]> {
    return Promise.resolve(
      this.deletions
        .filter((d) => d.class_id === classId)
        .map((d) => ({ ...d })),
    );
  }

  openDeletions(
    maxAttempts: number,
    limit: number,
  ): Promise<EventDeletionRow[]> {
    return Promise.resolve(
      this.deletions
        .filter((d) => d.attempts < maxAttempts)
        .slice(0, limit)
        .map((d) => ({ ...d })),
    );
  }

  stuckDeletions(limit: number): Promise<EventDeletionRow[]> {
    return Promise.resolve(
      this.deletions
        .filter((d) => d.attempts > 0)
        .slice(0, limit)
        .map((d) => ({ ...d })),
    );
  }

  completeDeletion(id: string): Promise<void> {
    this.deletions = this.deletions.filter((d) => d.id !== id);
    return Promise.resolve();
  }

  failDeletion(
    row: EventDeletionRow,
    error: string,
    at: string,
  ): Promise<void> {
    const stored = this.deletions.find((d) => d.id === row.id);
    if (stored) {
      stored.attempts = row.attempts + 1;
      stored.last_error = error;
      stored.last_attempt_at = at;
    }
    return Promise.resolve();
  }

  classesToSync(
    maxAttempts: number,
    limit: number,
  ): Promise<SyncCandidateRow[]> {
    return Promise.resolve(
      this.classes
        .filter(
          (c) =>
            c.google_sync_status !== 'ok' &&
            c.google_sync_attempts < maxAttempts,
        )
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
        .slice(0, limit)
        .map((c) => ({
          id: c.id,
          google_sync_attempts: c.google_sync_attempts,
          updated_at: c.updated_at,
        })),
    );
  }

  failedClasses(limit: number): Promise<ClassRow[]> {
    return Promise.resolve(
      this.classes
        .filter((c) => c.google_sync_status === 'failed')
        .slice(0, limit)
        .map((c) => this.hydrate(c)),
    );
  }

  queueDeletion(
    calendarId: string,
    eventId: string,
    classId: string | null,
  ): void {
    if (
      this.deletions.some(
        (d) =>
          d.google_calendar_id === calendarId && d.google_event_id === eventId,
      )
    ) {
      return;
    }
    this.deletions.push({
      id: `del-${++this.deletionSeq}`,
      google_calendar_id: calendarId,
      google_event_id: eventId,
      class_id: classId,
      attempts: 0,
      last_error: null,
      last_attempt_at: null,
      created_at: new Date(this.now()).toISOString(),
    });
  }

  private bumpIcs(before: FakeClass, row: FakeClass): void {
    if (ICS_FIELDS.some((field) => before[field] !== row[field])) {
      row.ics_sequence = before.ics_sequence + 1;
    }
  }

  private bumpMembership(before: FakeClass, row: FakeClass): void {
    const removed = before.customer_ids.some(
      (id) => !row.customer_ids.includes(id),
    );
    const added = row.customer_ids.some(
      (id) => !before.customer_ids.includes(id),
    );
    row.ics_sequence += Number(removed) + Number(added);
  }

  notice(row: FakeClass): ClassNoticeRow {
    const instructor = this.instructors.find((i) => i.id === row.instructor_id);
    const lessonType = this.lessonTypes.find(
      (t) => t.id === row.lesson_type_id,
    );
    const location = this.locations.find((l) => l.id === row.location_id);
    return {
      id: row.id,
      instructor_id: row.instructor_id,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      ics_sequence: row.ics_sequence,
      google_calendar_id: row.google_calendar_id,
      google_sync_status: row.google_sync_status,
      instructor: instructor
        ? {
            display_name_en: instructor.display_name_en,
            display_name_zh: instructor.display_name_zh,
            email: instructor.email,
            preferred_language: instructor.preferred_language,
          }
        : null,
      location: location ? { name: location.name } : null,
      lesson_type: lessonType
        ? { name_en: lessonType.name_en, name_zh: lessonType.name_zh }
        : null,
      participants: row.customer_ids.map((id) => {
        const c = this.customers.find((x) => x.id === id);
        return {
          customer_id: id,
          customer: c
            ? {
                first_name: c.first_name,
                last_name: c.last_name,
                email: c.email,
              }
            : null,
        };
      }),
    };
  }

  private markPending(row: ClassRow): void {
    row.google_sync_status = 'pending';
    row.google_sync_error = null;
    row.google_sync_attempts = 0;
  }

  private stamp(): string {
    const micros = String(++this.tick % 1000).padStart(3, '0');
    return new Date(this.now()).toISOString().replace('Z', `${micros}+00:00`);
  }

  seed(
    overrides: Partial<ClassRow> & {
      id: string;
      starts_at: string;
      ends_at: string;
      series_id?: string | null;
      customer_ids?: string[];
      ics_sequence?: number;
      send_emails?: boolean;
      starts_at_set_at?: string;
    },
  ): FakeClass {
    return {
      instructor_id: AMY_ID,
      lesson_type_id: PRIVATE_1H,
      location_id: null,
      status: 'scheduled',
      source: 'ssms',
      google_calendar_id: null,
      google_event_id: null,
      google_event_seq: 0,
      google_sync_status: 'ok',
      google_sync_error: null,
      google_sync_attempts: 0,
      google_synced_at: null,
      notes: null,
      created_at: '2026-10-01T00:00:00.000Z',
      updated_at: '2026-10-01T00:00:00.000Z',
      instructor: null,
      location: null,
      lesson_type: null,
      participants: null,
      series_id: null,
      customer_ids: [],
      ics_sequence: 0,
      send_emails: true,
      starts_at_set_at: '2026-10-01T00:00:00.000Z',
      ...overrides,
    };
  }

  add(overrides: Parameters<InMemoryBookingRepository['seed']>[0]): FakeClass {
    const row = this.seed(overrides);
    this.classes.push(row);
    return row;
  }

  private hydrate(row: FakeClass): ClassRow {
    const instructor = this.instructors.find((i) => i.id === row.instructor_id);
    const lessonType = this.lessonTypes.find(
      (t) => t.id === row.lesson_type_id,
    );
    const location = this.locations.find((l) => l.id === row.location_id);
    const { customer_ids, ...rest } = row;
    return {
      ...rest,
      instructor: instructor
        ? {
            display_name_en: instructor.display_name_en,
            display_name_zh: instructor.display_name_zh,
          }
        : null,
      lesson_type: lessonType
        ? {
            name_en: lessonType.name_en,
            name_zh: lessonType.name_zh,
            duration_min: lessonType.duration_min,
            group_size: null,
            is_promo: false,
          }
        : null,
      location: location ? { name: location.name } : null,
      participants: customer_ids.map((id) => {
        const c = this.customers.find((x) => x.id === id);
        return {
          customer_id: id,
          attendance: 'expected' as const,
          customer: c
            ? {
                first_name: c.first_name,
                last_name: c.last_name,
                email: c.email,
                phone: c.phone,
              }
            : null,
        };
      }),
    };
  }

  private throwIfFailing(): void {
    const failure = this.failNext;
    if (failure) {
      this.failNext = undefined;
      throw failure;
    }
  }

  private assertFree(
    instructorId: string,
    startsAt: string,
    endsAt: string,
    excludeId: string | null,
  ): void {
    const clash = this.classes.some(
      (c) =>
        c.id !== excludeId &&
        c.instructor_id === instructorId &&
        c.status !== 'cancelled' &&
        Date.parse(c.starts_at) < Date.parse(endsAt) &&
        Date.parse(c.ends_at) > Date.parse(startsAt),
    );
    if (clash) {
      throw new DatabaseError(
        'book classes',
        'SB409',
        'overlaps an existing class',
      );
    }
  }
}

export type FakeReminderSend = ReminderClaim & {
  id: string;
  status: 'claimed' | ReminderOutcome;
  reason?: 'stale_claim' | 'superseded';
  claimed_at: string;
};

export class InMemoryBookingRemindersRepository extends BookingRemindersRepository {
  settings: ReminderSettingsRow = {
    enabled: true,
    offsets_minutes: [1440, 60],
    enabled_at: '2026-10-01T00:00:00.000Z',
    offsets_added_at: {
      '1440': '2026-10-01T00:00:00.000Z',
      '60': '2026-10-01T00:00:00.000Z',
    },
    updated_at: '2026-10-01T00:00:00.000Z',
  };
  savedBy: (string | null)[] = [];
  sends: FakeReminderSend[] = [];
  private nextId = 0;

  constructor(private readonly booking: InMemoryBookingRepository) {
    super();
  }

  getSettings(): Promise<ReminderSettingsRow> {
    return Promise.resolve({
      ...this.settings,
      offsets_added_at: { ...this.settings.offsets_added_at },
    });
  }

  setOffsets(offsets: number[], addedAt: string): void {
    this.settings.offsets_minutes = offsets;
    this.settings.offsets_added_at = Object.fromEntries(
      offsets.map((o) => [String(o), addedAt]),
    );
  }

  saveSettings(
    write: ReminderSettingsWrite,
    userId: string | null,
  ): Promise<ReminderSettingsRow> {
    const stamp = new Date(this.booking.now()).toISOString();
    this.settings = {
      ...write,
      enabled_at:
        write.enabled && !this.settings.enabled
          ? stamp
          : this.settings.enabled_at,
      offsets_added_at: Object.fromEntries(
        write.offsets_minutes.map((o) => [
          String(o),
          this.settings.offsets_minutes.includes(o)
            ? (this.settings.offsets_added_at[String(o)] ?? stamp)
            : stamp,
        ]),
      ),
      updated_at: stamp,
    };
    this.savedBy.push(userId);
    return this.getSettings();
  }

  remindableClassesStartingBetween(
    after: string,
    until: string,
  ): Promise<ReminderClassRow[]> {
    return Promise.resolve(
      this.booking.classes
        .filter(
          (c) =>
            c.status === 'scheduled' &&
            c.source === 'ssms' &&
            c.send_emails &&
            Date.parse(c.starts_at) > Date.parse(after) &&
            Date.parse(c.starts_at) <= Date.parse(until),
        )
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
        .map((c) => ({
          ...this.booking.notice(c),
          starts_at_set_at: c.starts_at_set_at,
        })),
    );
  }

  claimed(classIds: string[]): Promise<ReminderClaim[]> {
    return Promise.resolve(
      this.sends
        .filter((s) => classIds.includes(s.class_id))
        .map(
          ({
            class_id,
            starts_at,
            offset_minutes,
            audience,
            recipient_id,
          }) => ({
            class_id,
            starts_at,
            offset_minutes,
            audience,
            recipient_id,
          }),
        ),
    );
  }

  failStaleClaims(claimedBefore: string): Promise<StaleReminderClaim[]> {
    const stale = this.sends.filter(
      (s) =>
        s.status === 'claimed' &&
        Date.parse(s.claimed_at) < Date.parse(claimedBefore),
    );
    for (const row of stale) {
      row.status = 'failed';
      row.reason = 'stale_claim';
    }
    return Promise.resolve(
      stale.map(({ id, class_id, offset_minutes, audience }) => ({
        id,
        class_id,
        offset_minutes,
        audience,
      })),
    );
  }

  async supersede(claim: ReminderClaim): Promise<boolean> {
    const id = await this.insert(claim);
    const row = this.sends.find((s) => s.id === id);
    if (row) {
      row.status = 'skipped';
      row.reason = 'superseded';
    }
    return row !== undefined;
  }

  async claim(claim: ReminderClaim): Promise<string | null> {
    await Promise.resolve();
    const row = this.booking.classes.find((c) => c.id === claim.class_id);
    const stillDue =
      row !== undefined &&
      this.settings.enabled &&
      this.settings.offsets_minutes.includes(claim.offset_minutes) &&
      row.status === 'scheduled' &&
      row.source === 'ssms' &&
      row.send_emails &&
      Date.parse(row.starts_at) === Date.parse(claim.starts_at) &&
      Date.parse(row.starts_at) > this.booking.now() &&
      (claim.audience === 'instructor'
        ? row.instructor_id === claim.recipient_id
        : row.customer_ids.includes(claim.recipient_id));
    return stillDue ? this.insert(claim) : null;
  }

  private async insert(claim: ReminderClaim): Promise<string | null> {
    await Promise.resolve();
    const taken = this.sends.some(
      (s) =>
        s.class_id === claim.class_id &&
        Date.parse(s.starts_at) === Date.parse(claim.starts_at) &&
        s.offset_minutes === claim.offset_minutes &&
        s.audience === claim.audience &&
        s.recipient_id === claim.recipient_id,
    );
    if (taken) {
      return null;
    }
    const id = `send-${++this.nextId}`;
    this.sends.push({
      ...claim,
      id,
      status: 'claimed',
      claimed_at: new Date(this.booking.now()).toISOString(),
    });
    return id;
  }

  finish(id: string, outcome: ReminderOutcome): Promise<void> {
    const row = this.sends.find((s) => s.id === id && s.status === 'claimed');
    if (row) {
      row.status = outcome;
    }
    return Promise.resolve();
  }
}
