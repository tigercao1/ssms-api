import {
  BadRequestException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { InstructorsService } from './instructors.service';
import type { MailerService } from '../mailer/mailer.service';
import {
  type AdminRecipient,
  InstructorsRepository,
} from './instructors.repository';
import {
  CertificationRow,
  InstructorProfilePatch,
  InstructorRow,
  ReferenceRow,
  TrainerStatusRow,
} from './instructors.types';
import type { InstructorType } from './instructor-type';
import type { SignupNames } from './signup-names';
import { UpdateInstructorProfileDto } from './dto/update-instructor-profile.dto';
import { UpdateOwnInstructorProfileDto } from './dto/update-own-instructor-profile.dto';
import { plainToInstance } from 'class-transformer';
import type { BioTranslator } from '../bio-translation/bio-translator.interface';
import type {
  BioChangeInput,
  TranslationQueuePort,
} from './translation-queue.port';

function makeRow(overrides: Partial<InstructorRow> = {}): InstructorRow {
  return {
    id: 'inst-1',
    auth_user_id: 'auth-1',
    email: 'a@b.com',
    first_name: null,
    last_name: null,
    display_name_en: '',
    display_name_zh: null,
    bio_en: null,
    bio_zh: null,
    bio_en_machine_translated: false,
    bio_zh_machine_translated: false,
    bio_en_translated_by: null,
    bio_zh_translated_by: null,
    bio_en_updated_at: null,
    bio_zh_updated_at: null,
    date_of_birth: null,
    profile_photo_url: null,
    photo_2_url: null,
    photo_3_url: null,
    min_student_age: 5,
    display_order: null,
    preferred_language: 'en',
    approval_status: 'pending',
    is_active: true,
    instructor_type: 'affiliated',
    inserted_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

/** In-memory fake repo (TESTING_STRATEGY.md — repository fakes preferred). */
class FakeRepo extends InstructorsRepository {
  rows: InstructorRow[] = [];
  insertCalls = 0;
  lastPatch: InstructorProfilePatch | null = null;
  patchError: unknown = null;
  certs: CertificationRow[] = [];
  trainers: TrainerStatusRow[] = [];
  photoVersionBumps: string[] = [];
  admins: AdminRecipient[] = [];
  adminsError: Error | null = null;
  calendarInstructorIds = new Set<string>();

  findByAuthUserId(authUserId: string): Promise<InstructorRow | null> {
    return Promise.resolve(
      this.rows.find((r) => r.auth_user_id === authUserId) ?? null,
    );
  }
  findById(id: string): Promise<InstructorRow | null> {
    return Promise.resolve(this.rows.find((r) => r.id === id) ?? null);
  }
  insertPending(
    authUserId: string,
    email: string,
    names: SignupNames,
    instructorType: InstructorType,
  ): Promise<InstructorRow | null> {
    this.insertCalls += 1;
    const row = makeRow({
      id: `inst-${this.rows.length + 1}`,
      auth_user_id: authUserId,
      email,
      instructor_type: instructorType,
      first_name: names.firstName,
      last_name: names.lastName,
      display_name_en: names.displayNameEn ?? '',
    });
    this.rows.push(row);
    return Promise.resolve(row);
  }
  getTeachingLocations(): Promise<ReferenceRow[]> {
    return Promise.resolve([]);
  }
  getLanguages(): Promise<ReferenceRow[]> {
    return Promise.resolve([]);
  }
  getCourseLevels(): Promise<ReferenceRow[]> {
    return Promise.resolve([]);
  }
  getCertifications(): Promise<CertificationRow[]> {
    return Promise.resolve(this.certs);
  }
  getTrainerStatus(): Promise<TrainerStatusRow[]> {
    return Promise.resolve(this.trainers);
  }
  applyProfilePatch(_id: string, patch: InstructorProfilePatch): Promise<void> {
    this.lastPatch = patch;
    if (this.patchError) {
      // Intentionally reject with a Postgres-shaped error object (code/message),
      // not an Error instance, to exercise InstructorsService.toHttpError.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject(this.patchError);
    }
    // reflect scalar fields back into the row so buildProfile sees the update
    const row = this.rows.find((r) => r.id === _id);
    if (row) {
      if (patch.bio_en !== undefined) {
        row.bio_en = patch.bio_en;
        row.bio_en_machine_translated =
          patch.bio_en_machine_translated ?? false;
        row.bio_en_translated_by = patch.bio_en_translated_by ?? null;
      }
      if (patch.bio_zh !== undefined) {
        row.bio_zh = patch.bio_zh;
        row.bio_zh_machine_translated =
          patch.bio_zh_machine_translated ?? false;
        row.bio_zh_translated_by = patch.bio_zh_translated_by ?? null;
      }
      if (patch.display_name_en !== undefined)
        row.display_name_en = patch.display_name_en;
      if (patch.first_name !== undefined) row.first_name = patch.first_name;
      if (patch.last_name !== undefined) row.last_name = patch.last_name;
      if (patch.min_student_age !== undefined)
        row.min_student_age = patch.min_student_age;
    }
    return Promise.resolve();
  }
  bumpProfilePhotoVersion(id: string): Promise<void> {
    this.photoVersionBumps.push(id);
    return Promise.resolve();
  }
  listAdminRecipients(): Promise<AdminRecipient[]> {
    return this.adminsError
      ? Promise.reject(this.adminsError)
      : Promise.resolve(this.admins);
  }
  hasCalendar(instructorId: string): Promise<boolean> {
    return Promise.resolve(this.calendarInstructorIds.has(instructorId));
  }
  setAdditionalPhoto(
    id: string,
    slot: 2 | 3,
    url: string | null,
  ): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row) {
      row[slot === 2 ? 'photo_2_url' : 'photo_3_url'] = url;
    }
    return Promise.resolve();
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class FakeQueue implements TranslationQueuePort {
  calls: BioChangeInput[] = [];
  enqueueForProfile(change: BioChangeInput): Promise<boolean> {
    this.calls.push(structuredClone(change));
    return Promise.resolve(true);
  }
}

describe('InstructorsService', () => {
  let repo: FakeRepo;
  let queue: FakeQueue;
  let service: InstructorsService;
  let mailer: { send: jest.Mock; portalLink: jest.Mock };
  const translator: BioTranslator = {
    modelId: 'gemini-server',
    translate: jest.fn(),
  };

  beforeEach(() => {
    repo = new FakeRepo();
    queue = new FakeQueue();
    mailer = {
      send: jest.fn().mockResolvedValue('sent'),
      portalLink: jest.fn(
        (path: string) => `https://portal.example.com${path}`,
      ),
    };
    service = new InstructorsService(
      repo,
      queue,
      mailer as unknown as MailerService,
      translator,
    );
  });

  describe('getOrCreateForUser (T3.1)', () => {
    it('auto-creates a pending row on first call', async () => {
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com');
      expect(repo.insertCalls).toBe(1);
      expect(profile.approvalStatus).toBe('pending');
      expect(profile.email).toBe('a@b.com');
      expect(profile.displayNameEn).toBe('');
      expect(profile.teachingLocations).toEqual([]);
      expect(profile.certifications).toEqual([]);
    });

    it('stores the sign-up names and uses the nickname as the display name', async () => {
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com', {
        first_name: ' Jane ',
        last_name: 'Doe',
        nickname: 'JJ',
      });
      expect(profile.firstName).toBe('Jane');
      expect(profile.lastName).toBe('Doe');
      expect(profile.legalName).toBe('Jane Doe');
      expect(profile.displayNameEn).toBe('JJ');
      expect(profile.displayNameZh).toBeNull();
      expect(repo.rows[0]).toMatchObject({
        first_name: 'Jane',
        last_name: 'Doe',
        display_name_en: 'JJ',
      });
    });

    it('falls back to first and last name for the display name without a nickname', async () => {
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com', {
        first_name: 'Jane',
        last_name: 'Doe',
      });
      expect(profile.displayNameEn).toBe('Jane Doe');
    });

    it('leaves the names empty when the sign-up metadata has none', async () => {
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com', {
        email_verified: true,
      });
      expect(profile.firstName).toBeNull();
      expect(profile.lastName).toBeNull();
      expect(profile.legalName).toBe('');
      expect(profile.displayNameEn).toBe('');
    });

    it('creates a non-affiliated instructor from the sign-up choice', async () => {
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com', {
        instructor_type: 'non_affiliated',
      });
      expect(profile.instructorType).toBe('non_affiliated');
      expect(repo.rows[0].instructor_type).toBe('non_affiliated');
    });

    it('states the type in the admin email about the new pending row', async () => {
      repo.admins = [
        {
          authUserId: 'admin-1',
          email: 'boss@example.com',
          preferredLanguage: 'en',
        },
      ];
      await service.getOrCreateForUser('auth-1', 'a@b.com', {
        instructor_type: 'non_affiliated',
      });
      await flush();
      expect(mailer.send).toHaveBeenCalledWith(
        expect.objectContaining({
          template: 'admin.instructor_pending',
          vars: expect.objectContaining({
            instructorType: 'non_affiliated',
          }) as unknown,
        }),
      );
    });

    it.each([
      ['missing', undefined],
      ['affiliated', 'affiliated'],
      ['unknown', 'teacher'],
      ['differently cased', 'NON_AFFILIATED'],
      ['not a string', ['non_affiliated']],
    ])(
      'creates an affiliated instructor when the sign-up type is %s',
      async (_label, value) => {
        const profile = await service.getOrCreateForUser('auth-1', 'a@b.com', {
          instructor_type: value,
        });
        expect(profile.instructorType).toBe('affiliated');
      },
    );

    it('does not change the type of an existing row from new sign-up metadata', async () => {
      repo.rows.push(makeRow({ auth_user_id: 'auth-1' }));
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com', {
        instructor_type: 'non_affiliated',
      });
      expect(repo.insertCalls).toBe(0);
      expect(profile.instructorType).toBe('affiliated');
    });

    it('does not alter an existing row from new sign-up metadata', async () => {
      repo.rows.push(
        makeRow({
          auth_user_id: 'auth-1',
          first_name: 'Old',
          last_name: 'Name',
          display_name_en: 'Chosen',
        }),
      );
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com', {
        first_name: 'New',
        last_name: 'Person',
        nickname: 'Nick',
      });
      expect(repo.insertCalls).toBe(0);
      expect(profile.firstName).toBe('Old');
      expect(profile.lastName).toBe('Name');
      expect(profile.displayNameEn).toBe('Chosen');
    });

    it('is idempotent — subsequent calls return the same row without re-inserting', async () => {
      const first = await service.getOrCreateForUser('auth-1', 'a@b.com');
      const second = await service.getOrCreateForUser('auth-1', 'a@b.com');
      expect(repo.insertCalls).toBe(1);
      expect(second.id).toBe(first.id);
    });

    it('recovers from an insert race (insertPending returns null)', async () => {
      const existing = makeRow({ id: 'inst-9', auth_user_id: 'auth-9' });
      repo.insertPending = (authUserId: string) => {
        repo.rows.push(makeRow({ id: 'inst-9', auth_user_id: authUserId }));
        return Promise.resolve(null);
      };
      const profile = await service.getOrCreateForUser('auth-9', 'x@y.com');
      expect(profile.id).toBe(existing.id);
      await flush();
      expect(mailer.send).not.toHaveBeenCalled();
    });

    it('emails every admin in the background when it creates the pending row', async () => {
      repo.admins = [
        {
          authUserId: 'admin-1',
          email: 'boss@example.com',
          preferredLanguage: 'en',
        },
        {
          authUserId: 'admin-2',
          email: 'ops@example.com',
          preferredLanguage: null,
        },
      ];
      const profile = await service.getOrCreateForUser('auth-1', 'new@b.com');
      await flush();

      expect(mailer.send).toHaveBeenCalledTimes(2);
      const reviewUrl = `https://portal.example.com/admin/instructors/${profile.id}`;
      expect(mailer.send).toHaveBeenCalledWith({
        template: 'admin.instructor_pending',
        to: 'boss@example.com',
        language: 'en',
        vars: {
          instructorEmail: 'new@b.com',
          reviewUrl,
          instructorType: 'affiliated',
        },
        mode: 'background',
        authUserId: 'admin-1',
        metadata: { pendingInstructorId: profile.id },
      });
      expect(mailer.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'ops@example.com',
          language: 'bilingual',
        }),
      );

      await service.getOrCreateForUser('auth-1', 'new@b.com');
      await flush();
      expect(mailer.send).toHaveBeenCalledTimes(2);
    });

    it('still returns the profile when the admin lookup fails', async () => {
      repo.adminsError = new Error('auth api down');
      const profile = await service.getOrCreateForUser('auth-1', 'new@b.com');
      await flush();
      expect(profile.approvalStatus).toBe('pending');
      expect(mailer.send).not.toHaveBeenCalled();
    });
  });

  describe('getCalendarStatus', () => {
    it('is connected when the instructor has a calendar', async () => {
      repo.rows.push(makeRow());
      repo.calendarInstructorIds.add('inst-1');
      await expect(service.getCalendarStatus('auth-1')).resolves.toEqual({
        connected: true,
      });
    });

    it('is not connected without a calendar', async () => {
      repo.rows.push(makeRow());
      await expect(service.getCalendarStatus('auth-1')).resolves.toEqual({
        connected: false,
      });
    });

    it('is not connected and creates no row when the caller has no instructor', async () => {
      await expect(service.getCalendarStatus('auth-9')).resolves.toEqual({
        connected: false,
      });
      expect(repo.insertCalls).toBe(0);
    });
  });

  describe('getForUser', () => {
    it('returns an existing profile and 404s without creating a row or emailing', async () => {
      repo.rows.push(makeRow({ id: 'inst-1', auth_user_id: 'auth-1' }));
      await expect(service.getForUser('auth-1')).resolves.toMatchObject({
        id: 'inst-1',
      });
      await expect(service.getForUser('auth-2')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(repo.insertCalls).toBe(0);
      expect(mailer.send).not.toHaveBeenCalled();
    });
  });

  describe('getProfileById', () => {
    it('returns the rich profile with relations, certifications and trainer status', async () => {
      repo.rows.push(makeRow({ id: 'inst-1', display_name_en: 'Jane' }));
      repo.certs = [
        {
          org: 'csia',
          track: 'regular',
          level: 2,
          is_partial: false,
          partial_components: [],
          achieved_on: null,
        },
      ];
      repo.trainers = [
        {
          discipline: 'ski',
          rookie_session_completed: true,
          trainer_exam_passed: true,
          trainer_level: 1,
        },
      ];

      const profile = await service.getProfileById('inst-1');

      expect(profile).toEqual(
        expect.objectContaining({
          id: 'inst-1',
          displayNameEn: 'Jane',
          teachingLocations: [],
          languages: [],
          courseLevelsOffered: [],
        }),
      );
      expect(profile.certifications).toEqual([
        expect.objectContaining({
          org: 'csia',
          level: 2,
          display: 'CSIA Level 2',
        }),
      ]);
      expect(profile.trainerStatus).toEqual([
        expect.objectContaining({ discipline: 'ski', trainerLevel: 1 }),
      ]);
    });

    it('throws NotFound for an unknown id', async () => {
      await expect(service.getProfileById('ghost')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('updateOwnProfile / updateProfileById (T3.2/T3.4)', () => {
    beforeEach(() => {
      repo.rows.push(makeRow({ id: 'inst-1', auth_user_id: 'auth-1' }));
    });

    it('throws NotFound when the caller has no profile', async () => {
      await expect(
        service.updateOwnProfile('nobody', {}),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('builds a patch containing ONLY the keys provided (email never present)', async () => {
      const dto = {
        displayNameEn: 'Jane',
        bioEn: 'hi',
      } as UpdateInstructorProfileDto;
      await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch).toEqual({
        display_name_en: 'Jane',
        bio_en: 'hi',
      });
      expect(repo.lastPatch).not.toHaveProperty('email');
    });

    it('does NOT clobber omitted fields when given a transformed DTO instance', async () => {
      // Reproduces the photo-wipe bug: the ValidationPipe turns the body into a
      // class instance whose declared optional fields exist as own properties
      // set to `undefined`. Only the field actually sent must end up in the
      // patch — profile_photo_url (never sent here) must be left untouched.
      const dto = plainToInstance(UpdateInstructorProfileDto, {
        displayNameEn: 'Jane',
      });
      await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch).toEqual({ display_name_en: 'Jane' });
      expect(repo.lastPatch).not.toHaveProperty('profile_photo_url');
    });

    it('returns minStudentAge on the self-view profile', async () => {
      repo.rows.push(
        makeRow({ id: 'inst-2', auth_user_id: 'auth-2', min_student_age: 7 }),
      );
      const profile = await service.getOrCreateForUser('auth-2', 'a@b.com');
      expect(profile.minStudentAge).toBe(7);
    });

    it('returns displayOrder on the profile', async () => {
      repo.rows.push(
        makeRow({ id: 'inst-3', auth_user_id: 'auth-3', display_order: 4 }),
      );
      const profile = await service.getOrCreateForUser('auth-3', 'a@b.com');
      expect(profile.displayOrder).toBe(4);
    });

    it('persists minStudentAge from a self-edit and returns it', async () => {
      const dto = plainToInstance(UpdateInstructorProfileDto, {
        minStudentAge: 12,
      });
      const profile = await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch).toEqual({ min_student_age: 12 });
      expect(profile.minStudentAge).toBe(12);
    });

    it('leaves minStudentAge out of the patch when omitted', async () => {
      const dto = plainToInstance(UpdateInstructorProfileDto, {
        bioEn: 'hi',
      });
      const profile = await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch).not.toHaveProperty('min_student_age');
      expect(profile.minStudentAge).toBe(5);
    });

    it('treats an explicit null as present (intentional clear)', async () => {
      const dto = { displayNameZh: null } as UpdateInstructorProfileDto;
      await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch).toEqual({ display_name_zh: null });
    });

    it('treats an empty relation array as "clear" (key present)', async () => {
      const dto = {
        teachingLocationIds: [],
      } as unknown as UpdateInstructorProfileDto;
      await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch).toEqual({ teaching_location_ids: [] });
    });

    it('works in every approval_status (e.g. rejected)', async () => {
      repo.rows = [
        makeRow({
          id: 'inst-1',
          auth_user_id: 'auth-1',
          approval_status: 'rejected',
        }),
      ];
      const result = await service.updateOwnProfile('auth-1', {
        displayNameEn: 'Still Editable',
      });
      expect(result.approvalStatus).toBe('rejected');
      expect(result.displayNameEn).toBe('Still Editable');
    });

    it('maps cert structure to snake_case patch rows', async () => {
      const dto = {
        certifications: [
          {
            org: 'csia',
            track: 'regular',
            level: 3,
            isPartial: true,
            partialComponents: ['ski'],
            achievedOn: '2022-03-14',
          },
        ],
        trainerStatus: [
          { discipline: 'ski', rookieSessionCompleted: true, trainerLevel: 2 },
        ],
      } as UpdateInstructorProfileDto;
      await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch?.certifications).toEqual([
        {
          org: 'csia',
          track: 'regular',
          level: 3,
          is_partial: true,
          partial_components: ['ski'],
          achieved_on: '2022-03-14',
        },
      ]);
      expect(repo.lastPatch?.trainer_status).toEqual([
        {
          discipline: 'ski',
          rookie_session_completed: true,
          trainer_exam_passed: false,
          trainer_level: 2,
        },
      ]);
    });

    it('accepts a partial with no components and sends partial_components []', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      const dto = (await pipe.transform(
        {
          certifications: [
            { org: 'casi', track: 'regular', level: 3, isPartial: true },
          ],
        },
        { type: 'body', metatype: UpdateInstructorProfileDto },
      )) as UpdateInstructorProfileDto;
      await service.updateOwnProfile('auth-1', dto);
      expect(repo.lastPatch).toEqual({
        certifications: [
          {
            org: 'casi',
            track: 'regular',
            level: 3,
            is_partial: true,
            partial_components: [],
            achieved_on: null,
          },
        ],
      });
    });

    it('maps Postgres constraint errors to 400 BadRequest', async () => {
      repo.patchError = { code: '23505', message: 'duplicate (org, track)' };
      await expect(
        service.updateOwnProfile('auth-1', {
          displayNameEn: 'x',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('trims the legal name into the patch and returns it on the profile', async () => {
      const result = await service.updateOwnProfile('auth-1', {
        firstName: '  Jane ',
        lastName: ' Doe  ',
      });
      expect(repo.lastPatch).toEqual({ first_name: 'Jane', last_name: 'Doe' });
      expect(result).toMatchObject({
        firstName: 'Jane',
        lastName: 'Doe',
        legalName: 'Jane Doe',
      });
    });

    it('updates the legal name by id (admin path)', async () => {
      const result = await service.updateProfileById('inst-1', {
        lastName: ' Smith ',
      });
      expect(repo.lastPatch).toEqual({ last_name: 'Smith' });
      expect(result.lastName).toBe('Smith');
    });

    it('is reusable by id (admin path) — updateProfileById', async () => {
      const result = await service.updateProfileById('inst-1', {
        displayNameEn: 'Admin Edit',
      });
      expect(result.displayNameEn).toBe('Admin Edit');
    });

    it('updateProfileById throws NotFound for an unknown id', async () => {
      await expect(
        service.updateProfileById('ghost', {}),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('maps P0001 (custom RAISE) errors to 400', async () => {
      repo.patchError = { code: 'P0001', message: 'instructor not found' };
      await expect(
        service.updateOwnProfile('auth-1', { displayNameEn: 'x' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rethrows non-Postgres errors unchanged', async () => {
      const boom = new Error('network down');
      repo.patchError = boom;
      await expect(
        service.updateOwnProfile('auth-1', { displayNameEn: 'x' }),
      ).rejects.toBe(boom);
    });

    it('builds display strings for certifications and trainer status', async () => {
      repo.certs = [
        {
          org: 'csia',
          track: 'regular',
          level: 3,
          is_partial: true,
          partial_components: ['ski'],
          achieved_on: '2022-03-14',
        },
        {
          org: 'casi',
          track: 'carving',
          level: 1,
          is_partial: false,
          partial_components: [],
          achieved_on: null,
        },
      ];
      repo.trainers = [
        {
          discipline: 'ski',
          rookie_session_completed: true,
          trainer_exam_passed: true,
          trainer_level: 2,
        },
        {
          discipline: 'snowboard',
          rookie_session_completed: false,
          trainer_exam_passed: false,
          trainer_level: null,
        },
      ];
      const profile = await service.updateProfileById('inst-1', {
        displayNameEn: 'Jane',
      });
      expect(profile.certifications.map((c) => c.display)).toEqual([
        'CSIA Level 3 Partial',
        'CASI Carving Level 1',
      ]);
      expect(profile.certifications[0].isPartial).toBe(true);
      expect(profile.trainerStatus.map((t) => t.display)).toEqual([
        'CSIA Level 2 Trainer',
        null,
      ]);
    });
  });

  describe('bumpProfilePhotoVersion', () => {
    it('bumps the photo version for the given instructor', async () => {
      await service.bumpProfilePhotoVersion('inst-1');
      expect(repo.photoVersionBumps).toEqual(['inst-1']);
    });
  });

  describe('photo slots', () => {
    it('returns all three photo URLs on the profile', async () => {
      repo.rows.push(
        makeRow({
          profile_photo_url: 'https://cdn.test/avatar.jpg',
          photo_2_url: 'https://cdn.test/photo-2.jpg',
          photo_3_url: null,
        }),
      );
      const profile = await service.getProfileById('inst-1');
      expect(profile).toMatchObject({
        profilePhotoUrl: 'https://cdn.test/avatar.jpg',
        photo2Url: 'https://cdn.test/photo-2.jpg',
        photo3Url: null,
      });
    });

    it('sets and clears an additional photo, returning the updated profile', async () => {
      repo.rows.push(makeRow({ profile_photo_url: 'https://cdn.test/a.jpg' }));

      const set = await service.setAdditionalPhoto(
        'inst-1',
        3,
        'https://cdn.test/photo-3.png',
      );
      expect(set).toMatchObject({
        profilePhotoUrl: 'https://cdn.test/a.jpg',
        photo2Url: null,
        photo3Url: 'https://cdn.test/photo-3.png',
      });

      const cleared = await service.setAdditionalPhoto('inst-1', 3, null);
      expect(cleared.photo3Url).toBeNull();
      expect(cleared.profilePhotoUrl).toBe('https://cdn.test/a.jpg');
    });

    it('throws NotFound for an unknown instructor without writing', async () => {
      const spy = jest.spyOn(repo, 'setAdditionalPhoto');
      await expect(
        service.setAdditionalPhoto('ghost', 2, 'https://cdn.test/x.jpg'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('machine translation info', () => {
    it('returns which model translated each bio', async () => {
      repo.rows.push(
        makeRow({
          id: 'inst-1',
          bio_en: 'I teach skiing.',
          bio_zh: '我教滑雪。',
          bio_zh_machine_translated: true,
          bio_zh_translated_by: 'gemini-3.8-flash',
        }),
      );

      const profile = await service.getProfileById('inst-1');

      expect(profile).toEqual(
        expect.objectContaining({
          bioEnMachineTranslated: false,
          bioZhMachineTranslated: true,
          bioEnTranslatedBy: null,
          bioZhTranslatedBy: 'gemini-3.8-flash',
        }),
      );
    });
  });

  describe('bio translation enqueue on admin saves (T3.2/T5.2)', () => {
    beforeEach(() => {
      repo.rows.push(makeRow({ id: 'inst-1', auth_user_id: 'auth-1' }));
    });

    const empty = {
      bioEn: null,
      bioZh: null,
      bioEnMachineTranslated: false,
      bioZhMachineTranslated: false,
    };

    it('hands the bios before and after the save to the queue', async () => {
      await service.updateProfileById('inst-1', { bioEn: 'English bio' });
      expect(queue.calls).toEqual([
        {
          instructorId: 'inst-1',
          before: empty,
          after: { ...empty, bioEn: 'English bio' },
        },
      ]);
    });

    it('hands the saved bios to the queue when bio_zh is in the patch', async () => {
      await service.updateProfileById('inst-1', { bioZh: '中文简介' });
      expect(queue.calls).toEqual([
        {
          instructorId: 'inst-1',
          before: empty,
          after: { ...empty, bioZh: '中文简介' },
        },
      ]);
    });

    it('does not resend an unchanged bio, so its machine translation survives', async () => {
      repo.rows = [
        makeRow({
          id: 'inst-1',
          auth_user_id: 'auth-1',
          bio_en: 'Old',
          bio_zh: '机器翻译',
          bio_zh_machine_translated: true,
        }),
      ];
      await service.updateProfileById('inst-1', {
        bioEn: 'New',
        bioZh: '机器翻译',
      });

      expect(repo.lastPatch).toEqual({ bio_en: 'New' });
      expect(queue.calls).toEqual([
        {
          instructorId: 'inst-1',
          before: {
            bioEn: 'Old',
            bioZh: '机器翻译',
            bioEnMachineTranslated: false,
            bioZhMachineTranslated: true,
          },
          after: {
            bioEn: 'New',
            bioZh: '机器翻译',
            bioEnMachineTranslated: false,
            bioZhMachineTranslated: true,
          },
        },
      ]);
    });

    it('does NOT call the queue when both bios are resent unchanged', async () => {
      repo.rows = [
        makeRow({
          id: 'inst-1',
          auth_user_id: 'auth-1',
          bio_en: 'x',
          bio_zh: 'y',
        }),
      ];
      await service.updateProfileById('inst-1', { bioEn: 'x', bioZh: 'y' });
      expect(repo.lastPatch).toEqual({});
      expect(queue.calls).toEqual([]);
    });

    it('does not sync timestamps on an admin save with both bios', async () => {
      await service.updateProfileById('inst-1', { bioEn: 'A', bioZh: '乙' });
      expect(repo.lastPatch).toEqual({ bio_en: 'A', bio_zh: '乙' });
    });

    it('treats an empty string and null as the same bio', async () => {
      await service.updateProfileById('inst-1', { bioEn: '' });
      expect(repo.lastPatch).toEqual({});
      expect(queue.calls).toEqual([]);
    });

    it('does NOT call the queue when no bio field is part of the update', async () => {
      await service.updateProfileById('inst-1', { displayNameEn: 'No bios' });
      expect(queue.calls).toEqual([]);
    });
  });

  describe('instructor self-service bio saves', () => {
    beforeEach(() => {
      repo.rows.push(makeRow({ id: 'inst-1', auth_user_id: 'auth-1' }));
    });

    it('does NOT enqueue a background translation', async () => {
      await service.updateOwnProfile('auth-1', { bioEn: 'English bio' });
      expect(repo.lastPatch).toEqual({ bio_en: 'English bio' });
      expect(queue.calls).toEqual([]);
    });

    it('stores a flagged side as machine-translated by the server model', async () => {
      const profile = await service.updateOwnProfile('auth-1', {
        bioEn: 'I teach skiing.',
        bioZh: '我教滑雪。',
        bioEnMachineTranslated: false,
        bioZhMachineTranslated: true,
      });
      expect(repo.lastPatch).toEqual({
        bio_en: 'I teach skiing.',
        bio_zh: '我教滑雪。',
        bio_zh_machine_translated: true,
        bio_zh_translated_by: 'gemini-server',
        bio_synced: true,
      });
      expect(profile).toMatchObject({
        bioEnMachineTranslated: false,
        bioZhMachineTranslated: true,
        bioZhTranslatedBy: 'gemini-server',
      });
      expect(queue.calls).toEqual([]);
    });

    it('marks English as machine-translated too', async () => {
      await service.updateOwnProfile('auth-1', {
        bioEn: 'I teach skiing.',
        bioEnMachineTranslated: true,
      });
      expect(repo.lastPatch).toEqual({
        bio_en: 'I teach skiing.',
        bio_en_machine_translated: true,
        bio_en_translated_by: 'gemini-server',
      });
    });

    it('treats an omitted or false flag as human-written', async () => {
      await service.updateOwnProfile('auth-1', {
        bioEn: 'Mine',
        bioZh: '我的',
        bioZhMachineTranslated: false,
      });
      expect(repo.lastPatch).toEqual({
        bio_en: 'Mine',
        bio_zh: '我的',
        bio_synced: true,
      });
    });

    it('ignores a flag for a bio that is not in the body, unchanged or empty', async () => {
      repo.rows = [
        makeRow({ id: 'inst-1', auth_user_id: 'auth-1', bio_en: 'Same' }),
      ];
      await service.updateOwnProfile('auth-1', {
        bioEn: 'Same',
        bioEnMachineTranslated: true,
        bioZh: '',
        bioZhMachineTranslated: true,
      });
      expect(repo.lastPatch).toEqual({ bio_synced: true });
      await service.updateOwnProfile('auth-1', {
        displayNameEn: 'Jane',
        bioZhMachineTranslated: true,
      });
      expect(repo.lastPatch).toEqual({ display_name_en: 'Jane' });
    });

    it('syncs both timestamps when both bios are sent, even if one is unchanged', async () => {
      repo.rows = [
        makeRow({ id: 'inst-1', auth_user_id: 'auth-1', bio_en: 'Source' }),
      ];
      await service.updateOwnProfile('auth-1', {
        bioEn: 'Source',
        bioZh: '译文',
        bioZhMachineTranslated: true,
      });
      expect(repo.lastPatch).toEqual({
        bio_zh: '译文',
        bio_zh_machine_translated: true,
        bio_zh_translated_by: 'gemini-server',
        bio_synced: true,
      });
      expect(queue.calls).toEqual([]);
    });

    it('does not sync timestamps when only one bio is sent', async () => {
      await service.updateOwnProfile('auth-1', { bioZh: '只有中文' });
      expect(repo.lastPatch).toEqual({ bio_zh: '只有中文' });
    });

    it('rejects a client-supplied translated_by', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });
      await expect(
        pipe.transform(
          { bioZh: '你好', bioZhTranslatedBy: 'client-model' },
          { type: 'body', metatype: UpdateOwnInstructorProfileDto },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('returns bio timestamps as ISO strings, or null', async () => {
      repo.rows = [
        makeRow({
          id: 'inst-1',
          auth_user_id: 'auth-1',
          bio_en_updated_at: '2026-10-14T02:47:37.945123+00:00',
        }),
      ];
      const profile = await service.getOrCreateForUser('auth-1', 'a@b.com');
      expect(profile.bioEnUpdatedAt).toBe('2026-10-14T02:47:37.945Z');
      expect(profile.bioZhUpdatedAt).toBeNull();
    });
  });
});
