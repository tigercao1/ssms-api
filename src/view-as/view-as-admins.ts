export const VIEW_AS_ADMIN_EMAILS = 'VIEW_AS_ADMIN_EMAILS';

const EMAIL_SHAPE = /^[^\s@,]+@[^\s@,]+$/;

export function parseViewAsAdminEmails(raw: unknown): Set<string> {
  if (typeof raw !== 'string') {
    return new Set();
  }
  return new Set(
    raw
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );
}

export function invalidViewAsAdminEmails(raw: unknown): string[] {
  if (raw === undefined || raw === '') {
    return [];
  }
  if (typeof raw !== 'string') {
    return ['(not a string)'];
  }
  return [...parseViewAsAdminEmails(raw)].filter(
    (email) => !EMAIL_SHAPE.test(email),
  );
}
