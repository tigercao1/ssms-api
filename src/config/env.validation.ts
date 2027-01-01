/**
 * Fail-fast environment validation, run by ConfigModule at boot.
 * Keeps required Supabase config explicit (see backend-architecture.md §1,§6).
 *
 * Auth uses the asymmetric ES256 JWT signing key verified via JWKS, so no
 * shared JWT secret is required. The JWKS URL is derived from SUPABASE_URL
 * (override with SUPABASE_JWKS_URL).
 */
import {
  invalidViewAsAdminUserIds,
  VIEW_AS_ADMIN_USER_IDS,
} from '../view-as/view-as-admins';

const REQUIRED_ENV = [
  'SUPABASE_URL',
  // New-style secret API key (`sb_secret_...`), replaces the legacy
  // service_role key. Server-only; bypasses RLS by design.
  'SUPABASE_SECRET_KEY',
  'SUPABASE_STORAGE_BUCKET',
] as const;

export function validateEnv(config: Record<string, unknown>) {
  const missing: string[] = REQUIRED_ENV.filter(
    (key) => config[key] === undefined || config[key] === '',
  );
  if (
    config.NODE_ENV === 'production' &&
    (config.DOCS_INTERNAL_TOKEN === undefined ||
      config.DOCS_INTERNAL_TOKEN === '')
  ) {
    missing.push('DOCS_INTERNAL_TOKEN');
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. ` +
        'See .env.example.',
    );
  }
  const invalidViewAsAdmins = invalidViewAsAdminUserIds(
    config[VIEW_AS_ADMIN_USER_IDS],
  ).length;
  if (invalidViewAsAdmins > 0) {
    throw new Error(
      `${VIEW_AS_ADMIN_USER_IDS} must be a comma-separated list of user ids ` +
        `(${invalidViewAsAdmins} invalid). See .env.example.`,
    );
  }
  return config;
}
