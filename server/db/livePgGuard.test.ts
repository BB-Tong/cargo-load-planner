import { describe, expect, it } from 'vitest';
import {
  getLivePgEnv,
  hasAnyLivePgEnv,
  isLivePgRequired,
  LIVE_PG_TEST_FILES,
  resolveLivePgAdmin,
  resolveLivePgFull,
} from './livePgGuard';

describe('livePgGuard', () => {
  it('detects REQUIRE_LIVE_PG truthy flags and ignores falsy/unset values', () => {
    expect(isLivePgRequired({})).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: '' })).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: '0' })).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: 'false' })).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: '1' })).toBe(true);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: ' 1 ' })).toBe(true);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: 'true' })).toBe(true);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: 'TRUE' })).toBe(true);
  });

  it('trims live-PG environment variables consistently', () => {
    expect(
      getLivePgEnv({
        TEST_DATABASE_ADMIN_URL: '  postgres://admin@localhost:5432/db  ',
        TEST_DATABASE_URL: '\tpostgres://app@localhost:5432/db\n',
      }),
    ).toEqual({
      adminUrl: 'postgres://admin@localhost:5432/db',
      appUrl: 'postgres://app@localhost:5432/db',
    });

    expect(
      hasAnyLivePgEnv({
        TEST_DATABASE_ADMIN_URL: '   ',
        TEST_DATABASE_URL: '',
      }),
    ).toBe(false);
    expect(
      hasAnyLivePgEnv({
        TEST_DATABASE_ADMIN_URL: 'postgres://admin@localhost:5432/db',
      }),
    ).toBe(true);
  });

  it('allows skipping when REQUIRE_LIVE_PG is not enabled', () => {
    expect(resolveLivePgAdmin({})).toEqual({ enabled: false, adminUrl: '' });
    expect(resolveLivePgAdmin({ TEST_DATABASE_ADMIN_URL: '   ' })).toEqual({
      enabled: false,
      adminUrl: '',
    });

    expect(resolveLivePgFull({})).toEqual({ enabled: false, adminUrl: '', appUrl: '' });
    expect(
      resolveLivePgFull({
        TEST_DATABASE_ADMIN_URL: 'postgres://admin@localhost:5432/db',
        TEST_DATABASE_URL: '   ',
      }),
    ).toEqual({ enabled: false, adminUrl: '', appUrl: '' });
  });

  it('throws loudly when REQUIRE_LIVE_PG is enabled and required env vars are missing', () => {
    expect(() => resolveLivePgAdmin({ REQUIRE_LIVE_PG: '1' })).toThrow(
      /TEST_DATABASE_ADMIN_URL/,
    );
    expect(() =>
      resolveLivePgAdmin({ REQUIRE_LIVE_PG: 'true', TEST_DATABASE_ADMIN_URL: '   ' }),
    ).toThrow(/TEST_DATABASE_ADMIN_URL/);

    expect(() => resolveLivePgFull({ REQUIRE_LIVE_PG: '1' })).toThrow(
      /TEST_DATABASE_ADMIN_URL.*TEST_DATABASE_URL/,
    );
    expect(() =>
      resolveLivePgFull({
        REQUIRE_LIVE_PG: '1',
        TEST_DATABASE_ADMIN_URL: 'postgres://admin@localhost:5432/db',
      }),
    ).toThrow(/TEST_DATABASE_URL/);
    expect(() =>
      resolveLivePgFull({
        REQUIRE_LIVE_PG: 'true',
        TEST_DATABASE_URL: 'postgres://app@localhost:5432/db',
      }),
    ).toThrow(/TEST_DATABASE_ADMIN_URL/);
  });

  it('returns enabled trimmed URLs when required variables are present', () => {
    expect(
      resolveLivePgAdmin({
        REQUIRE_LIVE_PG: '1',
        TEST_DATABASE_ADMIN_URL: ' postgres://admin@localhost:5432/db ',
      }),
    ).toEqual({
      enabled: true,
      adminUrl: 'postgres://admin@localhost:5432/db',
    });

    expect(
      resolveLivePgFull({
        REQUIRE_LIVE_PG: 'true',
        TEST_DATABASE_ADMIN_URL: ' postgres://admin@localhost:5432/db ',
        TEST_DATABASE_URL: ' postgres://app@localhost:5432/db ',
      }),
    ).toEqual({
      enabled: true,
      adminUrl: 'postgres://admin@localhost:5432/db',
      appUrl: 'postgres://app@localhost:5432/db',
    });

    expect(LIVE_PG_TEST_FILES).toHaveLength(8);
  });
});
