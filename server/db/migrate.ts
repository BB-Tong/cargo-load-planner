import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, type AppEnv } from '../config/env';
import { createPool, withTx, type DbPool } from './pool';

import { parseRuntimeIdentity, verifyRuntimeConnection, initializeRole, coordinatePermissions, readLegacyAcl, compensateLegacyAcl, type RuntimeIdentity } from './initializeRole';

export const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/db/migrations');

export function listUpMigrations(dir: string = MIGRATIONS_DIR): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && !f.endsWith('.down.sql'))
    .sort();
}

/**
 * Advisory-lock namespace/ids serializing the whole migration entry point.
 * Session-level `pg_advisory_lock` is held on a single dedicated connection
 * while the bootstrap DDL, applied-set read and every pending migration run,
 * so parallel callers (boot, CLI, the five live-PG Vitest suites) queue up
 * instead of racing on `CREATE TABLE IF NOT EXISTS schema_migrations`
 * (R3-P1-4). The lock is released on connection close if the process dies.
 */
export const MIGRATION_LOCK_NAMESPACE = 20261207;
export const MIGRATION_LOCK_ID = 1;

export async function runMigrations(pool: DbPool, identity: RuntimeIdentity, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  parseRuntimeIdentity(identity);
  const client = await pool.connect();
  try {
    const runtimeUser = await verifyRuntimeConnection(client, identity);
    await client.query('SELECT pg_advisory_lock($1, $2)', [
      MIGRATION_LOCK_NAMESPACE,
      MIGRATION_LOCK_ID,
    ]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      const appliedRes = await client.query<{ version: string }>(
        'SELECT version FROM schema_migrations',
      );
      const appliedSet = new Set(appliedRes.rows.map((r) => r.version));

      const files = listUpMigrations(dir);
      const newlyApplied: string[] = [];

      for (const file of files) {
        if (appliedSet.has(file)) continue;
        const sql = fs.readFileSync(path.join(dir, file), 'utf8');
        await client.query('BEGIN');
        try {
          const legacyAcl = file === '0001_init.sql' ? await readLegacyAcl(client) : null;
          await client.query(sql);
          if (legacyAcl) await compensateLegacyAcl(client, legacyAcl);
          await coordinatePermissions(client, runtimeUser);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        }
        appliedSet.add(file);
        newlyApplied.push(file);
      }

      await client.query('BEGIN');
      try {
        await coordinatePermissions(client, runtimeUser);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
      return newlyApplied;
    } finally {
      await client
        .query('SELECT pg_advisory_unlock($1, $2)', [MIGRATION_LOCK_NAMESPACE, MIGRATION_LOCK_ID])
        .catch(() => {});
    }
  } finally {
    client.release();
  }
}

const ALL_SCHEMA_TABLES = [
  'actual_loading_records',
  'esb_outbound_logs',
  'inbound_logs',
  'loading_plan_versions',
  'loading_plans',
  'solve_tasks',
  'loading_units',
  'kd_order_items',
  'kd_orders',
  'org_rule_configs',
  'ocean_dest_rules',
  'part_loading_attrs',
  'container_type_specs',
  'audit_logs',
  'system_thresholds',
  'auth_refresh_tokens',
  'users',
  'organizations',
] as const;

const SAFE_TABLE_IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const EPHEMERAL_DB_RE = /(?:^|[_-])(test|tmp|temp|ephemeral|ci|sandbox)(?:$|[_-])/i;

export function extractDroppedTables(sql: string): string[] {
  const tables = new Set<string>();
  const stmtRe = /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([^;]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = stmtRe.exec(sql)) !== null) {
    const clause = match[1].replace(/\b(CASCADE|RESTRICT)\b/gi, '');
    for (const part of clause.split(',')) {
      const raw = part.trim().replace(/^public\./i, '').replace(/"/g, '').toLowerCase();
      if (SAFE_TABLE_IDENT_RE.test(raw)) {
        tables.add(raw);
      }
    }
  }
  if (tables.size === 0) {
    return [...ALL_SCHEMA_TABLES];
  }
  return Array.from(tables);
}

export function isEphemeralDatabaseName(
  dbName: string,
  expectedEphemeralName?: string,
): boolean {
  const trimmed = dbName.trim();
  if (!trimmed) return false;
  if (expectedEphemeralName && expectedEphemeralName.trim()) {
    return trimmed === expectedEphemeralName.trim();
  }
  return EPHEMERAL_DB_RE.test(trimmed);
}

export interface RollbackOptions {
  nodeEnv?: AppEnv['NODE_ENV'];
  allowDestructive?: boolean;
  forceNonEmpty?: boolean;
  ephemeralDbName?: string;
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
  }

  const targetTables = isDestructive ? extractDroppedTables(sql) : [];

  await withTx(pool, async (client) => {
    if (isDestructive) {
      const dbRes = await client.query<{ db: string }>('SELECT current_database() AS db');
      const dbName = dbRes.rows[0]?.db ?? '';
      if (!isEphemeralDatabaseName(dbName, opts.ephemeralDbName)) {
        throw new Error(
          `Refusing destructive rollback on non-ephemeral database "${dbName || 'unknown'}". Restrict --down to dedicated ephemeral/test databases or pass --ephemeral-db <name>.`,
        );
      }

      const existingTables: string[] = [];
      for (const table of targetTables) {
        const regRes = await client.query<{ reg: string | null }>('SELECT to_regclass($1) AS reg', [
          table,
        ]);
        if (regRes.rows[0]?.reg) {
          existingTables.push(table);
        }
      }

      if (existingTables.length > 0) {
        await client.query(`LOCK TABLE ${existingTables.join(', ')} IN ACCESS EXCLUSIVE MODE`);
      }

      if (!opts.forceNonEmpty) {
        const nonEmptyTables: string[] = [];
        for (const table of existingTables) {
          const existsRes = await client.query<{ has_rows: boolean }>(
            `SELECT EXISTS (SELECT 1 FROM ${table} LIMIT 1) AS has_rows`,
          );
          if (existsRes.rows[0]?.has_rows) {
            nonEmptyTables.push(table);
          }
        }
        if (nonEmptyTables.length > 0) {
          throw new Error(
            `Refusing destructive rollback: non-empty tables detected (${nonEmptyTables.join(', ')}). Pass --force-non-empty in ephemeral environments only.`,
          );
        }
      }
    }

    await client.query(sql);
    await client.query('DELETE FROM schema_migrations WHERE version = $1', [`${baseName}.sql`]);
  });
}

