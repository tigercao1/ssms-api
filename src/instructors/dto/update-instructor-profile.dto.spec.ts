import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateInstructorProfileDto } from './update-instructor-profile.dto';
import { UpdateOwnInstructorProfileDto } from './update-own-instructor-profile.dto';

function validate(payload: Record<string, unknown>) {
  const dto = plainToInstance(UpdateInstructorProfileDto, payload, {
    enableImplicitConversion: false,
  });
  return validateSync(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
  });
}

function errorsOn(payload: Record<string, unknown>): string[] {
  return validate(payload).map((e) => e.property);
}

describe('UpdateInstructorProfileDto validation (T3.2)', () => {
  it('accepts an empty patch (all fields optional)', () => {
    expect(validate({})).toHaveLength(0);
  });

  it('rejects the machine-translated flags, which only self-service PATCH accepts', () => {
    expect(
      errorsOn({ bioEnMachineTranslated: true, bioZhMachineTranslated: true }),
    ).toEqual(['bioEnMachineTranslated', 'bioZhMachineTranslated']);
  });

  it('rejects displayOrder, which only admins can set', () => {
    expect(errorsOn({ displayOrder: 1 })).toEqual(['displayOrder']);
  });

  it('accepts a trainer level without the rookie session', () => {
    expect(
      validate({
        trainerStatus: [
          { discipline: 'ski', rookieSessionCompleted: false, trainerLevel: 2 },
        ],
      }),
    ).toHaveLength(0);
  });

  it('accepts a full valid patch', () => {
    expect(
      validate({
        displayNameEn: 'Jane Doe',
        displayNameZh: '简·多',
        bioEn: 'Instructor',
        bioZh: null,
        dateOfBirth: '1990-05-12',
        preferredLanguage: 'en',
        profilePhotoUrl: 'https://x/y.jpg',
        teachingLocationIds: ['3f2504e0-4f89-41d3-9a0c-0305e82c3301'],
        languageIds: ['3f2504e0-4f89-41d3-9a0c-0305e82c3302'],
        courseLevelOfferedIds: ['3f2504e0-4f89-41d3-9a0c-0305e82c3303'],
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
      }),
    ).toHaveLength(0);
  });

  it('rejects empty displayNameEn (cannot be blanked)', () => {
    expect(errorsOn({ displayNameEn: '' })).toContain('displayNameEn');
  });

  it('rejects displayNameEn > 100 chars', () => {
    expect(errorsOn({ displayNameEn: 'a'.repeat(101) })).toContain(
      'displayNameEn',
    );
  });

  it('rejects displayNameZh > 100 chars', () => {
    expect(errorsOn({ displayNameZh: 'a'.repeat(101) })).toContain(
      'displayNameZh',
    );
  });

  it('rejects bioEn / bioZh > 1000 chars', () => {
    expect(errorsOn({ bioEn: 'a'.repeat(1001) })).toContain('bioEn');
    expect(errorsOn({ bioZh: 'a'.repeat(1001) })).toContain('bioZh');
  });

  it('rejects a non-past dateOfBirth', () => {
    expect(errorsOn({ dateOfBirth: '2999-01-01' })).toContain('dateOfBirth');
  });

  it('rejects a malformed dateOfBirth', () => {
    expect(errorsOn({ dateOfBirth: '05/12/1990' })).toContain('dateOfBirth');
  });

  it('rejects an invalid preferredLanguage', () => {
    expect(errorsOn({ preferredLanguage: 'fr' })).toContain(
      'preferredLanguage',
    );
  });

  it('rejects non-uuid relation ids', () => {
    expect(errorsOn({ teachingLocationIds: ['not-a-uuid'] })).toContain(
      'teachingLocationIds',
    );
  });

  it('rejects email (not a whitelisted field)', () => {
    expect(errorsOn({ email: 'new@example.com' })).toContain('email');
  });

  it('rejects forbidden disciplineIds / cert id fields', () => {
    const props = errorsOn({
      disciplineIds: ['x'],
      csiaCertificationIds: ['y'],
    });
    expect(props).toEqual(
      expect.arrayContaining(['disciplineIds', 'csiaCertificationIds']),
    );
  });

  it.each([0, 5, 18])('accepts minStudentAge %p', (minStudentAge) => {
    expect(validate({ minStudentAge })).toHaveLength(0);
  });

  it.each([-1, 19, 2.5, null, '5'])(
    'rejects minStudentAge %p',
    (minStudentAge) => {
      expect(errorsOn({ minStudentAge })).toContain('minStudentAge');
    },
  );

  it('rejects an invalid cert org/track', () => {
    expect(
      validate({
        certifications: [{ org: 'psia', track: 'slalom', level: 3 }],
      }).length,
    ).toBeGreaterThan(0);
  });
});

describe.each([
  ['admin', UpdateInstructorProfileDto],
  ['own', UpdateOwnInstructorProfileDto],
])('%s profile PATCH legal name validation', (_, Dto) => {
  const errors = (payload: Record<string, unknown>) =>
    validateSync(plainToInstance(Dto, payload), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).map((e) => e.property);

  it('rejects instructorType, which only the admin type endpoint changes', () => {
    expect(errors({ instructorType: 'non_affiliated' })).toEqual([
      'instructorType',
    ]);
  });

  it('accepts a first and last name up to 100 characters', () => {
    expect(
      errors({ firstName: 'Jane', lastName: 'a'.repeat(100) }),
    ).toHaveLength(0);
  });

  it('accepts a patch without either name', () => {
    expect(errors({ displayNameEn: 'JJ' })).toHaveLength(0);
  });

  it.each([
    ['empty', ''],
    ['whitespace', '   '],
    ['null', null],
    ['over 100 characters', 'a'.repeat(101)],
    ['not a string', 42],
  ])('rejects a %s name', (_label, value) => {
    expect(errors({ firstName: value, lastName: value })).toEqual([
      'firstName',
      'lastName',
    ]);
  });
});
