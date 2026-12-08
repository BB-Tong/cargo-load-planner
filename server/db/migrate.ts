import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, type AppEnv } from '../config/env';
import { createPool, withTx, type DbPool } from './pool';

export const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations');

export function listUpMigrations(dir: string = MIGRATIONS_DIR): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && !f.endsWith('.down.sql'))
    .sort();
}

export async function runMigrations(pool: DbPool, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRes = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
  const appliedSet = new Set(appliedRes.rows.map((r) => r.version));

  const files = listUpMigrations(dir);
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (appliedSet.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await withTx(pool, async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}

const CORE_BUSINESS_TABLES = [
  'kd_orders',
  'loading_units',
  'loading_plans',
  'loading_plan_versions',
  'actual_loading_records',
] as const;

export interface RollbackOptions {
  nodeEnv?: AppEnv['NODE_ENV'];
  allowDestructive?: boolean;
  forceNonEmpty?: boolean;
}

export async function rollbackMigration(
  pool: DbPool,
  versionName: string,
  dir: string = MIGRATIONS_DIR,
  opts: RollbackOptions = {},
): Promise<void> {
  const baseName = versionName.endsWith('.sql') ? versionName.slice(0, -4) : versionName;
  const downFile = `${baseName}.down.sql`;
  const downPath = path.join(dir, downFile);
  if (!fs.existsSync(downPath)) {
    throw new Error(`Rollback script not found: ${downPath}`);
  }
  const sql = fs.readFileSync(downPath, 'utf8');
  const isDestructive =
    baseName === '0001_init' || /^\s*(DROP\s+TABLE|DROP\s+SCHEMA|TRUNCATE\b)/im.test(sql);

  if (isDestructive) {
    const nodeEnv =
      opts.nodeEnv ??
      (process.env.NODE_ENV === 'production'
        ? 'production'
        : process.env.NODE_ENV === 'test'
          ? 'test'
          : 'development');

    if (nodeEnv === 'production') {
      throw new Error(
        'Destructive migration rollback (--down) is blocked in production. Restore from a verified pg_dump backup instead.',
      );
    }

    if (!opts.allowDestructive) {
      throw new Error(
        'Destructive migration rollback requires explicit confirmation (--confirm-destructive or ALLOW_DESTRUCTIVE_MIGRATION_DOWN=true) and is restricted to empty or ephemeral non-production databases.',
      );
    }

    if (!opts.forceNonEmpty) {
      const nonEmptyTables: string[] = [];
      for (const table of CORE_BUSINESS_TABLES) {
        const regRes = await pool.query<{ reg: string | null }>('SELECT to_regclass($1) AS reg', [
          table,
        ]);
        if (regRes.rows[0]?.reg) {
          const existsRes = await pool.query<{ has_rows: boolean }>(
            `SELECT EXISTS (SELECT 1 FROM ${table} LIMIT 1) AS has_rows`,
          );
          if (existsRes.rows[0]?.has_rows) {
            nonEmptyTables.push(table);
          }
        }
      }
      if (nonEmptyTables.length > 0) {
        throw new Error(
          `Refusing destructive rollback: non-empty business tables detected (${nonEmptyTables.join(', ')}). Pass --force-non-empty in ephemeral environments only.`,
        );
      }
    }
  }

  await withTx(pool, async (client) => {
    await client.query(sql);
    await client.query('DELETE FROM schema_migrations WHERE version = $1', [`${baseName}.sql`]);
  });
}

async function main() {
  const env = loadEnv();
  const pool = createPool(env.DATABASE_ADMIN_URL);
  try {
    const downIdx = process.argv.indexOf('--down');
    if (downIdx !== -1) {
      const target = process.argv[downIdx + 1];
      if (!target) {
        throw new Error('Usage: tsx server/db/migrate.ts --down <migration-name>');
      }
      await rollbackMigration(pool, target, MIGRATIONS_DIR, {
        nodeEnv: env.NODE_ENV,
        allowDestructive:
          process.argv.includes('--confirm-destructive') ||
          process.env.ALLOW_DESTRUCTIVE_MIGRATION_DOWN === 'true',
        forceNonEmpty: process.argv.includes('--force-non-empty'),
      });
      console.log(`Rolled back migration: ${target}`);
    } else {
      const applied = await runMigrations(pool);
      console.log(applied.length > 0 ? `Applied migrations: ${applied.join(', ')}` : 'No pending migrations.');
    }
  } finally {
    await pool.end();
  }
}

export function isMigrateCliEntry(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  const resolvedArgv = path.resolve(argv1);
  if (resolvedArgv !== fileURLToPath(moduleUrl)) return false;
  return /^migrate\.(ts|mts|js|mjs)$/.test(path.basename(resolvedArgv));
}

if (isMigrateCliEntry(process.argv[1], import.meta.url)) {
  main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
