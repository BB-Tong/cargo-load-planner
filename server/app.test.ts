import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { loadEnv } from './config/env';
import { withTenantTx, type DbClient, type DbPool } from './db/pool';

const TENANT_TABLES = [
  'users',
  'auth_refresh_tokens',
  'system_thresholds',
  'audit_logs',
  'container_type_specs',
  'part_loading_attrs',
  'ocean_dest_rules',
  'org_rule_configs',
  'kd_orders',
  'kd_order_items',
  'loading_units',
  'solve_tasks',
  'loading_plans',
  'loading_plan_versions',
  'inbound_logs',
  'esb_outbound_logs',
  'actual_loading_records',
] as const;

describe('Slice 1 server foundation', () => {
  it('validates environment config and enforces JWT_SECRET in production', () => {
    const devEnv = loadEnv({});
    expect(devEnv.NODE_ENV).toBe('development');
    expect(devEnv.PORT).toBe(3001);
    expect(devEnv.JWT_SECRET.length).toBeGreaterThanOrEqual(32);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'short-secret',
      }),
    ).toThrow(/JWT_SECRET/);

    const prodEnv = loadEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
      DATABASE_URL: 'postgres://smartpack_app:pw@db:5432/smartpack',
    });
    expect(prodEnv.COOKIE_SECURE).toBe(true);
    expect(prodEnv.DATABASE_ADMIN_URL).toBe(prodEnv.DATABASE_URL);
  });

  it('enables and forces RLS on all 17 tenant tables and provides complete down migration', () => {
    const upSql = fs.readFileSync(
      path.resolve(process.cwd(), 'server/db/migrations/0001_init.sql'),
      'utf8',
    );
    const downSql = fs.readFileSync(
      path.resolve(process.cwd(), 'server/db/migrations/0001_init.down.sql'),
      'utf8',
    );

    for (const table of TENANT_TABLES) {
      expect(upSql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      expect(upSql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      expect(upSql).toContain(`CREATE POLICY tenant_isolation_${table} ON ${table}`);
      expect(downSql).toContain(`DROP TABLE IF EXISTS ${table};`);
    }
    expect(downSql).toContain('DROP TABLE IF EXISTS organizations;');
  });

  it('withTenantTx validates UUID, injects app.current_org_id locally, commits and rolls back cleanly', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    let released = false;
    let shouldFail = false;

    const fakeClient: DbClient = {
      async query(text, values) {
        queries.push({ text, values });
        if (shouldFail && text === 'SELECT 42') {
          throw new Error('boom');
        }
        return { rows: [], rowCount: 0 };
      },
      release() {
        released = true;
      },
    };
    const fakePool: DbPool = {
      async query() {
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        released = false;
        return fakeClient;
      },
    };

    await expect(
      withTenantTx(fakePool, 'not-a-uuid', async () => 'x'),
    ).rejects.toThrow(/Invalid organization_id UUID/);
    expect(queries).toHaveLength(0);

    const orgId = '11111111-1111-4111-8111-111111111111';
    const result = await withTenantTx(fakePool, orgId, async (client) => {
      await client.query('SELECT 42');
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(released).toBe(true);
    expect(queries.map((q) => q.text)).toEqual([
      'BEGIN',
      "SELECT set_config('app.current_org_id', $1, true)",
      'SELECT 42',
      'COMMIT',
    ]);
    expect(queries[1].values).toEqual([orgId]);

    queries.length = 0;
    shouldFail = true;
    await expect(
      withTenantTx(fakePool, orgId, async (client) => {
        await client.query('SELECT 42');
      }),
    ).rejects.toThrow('boom');
    expect(released).toBe(true);
    expect(queries.map((q) => q.text)).toEqual([
      'BEGIN',
      "SELECT set_config('app.current_org_id', $1, true)",
      'SELECT 42',
      'ROLLBACK',
    ]);
  });

  it('GET /api/v1/health reports 200 when DB succeeds and 503 when DB fails', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    let dbHealthy = true;

    const pool: DbPool = {
      async query<T = Record<string, unknown>>() {
        if (!dbHealthy) throw new Error('db down');
        return { rows: [{ ok: 1 }] as unknown as T[], rowCount: 1 };
      },
      async connect() {
        throw new Error('unused');
      },
    };

    const app = await buildApp({ env, pool, logger: false });
    try {
      const okRes = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json()).toMatchObject({ status: 'ok', db: 'connected' });

      dbHealthy = false;
      const failRes = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(failRes.statusCode).toBe(503);
      expect(failRes.json()).toMatchObject({ status: 'degraded', db: 'disconnected' });
    } finally {
      await app.close();
    }
  });
});
