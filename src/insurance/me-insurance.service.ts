import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hasCode, PG_FOREIGN_KEY_VIOLATION } from '../database/db-result';
import type { OnboardingLockReason } from '../documents/documents.types';
import {
  INSTRUCTOR_PROFILE_NOT_FOUND,
  MeDocumentsService,
} from '../documents/me-documents.service';
import type { SeasonRow } from '../seasons/seasons.repository';
import { SeasonsService } from '../seasons/seasons.service';
import {
  type DraftWaiverStatusDto,
  MAX_REQUEST_LESSONS,
  type RegisterLessonDto,
  type SubmitInsuranceRequestDto,
  type WaiverEmailCheckDto,
} from './dto/insurance.dto';
import {
  byCreatedDesc,
  byLessonDateDesc,
  CAP_CENTS,
  type InsuranceRecord,
  type InsuranceRequest,
  requestLessons,
  type SeasonCoverage,
  toRecord,
  toRequest,
  totalsOf,
} from './insurance.presenters';
import {
  type InsuranceInstructorRow,
  LessonInsuranceRepository,
  type RegisterInput,
  type SubmitRequestOutcome,
} from './lesson-insurance.repository';
import { LessonWaiverRepository } from './lesson-waiver.repository';
import {
  type DraftLessonStatus,
  type EmailCheckResult,
  LessonWaiverService,
  type StudentOption,
} from './lesson-waiver.service';

export type InsuranceLockReason = OnboardingLockReason;

export const UNKNOWN_STUDENT = 'Pick a student from your own list';
export const STUDENT_NOT_FOUND = 'This student is not on this lesson';
export const RECORD_NOT_FOUND = 'Insurance record not found';
export const RECORD_VOIDED = 'This lesson was voided';
export const NO_SEASON_FOR_DATE = 'No season covers this date';
export const UNKNOWN_LOCATION = 'Unknown ski area';
export const LOCATION_CONFLICT = 'Choose a ski area or enter another, not both';
export const TOO_MANY_LESSONS = `A request can hold at most ${MAX_REQUEST_LESSONS} lessons`;
export const MIXED_SEASONS =
  'Every lesson in a request must be in the same season';
export const INSURANCE_PENDING =
  'Your profile is being reviewed; lesson insurance opens once an admin approves you';
export const INSURANCE_REJECTED =
  'Your profile was not approved, so lesson insurance is not available';
export const INSURANCE_DEACTIVATED =
  'Your account is inactive, so lesson insurance is not available';
export const INSURANCE_ONBOARDING_INCOMPLETE =
  'Finish your onboarding documents and membership cards to open lesson insurance';

const LOCK_MESSAGES: Record<InsuranceLockReason, string> = {
  pending_approval: INSURANCE_PENDING,
  rejected: INSURANCE_REJECTED,
  deactivated: INSURANCE_DEACTIVATED,
  onboarding_incomplete: INSURANCE_ONBOARDING_INCOMPLETE,
};

export interface MyInsuranceSeason {
  key: string;
  startsOn: string;
  endsOn: string;
}

export interface MyInsurance {
  locked: boolean;
  lockReason: InsuranceLockReason | null;
  season: MyInsuranceSeason | null;
  capCents: number;
  owedCents: number;
  paidCents: number;
  unpaidCents: number;
  coverage: SeasonCoverage;
  records: InsuranceRecord[];
  requests: InsuranceRequest[];
}

export interface RegisterResult {
  created: boolean;
  record: InsuranceRecord;
}

export interface SubmitRequestResult {
  created: boolean;
  request: InsuranceRequest;
}

function toSeason(row: SeasonRow | null): MyInsuranceSeason | null {
  return row
    ? { key: row.key, startsOn: row.starts_on, endsOn: row.ends_on }
    : null;
}

@Injectable()
export class MeInsuranceService {
  constructor(
    private readonly repo: LessonInsuranceRepository,
    private readonly seasons: SeasonsService,
    private readonly documents: MeDocumentsService,
    private readonly waivers: LessonWaiverService,
    private readonly waiverRepo: LessonWaiverRepository,
  ) {}

