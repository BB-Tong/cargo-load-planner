import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../config/env';
import { runMigrations } from './migrate';
import { createPool, withTenantTx, withTx, type DbClient, type DbPool } from './pool';
import { runInitialSeed } from './seed';

const ROOT_DIR = process.cwd();

const TENANT_SCOPED_TABLES = [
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

describe('PostgreSQL RLS schema, deployment suite & tenant tx guards', () => {
  it('enables and forces RLS with app.current_org_id policy on all 17 tenant tables', () => {
    const upSql = fs.readFileSync(
      path.join(ROOT_DIR, 'server/db/migrations/0001_init.sql'),
      'utf8',
    );
    const downSql = fs.readFileSync(
      path.join(ROOT_DIR, 'server/db/migrations/0001_init.down.sql'),
      'utf8',
    );

    for (const table of TENANT_SCOPED_TABLES) {
      expect(upSql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`);
      expect(upSql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
      expect(upSql).toMatch(
        new RegExp(
          `CREATE POLICY tenant_isolation_${table} ON ${table}[\\s\\S]*?USING \\(organization_id = NULLIF\\(current_setting\\('app\\.current_org_id', true\\), ''\\)::uuid\\)[\\s\\S]*?WITH CHECK \\(organization_id = NULLIF\\(current_setting\\('app\\.current_org_id', true\\), ''\\)::uuid\\);`,
        ),
      );
      expect(downSql).toContain(`DROP TABLE IF EXISTS ${table};`);
    }

    expect(downSql).toContain('DROP TABLE IF EXISTS organizations;');
    expect(upSql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO smartpack_app;');
  });

  it('configures non-superuser NOBYPASSRLS runtime role and secure Docker Compose deployment', () => {
    const pgInit = fs.readFileSync(path.join(ROOT_DIR, 'deploy/postgres-init.sql'), 'utf8');
    const compose = fs.readFileSync(path.join(ROOT_DIR, 'deploy/docker-compose.yml'), 'utf8');
    const nginxConf = fs.readFileSync(path.join(ROOT_DIR, 'deploy/nginx.conf'), 'utf8');
    const dockerfileApi = fs.readFileSync(path.join(ROOT_DIR, 'deploy/Dockerfile.api'), 'utf8');
    const dockerfileWeb = fs.readFileSync(path.join(ROOT_DIR, 'deploy/Dockerfile.web'), 'utf8');
    const envExample = fs.readFileSync(path.join(ROOT_DIR, 'deploy/.env.example'), 'utf8');
    const deploySh = fs.readFileSync(path.join(ROOT_DIR, 'deploy/deploy.sh'), 'utf8');
    const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf8');

    expect(pgInit).toContain('\\getenv');
    expect(pgInit).toContain('POSTGRES_APP_USER');
    expect(pgInit).toContain('POSTGRES_APP_PASSWORD');
    expect(pgInit).toContain('CREATE ROLE %I');
    expect(pgInit).toContain('PASSWORD %L');
    expect(pgInit).toContain('NOSUPERUSER');
    expect(pgInit).toContain('NOBYPASSRLS');
    expect(pgInit).toContain('v_user = current_user');
    expect(pgInit).not.toContain("PASSWORD 'smartpack_app_change_me'");

    expect(compose).toContain('postgres:16-alpine');
    expect(compose).toContain('AUTO_MIGRATE_ON_BOOT: "true"');
    expect(compose).toContain('smartpack_app');
    expect(compose).toContain('POSTGRES_HOST: postgres');
    expect(compose).toContain('POSTGRES_APP_USER');
    expect(compose).toContain('POSTGRES_APP_PASSWORD');
    expect(compose).toContain('POSTGRES_ADMIN_USER');
    expect(compose).toContain('POSTGRES_ADMIN_PASSWORD');
    expect(compose).not.toContain('DATABASE_URL: postgres://${');
    expect(compose).toContain('COOKIE_SECURE: ${COOKIE_SECURE:-true}');
    expect(compose).toContain('${WEB_HTTPS_PORT:-8443}:443');
    expect(compose).toContain('127.0.0.1:${WEB_HTTP_PORT:-8080}:80');
    expect(compose).toContain('/etc/nginx/certs:ro');
    expect(compose).toContain('service_healthy');
    expect(compose).not.toContain('Admin@123456');
    expect(compose).not.toContain('smartpack_app_change_me');
    expect(compose).not.toContain('change_me_admin_password');

    expect(nginxConf).toContain('listen 443 ssl;');
    expect(nginxConf).toContain('/etc/nginx/certs/tls.crt;');
    expect(nginxConf).toContain('/etc/nginx/certs/tls.key;');
    expect(nginxConf).toContain('location = /healthz');
    expect(nginxConf).toContain('return 426');
    expect(nginxConf).toContain('HTTPS_REQUIRED');
    expect(nginxConf).toContain('location /api/');
    expect(nginxConf).toContain('proxy_pass http://api:3001;');
    expect(nginxConf).toContain('proxy_set_header X-Forwarded-Proto https;');
    expect(nginxConf).toContain('client_max_body_size 25m;');

    expect(dockerfileApi).toContain('COPY --from=builder /app/dist-server ./dist-server');
    expect(dockerfileApi).toContain('COPY server/db/migrations ./server/db/migrations');
    expect(dockerfileApi).toContain('USER node');
    expect(dockerfileApi).toContain('CMD ["node", "dist-server/index.mjs"]');

    expect(dockerfileWeb).toContain('npm run build');
    expect(dockerfileWeb).toContain('nginx:');

    expect(envExample).toContain('POSTGRES_APP_USER=smartpack_app');
    expect(envExample).toContain('COOKIE_SECURE=true');
    expect(envExample).toContain('WEB_HTTPS_PORT=8443');
    expect(envExample).toContain('JWT_SECRET=');
    expect(envExample).not.toContain('Admin@123456');

    expect(deploySh).toContain('POSTGRES_ADMIN_PASSWORD');
    expect(deploySh).toContain('POSTGRES_APP_PASSWORD');
    expect(deploySh).toContain('DEFAULT_ADMIN_PASSWORD');
    expect(deploySh).toContain('JWT_SECRET');
    expect(deploySh).toContain('COOKIE_SECURE');
    expect(deploySh).toContain('tls.crt');
    expect(deploySh).toContain('https://');

    expect(gitignore).toMatch(/^release\/$/m);
    expect(gitignore).toMatch(/^\.env$/m);
  });

  it('sets transaction-local app.current_org_id in withTenantTx and rejects non-UUIDs', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    let released = false;

    const fakeClient: DbClient = {
      query: async (text, values) => {
        queries.push({ text, values });
        return { rows: [], rowCount: 0 };
      },
      release: () => {
        released = true;
      },
    };
    const fakePool: DbPool = {
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => fakeClient,
    };

    const orgId = '11111111-1111-4111-8111-111111111111';
    const val = await withTenantTx(fakePool, orgId, async (client) => {
      await client.query('SELECT 1');
      return 'ok';
    });

    expect(val).toBe('ok');
    expect(released).toBe(true);
    expect(queries[0].text).toBe('BEGIN');
    expect(queries[1]).toEqual({
      text: "SELECT set_config('app.current_org_id', $1, true)",
      values: [orgId],
    });
    expect(queries[2].text).toBe('SELECT 1');
    expect(queries[3].text).toBe('COMMIT');

    await expect(
      withTenantTx(fakePool, 'not-a-uuid', async () => 'never'),
    ).rejects.toThrow('Invalid organization_id UUID');

    queries.length = 0;
    released = false;
    await expect(
      withTenantTx(fakePool, orgId, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(released).toBe(true);
    expect(queries.map((q) => q.text)).toContain('ROLLBACK');
  });
});

const hasLivePg = Boolean(
  process.env.TEST_DATABASE_ADMIN_URL && process.env.TEST_DATABASE_URL,
);

describe.skipIf(!hasLivePg)('Live PostgreSQL RLS cross-tenant isolation e2e', () => {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? '';
  const appUrl = process.env.TEST_DATABASE_URL ?? '';
  const adminPool = createPool(adminUrl);
  const appPool = createPool(appUrl);
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    await runMigrations(adminPool);
    const env = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: appUrl,
      DATABASE_ADMIN_URL: adminUrl,
    });
    await runInitialSeed(adminPool, env);
    // Verify initial seed idempotency
    const secondSeed = await runInitialSeed(adminPool, env);
    expect(secondSeed.adminCreated).toBe(false);
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      for (const orgId of createdOrgIds) {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query('DELETE FROM kd_orders WHERE organization_id = $1', [orgId]);
        });
        await withTx(adminPool, async (client) => {
          await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
        });
      }
    }
    await appPool.end();
    await adminPool.end();
  });

  it('blocks empty org context and enforces cross-tenant read/write isolation under smartpack_app', async () => {
    const suffix = Date.now().toString();
    const orgA = await withTx(adminPool, async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id`,
        [`RLS_A_${suffix}`, 'RLS Tenant A'],
      );
      return res.rows[0].id;
    });
    const orgB = await withTx(adminPool, async (client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id`,
        [`RLS_B_${suffix}`, 'RLS Tenant B'],
      );
      return res.rows[0].id;
    });
    createdOrgIds.push(orgA, orgB);

    const orderAId = `ord-rls-a-${suffix}`;
    const orderBId = `ord-rls-b-${suffix}`;

    await withTenantTx(adminPool, orgA, async (client) => {
      await client.query(
        `INSERT INTO kd_orders (
           id, organization_id, order_no, brand_code, kd_mode, dest_country,
           vehicle_model, set_qty, etd_date, plan_status
         ) VALUES ($1, $2, $3, 'GAC_AION', 'CKD', 'SA', 'AION Y', 10, '2026-12-31', 'UNPLANNED')`,
        [orderAId, orgA, `ORD-A-${suffix}`],
      );
    });

    await withTenantTx(adminPool, orgB, async (client) => {
      await client.query(
        `INSERT INTO kd_orders (
           id, organization_id, order_no, brand_code, kd_mode, dest_country,
           vehicle_model, set_qty, etd_date, plan_status
         ) VALUES ($1, $2, $3, 'GAC_TRUMPCHI', 'SKD', 'CL', 'GS8', 8, '2026-12-31', 'UNPLANNED')`,
        [orderBId, orgB, `ORD-B-${suffix}`],
      );
    });

    // 1. Without app.current_org_id set, non-superuser smartpack_app sees 0 rows
    const noCtxRes = await appPool.query<{ id: string }>(
      'SELECT id FROM kd_orders WHERE id = ANY($1::text[])',
      [[orderAId, orderBId]],
    );
    expect(noCtxRes.rows).toHaveLength(0);

    // 2. Scoped to orgA, smartpack_app sees only orgA order and never orgB order
    const orgARows = await withTenantTx(appPool, orgA, async (client) => {
      const res = await client.query<{ id: string }>(
        'SELECT id FROM kd_orders WHERE id = ANY($1::text[])',
        [[orderAId, orderBId]],
      );
      return res.rows;
    });
    expect(orgARows.map((r) => r.id)).toEqual([orderAId]);

    // 3. Cross-tenant write attempt (inserting orgB row while session is orgA) fails RLS WITH CHECK
    await expect(
      withTenantTx(appPool, orgA, async (client) => {
        await client.query(
          `INSERT INTO kd_orders (
             id, organization_id, order_no, brand_code, kd_mode, dest_country,
             vehicle_model, set_qty, etd_date, plan_status
           ) VALUES ($1, $2, $3, 'GAC_TRUMPCHI', 'SKD', 'CL', 'GS8', 1, '2026-12-31', 'UNPLANNED')`,
          [`ord-rls-forged-${suffix}`, orgB, `ORD-FORGED-${suffix}`],
        );
      }),
    ).rejects.toThrow();
  });
});
