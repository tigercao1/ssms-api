import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
} from 'node:crypto';

export interface StudentPerson {
  customerId: string;
  nameKey: string | null;
}

const ALGORITHM = 'aes-256-gcm';
const VERSION = 's1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const STUDENT_REF_MAX_LENGTH = 1024;

export interface StudentRefKeys {
  cipher: Buffer;
  iv: Buffer;
}

export function studentRefKeys(secret: string): StudentRefKeys {
  const derive = (info: string) =>
    Buffer.from(hkdfSync('sha256', secret, 'ssms', info, 32));
  return {
    cipher: derive('lesson-student-ref.cipher'),
    iv: derive('lesson-student-ref.iv'),
  };
}

export function encodeStudentRef(
  ref: StudentPerson,
  instructorId: string,
  keys: StudentRefKeys,
): string {
  const plaintext = JSON.stringify([ref.customerId, ref.nameKey]);
  const iv = createHmac('sha256', keys.iv)
    .update(`${instructorId}.${plaintext}`)
    .digest()
    .subarray(0, IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keys.cipher, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(instructorId));
  const body = Buffer.concat([
    iv,
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${VERSION}.${body.toString('base64url')}`;
}

export function decodeStudentRef(
  encoded: unknown,
  instructorId: string,
  keys: StudentRefKeys,
): StudentPerson | null {
  if (
    typeof encoded !== 'string' ||
    encoded.length > STUDENT_REF_MAX_LENGTH ||
    !encoded.startsWith(`${VERSION}.`)
  ) {
    return null;
  }
  const body = Buffer.from(encoded.slice(VERSION.length + 1), 'base64url');
  if (body.length <= IV_BYTES + TAG_BYTES) {
    return null;
  }
  try {
    const decipher = createDecipheriv(
      ALGORITHM,
      keys.cipher,
      body.subarray(0, IV_BYTES),
      { authTagLength: TAG_BYTES },
    );
    decipher.setAAD(Buffer.from(instructorId));
    decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
    const plaintext = Buffer.concat([
      decipher.update(body.subarray(IV_BYTES, body.length - TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
    const [customerId, nameKey] = JSON.parse(plaintext) as unknown[];
    if (
      typeof customerId !== 'string' ||
      !UUID.test(customerId) ||
      (nameKey !== null && typeof nameKey !== 'string')
    ) {
      return null;
    }
    return { customerId, nameKey };
  } catch {
    return null;
  }
}

export function studentNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function samePerson(a: StudentPerson, b: StudentPerson): boolean {
  return a.customerId === b.customerId && a.nameKey === b.nameKey;
}
