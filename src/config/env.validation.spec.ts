import { parseViewAsAdminUserIds } from '../view-as/view-as-admins';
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

  it('accepts VIEW_AS_ADMIN_USER_IDS unset, empty or as a list of user ids', () => {
    expect(validateEnv({ ...base, VIEW_AS_ADMIN_USER_IDS: '' })).toBeDefined();
    expect(
      validateEnv({
        ...base,
        VIEW_AS_ADMIN_USER_IDS:
          ' 7D0F8A1E-5B2C-4E3D-9A8B-1C2D3E4F5A6B , 8e1f9b2f-6c3d-4f4e-8b9c-2d3e4f5a6b7c,',
      }),
    ).toBeDefined();
  });

  it('refuses a VIEW_AS_ADMIN_USER_IDS entry that is not a user id, without echoing it', () => {
    expect(() =>
      validateEnv({
        ...base,
        VIEW_AS_ADMIN_USER_IDS:
          '7d0f8a1e-5b2c-4e3d-9a8b-1c2d3e4f5a6b, admin@example.com',
      }),
    ).toThrow(
      'VIEW_AS_ADMIN_USER_IDS must be a comma-separated list of user ids (1 invalid).',
    );
  });
});

describe('parseViewAsAdminUserIds', () => {
  it('lowercases and trims, and means nobody when unset or empty', () => {
    expect([
      ...parseViewAsAdminUserIds(
        ' 7D0F8A1E-5B2C-4E3D-9A8B-1C2D3E4F5A6B ,8e1f9b2f-6c3d-4f4e-8b9c-2d3e4f5a6b7c,,',
      ),
    ]).toEqual([
      '7d0f8a1e-5b2c-4e3d-9a8b-1c2d3e4f5a6b',
      '8e1f9b2f-6c3d-4f4e-8b9c-2d3e4f5a6b7c',
    ]);
    expect(parseViewAsAdminUserIds(undefined).size).toBe(0);
    expect(parseViewAsAdminUserIds(' , ').size).toBe(0);
  });
});
