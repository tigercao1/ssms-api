export const VIEW_AS_ADMIN_USER_IDS = 'VIEW_AS_ADMIN_USER_IDS';

const USER_ID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseViewAsAdminUserIds(raw: unknown): Set<string> {
  if (typeof raw !== 'string') {
    return new Set();
  }
  return new Set(
    raw
      .split(',')
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0),
  );
}

export function invalidViewAsAdminUserIds(raw: unknown): string[] {
  if (raw === undefined || raw === '') {
    return [];
  }
  if (typeof raw !== 'string') {
    return ['(not a string)'];
  }
  return [...parseViewAsAdminUserIds(raw)].filter(
    (id) => !USER_ID_SHAPE.test(id),
  );
}
