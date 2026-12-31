import { Inject, Injectable } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { check, type DbResult } from '../database/db-result';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';
import {
  CLASS_COLUMNS,
  CLASSES_TABLE,
  type ClassRow,
} from '../lessons/classes.repository';
import type { InstructorType } from '../instructors/instructor-type';
import type { ClassStatus, GoogleSyncStatus } from '../lessons/lessons.types';

export const BOOKING_SETTINGS_TABLE = 'booking_settings';
export const EVENT_DELETIONS_TABLE = 'google_event_deletions';
export const BATCH_ROWS_TABLE = 'booking_batch_rows';
const DELETION_COLUMNS =
  'id, google_calendar_id, google_event_id, class_id, attempts, last_error, last_attempt_at, created_at';
const SETTINGS_COLUMNS =
  'day_start_time, day_end_time, slot_minutes, weekday_overrides, updated_at';
export const CLASS_NOTICE_COLUMNS = [
  'id, instructor_id, starts_at, ends_at, ics_sequence, google_calendar_id, google_sync_status',
  'instructor:instructors(display_name_en, display_name_zh, email, preferred_language)',
  'location:teaching_locations(name)',
  'lesson_type:lesson_types(name_en, name_zh)',
  'participants:class_participants(customer_id, customer:customers(first_name, last_name, email))',
].join(', ');
const INSTRUCTOR_COLUMNS =
  'id, display_name_en, display_name_zh, approval_status, is_active, instructor_type';

export interface BookingSettingsRow {
  day_start_time: string;
  day_end_time: string;
  slot_minutes: number;
  weekday_overrides: Record<string, unknown>;
  updated_at: string;
}

export interface BookingSettingsWrite {
  day_start_time: string;
  day_end_time: string;
  slot_minutes: number;
  weekday_overrides: Record<string, unknown>;
}

export interface BookingInstructorRow {
  id: string;
  display_name_en: string;
  display_name_zh: string | null;
  approval_status: string;
  is_active: boolean;
  instructor_type: InstructorType;
}

export interface CalendarLinkRow {
  instructor_id: string;
  google_calendar_id: string;
}

export interface BookingLessonTypeRow {
  id: string;
  name_en: string;
  name_zh: string | null;
  duration_min: number;
  active: boolean;
}

export interface BookingCustomerRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
}

export interface BookingLocationRow {
  id: string;
  name: string;
}

export interface BusyClassRow {
  id: string;
  instructor_id: string;
  starts_at: string;
  ends_at: string;
}

export interface ClassNoticeRow {
  id: string;
  instructor_id: string;
  starts_at: string;
  ends_at: string;
  ics_sequence: number;
  google_calendar_id: string | null;
  google_sync_status: GoogleSyncStatus;
  instructor: {
    display_name_en: string;
    display_name_zh: string | null;
    email: string | null;
    preferred_language: string | null;
  } | null;
  location: { name: string } | null;
  lesson_type: { name_en: string; name_zh: string | null } | null;
  participants:
    | {
        customer_id: string;
        customer: {
          first_name: string | null;
          last_name: string | null;
          email: string | null;
        } | null;
      }[]
    | null;
}

export interface ClassBooking {
  id: string;
  instructor_id: string;
  lesson_type_id: string;
  location_id: string | null;
  starts_at: string;
  ends_at: string;
  status: ClassStatus;
  google_calendar_id: string | null;
  notes: string | null;
  created_by: string | null;
  customer_ids: string[];
  send_emails: boolean;
}

export interface SeriesBooking {
  id: string;
  count: number;
  created_by: string | null;
}

export interface BatchRowKey {
  batch_id: string;
  row_index: number;
  payload_hash: string;
}

export interface BatchRowRecord {
  row_index: number;
  payload_hash: string;
  class_id: string;
}

export interface BatchRowCommit {
  outcome: 'created' | 'existing';
  row: BatchRowRecord;
}

export interface ClassRebooking {
  instructor_id: string;
  lesson_type_id: string | null;
  starts_at: string;
  ends_at: string;
  google_calendar_id: string | null;
  notes: string | null;
}

export interface EventDeletionRow {
  id: string;
  google_calendar_id: string;
  google_event_id: string;
  class_id: string | null;
  attempts: number;
  last_error: string | null;
  last_attempt_at: string | null;
  created_at: string;
}

export interface SyncCandidateRow {
  id: string;
  google_sync_attempts: number;
  updated_at: string;
}