  async overview(authUserId: string, seasonKey?: string): Promise<MyInsurance> {
    const instructor = await this.instructorFor(authUserId);
    const season = seasonKey
      ? await this.seasons.assertKnown(seasonKey)
      : await this.seasons.current();
    const lockReason = await this.lockFor(instructor);
    const open = lockReason === null && season;
    const [rows, requests] = open
      ? await Promise.all([
          this.repo.recordsFor(instructor.id, season.key),
          this.repo.requestsFor(instructor.id, season.key),
        ])
      : [[], []];
    const waivers = await this.waivers.load([
      ...rows,
      ...requestLessons(requests),
    ]);
    return {
      locked: lockReason !== null,
      lockReason,
      season: toSeason(season),
      capCents: CAP_CENTS,
      ...totalsOf(rows),
      records: rows
        .filter((row) => row.request_id === null)
        .sort(byLessonDateDesc)
        .map((row) => toRecord(row, waivers)),
      requests: [...requests]
        .sort(byCreatedDesc)
        .map((row) => toRequest(row, waivers)),
    };
  }

  async submitRequest(
    authUserId: string,
    dto: SubmitInsuranceRequestDto,
  ): Promise<SubmitRequestResult> {
    const instructor = await this.approvedInstructorFor(authUserId);
    if (dto.lessons.length > MAX_REQUEST_LESSONS) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'too_many_lessons',
        message: TOO_MANY_LESSONS,
        maxLessons: MAX_REQUEST_LESSONS,
      });
    }
    const students = await this.waivers.studentsForSubmit(
      instructor.id,
      dto.lessons,
    );
    const lessons = dto.lessons.map((lesson, i) => ({
      lessonDate: lesson.lessonDate,
      durationHours: lesson.durationHours,
      locationId: lesson.locationId ?? null,
      locationOther: lesson.locationOther ? lesson.locationOther : null,
      students: students[i],
    }));
    const conflict = lessons.findIndex(
      (lesson) => lesson.locationId && lesson.locationOther,
    );
    if (conflict >= 0) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'location_conflict',
        message: LOCATION_CONFLICT,
        lessonIndex: conflict,
      });
    }
    let outcome: SubmitRequestOutcome;
    try {
      outcome = await this.repo.submitRequest({
        instructorId: instructor.id,
        seasonKey: null,
        lessons,
        idempotencyKey: dto.idempotencyKey,
        actor: authUserId,
      });
    } catch (err) {
      if (hasCode(err, PG_FOREIGN_KEY_VIOLATION)) {
        throw new BadRequestException(UNKNOWN_LOCATION);
      }
      throw err;
    }
    switch (outcome.outcome) {
      case 'no_season':
        throw new BadRequestException({
          statusCode: 400,
          code: 'no_season',
          message: NO_SEASON_FOR_DATE,
          lessonIndex: outcome.lesson_index ?? null,
        });
      case 'mixed_seasons':
        throw new BadRequestException({
          statusCode: 400,
          code: 'mixed_seasons',
          message: MIXED_SEASONS,
          lessonIndex: outcome.lesson_index,
          seasonKey: outcome.season_key,
        });
      case 'too_many_lessons':
        throw new BadRequestException({
          statusCode: 400,
          code: 'too_many_lessons',
          message: TOO_MANY_LESSONS,
          maxLessons: MAX_REQUEST_LESSONS,
        });
    }
    const row = await this.repo.findRequest(outcome.id);
    if (!row || row.instructor_id !== instructor.id) {
      throw new Error(`Insurance request ${outcome.id} not found`);
    }
    return {
      created: outcome.outcome === 'created',
      request: toRequest(row, await this.waivers.load(row.lessons)),
    };
  }

  async registerLesson(
    authUserId: string,
    dto: RegisterLessonDto,
  ): Promise<RegisterResult> {
    const instructor = await this.approvedInstructorFor(authUserId);
    const locationOther = dto.locationOther ? dto.locationOther : null;
    if (dto.locationId && locationOther) {
      throw new BadRequestException(LOCATION_CONFLICT);
    }
    return this.register({
      instructorId: instructor.id,
      kind: 'lesson',
      seasonKey: null,
      lessonDate: dto.lessonDate,
      durationHours: dto.durationHours,
      locationId: dto.locationId ?? null,
      locationOther,
      students: (await this.waivers.studentsForSubmit(instructor.id, [dto]))[0],
      idempotencyKey: dto.idempotencyKey,
      actor: authUserId,
    });
  }

  private async register(input: RegisterInput): Promise<RegisterResult> {
    let outcome: Awaited<ReturnType<LessonInsuranceRepository['register']>>;
    try {
      outcome = await this.repo.register(input);
    } catch (err) {
      if (hasCode(err, PG_FOREIGN_KEY_VIOLATION)) {
        throw new BadRequestException(UNKNOWN_LOCATION);
      }
      throw err;
    }
    if (outcome.outcome === 'no_season') {
      throw new BadRequestException({
        statusCode: 400,
        code: 'no_season',
        message: NO_SEASON_FOR_DATE,
      });
    }
    if (outcome.outcome !== 'created' && outcome.outcome !== 'existing') {
      throw new Error(`Unexpected insurance outcome ${outcome.outcome}`);
    }
    const row = await this.repo.findRecord(outcome.id);
    if (!row || row.instructor_id !== input.instructorId) {
      throw new Error(`Insurance record ${outcome.id} not found`);
    }
    return {
      created: outcome.outcome === 'created',
      record: toRecord(row, await this.waivers.load([row])),
    };
  }

  async suggestStudents(
    authUserId: string,
    query: string,
    lessonDate?: string,
  ): Promise<StudentOption[]> {
    const instructor = await this.approvedInstructorFor(authUserId);
    return this.waivers.suggest(instructor.id, query, lessonDate);
  }

  async draftWaiverStatus(
    authUserId: string,
    dto: DraftWaiverStatusDto,
  ): Promise<DraftLessonStatus[]> {
    const instructor = await this.approvedInstructorFor(authUserId);
    return this.waivers.draftStatus(instructor.id, dto.lessons);
  }

  async checkWaiverByEmail(
    authUserId: string,
    dto: WaiverEmailCheckDto,
  ): Promise<EmailCheckResult> {
    const instructor = await this.approvedInstructorFor(authUserId);
    return this.waivers.emailCheck(
      instructor.id,
      dto.email,
      dto.name,
      dto.date,
    );
  }

  async pickStudent(
    authUserId: string,
    recordId: string,
    studentId: string,
    ref: string,
  ): Promise<InsuranceRecord> {
    const instructor = await this.approvedInstructorFor(authUserId);
    const person = await this.waivers.knownPerson(instructor.id, ref);
    if (!person) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'unknown_student',
        message: UNKNOWN_STUDENT,
      });
    }
    const outcome = await this.waiverRepo.setStudentPerson(
      instructor.id,
      recordId,
      studentId,
      person,
    );
    switch (outcome.outcome) {
      case 'not_found':
        throw new NotFoundException(RECORD_NOT_FOUND);
      case 'no_student':
        throw new NotFoundException(STUDENT_NOT_FOUND);
      case 'voided':
        throw new ConflictException({
          statusCode: 409,
          code: 'record_voided',
          message: RECORD_VOIDED,
        });
    }
    const row = await this.repo.findRecord(recordId);
    if (!row || row.instructor_id !== instructor.id) {
      throw new Error(`Insurance record ${recordId} not found`);
    }
    return toRecord(row, await this.waivers.load([row]));
  }

  private async instructorFor(
    authUserId: string,
  ): Promise<InsuranceInstructorRow> {
    const instructor = await this.repo.instructorByAuthUser(authUserId);
    if (!instructor) {
      throw new NotFoundException(INSTRUCTOR_PROFILE_NOT_FOUND);
    }
    return instructor;
  }

  private async approvedInstructorFor(
    authUserId: string,
  ): Promise<InsuranceInstructorRow> {
    const instructor = await this.instructorFor(authUserId);
    const reason = await this.lockFor(instructor);
    if (reason) {
      throw new ForbiddenException({ message: LOCK_MESSAGES[reason], reason });
    }
    return instructor;
  }

  private lockFor(
    instructor: InsuranceInstructorRow,
  ): Promise<InsuranceLockReason | null> {
    return this.documents.onboardingLockFor(instructor, this.seasons.today());
  }
}
