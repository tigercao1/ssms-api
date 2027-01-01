import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { torontoToday } from '../documents/certification-validity';
import type {
  InsuranceRecordRow,
  InsuranceStudent,
} from './lesson-insurance.repository';
import {
  coversLesson,
  type LessonWaiver,
  lessonWaiver,
  type LessonWaiverStatus,
} from './lesson-waiver-status';
import {
  LessonWaiverRepository,
  type StudentPersonRow,
} from './lesson-waiver.repository';
import {
  decodeStudentRef,
  encodeStudentRef,
  samePerson,
  studentNameKey,
  type StudentPerson,
  type StudentRefKeys,
  studentRefKeys,
} from './student-ref';

export const STUDENT_SUGGESTION_LIMIT = 20;
export const STUDENT_SUGGESTION_MIN_LENGTH = 2;
export const NAME_MATCH_LIMIT = 2000;
export const EMAIL_CHECK_MIN_MS = 600;
export const EMAIL_CHECK_LIMITED =
  'Too many waiver checks; try again in an hour';

export type StudentMatch = 'picked' | 'name' | 'ambiguous' | 'none' | 'legacy';

export interface StudentOption {
  ref: string;
  name: string;
  waiver: LessonWaiverStatus;
  signedAt: string | null;
}

export interface InsuranceStudentView {
  id: string | null;
  name: string;
  waiverConfirmed: boolean;
  waiver: LessonWaiverStatus;
  signedAt: string | null;
  ref: string | null;
  match: StudentMatch;
}

export interface RecordWaivers {
  students: InsuranceStudentView[];
  waiversComplete: boolean;
  missingWaivers: number;
}

export interface LessonWaivers {
  forRecord(row: InsuranceRecordRow): RecordWaivers;
}

export interface DraftStudentInput {
  name: string;
  ref?: string;
}

export interface DraftLessonInput {
  lessonDate?: string;
  students: DraftStudentInput[];
}

export interface DraftStudentStatus {
  name: string;
  ref: string | null;
  match: Exclude<StudentMatch, 'legacy'>;
  waiver: LessonWaiverStatus;
  signedAt: string | null;
}

export interface DraftLessonStatus {
  waiversComplete: boolean;
  students: DraftStudentStatus[];
}

export interface EmailCheckResult {
  matched: boolean;
  student: StudentOption | null;
}

export interface LessonStudentsInput {
  students: DraftStudentInput[];
}

interface Resolved {
  person: StudentPerson | null;
  match: Exclude<StudentMatch, 'legacy'>;
}

const NO_WAIVERS: RecordWaivers = {
  students: [],
  waiversComplete: true,
  missingWaivers: 0,
};

const personKey = (p: StudentPerson) => `${p.customerId}|${p.nameKey ?? ''}`;

const personOf = (row: StudentPersonRow): StudentPerson => ({
  customerId: row.customer_id,
  nameKey: row.name_key,
});

