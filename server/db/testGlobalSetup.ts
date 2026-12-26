import { resolveLivePgFull } from './livePgGuard';
import { initializeRole } from './initializeRole';
import { runMigrations } from './migrate';
import { createPool } from './pool';

/**
 * Single live-PG initialization step for the whole Vitest run (R3-P1-4).
 *
 * The eight live-PostgreSQL test files each call `runMigrations` in their own
 * `beforeAll`; on a brand-new database those calls raced on the bootstrap
 * `CREATE TABLE IF NOT EXISTS schema_migrations` and failed with a
 * `pg_type_typname_nsp_index` unique violation. `runMigrations` now serializes
 * itself with a database-level advisory lock, and this global setup applies
 * the schema once before any worker starts so the suites only verify.
 *
 * When `TEST_DATABASE_ADMIN_URL` is absent (and `REQUIRE_LIVE_PG` is not
 * enabled) the live suites skip, so this hook is a no-op. When
 * `REQUIRE_LIVE_PG` is enabled or the URL is present but the database is
 * unreachable / migration fails, the run fails loudly instead of silently
 * skipping the real-database coverage.
 */
export default async function setup(): Promise<void> {
  const livePg = resolveLivePgFull();
  if (!livePg.enabled) return;

  const pool = createPool(livePg.adminUrl);
  try {
    await pool.query('SELECT 1');
    const identity = { adminUrl: livePg.adminUrl, appUrl: livePg.appUrl };
    await initializeRole(pool, identity);
    const applied = await runMigrations(pool, identity);
    if (applied.length > 0) {
      console.info(`[live-pg] pre-applied migrations: ${applied.join(', ')}`);
    }
  } catch (err) {
    console.error(
      '[live-pg] migration preflight failed:',
      err instanceof Error ? err.message : String(err),
    );
    throw err;
  } finally {
    await pool.end();
  }
}
