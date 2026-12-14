import { runMigrations } from './migrate';
import { createPool } from './pool';

/**
 * Single live-PG initialization step for the whole Vitest run (R3-P1-4).
 *
 * The five live-PostgreSQL suites each call `runMigrations` in their own
 * `beforeAll`; on a brand-new database those calls raced on the bootstrap
 * `CREATE TABLE IF NOT EXISTS schema_migrations` and failed with a
 * `pg_type_typname_nsp_index` unique violation. `runMigrations` now serializes
 * itself with a database-level advisory lock, and this global setup applies
 * the schema once before any worker starts so the suites only verify.
 *
 * When `TEST_DATABASE_ADMIN_URL` is absent the live suites skip, so this hook
 * is a no-op. When it is present but the database is unreachable or the
 * migration fails, the run fails loudly instead of silently skipping the
 * real-database coverage.
 */
export default async function setup(): Promise<void> {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL?.trim();
  if (!adminUrl) return;

  const pool = createPool(adminUrl);
  try {
    await pool.query('SELECT 1');
    const applied = await runMigrations(pool);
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
