import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractDroppedTables,
  isEphemeralDatabaseName,
  isMigrateCliEntry,
  MIGRATIONS_DIR,
  rollbackMigration,
} from './migrate';
import { isSeedCliEntry } from './seed';
import type { DbClient, DbPool, QueryResultLike } from './pool';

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
