import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { LoadingPlanCandidate } from '../../src/smartpack/types';
import { buildApp } from '../app';
import { signAccessToken } from '../auth/jwt';
import { loadEnv } from '../config/env';
import { createWorkerPackingRunner } from '../services/packingWorker';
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

    // P1-4: certificate SAN covers the access host and HTTPS probes verify TLS.
    // Dynamic end-to-end scenarios (SAN mismatch exit code, --cacert probe without -k,
    // --connect-to for a PUBLIC_HOST-only certificate) are executed by
    // server/db/deploy-script.test.ts as part of `npm test`.
    expect(deploySh).toContain('PUBLIC_HOST');
    expect(deploySh).toContain('normalize_host');
    expect(deploySh).toContain('cert_covers_host');
    expect(deploySh).toContain('subjectAltName=${CERT_SAN}');
    expect(deploySh).toContain('DNS:localhost,IP:127.0.0.1');
    expect(deploySh).toContain('IP:${PUBLIC_HOST}');
    expect(deploySh).toContain('DNS:${PUBLIC_HOST}');
    expect(deploySh).toContain('--cacert');
    expect(deploySh).toContain('cert_is_self_signed');
    expect(deploySh).toContain('loopback-only acceptance');
    expect(deploySh).not.toContain('curl -k');
    expect(deploySh).not.toContain('-kfsS');
    expect(deploySh).not.toContain('--insecure');
    expect(deploySh).not.toContain('HOST_IP="${HOST_IP:-localhost}"');

    expect(gitignore).toMatch(/^release\/$/m);
    expect(gitignore).toMatch(/^\.env$/m);
  });

  it('aligns HTTPS redirect port with Compose mapping and hardens the Docker build context', () => {
    const compose = fs.readFileSync(path.join(ROOT_DIR, 'deploy/docker-compose.yml'), 'utf8');
    const nginxConf = fs.readFileSync(path.join(ROOT_DIR, 'deploy/nginx.conf'), 'utf8');
    const dockerfileWeb = fs.readFileSync(path.join(ROOT_DIR, 'deploy/Dockerfile.web'), 'utf8');
    const dockerignorePath = path.join(ROOT_DIR, '.dockerignore');
    expect(fs.existsSync(dockerignorePath)).toBe(true);
    const dockerignoreLines = fs
      .readFileSync(dockerignorePath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim());

    // Redirect must target the Compose-published HTTPS port (default 8443),
    // not an implicit 443 that would break the default mapping.
    expect(nginxConf).toContain(
      'return 301 https://$host:${WEB_HTTPS_PORT}$request_uri;',
    );
    expect(nginxConf).not.toContain('return 301 https://$host$request_uri;');
    expect(compose).toContain('WEB_HTTPS_PORT: ${WEB_HTTPS_PORT:-8443}');
    expect(compose).toContain('- "${WEB_HTTPS_PORT:-8443}:443"');

    // Web image renders the nginx template with WEB_HTTPS_PORT and copies only
    // what the Vite build needs instead of the whole repository context.
    expect(dockerfileWeb).toContain(
      'COPY deploy/nginx.conf /etc/nginx/templates/default.conf.template',
    );
    expect(dockerfileWeb).not.toContain('/etc/nginx/conf.d/default.conf');
    expect(dockerfileWeb).toContain('ENV WEB_HTTPS_PORT=8443');
    expect(dockerfileWeb).toContain('NGINX_ENVSUBST_FILTER="^WEB_HTTPS_PORT$"');
    expect(dockerfileWeb).toContain('COPY tsconfig.json vite.config.ts index.html ./');
    expect(dockerfileWeb).toContain('COPY public ./public');
    expect(dockerfileWeb).toContain('COPY src ./src');
    expect(dockerfileWeb).not.toContain('COPY . .');

    // Secrets, keys, release bundles and local delivery artifacts must stay
    // out of the build context and cache layers.
    expect(dockerignoreLines).toContain('.env*');
    expect(dockerignoreLines).toContain('**/.env*');
    expect(dockerignoreLines).toContain('deploy/certs');
    expect(dockerignoreLines).toContain('**/*.key');
    expect(dockerignoreLines).toContain('**/*.pem');
    expect(dockerignoreLines).toContain('**/tls.key');
    expect(dockerignoreLines).toContain('release/');
    expect(dockerignoreLines).toContain('delivery/');
    expect(dockerignoreLines).toContain('deliverables/');
    expect(dockerignoreLines).toContain('**/*.tar.gz');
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
  }, 180_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      for (const orgId of createdOrgIds) {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query('DELETE FROM esb_outbound_logs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM loading_plan_versions WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM loading_plans WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM solve_tasks WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM kd_order_items WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM loading_units WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM kd_orders WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM ocean_dest_rules WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM container_type_specs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM org_rule_configs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM audit_logs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM system_thresholds WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM users WHERE organization_id = $1', [orgId]);
        });
        await withTx(adminPool, async (client) => {
          await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
        });
      }
    }
    await appPool.end();
    await adminPool.end();
  });

  it('blocks empty org context, verifies non-superuser NOBYPASSRLS role, allows same-tenant writes, and rejects cross-tenant writes with SQLSTATE 42501', async () => {
    const roleRes = await adminPool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user OR rolname = $1',
      [new URL(appUrl).username],
    );
    const runtimeRole = roleRes.rows.find((r) => r.rolname === new URL(appUrl).username);
    expect(runtimeRole).toBeDefined();
    expect(runtimeRole?.rolsuper).toBe(false);
    expect(runtimeRole?.rolbypassrls).toBe(false);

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
    const orderASameTenantWriteId = `ord-rls-a-app-${suffix}`;
    const orderBId = `ord-rls-b-${suffix}`;

    await withTenantTx(adminPool, orgA, async (client) => {
      await client.query(
        `INSERT INTO kd_orders (
           id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
           brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
           vehicle_model, set_qty, etd_date, plan_status
         ) VALUES ($1, $2, $3, 'OB-A', 'PB-A', 'SB-A', 'GAC_AION', 'CKD', 'SA', '沙特阿拉伯', '*', 'AION Y', 10, '2026-12-31', 'UNPLANNED')`,
        [orderAId, orgA, `ORD-A-${suffix}`],
      );
    });

    await withTenantTx(adminPool, orgB, async (client) => {
      await client.query(
        `INSERT INTO kd_orders (
           id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
           brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
           vehicle_model, set_qty, etd_date, plan_status
         ) VALUES ($1, $2, $3, 'OB-B', 'PB-B', 'SB-B', 'GAC_TRUMPCHI', 'SKD', 'CL', '智利', '*', 'GS8', 8, '2026-12-31', 'UNPLANNED')`,
        [orderBId, orgB, `ORD-B-${suffix}`],
      );
    });

    // 1. Without app.current_org_id set, non-superuser runtime role sees 0 rows
    const noCtxRes = await appPool.query<{ id: string }>(
      'SELECT id FROM kd_orders WHERE id = ANY($1::text[])',
      [[orderAId, orderBId]],
    );
    expect(noCtxRes.rows).toHaveLength(0);

    // 2. Scoped to orgA, runtime role sees only orgA order and succeeds on same-tenant write
    await withTenantTx(appPool, orgA, async (client) => {
      await client.query(
        `INSERT INTO kd_orders (
           id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
           brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
           vehicle_model, set_qty, etd_date, plan_status
         ) VALUES ($1, $2, $3, 'OB-A2', 'PB-A2', 'SB-A2', 'GAC_AION', 'CKD', 'SA', '沙特阿拉伯', '*', 'AION Y', 5, '2026-12-31', 'UNPLANNED')`,
        [orderASameTenantWriteId, orgA, `ORD-A2-${suffix}`],
      );
    });

    const orgARows = await withTenantTx(appPool, orgA, async (client) => {
      const res = await client.query<{ id: string }>(
        'SELECT id FROM kd_orders WHERE id = ANY($1::text[])',
        [[orderAId, orderASameTenantWriteId, orderBId]],
      );
      return res.rows;
    });
    expect(new Set(orgARows.map((r) => r.id))).toEqual(new Set([orderAId, orderASameTenantWriteId]));

    // 3. Cross-tenant write attempt (inserting orgB row while session is orgA) fails RLS WITH CHECK with SQLSTATE 42501
    let rlsErr: unknown = null;
    try {
      await withTenantTx(appPool, orgA, async (client) => {
        await client.query(
          `INSERT INTO kd_orders (
             id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
             brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
             vehicle_model, set_qty, etd_date, plan_status
           ) VALUES ($1, $2, $3, 'OB-F', 'PB-F', 'SB-F', 'GAC_TRUMPCHI', 'SKD', 'CL', '智利', '*', 'GS8', 1, '2026-12-31', 'UNPLANNED')`,
          [`ord-rls-forged-${suffix}`, orgB, `ORD-FORGED-${suffix}`],
        );
      });
    } catch (err) {
      rlsErr = err;
    }
    expect(rlsErr).toBeTruthy();
    expect((rlsErr as { code?: string }).code).toBe('42501');
  });

  it('preserves committed plan version and layout after two-window 409 conflict and 422 hard-constraint rejection in live PostgreSQL', async () => {
    const suffix = `${Date.now()}-lock`;
    const orgId = await withTx(adminPool, async (client) => {
      const res = await client.query<{ id: string }>(
        'INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id',
        [`RLS_LOCK_${suffix}`, 'RLS Lock Org'],
      );
      return res.rows[0].id;
    });
    createdOrgIds.push(orgId);

    const plannerId = await withTenantTx(adminPool, orgId, async (client) => {
      await client.query(
        'INSERT INTO system_thresholds (organization_id, solve_timeout_sec) VALUES ($1, 30) ON CONFLICT (organization_id) DO NOTHING',
        [orgId],
      );
      for (const c of SEED_CONTAINERS) {
        await client.query(
          `INSERT INTO container_type_specs (organization_id, code, spec_json)
           VALUES ($1, $2, $3::jsonb) ON CONFLICT (organization_id, code) DO NOTHING`,
          [orgId, c.code, JSON.stringify(c)],
        );
      }
      for (const r of SEED_OCEAN_RULES) {
        await client.query(
          `INSERT INTO ocean_dest_rules (id, organization_id, dest_country, shipping_line, container_code, rule_json)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          [`${orgId}:${r.id}`, orgId, r.destCountry, r.shippingLine, r.containerCode, JSON.stringify(r)],
        );
      }
      await client.query(
        `INSERT INTO org_rule_configs (organization_id, loading_rule_json, repack_config_json)
         VALUES ($1, $2::jsonb, $3::jsonb) ON CONFLICT (organization_id) DO NOTHING`,
        [orgId, JSON.stringify(SEED_LOADING_RULE), JSON.stringify(SEED_REPACK_CONFIG)],
      );

      const uRes = await client.query<{ id: string }>(
        `INSERT INTO users (
           organization_id, username, display_name, password_hash,
           role_code, allowed_brands, status, must_change_password
         ) VALUES ($1, $2, '锁测试计划员', 'scrypt$test$00', 'LOAD_PLANNER', ARRAY['GAC_AION']::TEXT[], 'ACTIVE', FALSE)
         RETURNING id`,
        [orgId, `planner_lock_${suffix}`],
      );

      const oid = `${orgId}:ord-1`;
      const uid = `${orgId}:unit-1`;
      await client.query(
        `INSERT INTO kd_orders (
           id, organization_id, order_no, order_batch_no, prod_batch_no, ship_batch_no,
           brand_code, kd_mode, dest_country, dest_country_name, shipping_line,
           vehicle_model, set_qty, etd_date, plan_status
         ) VALUES ($1,$2,$3,'OB-L','PB-L','SB-L','GAC_AION','SKD','KH','柬埔寨','*','AION Y',10,'2026-12-30','UNPLANNED')`,
        [oid, orgId, `PG-LOCK-${suffix}`],
      );
      await client.query(
        `INSERT INTO loading_units (
           id, organization_id, order_id, order_no, brand_code, unit_code, unit_name,
           part_summary, length_mm, width_mm, height_mm, gross_weight_kg,
           bearing_level, bearing_source, allow_yaw_90, allow_side_lying, load_priority, is_hazmat
         ) VALUES ($1,$2,$3,$4,'GAC_AION','PLT-LOCK-1','标准托盘','部件',1200,1000,900,800,'A','MANUAL',TRUE,FALSE,1,FALSE)`,
        [uid, orgId, oid, `PG-LOCK-${suffix}`],
      );
      await client.query(
        `INSERT INTO kd_order_items (
           id, organization_id, order_id, brand_code, line_no, part_no, part_name,
           req_qty, packed_qty, pallet_no, loading_unit_id, with_rack_flag, bearing_level, is_hazmat
         ) VALUES ($1,$2,$3,'GAC_AION','10','PLT-LOCK-1','标准托盘',1,1,'PLT-LOCK-1',$4,FALSE,'A',FALSE)`,
        [`${orgId}:item-1`, orgId, oid, uid],
      );
      return uRes.rows[0].id;
    });

    const env = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: appUrl,
      DATABASE_ADMIN_URL: adminUrl,
    });
    const plannerToken = await signAccessToken(
      { sub: plannerId, orgId, role: 'LOAD_PLANNER', username: `planner_lock_${suffix}` },
      env.JWT_SECRET,
    );

    const app = await buildApp({
      env,
      pool: appPool,
      logger: false,
      packingRunner: createWorkerPackingRunner(),
    });
    try {
      const solveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/plans/solve',
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: { orderIds: [`${orgId}:ord-1`], strategy: DEFAULT_STRATEGY },
      });
      expect(solveRes.statusCode).toBe(201);
      const plan = (solveRes.json().plans as LoadingPlanCandidate[])[0];
      expect(plan.version).toBe(1);

      const c0 = plan.containers[0];
      const p0 = c0.placements[0];
      const makeDraftPayload = (posXMm: number, expectedVersion: number) => ({
        expectedVersion,
        containers: [
          {
            id: c0.id,
            containerCode: c0.containerCode,
            placements: [
              {
                unitId: p0.unitId,
                posXMm,
                posYMm: p0.posYMm,
                posZMm: 0,
                rotated90: p0.rotated90,
                pinned: false,
              },
            ],
          },
        ],
      });

      // Window A saves v1 -> v2
      const winARes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: makeDraftPayload(p0.posXMm + 100, 1),
      });
      expect(winARes.statusCode).toBe(200);
      const v2Plan = winARes.json().plan as LoadingPlanCandidate;
      expect(v2Plan.version).toBe(2);
      const committedX = v2Plan.containers[0].placements[0].posXMm;

      // Window B submits stale expectedVersion = 1 -> 409 OPTIMISTIC_LOCK_CONFLICT
      const winBRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: makeDraftPayload(p0.posXMm + 300, 1),
      });
      expect(winBRes.statusCode).toBe(409);
      expect(winBRes.json().error.code).toBe('OPTIMISTIC_LOCK_CONFLICT');

      // Tighten container maxPayloadKg below 800 kg so draft save fails hard constraint -> 422 HARD_CONSTRAINT_FAILED
      const tightenedSpec = {
        ...SEED_CONTAINERS.find((c) => c.code === c0.containerCode)!,
        maxPayloadKg: 500,
      };
      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query(
          'UPDATE container_type_specs SET spec_json = $1::jsonb WHERE organization_id = $2 AND code = $3',
          [JSON.stringify(tightenedSpec), orgId, c0.containerCode],
        );
      });

      const hardFailRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/plans/${plan.id}/draft`,
        headers: { authorization: `Bearer ${plannerToken}` },
        payload: makeDraftPayload(committedX + 50, 2),
      });
      expect(hardFailRes.statusCode).toBe(422);
      expect(hardFailRes.json().error.code).toBe('HARD_CONSTRAINT_FAILED');

      // Query PostgreSQL directly: version must remain 2 and posXMm must remain committedX
      const dbPlan = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{
          version: number;
          containers_json: Array<{ placements: Array<{ posXMm: number }> }>;
        }>('SELECT version, containers_json FROM loading_plans WHERE id = $1', [plan.id]);
        return res.rows[0];
      });
      expect(dbPlan.version).toBe(2);
      expect(dbPlan.containers_json[0].placements[0].posXMm).toBe(committedX);
    } finally {
      await app.close();
    }
  }, 180_000);
});
