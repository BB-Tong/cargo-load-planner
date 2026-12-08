import { describe, expect, it } from 'vitest';
import { isMigrateCliEntry, MIGRATIONS_DIR, rollbackMigration } from './migrate';
import { isSeedCliEntry } from './seed';
import type { DbClient, DbPool, QueryResultLike } from './pool';

function createMockMigratePool(nonEmptyTables: Set<string> = new Set()) {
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
    if (q.startsWith('SELECT to_regclass($1)')) {
      const tableName = String(values[0]);
      return { rows: [{ reg: tableName }] as unknown as T[], rowCount: 1 };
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
  });

  it('allows destructive rollback in non-production when allowDestructive is true and tables are empty or forceNonEmpty is true', async () => {
    const emptyMock = createMockMigratePool();
    await rollbackMigration(emptyMock.pool, '0001_init', MIGRATIONS_DIR, {
      nodeEnv: 'development',
      allowDestructive: true,
    });
    expect(emptyMock.executedSql).toContain('BEGIN');
    expect(emptyMock.executedSql.some((s) => s.includes('DROP TABLE IF EXISTS kd_orders'))).toBe(true);
    expect(emptyMock.executedSql.some((s) => s.startsWith('DELETE FROM schema_migrations'))).toBe(true);
    expect(emptyMock.executedSql).toContain('COMMIT');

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
