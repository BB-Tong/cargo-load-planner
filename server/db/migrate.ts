import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, type AppEnv } from '../config/env';
import { createPool, withTx, type DbPool, type DbClient } from './pool';
import {
  DEFAULT_RUNTIME_ROLE,
  captureAuthorizationSnapshot,
  diffSnapshots,
  logAuthorizationDiff,
} from './authorization';
import {
  parseRuntimeIdentity,
  verifyRuntimeConnection,
  initializeRole,
  coordinatePermissions,
  inspectRuntimeAuthorization,
  assertNoDangerousAuthorizationDrift,
  type RuntimeIdentity,
} from './initializeRole';
import {
  analyzeLegacyMigration,
  verifyLegacyTailGrantAuthority,
  LEGACY_MIGRATION_FILE,
  type LegacyMigrationPlan,
} from './legacyMigration';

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

/**
 * Executes the byte-verified 0001 prefix verbatim, then isolates the immutable
 * trailing authorization block in a savepoint. The block's redacted catalog
 * diff is recorded, then ROLLBACK TO + RELEASE discards only this
 * subtransaction's effects. Exact catalog equality is proven afterwards.
 */
async function executeLegacyMigration(
  client: DbClient,
  plan: LegacyMigrationPlan,
  monitoredRoles: readonly string[],
): Promise<{ tailDiff: string[]; residualDiff: string[] }> {
  await client.query(plan.prefix);
  await verifyLegacyTailGrantAuthority(client);

  const rawSnapshotOptions = { monitoredRoles, filterSystemForDisplay: false };
  const displaySnapshotOptions = { monitoredRoles, filterSystemForDisplay: true };
  const before = await captureAuthorizationSnapshot(client, rawSnapshotOptions);
  const beforeDisplay = await captureAuthorizationSnapshot(client, displaySnapshotOptions);
  await client.query('SAVEPOINT legacy_authorization');
  let afterTailDisplay: string[];
  try {
    await client.query(plan.tail);
    afterTailDisplay = await captureAuthorizationSnapshot(client, displaySnapshotOptions);
  } catch (err) {
    throw new Error(
      `Legacy 0001 authorization block failed inside savepoint legacy_authorization; the whole migration transaction will be rolled back. Cause: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  const tailDiff = diffSnapshots(beforeDisplay, afterTailDisplay);
  logAuthorizationDiff('0001_init legacy authorization block (reverted by savepoint)', tailDiff);

  await client.query('ROLLBACK TO SAVEPOINT legacy_authorization');
  await client.query('RELEASE SAVEPOINT legacy_authorization');

  const afterRollback = await captureAuthorizationSnapshot(client, rawSnapshotOptions);
  const residualDiff = diffSnapshots(before, afterRollback);
  if (residualDiff.length > 0) {
    throw new Error(
      `Legacy authorization savepoint did not restore the exact prior authorization state; concurrent or unexpected drift cannot be attributed; the whole migration transaction will be rolled back. Difference: ${residualDiff.join(' | ')}`,
    );
  }
  return { tailDiff, residualDiff };
}

export async function runMigrations(pool: DbPool, identity: RuntimeIdentity, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  const parsed = parseRuntimeIdentity(identity);
  const client = await pool.connect();
  try {
    const runtimeUser = await verifyRuntimeConnection(client, identity);
    await client.query('SELECT pg_advisory_lock($1, $2)', [
      MIGRATION_LOCK_NAMESPACE,
      MIGRATION_LOCK_ID,
    ]);
    try {
      // ------------------------------------------------------------------
      // Read-only phase: no DDL, catalog write or ACL change is permitted
      // until the migration set, legacy boundary and existing authorization
      // drift have been inspected.
      // ------------------------------------------------------------------
      const bootstrapRes = await client.query<{ reg: string | null }>(
        "SELECT to_regclass('public.schema_migrations') AS reg",
      );
      const bootstrapExists = Boolean(bootstrapRes.rows[0]?.reg);
      const appliedSet = new Set<string>();
      if (bootstrapExists) {
        const appliedRes = await client.query<{ version: string }>(
          'SELECT version FROM schema_migrations',
        );
        for (const row of appliedRes.rows) appliedSet.add(row.version);
      }

      const files = listUpMigrations(dir);
      const pending = files.filter((file) => !appliedSet.has(file));
      const legacyPlans = new Map<string, LegacyMigrationPlan>();
      for (const file of pending) {
        const bytes = fs.readFileSync(path.join(dir, file));
        if (file === LEGACY_MIGRATION_FILE) {
          const plan = analyzeLegacyMigration(file, bytes);
          if (!plan) {
            throw new Error('Verified legacy 0001_init.sql could not be planned.');
          }
          legacyPlans.set(file, plan);
        }
      }

      // Read-only drift inspection covers target role, legacy default role,
      // PUBLIC defaults vs explicit grants, inheritance, database/schema,
      // unrelated objects/sentinels, default ACL and future grant options.
      const precheck = await inspectRuntimeAuthorization(client, runtimeUser);
      assertNoDangerousAuthorizationDrift(precheck, 'runMigrations.preflight');

      if (legacyPlans.size > 0) {
        // Verify authority for the immutable authorization block before any
        // write, using real catalog grant options and without changing owners.
        await verifyLegacyTailGrantAuthority(client);
      }

      // ------------------------------------------------------------------
      // Write phase: bootstrap table (outside the migration transaction, as
      // documented) then each pending migration + coordination + bookkeeping
      // in one transaction.
      // ------------------------------------------------------------------
      const bootstrapCreated = !bootstrapExists;
      if (bootstrapCreated) {
        await client.query(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      }

      const newlyApplied: string[] = [];
      const monitoredRoles = [parsed.adminUser, runtimeUser, DEFAULT_RUNTIME_ROLE];

      for (const file of files) {
        if (appliedSet.has(file)) continue;
        const sql = fs.readFileSync(path.join(dir, file), 'utf8');
        await client.query('BEGIN');
        try {
          if (file === LEGACY_MIGRATION_FILE) {
            const plan = legacyPlans.get(file);
            if (!plan) throw new Error('Legacy 0001_init.sql plan is unavailable.');
            await executeLegacyMigration(client, plan, monitoredRoles);
          } else {
            await client.query(sql);
          }
          await coordinatePermissions(client, runtimeUser);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
          await client.query('COMMIT');
        } catch (err) {
          let rollbackSucceeded = false;
          try {
            await client.query('ROLLBACK');
            rollbackSucceeded = true;
          } catch {
            // Reported below as an uncertain state.
          }
          if (!rollbackSucceeded) {
            throw new Error(
              `Migration ${file} failed and ROLLBACK could not be confirmed; database state is uncertain. Cause: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
          if (bootstrapCreated) {
            console.warn(
              '[migration-residue] schema_migrations bootstrap table remains empty after rollback; re-entry is safe.',
            );
          }
          throw err;
        }
        appliedSet.add(file);
        newlyApplied.push(file);
      }

      if (newlyApplied.length === 0) {
        // No-pending coordination runs in its own independent transaction.
        await client.query('BEGIN');
        try {
          await coordinatePermissions(client, runtimeUser);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        }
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