export interface SyncResult {
  calendarId: string | null;
  eventId: string | null;
  error: string | null;
}

export type SyncFinish = 'ok' | 'failed' | 'stale' | 'missing';

export abstract class BookingRepository {
  abstract getSettings(): Promise<BookingSettingsRow>;
  abstract saveSettings(
    write: BookingSettingsWrite,
    userId: string | null,
  ): Promise<BookingSettingsRow>;
  abstract listInstructors(ids?: string[]): Promise<BookingInstructorRow[]>;
  abstract listCalendarLinks(
    instructorIds: string[],
  ): Promise<CalendarLinkRow[]>;
  abstract findLessonType(id: string): Promise<BookingLessonTypeRow | null>;
  abstract findCustomers(ids: string[]): Promise<BookingCustomerRow[]>;
  abstract findLocation(id: string): Promise<BookingLocationRow | null>;
  abstract findClasses(ids: string[]): Promise<ClassRow[]>;
  abstract findClassNotices(ids: string[]): Promise<ClassNoticeRow[]>;
  abstract busyClasses(
    instructorIds: string[],
    from: string,
    to: string,
  ): Promise<BusyClassRow[]>;
  abstract lastClassForCustomer(customerId: string): Promise<ClassRow | null>;
  abstract bookClasses(
    series: SeriesBooking | null,
    classes: ClassBooking[],
  ): Promise<void>;
  abstract findBatchRows(batchId: string): Promise<BatchRowRecord[]>;
  abstract bookBatchRow(
    key: BatchRowKey,
    booking: ClassBooking,
  ): Promise<BatchRowCommit>;
  abstract rebookClass(
    id: string,
    rebooking: ClassRebooking,
    customerIds: string[] | null,
  ): Promise<void>;
  abstract setClassStatus(id: string, status: ClassStatus): Promise<void>;
  abstract finishSync(
    id: string,
    version: string,
    result: SyncResult,
  ): Promise<SyncFinish>;
  abstract classDeletions(classId: string): Promise<EventDeletionRow[]>;
  abstract openDeletions(
    maxAttempts: number,
    limit: number,
  ): Promise<EventDeletionRow[]>;
  abstract stuckDeletions(limit: number): Promise<EventDeletionRow[]>;
  abstract completeDeletion(id: string): Promise<void>;
  abstract failDeletion(
    row: EventDeletionRow,
    error: string,
    at: string,
  ): Promise<void>;
  abstract classesToSync(
    maxAttempts: number,
    limit: number,
  ): Promise<SyncCandidateRow[]>;
  abstract failedClasses(limit: number): Promise<ClassRow[]>;
}

