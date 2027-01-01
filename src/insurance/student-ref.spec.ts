import {
  decodeStudentRef,
  encodeStudentRef,
  STUDENT_REF_MAX_LENGTH,
  studentNameKey,
  studentRefKeys,
} from './student-ref';

const keys = studentRefKeys('secret-one');
const A = 'a1000000-0000-4000-8000-0000000000ad';
const B = 'b1000000-0000-4000-8000-0000000000b0';
const person = {
  customerId: 'c0000000-0000-4000-8000-000000000001',
  nameKey: 'kid one',
};

describe('student refs', () => {
  it('round-trips for the instructor it was made for and is stable', () => {
    const ref = encodeStudentRef(person, A, keys);
    expect(decodeStudentRef(ref, A, keys)).toEqual(person);
    expect(encodeStudentRef(person, A, keys)).toBe(ref);
    expect(ref).not.toContain(person.customerId);
  });

  it('refuses another instructor, another key, tampering and junk', () => {
    const ref = encodeStudentRef(person, A, keys);
    expect(decodeStudentRef(ref, B, keys)).toBeNull();
    expect(decodeStudentRef(ref, A, studentRefKeys('secret-two'))).toBeNull();
    const flipped =
      ref.slice(0, 10) + (ref[10] === 'A' ? 'B' : 'A') + ref.slice(11);
    expect(decodeStudentRef(flipped, A, keys)).toBeNull();
    for (const junk of [
      5,
      null,
      '',
      's1.',
      's1.AAAA',
      'x'.repeat(STUDENT_REF_MAX_LENGTH + 1),
    ]) {
      expect(decodeStudentRef(junk, A, keys)).toBeNull();
    }
  });

  it('keeps two children under one email apart', () => {
    const two = { ...person, nameKey: 'kid two' };
    expect(encodeStudentRef(two, A, keys)).not.toBe(
      encodeStudentRef(person, A, keys),
    );
  });

  it('ignores case and extra spaces in names', () => {
    expect(studentNameKey('  Kid   ONE ')).toBe('kid one');
  });
});
