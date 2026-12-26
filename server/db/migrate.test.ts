import * as roleInitialization from './initializeRole';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractDroppedTables,
  isEphemeralDatabaseName,
  isMigrateCliEntry,
  MIGRATIONS_DIR,
  MIGRATION_LOCK_ID,
  MIGRATION_LOCK_NAMESPACE,
  rollbackMigration,
  runMigrations,
} from './migrate';
import { resolveLivePgFull } from './livePgGuard';
import { isSeedCliEntry } from './seed';
import { createPool, type DbClient, type DbPool, type QueryResultLike } from './pool';
import {
  analyzeLegacyMigration,
  LEGACY_0001_SHA256,
  LEGACY_MIGRATION_FILE,
  LEGACY_TAIL_BLOCK,
} from './legacyMigration';

function createMockMigratePool(
  nonEmptyTables: Set<string> = new Set(),
  dbName = 'smartpack_ephemeral_test',
) {
  const executedSql: string[] = [];

  const runQuery = async <T = Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResultLike<T>> => {
    const q = sql.replace(/\s+/g, ' ').trim();
    executedSql.push(q);

    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (q === 'SELECT current_database() AS db') {
      return { rows: [{ db: dbName }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('SELECT to_regclass($1)')) {
      const tableName = String(values[0]);
      return { rows: [{ reg: tableName }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('LOCK TABLE ')) {
      return { rows: [], rowCount: 0 };
    }
    const existsMatch = q.match(/^SELECT EXISTS \(SELECT 1 FROM ([a-z_]+) LIMIT 1\) AS has_rows$/);
    if (existsMatch) {
      const table = existsMatch[1];
      return { rows: [{ has_rows: nonEmptyTables.has(table) }] as unknown as T[], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  const pool: DbPool = {
    query: runQuery,
    async connect(): Promise<DbClient> {
      return {
        query: runQuery,
        release() {},
      };
    },
  };

  return { pool, executedSql };
}

describe('runMigrations serializes the whole entry point (R3-P1-4)', () => {
  afterEach(() => vi.restoreAllMocks());
  function createMockSerializedPool() {
    vi.spyOn(roleInitialization, 'verifyRuntimeConnection').mockResolvedValue('runtime');
    vi.spyOn(roleInitialization, 'coordinatePermissions').mockResolvedValue();
    vi.spyOn(roleInitialization, 'inspectRuntimeAuthorization').mockResolvedValue({
      findings: [],
      dangerous: [],
      retained: [],
      baseline: [],
    });
    const events: string[] = [];
    const applied = new Set<string>();
    let lockHeld = false;
    let bootstrapExists = false;

    const runQuery = async <T = Record<string, unknown>>(
      sql: string,
      values: unknown[] = [],
    ): Promise<QueryResultLike<T>> => {
      const q = sql.replace(/\s+/g, ' ').trim();
      events.push(q);

      if (q.startsWith('SELECT pg_advisory_lock')) {
        if (lockHeld) throw new Error('advisory lock already held on this connection');
        lockHeld = true;
        return { rows: [] as unknown as T[], rowCount: 0 };
      }
      if (q.startsWith('SELECT pg_advisory_unlock')) {
        lockHeld = false;
        return { rows: [] as unknown as T[], rowCount: 0 };
      }
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') {
        return { rows: [] as unknown as T[], rowCount: 0 };
      }
      if (q === "SELECT to_regclass('public.schema_migrations') AS reg") {
        return {
          rows: [{ reg: bootstrapExists ? 'schema_migrations' : null }] as unknown as T[],
          rowCount: 1,
        };
      }
      if (q.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) {
        bootstrapExists = true;
        return { rows: [] as unknown as T[], rowCount: 0 };
      }
      if (q === 'SELECT version FROM schema_migrations') {
        return {
          rows: [...applied].map((version) => ({ version })) as unknown as T[],
          rowCount: applied.size,
        };
      }
      if (q.startsWith('INSERT INTO schema_migrations')) {
        if (!lockHeld) throw new Error('schema_migrations insert happened outside the migration lock');
        applied.add(String(values[0]));
        return { rows: [] as unknown as T[], rowCount: 1 };
      }
      return { rows: [] as unknown as T[], rowCount: 0 };
    };

    const pool: DbPool = {
      query: runQuery,
      async connect(): Promise<DbClient> {
        return { query: runQuery, release() {} };
      },
    };
    return { pool, events };
  }

  function createTempMigrationsDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpack-migrations-'));
    // Virtual fixture names intentionally avoid the production legacy
    // 0001_init.sql filename so byte/boundary verification stays exact.
    fs.writeFileSync(path.join(dir, '0001_virtual.sql'), 'CREATE TABLE IF NOT EXISTS t1 (id INT);');
    fs.writeFileSync(path.join(dir, '0002_next.sql'), 'CREATE TABLE IF NOT EXISTS t2 (id INT);');
    return dir;
  }

  it('verifies the immutable production 0001 bytes and unique tail boundary without dropping original text', () => {
    const bytes = fs.readFileSync(path.join(MIGRATIONS_DIR, LEGACY_MIGRATION_FILE));
    const plan = analyzeLegacyMigration(LEGACY_MIGRATION_FILE, bytes);
    expect(plan).not.toBeNull();
    expect(plan?.sha256).toBe(LEGACY_0001_SHA256);
    expect(plan?.tail).toBe(LEGACY_TAIL_BLOCK);
    expect(plan?.prefix.endsWith('\n')).toBe(true);
    expect((plan?.prefix ?? '') + (plan?.tail ?? '')).toBe(bytes.toString('utf8'));
    expect(plan?.prefix).not.toMatch(/GRANT\b|ALTER\s+DEFAULT\s+PRIVILEGES|DO\s*\$\$/i);
  });

  it('distinguishes temporary virtual SQL from the production legacy migration', async () => {
    const dir = createTempMigrationsDir();
    try {
      const { pool, events } = createMockSerializedPool();
      const applied = await runMigrations(
        pool,
        { adminUrl: 'postgres://admin:synthetic@localhost/test', appUrl: 'postgres://runtime:synthetic@localhost/test' },
        dir,
      );
      expect(applied).toEqual(['0001_virtual.sql', '0002_next.sql']);
      expect(events.some((q) => q.includes('SAVEPOINT legacy_authorization'))).toBe(false);
      expect(events.some((q) => q.includes('ROLLBACK TO SAVEPOINT'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpack-migrations-fake-legacy-'));
    try {
      fs.writeFileSync(path.join(fakeDir, '0001_init.sql'), 'CREATE TABLE evil (id INT);');
      const { pool, events } = createMockSerializedPool();
      await expect(
        runMigrations(
          pool,
          { adminUrl: 'postgres://admin:synthetic@localhost/test', appUrl: 'postgres://runtime:synthetic@localhost/test' },
          fakeDir,
        ),
      ).rejects.toThrow(/failed byte verification/);
      expect(events.some((q) => q === 'BEGIN')).toBe(false);
      expect(events.some((q) => q.startsWith('CREATE TABLE'))).toBe(false);
      expect(events.some((q) => q.includes('0001_init.sql'))).toBe(false);
    } finally {
      fs.rmSync(fakeDir, { recursive: true, force: true });
    }
  });

  it('takes the advisory lock on a dedicated connection before bootstrap DDL and holds it through every migration', async () => {
    const dir = createTempMigrationsDir();
    const { pool, events } = createMockSerializedPool();
    const applied = await runMigrations(pool, { adminUrl: 'postgres://admin:synthetic@localhost/test', appUrl: 'postgres://runtime:synthetic@localhost/test' }, dir);
    expect(applied).toEqual(['0001_virtual.sql', '0002_next.sql']);

    const lockIdx = events.findIndex((q) => q.startsWith('SELECT pg_advisory_lock'));
    const bootstrapIdx = events.findIndex((q) =>
      q.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations'),
    );
    const firstTxIdx = events.indexOf('BEGIN');
    const lastCommitIdx = events.lastIndexOf('COMMIT');
    const unlockIdx = events.findIndex((q) => q.startsWith('SELECT pg_advisory_unlock'));

    expect(lockIdx).toBe(0);
    expect(bootstrapIdx).toBeGreaterThan(lockIdx);
    expect(firstTxIdx).toBeGreaterThan(bootstrapIdx);
    expect(unlockIdx).toBeGreaterThan(lastCommitIdx);

    const lockValues = [MIGRATION_LOCK_NAMESPACE, MIGRATION_LOCK_ID];
    expect(MIGRATION_LOCK_NAMESPACE).toBeGreaterThan(0);
    expect(MIGRATION_LOCK_ID).toBeGreaterThan(0);
    expect(lockValues.every((v) => Number.isInteger(v) && v > 0)).toBe(true);
  });

  it('reads the applied set under the lock and skips already-applied migrations', async () => {
    const dir = createTempMigrationsDir();
    const { pool, events } = createMockSerializedPool();
    await runMigrations(pool, { adminUrl: 'postgres://admin:synthetic@localhost/test', appUrl: 'postgres://runtime:synthetic@localhost/test' }, dir);
    events.length = 0;
    const secondRun = await runMigrations(pool, { adminUrl: 'postgres://admin:synthetic@localhost/test', appUrl: 'postgres://runtime:synthetic@localhost/test' }, dir);
    expect(secondRun).toEqual([]);
    expect(events.findIndex((q) => q.startsWith('SELECT pg_advisory_lock'))).toBe(0);
    expect(events.some((q) => q.startsWith('INSERT INTO schema_migrations'))).toBe(false);
    expect(events.filter((q) => q === 'BEGIN')).toHaveLength(1);
    expect(roleInitialization.coordinatePermissions).toHaveBeenCalled();
  });

  it('rolls back a failed migration and still releases the advisory lock', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpack-migrations-fail-'));
    fs.writeFileSync(path.join(dir, '0001_broken_virtual.sql'), 'CREATE TABLE broken (');
    const { pool, events } = createMockSerializedPool();
    const failingPool: DbPool = {
      query: pool.query,
      async connect(): Promise<DbClient> {
        const base = await pool.connect();
        return {
          query: async <T = Record<string, unknown>>(sql: string, values?: unknown[]) => {
            if (sql.includes('CREATE TABLE broken')) {
              events.push('FAILED_DDL');
              throw new Error('syntax error');
            }
            return base.query<T>(sql, values);
          },
          release: base.release,
        };
      },
    };

    await expect(runMigrations(failingPool, { adminUrl: 'postgres://admin:synthetic@localhost/test', appUrl: 'postgres://runtime:synthetic@localhost/test' }, dir)).rejects.toThrow(/syntax error/);
    expect(events).toContain('FAILED_DDL');
    expect(events.indexOf('FAILED_DDL')).toBeGreaterThan(events.indexOf('BEGIN'));
    expect(events.indexOf('ROLLBACK')).toBeGreaterThan(events.indexOf('FAILED_DDL'));
    expect(events.some((q) => q.startsWith('SELECT pg_advisory_unlock'))).toBe(true);
    expect(events.some((q) => q.startsWith('INSERT INTO schema_migrations'))).toBe(false);
  });
});

const livePg = resolveLivePgFull();

describe.skipIf(!livePg.enabled)('Live PostgreSQL migration entry serialization (R3-P1-4)', () => {
  it('concurrent runMigrations calls from separate pools all succeed without unique-key races', async () => {
    const pools = Array.from({ length: 5 }, () => createPool(livePg.adminUrl));
    try {
      const results = await Promise.all(pools.map((pool) => runMigrations(pool, { adminUrl: livePg.adminUrl, appUrl: livePg.appUrl })));
      // Exactly one caller may observe pending migrations on a fresh database;
      // every caller must resolve and report only migrations it applied itself.
      for (const applied of results) {
        expect(Array.isArray(applied)).toBe(true);
      }
      const union = new Set(results.flat());
      expect(union.size).toBe(results.flat().length);
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
    }
  });
});

describe('migrate.ts destructive rollback guards', () => {
  it('blocks destructive rollback in production even when allowDestructive is true', async () => {
    const { pool, executedSql } = createMockMigratePool();
    await expect(
      rollbackMigration(pool, '0001_init', MIGRATIONS_DIR, {
        nodeEnv: 'production',
        allowDestructive: true,
        forceNonEmpty: true,
        ephemeralDbName: 'smartpack_ephemeral_test',
      }),
    ).rejects.toThrow(/production/i);
    expect(executedSql.some((s) => s.includes('DROP TABLE'))).toBe(false);
  });

  it('blocks destructive rollback in non-production without explicit allowDestructive confirmation', async () => {
    const { pool, executedSql } = createMockMigratePool();
    await expect(
      rollbackMigration(pool, '0001_init', MIGRATIONS_DIR, {
        nodeEnv: 'development',
      }),
    ).rejects.toThrow(/allowDestructive|confirm-destructive/i);
    expect(executedSql.some((s) => s.includes('DROP TABLE'))).toBe(false);
  });

  it('blocks destructive rollback when business tables contain rows unless forceNonEmpty is set', async () => {
    const { pool, executedSql } = createMockMigratePool(new Set(['kd_orders']));
    await expect(
      rollbackMigration(pool, '0001_init', MIGRATIONS_DIR, {
        nodeEnv: 'development',
        allowDestructive: true,
      }),
    ).rejects.toThrow(/kd_orders/);
    expect(executedSql.some((s) => s.includes('DROP TABLE'))).toBe(false);
    expect(executedSql).toContain('ROLLBACK');
  });

  it('blocks rollback across all 0001_init.down.sql tables including master data, config, and integration logs (R2-P1-7)', async () => {
    const downSql = fs.readFileSync(path.join(MIGRATIONS_DIR, '0001_init.down.sql'), 'utf8');
    const dropped = extractDroppedTables(downSql);
    expect(dropped).toEqual(
      expect.arrayContaining([
        'container_type_specs',
        'ocean_dest_rules',
        'part_loading_attrs',
        'org_rule_configs',
        'system_thresholds',
        'inbound_logs',
        'esb_outbound_logs',
        'audit_logs',
        'users',
        'organizations',
      ]),
    );

    for (const table of ['container_type_specs', 'org_rule_configs', 'inbound_logs']) {
      const { pool, executedSql } = createMockMigratePool(new Set([table]));
      await expect(
        rollbackMigration(pool, '0001_init', MIGRATIONS_DIR, {
          nodeEnv: 'development',
          allowDestructive: true,
        }),
      ).rejects.toThrow(new RegExp(table));
      expect(executedSql.some((s) => s.includes('DROP TABLE'))).toBe(false);
      expect(executedSql).toContain('ROLLBACK');
    }
  });

  it('locks tables inside the transaction before non-empty checks and enforces ephemeral DB identity (R2-P1-7)', async () => {
    expect(isEphemeralDatabaseName('smartpack_staging')).toBe(false);
    expect(isEphemeralDatabaseName('smartpack_dev')).toBe(false);
    expect(isEphemeralDatabaseName('smartpack_ci_tmp')).toBe(true);
    expect(isEphemeralDatabaseName('custom_scratch_db', 'custom_scratch_db')).toBe(true);
    expect(isEphemeralDatabaseName('smartpack_dev', 'custom_scratch_db')).toBe(false);

    const nonEphemeral = createMockMigratePool(new Set(), 'smartpack_staging');
    await expect(
      rollbackMigration(nonEphemeral.pool, '0001_init', MIGRATIONS_DIR, {
        nodeEnv: 'development',
        allowDestructive: true,
        forceNonEmpty: true,
      }),
    ).rejects.toThrow(/non-ephemeral/i);
    expect(nonEphemeral.executedSql.some((s) => s.includes('DROP TABLE'))).toBe(false);
    expect(nonEphemeral.executedSql).toContain('ROLLBACK');

    const namedEphemeral = createMockMigratePool(new Set(['inbound_logs']), 'qa_replay_db');
    await rollbackMigration(namedEphemeral.pool, '0001_init', MIGRATIONS_DIR, {
      nodeEnv: 'test',
      allowDestructive: true,
      forceNonEmpty: true,
      ephemeralDbName: 'qa_replay_db',
    });
    const beginIdx = namedEphemeral.executedSql.indexOf('BEGIN');
    const lockIdx = namedEphemeral.executedSql.findIndex((s) =>
      s.startsWith('LOCK TABLE ') && s.includes('IN ACCESS EXCLUSIVE MODE'),
    );
    const dropIdx = namedEphemeral.executedSql.findIndex((s) => s.includes('DROP TABLE IF EXISTS kd_orders'));
    const commitIdx = namedEphemeral.executedSql.indexOf('COMMIT');
    expect(beginIdx).toBeGreaterThanOrEqual(0);
    expect(lockIdx).toBeGreaterThan(beginIdx);
    expect(dropIdx).toBeGreaterThan(lockIdx);
    expect(commitIdx).toBeGreaterThan(dropIdx);
  });

  it('allows destructive rollback in non-production when allowDestructive is true and tables are empty or forceNonEmpty is true', async () => {
    const emptyMock = createMockMigratePool();
    await rollbackMigration(emptyMock.pool, '0001_init', MIGRATIONS_DIR, {
      nodeEnv: 'development',
      allowDestructive: true,
    });
    const beginIdx = emptyMock.executedSql.indexOf('BEGIN');
    const lockIdx = emptyMock.executedSql.findIndex((s) =>
      s.startsWith('LOCK TABLE ') && s.includes('IN ACCESS EXCLUSIVE MODE'),
    );
    const existsIdx = emptyMock.executedSql.findIndex((s) => s.startsWith('SELECT EXISTS'));
    const dropIdx = emptyMock.executedSql.findIndex((s) => s.includes('DROP TABLE IF EXISTS kd_orders'));
    const deleteIdx = emptyMock.executedSql.findIndex((s) => s.startsWith('DELETE FROM schema_migrations'));
    const commitIdx = emptyMock.executedSql.indexOf('COMMIT');

    expect(beginIdx).toBe(0);
    expect(lockIdx).toBeGreaterThan(beginIdx);
    expect(existsIdx).toBeGreaterThan(lockIdx);
    expect(dropIdx).toBeGreaterThan(existsIdx);
    expect(deleteIdx).toBeGreaterThan(dropIdx);
    expect(commitIdx).toBeGreaterThan(deleteIdx);

    const forcedMock = createMockMigratePool(new Set(['kd_orders']));
    await rollbackMigration(forcedMock.pool, '0001_init', MIGRATIONS_DIR, {
      nodeEnv: 'test',
      allowDestructive: true,
      forceNonEmpty: true,
    });
    expect(forcedMock.executedSql.some((s) => s.includes('DROP TABLE IF EXISTS kd_orders'))).toBe(true);
    expect(forcedMock.executedSql).toContain('COMMIT');
  });

  it('does not trigger migrate or seed CLI entry guards when bundled into dist-server/index.mjs', () => {
    expect(isMigrateCliEntry('/app/dist-server/index.mjs', 'file:///app/dist-server/index.mjs')).toBe(false);
    expect(isSeedCliEntry('/app/dist-server/index.mjs', 'file:///app/dist-server/index.mjs')).toBe(false);
    expect(isMigrateCliEntry('/app/server/db/migrate.ts', 'file:///app/server/db/migrate.ts')).toBe(true);
    expect(isSeedCliEntry('/app/server/db/seed.ts', 'file:///app/server/db/seed.ts')).toBe(true);
  });
});
