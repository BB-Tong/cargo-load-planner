import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../config/env';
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

export async function rollbackMigration(
  pool: DbPool,
  versionName: string,
  dir: string = MIGRATIONS_DIR,
): Promise<void> {
  const baseName = versionName.endsWith('.sql') ? versionName.slice(0, -4) : versionName;
  const downFile = `${baseName}.down.sql`;
  const downPath = path.join(dir, downFile);
  if (!fs.existsSync(downPath)) {
    throw new Error(`Rollback script not found: ${downPath}`);
  }
  const sql = fs.readFileSync(downPath, 'utf8');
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
      await rollbackMigration(pool, target);
      console.log(`Rolled back migration: ${target}`);
    } else {
      const applied = await runMigrations(pool);
      console.log(applied.length > 0 ? `Applied migrations: ${applied.join(', ')}` : 'No pending migrations.');
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
