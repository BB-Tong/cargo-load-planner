export interface LivePgEnv {
  adminUrl: string;
  appUrl: string;
}

export interface LivePgAdminConfig {
  enabled: boolean;
  adminUrl: string;
}

export interface LivePgFullConfig {
  enabled: boolean;
  adminUrl: string;
  appUrl: string;
}

/**
 * Canonical list of all test files that execute against a live PostgreSQL instance.
 * Keep in sync with `scripts/verify-live-pg-report.mjs`.
 */
export const LIVE_PG_TEST_FILES = [
  'server/db/migrate.test.ts',
  'server/db/rls.integration.test.ts',
  'server/routes/auth.concurrency.integration.test.ts',
  'server/routes/orders.active-plan-lock.integration.test.ts',
  'server/routes/orders.concurrency.integration.test.ts',
  'server/routes/plans.occupancy.integration.test.ts',
  'server/routes/plans.solve.integration.test.ts',
  'server/routes/units.safety.integration.test.ts',
] as const;

export function isLivePgRequired(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.REQUIRE_LIVE_PG?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export function getLivePgEnv(env: Record<string, string | undefined> = process.env): LivePgEnv {
  return {
    adminUrl: env.TEST_DATABASE_ADMIN_URL?.trim() ?? '',
    appUrl: env.TEST_DATABASE_URL?.trim() ?? '',
  };
}

export function hasAnyLivePgEnv(env: Record<string, string | undefined> = process.env): boolean {
  const { adminUrl, appUrl } = getLivePgEnv(env);
  return Boolean(adminUrl || appUrl);
}

/**
 * Resolves live-PG configuration for suites/hooks that only require
 * `TEST_DATABASE_ADMIN_URL` (e.g. `server/db/migrate.test.ts` and
 * `server/db/testGlobalSetup.ts`).
 *
 * When `REQUIRE_LIVE_PG` is `'1'` or `'true'`, a missing/empty admin URL throws
 * immediately instead of allowing a silent skip.
 */
export function resolveLivePgAdmin(
  env: Record<string, string | undefined> = process.env,
): LivePgAdminConfig {
  const { adminUrl } = getLivePgEnv(env);
  if (adminUrl) {
    return { enabled: true, adminUrl };
  }
  if (isLivePgRequired(env)) {
    throw new Error(
      'REQUIRE_LIVE_PG is enabled, but required live PostgreSQL environment variable is missing or empty: TEST_DATABASE_ADMIN_URL',
    );
  }
  return { enabled: false, adminUrl: '' };
}

/**
 * Resolves live-PG configuration for integration suites that require both
 * `TEST_DATABASE_ADMIN_URL` and `TEST_DATABASE_URL`.
 *
 * When `REQUIRE_LIVE_PG` is `'1'` or `'true'`, any missing/empty URL throws
 * immediately instead of allowing a silent skip.
 */
export function resolveLivePgFull(
  env: Record<string, string | undefined> = process.env,
): LivePgFullConfig {
  const { adminUrl, appUrl } = getLivePgEnv(env);
  if (adminUrl && appUrl) {
    return { enabled: true, adminUrl, appUrl };
  }
  if (isLivePgRequired(env)) {
    const missing: string[] = [];
    if (!adminUrl) missing.push('TEST_DATABASE_ADMIN_URL');
    if (!appUrl) missing.push('TEST_DATABASE_URL');
    throw new Error(
      `REQUIRE_LIVE_PG is enabled, but required live PostgreSQL environment variable(s) are missing or empty: ${missing.join(', ')}`,
    );
  }
  return { enabled: false, adminUrl: '', appUrl: '' };
}
