import fs from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp, sanitizeLogUrl } from './app';
import { setAuthCookies } from './auth/jwt';
import { buildPostgresUrl, loadEnv } from './config/env';
import { withTenantTx, type DbClient, type DbPool } from './db/pool';
import { runInitialSeed } from './db/seed';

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
      DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
      DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
    });
    expect(prodEnv.COOKIE_SECURE).toBe(true);
    expect(prodEnv.DATABASE_ADMIN_URL).toBe(prodEnv.DATABASE_URL);

    // Rejects placeholder/default JWT secrets in production
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'replace-with-32-plus-char-random-secret',
        DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
        DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
      }),
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'dev-only-jwt-secret-change-in-production-32chars',
        DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
        DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
      }),
    ).toThrow(/JWT_SECRET/);

    // Rejects missing, default, or placeholder DEFAULT_ADMIN_PASSWORD in production
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
        DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
      }),
    ).toThrow(/DEFAULT_ADMIN_PASSWORD/);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
        DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
        DEFAULT_ADMIN_PASSWORD: 'Admin@123456',
      }),
    ).toThrow(/DEFAULT_ADMIN_PASSWORD/);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
        DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
        DEFAULT_ADMIN_PASSWORD: 'replace-with-strong-initial-admin-password',
      }),
    ).toThrow(/DEFAULT_ADMIN_PASSWORD/);

    // Rejects omitted or placeholder/dev DATABASE_URL credentials in production
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
        DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
      }),
    ).toThrow(/DATABASE_URL/);

    for (const weakDbPass of [
      'smartpack_app_dev',
      'smartpack_app_change_me',
      'change_me_admin_password',
      'replace-with-strong-db-app-password',
    ]) {
      expect(() =>
        loadEnv({
          NODE_ENV: 'production',
          JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
          DATABASE_URL: `postgres://smartpack_app:${weakDbPass}@db:5432/smartpack`,
          DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
        }),
      ).toThrow(/DATABASE_URL/);
    }
  });

  it('builds lossless PostgreSQL URLs for reserved password chars and non-default usernames (R2-P0-9)', () => {
    const reservedAppPass = 'App#Pass@2026:%&?';
    const reservedAdminPass = 'Adm#Pass@2026:!/=';
    const rawUrl = buildPostgresUrl({
      host: 'postgres',
      port: 5432,
      database: 'smartpack_custom',
      user: 'sp_custom_app',
      password: reservedAppPass,
    });
    const parsedDirect = new URL(rawUrl);
    expect(parsedDirect.username).toBe('sp_custom_app');
    expect(decodeURIComponent(parsedDirect.password)).toBe(reservedAppPass);
    expect(parsedDirect.pathname).toBe('/smartpack_custom');

    const envFromDiscrete = loadEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
      DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
      POSTGRES_HOST: 'postgres',
      POSTGRES_PORT: '5432',
      POSTGRES_DB: 'smartpack_custom',
      POSTGRES_APP_USER: 'sp_custom_app',
      POSTGRES_APP_PASSWORD: reservedAppPass,
      POSTGRES_ADMIN_USER: 'sp_custom_admin',
      POSTGRES_ADMIN_PASSWORD: reservedAdminPass,
    });

    const parsedApp = new URL(envFromDiscrete.DATABASE_URL);
    expect(parsedApp.hostname).toBe('postgres');
    expect(parsedApp.username).toBe('sp_custom_app');
    expect(decodeURIComponent(parsedApp.password)).toBe(reservedAppPass);
    expect(parsedApp.pathname).toBe('/smartpack_custom');

    const parsedAdmin = new URL(envFromDiscrete.DATABASE_ADMIN_URL);
    expect(parsedAdmin.username).toBe('sp_custom_admin');
    expect(decodeURIComponent(parsedAdmin.password)).toBe(reservedAdminPass);

    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
        DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
        POSTGRES_DB: 'smartpack_custom',
        POSTGRES_APP_USER: 'sp_custom_app',
        POSTGRES_APP_PASSWORD: 'smartpack_app_change_me',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('rejects COOKIE_SECURE=false in production and emits HttpOnly Secure SameSite=Lax cookies (R2-P0-10)', async () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
        DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
        DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/COOKIE_SECURE/);

    const prodEnv = loadEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-strong-production-secret-key-at-least-32-chars',
      DATABASE_URL: 'postgres://smartpack_app:StrongDbPass2026@db:5432/smartpack',
      DEFAULT_ADMIN_PASSWORD: 'ProdInit#9xK2mQ7v',
    });
    expect(prodEnv.COOKIE_SECURE).toBe(true);

    const fastify = Fastify({ logger: false });
    await fastify.register(cookie);
    fastify.get('/test-cookies', async (_req, reply) => {
      setAuthCookies(reply, prodEnv, 'access.jwt.token', 'refresh.opaque.token');
      return { ok: true };
    });

    try {
      const res = await fastify.inject({ method: 'GET', url: '/test-cookies' });
      expect(res.statusCode).toBe(200);
      const setCookieHeaders = res.headers['set-cookie'];
      const cookies = Array.isArray(setCookieHeaders)
        ? setCookieHeaders
        : setCookieHeaders
          ? [setCookieHeaders]
          : [];
      expect(cookies).toHaveLength(2);
      const accessHeader = cookies.find((c) => c.startsWith('sp_access_token='));
      const refreshHeader = cookies.find((c) => c.startsWith('sp_refresh_token='));
      expect(accessHeader).toBeDefined();
      expect(refreshHeader).toBeDefined();
      for (const h of [accessHeader!, refreshHeader!]) {
        expect(h).toContain('HttpOnly');
        expect(h).toContain('Secure');
        expect(h).toContain('SameSite=Lax');
        expect(h).toContain('Path=/api');
      }
    } finally {
      await fastify.close();
    }
  });

  it('runInitialSeed refuses default or placeholder admin password in production before inserting admin', async () => {
    const queries: string[] = [];
    const fakeClient: DbClient = {
      async query(text) {
        queries.push(text);
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
    const fakePool: DbPool = {
      async query() {
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return fakeClient;
      },
    };

    const forgedProdEnv = {
      ...loadEnv({ NODE_ENV: 'test' }),
      NODE_ENV: 'production' as const,
      DEFAULT_ADMIN_PASSWORD: 'Admin@123456',
    };

    await expect(runInitialSeed(fakePool, forgedProdEnv)).rejects.toThrow(/DEFAULT_ADMIN_PASSWORD/);
    expect(queries.some((q) => q.includes('INSERT INTO users'))).toBe(false);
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

  it('redacts page-session/auth fields and query secrets from server logs (R10-P1-6)', async () => {
    const env = loadEnv({ NODE_ENV: 'test' });
    const pool: DbPool = {
      async query<T = Record<string, unknown>>() {
        return { rows: [{ ok: 1 }] as unknown as T[], rowCount: 1 };
      },
      async connect() {
        throw new Error('unused');
      },
    };
    const lines: string[] = [];
    const loggerStream = {
      write(msg: string) {
        lines.push(msg);
      },
    };
    const app = await buildApp({ env, pool, logger: true, loggerStream });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/health?pageSession=query-page-secret&keep=visible&token=query-token-secret',
        headers: {
          authorization: 'Bearer bearer-secret-value',
          cookie: 'sp_access_token=cookie-secret-value',
          'x-sp-page-session': 'header-page-secret-value',
        },
      });
      expect(res.statusCode).toBe(200);

      // Probe structured log fields matching the configured redaction paths.
      app.log.info(
        {
          password: 'password-secret-value',
          newPassword: 'new-password-secret-value',
          refreshToken: 'refresh-token-secret-value',
          pageSessionToken: 'page-token-secret-value',
          headers: {
            authorization: 'Bearer nested-bearer-secret',
            cookie: 'sp_access_token=nested-cookie-secret',
            'x-sp-page-session': 'nested-page-secret',
            'set-cookie': 'sp_refresh_token=nested-set-cookie-secret',
          },
        },
        'redaction probe',
      );
      await new Promise((resolve) => setImmediate(resolve));

      const output = lines.join('\n');
      expect(output.length).toBeGreaterThan(0);
      expect(output).toContain('keep=visible');
      expect(output).toContain('[REDACTED]');
      for (const secret of [
        'query-page-secret',
        'query-token-secret',
        'bearer-secret-value',
        'cookie-secret-value',
        'header-page-secret-value',
        'password-secret-value',
        'new-password-secret-value',
        'refresh-token-secret-value',
        'page-token-secret-value',
        'nested-bearer-secret',
        'nested-cookie-secret',
        'nested-page-secret',
        'nested-set-cookie-secret',
      ]) {
        expect(output).not.toContain(secret);
      }

      expect(sanitizeLogUrl('/api/v1/x?pageSession=abc&keep=1&token=t')).toBe(
        '/api/v1/x?pageSession=REDACTED&keep=1&token=REDACTED',
      );
      expect(sanitizeLogUrl('/api/v1/x')).toBe('/api/v1/x');
    } finally {
      await app.close();
    }
  });
});