@Injectable()
export class SupabaseBookingRepository extends BookingRepository {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
  ) {
    super();
  }

  async getSettings(): Promise<BookingSettingsRow> {
    const { data, error } = (await this.supabase
      .from(BOOKING_SETTINGS_TABLE)
      .select(SETTINGS_COLUMNS)
      .eq('id', true)
      .maybeSingle()) as DbResult<BookingSettingsRow>;
    check(error, 'load booking settings');
    if (!data) {
      throw new Error('Booking settings row is missing');
    }
    return data;
  }

  async saveSettings(
    write: BookingSettingsWrite,
    userId: string | null,
  ): Promise<BookingSettingsRow> {
    const { data, error } = (await this.supabase
      .from(BOOKING_SETTINGS_TABLE)
      .update({ ...write, updated_by: userId })
      .eq('id', true)
      .select(SETTINGS_COLUMNS)
      .maybeSingle()) as DbResult<BookingSettingsRow>;
    check(error, 'save booking settings');
    if (!data) {
      throw new Error('Booking settings row is missing');
    }
    return data;
  }

  async listInstructors(ids?: string[]): Promise<BookingInstructorRow[]> {
    let query = this.supabase.from('instructors').select(INSTRUCTOR_COLUMNS);
    if (ids) {
      query = query.in('id', ids);
    } else {
      query = query
        .eq('is_active', true)
        .eq('approval_status', 'approved')
        .eq('instructor_type', 'affiliated');
    }
    const { data, error } = (await query
      .order('display_name_en', { ascending: true })
      .order('id', { ascending: true })) as DbResult<BookingInstructorRow[]>;
    check(error, 'list instructors');
    return data ?? [];
  }

  async listCalendarLinks(instructorIds: string[]): Promise<CalendarLinkRow[]> {
    if (instructorIds.length === 0) {
      return [];
    }
    const { data, error } = (await this.supabase
      .from('instructor_calendars')
      .select('instructor_id, google_calendar_id')
      .in('instructor_id', instructorIds)) as DbResult<CalendarLinkRow[]>;
    check(error, 'list instructor calendars');
    return data ?? [];
  }

  async findLessonType(id: string): Promise<BookingLessonTypeRow | null> {
    const { data, error } = (await this.supabase
      .from('lesson_types')
      .select('id, name_en, name_zh, duration_min, active')
      .eq('id', id)
      .maybeSingle()) as DbResult<BookingLessonTypeRow>;
    check(error, 'load lesson type');
    return data ?? null;
  }

  async findCustomers(ids: string[]): Promise<BookingCustomerRow[]> {
    if (ids.length === 0) {
      return [];
    }
    const { data, error } = (await this.supabase
      .from('customers')
      .select('id, first_name, last_name, phone')
      .in('id', ids)) as DbResult<BookingCustomerRow[]>;
    check(error, 'load customers');
    return data ?? [];
  }

  async findLocation(id: string): Promise<BookingLocationRow | null> {
    const { data, error } = (await this.supabase
      .from('teaching_locations')
      .select('id, name')
      .eq('id', id)
      .maybeSingle()) as DbResult<BookingLocationRow>;
    check(error, 'load location');
    return data ?? null;
  }

  async findClasses(ids: string[]): Promise<ClassRow[]> {
    if (ids.length === 0) {
      return [];
    }
    const { data, error } = (await this.supabase
      .from(CLASSES_TABLE)
      .select(CLASS_COLUMNS)
      .in('id', ids)
      .order('starts_at', { ascending: true })) as unknown as DbResult<
      ClassRow[]
    >;
    check(error, 'load classes');
    return data ?? [];
  }

  async findClassNotices(ids: string[]): Promise<ClassNoticeRow[]> {
    if (ids.length === 0) {
      return [];
    }
    const { data, error } = (await this.supabase
      .from(CLASSES_TABLE)
      .select(CLASS_NOTICE_COLUMNS)
      .in('id', ids)
      .order('starts_at', { ascending: true })) as unknown as DbResult<
      ClassNoticeRow[]
    >;
    check(error, 'load class notices');
    return data ?? [];
  }

  async busyClasses(
    instructorIds: string[],
    from: string,
    to: string,
  ): Promise<BusyClassRow[]> {
    if (instructorIds.length === 0) {
      return [];
    }
    const { data, error } = (await this.supabase
      .from(CLASSES_TABLE)
      .select('id, instructor_id, starts_at, ends_at')
      .in('instructor_id', instructorIds)
      .neq('status', 'cancelled')
      .lt('starts_at', to)
      .gt('ends_at', from)
      .order('starts_at', { ascending: true })) as DbResult<BusyClassRow[]>;
    check(error, 'list busy classes');
    return data ?? [];
  }

  async lastClassForCustomer(customerId: string): Promise<ClassRow | null> {
    const { data, error } = (await this.supabase
      .from(CLASSES_TABLE)
      .select(`${CLASS_COLUMNS}, matched:class_participants!inner(customer_id)`)
      .eq('matched.customer_id', customerId)
      .neq('status', 'cancelled')
      .order('starts_at', { ascending: false })
      .limit(1)) as unknown as DbResult<ClassRow[]>;
    check(error, 'load last class');
    return data?.[0] ?? null;
  }

  async bookClasses(
    series: SeriesBooking | null,
    classes: ClassBooking[],
  ): Promise<void> {
    const { error } = (await this.supabase.rpc('book_classes', {
      p_series: series,
      p_classes: classes,
    })) as DbResult<null>;
    check(error, 'book classes');
  }

  async findBatchRows(batchId: string): Promise<BatchRowRecord[]> {
    const { data, error } = (await this.supabase
      .from(BATCH_ROWS_TABLE)
      .select('row_index, payload_hash, class_id')
      .eq('batch_id', batchId)
      .order('row_index', { ascending: true })) as DbResult<BatchRowRecord[]>;
    check(error, 'load booking batch rows');
    return data ?? [];
  }

  async bookBatchRow(
    key: BatchRowKey,
    booking: ClassBooking,
  ): Promise<BatchRowCommit> {
    const { data, error } = (await this.supabase.rpc('book_batch_row', {
      p_batch_id: key.batch_id,
      p_row_index: key.row_index,
      p_payload_hash: key.payload_hash,
      p_class: booking,
    })) as DbResult<BatchRowRecord & { outcome: BatchRowCommit['outcome'] }>;
    check(error, 'book batch row');
    if (!data) {
      throw new Error('book_batch_row returned no row');
    }
    const { outcome, ...row } = data;
    return { outcome, row };
  }

  async rebookClass(
    id: string,
    rebooking: ClassRebooking,
    customerIds: string[] | null,
  ): Promise<void> {
    const { error } = (await this.supabase.rpc('rebook_class', {
      p_class_id: id,
      p_class: rebooking,
      p_customer_ids: customerIds,
    })) as DbResult<null>;
    check(error, 'move class');
  }

  async setClassStatus(id: string, status: ClassStatus): Promise<void> {
    const { error } = (await this.supabase.rpc('set_class_status', {
      p_class_id: id,
      p_status: status,
    })) as DbResult<null>;
    check(error, 'set class status');
  }

  async finishSync(
    id: string,
    version: string,
    result: SyncResult,
  ): Promise<SyncFinish> {
    const { data, error } = (await this.supabase.rpc(
      'finish_class_google_sync',
      {
        p_class_id: id,
        p_version: version,
        p_calendar_id: result.calendarId,
        p_event_id: result.eventId,
        p_error: result.error,
      },
    )) as DbResult<SyncFinish>;
    check(error, 'finish calendar sync');
    return data as SyncFinish;
  }

  async classDeletions(classId: string): Promise<EventDeletionRow[]> {
    const { data, error } = (await this.supabase
      .from(EVENT_DELETIONS_TABLE)
      .select(DELETION_COLUMNS)
      .eq('class_id', classId)
      .order('created_at', { ascending: true })) as DbResult<
      EventDeletionRow[]
    >;
    check(error, 'list class event deletions');
    return data ?? [];
  }

  async openDeletions(
    maxAttempts: number,
    limit: number,
  ): Promise<EventDeletionRow[]> {
    const { data, error } = (await this.supabase
      .from(EVENT_DELETIONS_TABLE)
      .select(DELETION_COLUMNS)
      .lt('attempts', maxAttempts)
      .order('created_at', { ascending: true })
      .limit(limit)) as DbResult<EventDeletionRow[]>;
    check(error, 'list event deletions');
    return data ?? [];
  }

  async stuckDeletions(limit: number): Promise<EventDeletionRow[]> {
    const { data, error } = (await this.supabase
      .from(EVENT_DELETIONS_TABLE)
      .select(DELETION_COLUMNS)
      .gt('attempts', 0)
      .order('created_at', { ascending: true })
      .limit(limit)) as DbResult<EventDeletionRow[]>;
    check(error, 'list stuck event deletions');
    return data ?? [];
  }

  async completeDeletion(id: string): Promise<void> {
    const { error } = (await this.supabase
      .from(EVENT_DELETIONS_TABLE)
      .delete()
      .eq('id', id)) as DbResult<null>;
    check(error, 'complete event deletion');
  }

  async failDeletion(
    row: EventDeletionRow,
    message: string,
    at: string,
  ): Promise<void> {
    const { error } = (await this.supabase
      .from(EVENT_DELETIONS_TABLE)
      .update({
        attempts: row.attempts + 1,
        last_error: message,
        last_attempt_at: at,
      })
      .eq('id', row.id)) as DbResult<null>;
    check(error, 'record event deletion failure');
  }

  async classesToSync(
    maxAttempts: number,
    limit: number,
  ): Promise<SyncCandidateRow[]> {
    const { data, error } = (await this.supabase
      .from(CLASSES_TABLE)
      .select('id, google_sync_attempts, updated_at')
      .in('google_sync_status', ['pending', 'failed'])
      .lt('google_sync_attempts', maxAttempts)
      .order('updated_at', { ascending: true })
      .limit(limit)) as DbResult<SyncCandidateRow[]>;
    check(error, 'list classes to sync');
    return data ?? [];
  }

  async failedClasses(limit: number): Promise<ClassRow[]> {
    const { data, error } = (await this.supabase
      .from(CLASSES_TABLE)
      .select(CLASS_COLUMNS)
      .eq('google_sync_status', 'failed')
      .order('starts_at', { ascending: true })
      .limit(limit)) as unknown as DbResult<ClassRow[]>;
    check(error, 'list classes with failed calendar sync');
    return data ?? [];
  }
}
