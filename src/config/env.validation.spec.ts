import { parseViewAsAdminEmails } from '../view-as/view-as-admins';
import { validateEnv } from './env.validation';

const base = {
  SUPABASE_URL: 'http://localhost',
  SUPABASE_SECRET_KEY: 'secret',
  SUPABASE_STORAGE_BUCKET: 'instructor-public',
};

describe('validateEnv', () => {
  it('accepts the required Supabase config', () => {
    expect(validateEnv(base)).toBe(base);
  });

  it('lists missing required variables', () => {
    expect(() => validateEnv({ SUPABASE_URL: 'x' })).toThrow(
      'Missing required environment variables: SUPABASE_SECRET_KEY, SUPABASE_STORAGE_BUCKET.',
    );
  });

  it('requires DOCS_INTERNAL_TOKEN in production only', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(
      'DOCS_INTERNAL_TOKEN',
    );
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'production', DOCS_INTERNAL_TOKEN: '' }),
    ).toThrow('DOCS_INTERNAL_TOKEN');
    const prod = { ...base, NODE_ENV: 'production', DOCS_INTERNAL_TOKEN: 't' };
    expect(validateEnv(prod)).toBe(prod);
    expect(validateEnv({ ...base, NODE_ENV: 'development' })).toBeDefined();
  });

  it('accepts VIEW_AS_ADMIN_EMAILS unset, empty or as a list of emails', () => {
    expect(validateEnv({ ...base, VIEW_AS_ADMIN_EMAILS: '' })).toBeDefined();
    expect(
      validateEnv({
        ...base,
        VIEW_AS_ADMIN_EMAILS: ' Admin@Example.com , second@example.com,',
      }),
    ).toBeDefined();
  });

  it('refuses a VIEW_AS_ADMIN_EMAILS entry that is not an email, without echoing it', () => {
    expect(() =>
      validateEnv({
        ...base,
        VIEW_AS_ADMIN_EMAILS: 'admin@example.com, admin example.com',
      }),
    ).toThrow(
      'VIEW_AS_ADMIN_EMAILS must be a comma-separated list of email addresses (1 invalid).',
    );
  });
});

describe('parseViewAsAdminEmails', () => {
  it('lowercases and trims, and means nobody when unset or empty', () => {
    expect([
      ...parseViewAsAdminEmails(' Admin@Example.COM ,b@example.com,,'),
    ]).toEqual(['admin@example.com', 'b@example.com']);
    expect(parseViewAsAdminEmails(undefined).size).toBe(0);
    expect(parseViewAsAdminEmails(' , ').size).toBe(0);
  });
});
