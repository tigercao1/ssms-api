import { Inject, Injectable } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { check, type DbResult } from '../database/db-result';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';
import type { StudentPerson } from './student-ref';

export const WAIVER_EMAIL_CHECK_LIMITS = {
  perInstructor: 10,
  windowSeconds: 60 * 60,
} as const;

export interface StudentPersonRow {
  customer_id: string;
  name_key: string | null;
  name: string | null;
}

export interface PersonSignatureRow {
  customer_id: string;
  name_key: string | null;
  signed_at: string;
}

export type WaiverEmailCheckOutcome =
  | { outcome: 'limited' }
  | { outcome: 'no_match' }
  | {
      outcome: 'matched';
      customer_id: string;
      name_key: string;
      name: string;
    };

export type SetStudentPersonOutcome =
  | { outcome: 'updated'; id: string }
  | { outcome: 'not_found' | 'voided' | 'no_student' };

export interface PeopleQuery {
  query: string | null;
  nameKeys: string[] | null;
  customerIds: string[] | null;
  limit: number;
}

export abstract class LessonWaiverRepository {
  abstract people(
    instructorId: string,
    query: PeopleQuery,
  ): Promise<StudentPersonRow[]>;
  abstract signatures(
    people: readonly StudentPerson[],
  ): Promise<PersonSignatureRow[]>;
  abstract emailCheck(
    instructorId: string,
    email: string,
    name: string,
  ): Promise<WaiverEmailCheckOutcome>;
  abstract setStudentPerson(
    instructorId: string,
    recordId: string,
    studentId: string,
    person: StudentPerson,
  ): Promise<SetStudentPersonOutcome>;
}

@Injectable()
export class SupabaseLessonWaiverRepository extends LessonWaiverRepository {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
  ) {
    super();
  }

  async people(
    instructorId: string,
    { query, nameKeys, customerIds, limit }: PeopleQuery,
  ): Promise<StudentPersonRow[]> {
    const { data, error } = (await this.supabase.rpc(
      'instructor_student_people',
      {
        p_instructor_id: instructorId,
        p_query: query,
        p_name_keys: nameKeys,
        p_customer_ids: customerIds,
        p_limit: limit,
      },
    )) as DbResult<StudentPersonRow[]>;
    check(error, 'look up own students');
    return data ?? [];
  }

  async signatures(
    people: readonly StudentPerson[],
  ): Promise<PersonSignatureRow[]> {
    if (people.length === 0) {
      return [];
    }
    const { data, error } = (await this.supabase.rpc(
      'club_waiver_signatures',
      { p_people: people },
    )) as DbResult<PersonSignatureRow[]>;
    check(error, 'load club waiver signatures');
    return data ?? [];
  }

  async emailCheck(
    instructorId: string,
    email: string,
    name: string,
  ): Promise<WaiverEmailCheckOutcome> {
    const { data, error } = (await this.supabase.rpc(
      'instructor_waiver_email_check',
      {
        p_instructor_id: instructorId,
        p_email: email,
        p_name: name,
        p_limit: WAIVER_EMAIL_CHECK_LIMITS.perInstructor,
        p_window_seconds: WAIVER_EMAIL_CHECK_LIMITS.windowSeconds,
      },
    )) as DbResult<WaiverEmailCheckOutcome>;
    check(error, 'check a waiver by email');
    if (!data) {
      throw new Error('Failed to check a waiver by email: no result');
    }
    return data;
  }

  async setStudentPerson(
    instructorId: string,
    recordId: string,
    studentId: string,
    person: StudentPerson,
  ): Promise<SetStudentPersonOutcome> {
    const { data, error } = (await this.supabase.rpc(
      'lesson_insurance_set_student_person',
      {
        p_instructor_id: instructorId,
        p_record_id: recordId,
        p_student_id: studentId,
        p_customer_id: person.customerId,
        p_name_key: person.nameKey,
      },
    )) as DbResult<SetStudentPersonOutcome>;
    check(error, 'pick a lesson student');
    if (!data) {
      throw new Error('Failed to pick a lesson student: no result');
    }
    return data;
  }
}