async function main() {
  const env = loadEnv();
  const identity = { adminUrl: env.DATABASE_ADMIN_URL, appUrl: env.DATABASE_URL };
  parseRuntimeIdentity(identity);
  const pool = createPool(env.DATABASE_ADMIN_URL);
  try {
    const downIdx = process.argv.indexOf('--down');
    if (downIdx !== -1) {
      const target = process.argv[downIdx + 1];
      if (!target) {
        throw new Error('Usage: tsx server/db/migrate.ts --down <migration-name>');
      }
      const ephemeralFlagIdx = process.argv.indexOf('--ephemeral-db');
      const ephemeralDbName =
        ephemeralFlagIdx !== -1 ? process.argv[ephemeralFlagIdx + 1] : process.env.EPHEMERAL_DB_NAME;
      const validationClient = await pool.connect();
      try { await verifyRuntimeConnection(validationClient, identity); } finally { validationClient.release(); }
      await rollbackMigration(pool, target, MIGRATIONS_DIR, {
        nodeEnv: env.NODE_ENV,
        allowDestructive:
          process.argv.includes('--confirm-destructive') ||
          process.env.ALLOW_DESTRUCTIVE_MIGRATION_DOWN === 'true',
        forceNonEmpty: process.argv.includes('--force-non-empty'),
        ephemeralDbName,
      });
      console.log(`Rolled back migration: ${target}`);
    } else {
      if (process.argv.includes('--initialize-role')) await initializeRole(pool, identity);
      const applied = await runMigrations(pool, identity);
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