function storedPerson(student: InsuranceStudent): StudentPerson | null {
  return student.customerId
    ? { customerId: student.customerId, nameKey: student.nameKey ?? null }
    : null;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

class NameIndex {
  private readonly byKey = new Map<string, StudentPersonRow[]>();

  constructor(readonly rows: readonly StudentPersonRow[]) {
    for (const row of rows) {
      if (!row.name) continue;
      const key = studentNameKey(row.name);
      this.byKey.set(key, [...(this.byKey.get(key) ?? []), row]);
    }
  }

  resolve(name: string, ref: StudentPerson | null): Resolved {
    if (ref && this.rows.some((row) => samePerson(personOf(row), ref))) {
      return { person: ref, match: 'picked' };
    }
    const found = this.byKey.get(studentNameKey(name)) ?? [];
    if (found.length === 1) {
      return { person: personOf(found[0]), match: 'name' };
    }
    return { person: null, match: found.length > 1 ? 'ambiguous' : 'none' };
  }
}

@Injectable()
export class LessonWaiverService {
  private readonly keys: StudentRefKeys;

  constructor(
    private readonly repo: LessonWaiverRepository,
    config: ConfigService,
  ) {
    this.keys = studentRefKeys(
      config.getOrThrow<string>('SUPABASE_SECRET_KEY'),
    );
  }

  async suggest(
    instructorId: string,
    query: string,
    lessonDate: string = torontoToday(),
  ): Promise<StudentOption[]> {
    if (studentNameKey(query).length < STUDENT_SUGGESTION_MIN_LENGTH) {
      return [];
    }
    const rows = (
      await this.repo.people(instructorId, {
        query,
        nameKeys: null,
        customerIds: null,
        limit: STUDENT_SUGGESTION_LIMIT,
      })
    ).filter((row): row is StudentPersonRow & { name: string } =>
      Boolean(row.name),
    );
    const signatures = await this.signaturesOf(rows.map(personOf));
    return rows.map((row) =>
      this.option(instructorId, row, signatures, lessonDate),
    );
  }

  async draftStatus(
    instructorId: string,
    lessons: readonly DraftLessonInput[],
  ): Promise<DraftLessonStatus[]> {
    const today = torontoToday();
    const index = await this.nameIndex(instructorId, lessons);
    const resolved = lessons.map((lesson) =>
      lesson.students.map((student) =>
        index.resolve(student.name, this.decode(instructorId, student.ref)),
      ),
    );
    const signatures = await this.signaturesOf(
      resolved.flat().flatMap((r) => (r.person ? [r.person] : [])),
    );
    return lessons.map((lesson, i) => {
      const students = lesson.students.map((student, j) => {
        const { person, match } = resolved[i][j];
        const waiver = person
          ? lessonWaiver(
              signatures.get(personKey(person)) ?? [],
              lesson.lessonDate || today,
            )
          : { status: 'waiting' as const, signedAt: null };
        return {
          name: student.name,
          ref: person ? this.encode(instructorId, person) : null,
          match,
          waiver: waiver.status,
          signedAt: waiver.signedAt,
        };
      });
      return {
        waiversComplete: students.every((s) => coversLesson(s.waiver)),
        students,
      };
    });
  }

  async studentsForSubmit(
    instructorId: string,
    lessons: readonly LessonStudentsInput[],
  ): Promise<InsuranceStudent[][]> {
    const index = await this.nameIndex(instructorId, lessons);
    return lessons.map((lesson) =>
      lesson.students.map((student) => {
        const { person } = index.resolve(
          student.name,
          this.decode(instructorId, student.ref),
        );
        return {
          id: randomUUID(),
          name: student.name,
          ...(person && { customerId: person.customerId }),
          ...(person?.nameKey && { nameKey: person.nameKey }),
        };
      }),
    );
  }

  async knownPerson(
    instructorId: string,
    ref: unknown,
  ): Promise<StudentPerson | null> {
    const decoded = this.decode(instructorId, ref);
    if (!decoded) {
      return null;
    }
    const index = await this.nameIndex(instructorId, [], [], [decoded]);
    const { person, match } = index.resolve('', decoded);
    return match === 'picked' ? person : null;
  }

  async emailCheck(
    instructorId: string,
    email: string,
    name: string,
    lessonDate: string = torontoToday(),
  ): Promise<EmailCheckResult> {
    const started = Date.now();
    const outcome = await this.repo.emailCheck(instructorId, email, name);
    if (outcome.outcome === 'limited') {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: 'waiver_check_limited',
          message: EMAIL_CHECK_LIMITED,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    let student: StudentOption | null = null;
    if (outcome.outcome === 'matched') {
      const rows = await this.repo.people(instructorId, {
        query: null,
        nameKeys: [studentNameKey(outcome.name)],
        customerIds: [outcome.customer_id],
        limit: NAME_MATCH_LIMIT,
      });
      const mine = rows.filter((r) => r.customer_id === outcome.customer_id);
      const row =
        mine.find((r) => r.name_key === outcome.name_key) ??
        mine.find((r) => r.name_key === null);
      if (row) {
        const signatures = await this.signaturesOf([personOf(row)]);
        student = this.option(
          instructorId,
          { ...row, name: row.name ?? outcome.name },
          signatures,
          lessonDate,
        );
      }
    }
    await sleep(Math.max(0, started + EMAIL_CHECK_MIN_MS - Date.now()));
    return { matched: student !== null, student };
  }

  async load(rows: readonly InsuranceRecordRow[]): Promise<LessonWaivers> {
    const lessons = rows.filter((row) => row.kind === 'lesson' && row.students);
    const byInstructor = new Map<string, InsuranceRecordRow[]>();
    for (const row of lessons) {
      byInstructor.set(row.instructor_id, [
        ...(byInstructor.get(row.instructor_id) ?? []),
        row,
      ]);
    }
    const indexes = new Map<string, NameIndex>();
    await Promise.all(
      [...byInstructor].map(async ([instructorId, own]) => {
        const names = own.flatMap((row) =>
          (row.students ?? []).flatMap((s) =>
            s.id && !s.customerId ? [studentNameKey(s.name)] : [],
          ),
        );
        indexes.set(
          instructorId,
          names.length > 0
            ? await this.nameIndex(instructorId, [], names)
            : new NameIndex([]),
        );
      }),
    );
    const resolved = new Map<string, Resolved[]>();
    for (const row of lessons) {
      const index = indexes.get(row.instructor_id)!;
      resolved.set(
        row.id,
        (row.students ?? []).map((s) => {
          const person = storedPerson(s);
          if (person) return { person, match: 'picked' as const };
          return s.id
            ? index.resolve(s.name, null)
            : { person: null, match: 'none' as const };
        }),
      );
    }
    const signatures = await this.signaturesOf(
      [...resolved.values()]
        .flat()
        .flatMap((r) => (r.person ? [r.person] : [])),
    );
    const views = new Map<string, RecordWaivers>();
    for (const row of lessons) {
      const students = resolved.get(row.id)!;
      const view = (row.students ?? []).map((s, i) =>
        this.studentView(row, s, students[i], signatures),
      );
      const missing = view.filter((s) => !coversLesson(s.waiver)).length;
      views.set(row.id, {
        students: view,
        waiversComplete: missing === 0,
        missingWaivers: missing,
      });
    }
    return { forRecord: (row) => views.get(row.id) ?? NO_WAIVERS };
  }

  private studentView(
    row: InsuranceRecordRow,
    student: InsuranceStudent,
    resolved: Resolved,
    signatures: Map<string, string[]>,
  ): InsuranceStudentView {
    if (!student.id) {
      return {
        id: null,
        name: student.name,
        waiverConfirmed: true,
        waiver: 'confirmed_by_instructor',
        signedAt: null,
        ref: null,
        match: 'legacy',
      };
    }
    const { person, match } = resolved;
    const waiver: LessonWaiver = person
      ? lessonWaiver(
          signatures.get(personKey(person)) ?? [],
          row.lesson_date ?? torontoToday(),
        )
      : { status: 'waiting', signedAt: null };
    return {
      id: student.id,
      name: student.name,
      waiverConfirmed: coversLesson(waiver.status),
      waiver: waiver.status,
      signedAt: waiver.signedAt,
      ref: person ? this.encode(row.instructor_id, person) : null,
      match,
    };
  }

  private option(
    instructorId: string,
    row: StudentPersonRow & { name: string },
    signatures: Map<string, string[]>,
    lessonDate: string,
  ): StudentOption {
    const person = personOf(row);
    const waiver = lessonWaiver(
      signatures.get(personKey(person)) ?? [],
      lessonDate,
    );
    return {
      ref: this.encode(instructorId, person),
      name: row.name,
      waiver: waiver.status,
      signedAt: waiver.signedAt,
    };
  }

  private encode(instructorId: string, person: StudentPerson): string {
    return encodeStudentRef(person, instructorId, this.keys);
  }

  private decode(instructorId: string, ref: unknown) {
    return ref === undefined || ref === null
      ? null
      : decodeStudentRef(ref, instructorId, this.keys);
  }

  private async nameIndex(
    instructorId: string,
    lessons: readonly LessonStudentsInput[],
    extraKeys: readonly string[] = [],
    extraPeople: readonly StudentPerson[] = [],
  ): Promise<NameIndex> {
    const keys = new Set<string>(extraKeys);
    const customerIds = new Set<string>(extraPeople.map((p) => p.customerId));
    for (const lesson of lessons) {
      for (const student of lesson.students) {
        keys.add(studentNameKey(student.name));
        const ref = this.decode(instructorId, student.ref);
        if (ref) customerIds.add(ref.customerId);
      }
    }
    keys.delete('');
    if (keys.size === 0 && customerIds.size === 0) {
      return new NameIndex([]);
    }
    return new NameIndex(
      await this.repo.people(instructorId, {
        query: null,
        nameKeys: keys.size > 0 ? [...keys] : null,
        customerIds: customerIds.size > 0 ? [...customerIds] : null,
        limit: NAME_MATCH_LIMIT,
      }),
    );
  }

  private async signaturesOf(
    people: readonly StudentPerson[],
  ): Promise<Map<string, string[]>> {
    const unique = new Map(people.map((p) => [personKey(p), p]));
    const rows = await this.repo.signatures([...unique.values()]);
    const byPerson = new Map<string, string[]>();
    for (const row of rows) {
      const key = personKey({
        customerId: row.customer_id,
        nameKey: row.name_key,
      });
      byPerson.set(key, [...(byPerson.get(key) ?? []), row.signed_at]);
    }
    return byPerson;
  }
}
