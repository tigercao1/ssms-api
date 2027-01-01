import { recordingPayrollSupabase } from '../../test/helpers/payroll-fakes';
import { DatabaseError } from '../database/db-result';
import {
  SupabaseLessonWaiverRepository,
  WAIVER_EMAIL_CHECK_LIMITS,
} from './lesson-waiver.repository';

const INSTRUCTOR = '3f1c2b7a-9d4e-4c1a-8b2f-6a7e5d4c3b2a';
const CUSTOMER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const RECORD = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const STUDENT = '2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e';
const ok = (data: unknown) => ({ data, error: null });
const fail = { data: null, error: { message: 'boom', code: '42883' } };

describe('SupabaseLessonWaiverRepository', () => {
  it('looks up own students by search, names or people', async () => {
    const rows = [{ customer_id: CUSTOMER, name_key: null, name: 'Ada' }];
    const { client, calls } = recordingPayrollSupabase({
      'rpc:instructor_student_people': [ok(rows), ok(null), fail],
    });
    const repo = new SupabaseLessonWaiverRepository(client);
    const query = {
      query: null,
      nameKeys: ['ada'],
      customerIds: [CUSTOMER],
      limit: 20,
    };
    await expect(repo.people(INSTRUCTOR, query)).resolves.toEqual(rows);
    expect(calls[0].ops[0][1]).toEqual({
      p_instructor_id: INSTRUCTOR,
      p_query: null,
      p_name_keys: ['ada'],
      p_customer_ids: [CUSTOMER],
      p_limit: 20,
    });
    await expect(repo.people(INSTRUCTOR, query)).resolves.toEqual([]);
    await expect(repo.people(INSTRUCTOR, query)).rejects.toBeInstanceOf(
      DatabaseError,
    );
  });

  it('loads club waiver signatures only when there are people', async () => {
    const rows = [{ customer_id: CUSTOMER, name_key: 'kid', signed_at: 'x' }];
    const { client, calls } = recordingPayrollSupabase({
      'rpc:club_waiver_signatures': [ok(rows), ok(null), fail],
    });
    const repo = new SupabaseLessonWaiverRepository(client);
    await expect(repo.signatures([])).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
    const people = [{ customerId: CUSTOMER, nameKey: 'kid' }];
    await expect(repo.signatures(people)).resolves.toEqual(rows);
    expect(calls[0].ops[0][1]).toEqual({ p_people: people });
    await expect(repo.signatures(people)).resolves.toEqual([]);
    await expect(repo.signatures(people)).rejects.toBeInstanceOf(DatabaseError);
  });

  it('checks a waiver by email with the per-instructor limit', async () => {
    const { client, calls } = recordingPayrollSupabase({
      'rpc:instructor_waiver_email_check': [
        ok({ outcome: 'no_match' }),
        ok(null),
        fail,
      ],
    });
    const repo = new SupabaseLessonWaiverRepository(client);
    await expect(repo.emailCheck(INSTRUCTOR, 'a@b.c', 'Ada')).resolves.toEqual({
      outcome: 'no_match',
    });
    expect(calls[0].ops[0][1]).toEqual({
      p_instructor_id: INSTRUCTOR,
      p_email: 'a@b.c',
      p_name: 'Ada',
      p_limit: WAIVER_EMAIL_CHECK_LIMITS.perInstructor,
      p_window_seconds: WAIVER_EMAIL_CHECK_LIMITS.windowSeconds,
    });
    await expect(repo.emailCheck(INSTRUCTOR, 'a@b.c', 'Ada')).rejects.toThrow(
      'no result',
    );
    await expect(
      repo.emailCheck(INSTRUCTOR, 'a@b.c', 'Ada'),
    ).rejects.toBeInstanceOf(DatabaseError);
  });

  it('sets the person of one lesson student', async () => {
    const { client, calls } = recordingPayrollSupabase({
      'rpc:lesson_insurance_set_student_person': [
        ok({ outcome: 'updated', id: RECORD }),
        ok(null),
        fail,
      ],
    });
    const repo = new SupabaseLessonWaiverRepository(client);
    const person = { customerId: CUSTOMER, nameKey: null };
    await expect(
      repo.setStudentPerson(INSTRUCTOR, RECORD, STUDENT, person),
    ).resolves.toEqual({ outcome: 'updated', id: RECORD });
    expect(calls[0].ops[0][1]).toEqual({
      p_instructor_id: INSTRUCTOR,
      p_record_id: RECORD,
      p_student_id: STUDENT,
      p_customer_id: CUSTOMER,
      p_name_key: null,
    });
    await expect(
      repo.setStudentPerson(INSTRUCTOR, RECORD, STUDENT, person),
    ).rejects.toThrow('no result');
    await expect(
      repo.setStudentPerson(INSTRUCTOR, RECORD, STUDENT, person),
    ).rejects.toBeInstanceOf(DatabaseError);
  });
});
