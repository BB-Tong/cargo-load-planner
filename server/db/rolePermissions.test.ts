import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { TABLE_PERMISSIONS, initializeRole, parseRuntimeIdentity, quoteIdent, type RuntimeIdentity } from './initializeRole';
import { runMigrations } from './migrate';
import { resolveLivePgFull } from './livePgGuard';
import { createPool, type DbClient, type DbPool, type QueryResultLike } from './pool';
import { captureAuthorizationSnapshot, diffSnapshots, inspectAuthorizationDrift } from './authorization';

/**
 * Independent expected matrix transcribed from approved design C10.
 * It deliberately does not derive expectations from TABLE_PERMISSIONS.
 */
const EXPECTED_TABLE_PERMISSIONS = {
  organizations: ['SELECT'],
  users: ['SELECT', 'INSERT', 'UPDATE'],
  auth_refresh_tokens: ['SELECT', 'INSERT', 'UPDATE'],
  system_thresholds: ['SELECT', 'INSERT', 'UPDATE'],
  audit_logs: ['SELECT', 'INSERT'],
  container_type_specs: ['SELECT', 'UPDATE'],
  part_loading_attrs: ['SELECT', 'INSERT', 'UPDATE'],
  ocean_dest_rules: ['SELECT', 'INSERT', 'UPDATE'],
  org_rule_configs: ['SELECT', 'UPDATE'],
  kd_orders: ['SELECT', 'INSERT', 'UPDATE'],
  kd_order_items: ['SELECT', 'INSERT', 'UPDATE'],
  loading_units: ['SELECT', 'INSERT', 'UPDATE'],
  solve_tasks: ['SELECT', 'INSERT', 'UPDATE'],
  loading_plans: ['SELECT', 'INSERT', 'UPDATE'],
  loading_plan_versions: ['SELECT', 'INSERT', 'DELETE'],
  inbound_logs: ['SELECT', 'INSERT'],
  esb_outbound_logs: ['SELECT', 'INSERT'],
  actual_loading_records: ['SELECT', 'INSERT'],
} as const;

const ALL_OPERATIONS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const;
const LEGACY_0001_SHA256 = 'bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45';

describe('formal role initialization safety', () => {
  it('isolates immutable legacy authorization with a savepoint rather than cross-session difference revocation', () => {
    const source = fs.readFileSync('server/db/migrate.ts', 'utf8');
    expect(source).toContain('SAVEPOINT legacy_authorization');
    expect(source).toContain('ROLLBACK TO SAVEPOINT legacy_authorization');
    expect(fs.readFileSync('server/db/initializeRole.ts', 'utf8')).not.toContain('REVOKE ${row.privilege}');
    expect(fs.readFileSync('server/db/authorization.ts', 'utf8')).not.toMatch(/\bREVOKE\b/);
  });
  it('keeps the immutable 0001 migration byte-identical to the approved baseline', () => {
    const bytes = fs.readFileSync('server/db/migrations/0001_init.sql');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(LEGACY_0001_SHA256);
    expect(bytes.length).toBe(17715);
    expect(bytes[bytes.length - 1]).toBe(10);
  });
  it('does not reset an existing cluster identity or grant future objects', () => {
    const sql = fs.readFileSync('deploy/postgres-init.sql', 'utf8');
    expect(sql).not.toMatch(/ALTER ROLE/i);
    expect(sql).not.toMatch(/ALTER DEFAULT PRIVILEGES/i);
    expect(sql).not.toMatch(/ON ALL (TABLES|SEQUENCES)/i);
  });
  it('uses formal initialization and different runtime credentials in the CI job', () => {
    const workflow = fs.readFileSync('.github/workflows/deploy.yml', 'utf8');
    expect(workflow).not.toMatch(/CREATE ROLE|GRANT .* ON|ALTER DEFAULT PRIVILEGES/);
    expect(workflow).toContain('npm run db:migrate -- --initialize-role');
    expect(workflow).not.toContain('DATABASE_URL="$TEST_DATABASE_ADMIN_URL"');
    expect(workflow).toContain('DATABASE_URL="$TEST_DATABASE_URL"');
  });
  it('keeps formal empty-database initialization in source CLI and Compose without expanding the API runner', () => {
    const dockerfile = fs.readFileSync('deploy/Dockerfile.api', 'utf8');
    expect(dockerfile).toContain('COPY --from=builder /app/dist-server ./dist-server');
    expect(dockerfile).toContain('COPY server/db/migrations ./server/db/migrations');
    expect(dockerfile).not.toMatch(/initialize-role|postgres-init\.sql|server\/db\/migrate|tsx/);
    const initSql = fs.readFileSync('deploy/postgres-init.sql', 'utf8');
    expect(initSql).toContain('Existing runtime identity requires dedicated ownership verification');
    expect(initSql).toContain('Runtime identity is not dedicated and restricted');
    expect(initSql).not.toMatch(/ALTER ROLE/i);
    const compose = fs.readFileSync('deploy/docker-compose.yml', 'utf8');
    expect(compose).toContain('./postgres-init.sql:/docker-entrypoint-initdb.d/01-postgres-init.sql:ro');
    const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    expect(packageJson.scripts['db:migrate']).toBe('tsx server/db/migrate.ts');
  });
});

describe('explicit identity configuration', () => {
  const adminUrl = 'postgres://administrator:synthetic@127.0.0.1:5432/test';
  it('decodes identity and rejects same identity, other databases and malformed configuration without leaking credentials', () => {
    expect(parseRuntimeIdentity({ adminUrl, appUrl: 'postgres://app%5Fcustom:synthetic@127.0.0.1:5432/test' }).user).toBe('app_custom');
    for (const appUrl of [adminUrl, 'postgres://runtime:synthetic@127.0.0.1:5432/other', 'malformed-secret']) {
      try {
        parseRuntimeIdentity({ adminUrl, appUrl });
        throw new Error('accepted invalid identity');
      } catch (error) {
        expect(String(error)).toContain('Invalid database identity configuration');
        expect(String(error)).not.toContain('synthetic');
        expect(String(error)).not.toContain('malformed-secret');
      }
    }
  });
  it('matches the approved 46 allowed and 26 denied table operations with an independent expectation', () => {
    expect(TABLE_PERMISSIONS).toEqual(EXPECTED_TABLE_PERMISSIONS);
    expect(Object.keys(EXPECTED_TABLE_PERMISSIONS)).toHaveLength(18);
    const allowed = Object.values(EXPECTED_TABLE_PERMISSIONS).flat();
    expect(allowed).toHaveLength(46);
    expect(Object.keys(EXPECTED_TABLE_PERMISSIONS).length * ALL_OPERATIONS.length - allowed.length).toBe(26);
  });
});

const livePg = resolveLivePgFull();

type PgPool = ReturnType<typeof createPool>;
type PgClient = PoolClient;

const CLEANUP_BACKEND_DRAIN_TIMEOUT_MS = 5_000;
const CLEANUP_BACKEND_POLL_INTERVAL_MS = 25;
const unexpectedConnectionErrors: string[] = [];
const managedPools = new Set<{ pool: PgPool; database: string }>();
let managedPoolSequence = 0;

function safeDatabaseName(connectionString: string): string {
  try {
    return decodeURIComponent(new URL(connectionString).pathname.replace(/^\//, '')) || 'unknown';
  } catch {
    return 'unknown';
  }
}

function isClientEnding(client: unknown): boolean {
  return Boolean(
    client && typeof client === 'object' && (client as { _ending?: unknown })._ending === true,
  );
}

function isExpectedCleanupTermination(
  pool: PgPool | undefined,
  error: unknown,
  client?: unknown,
): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== '57P01') return false;
  return Boolean(pool?.ending) || isClientEnding(client);
}

function connectionErrorSummary(error: unknown): string {
  if (error && typeof error === 'object') {
    const entry = error as { code?: unknown; severity?: unknown; routine?: unknown; message?: unknown };
    return [entry.code, entry.severity, entry.routine, entry.message]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join(' | ');
  }
  return String(error);
}

function recordUnexpectedConnectionError(scope: string, error: unknown): void {
  const summary = `${scope}: ${connectionErrorSummary(error)}`;
  unexpectedConnectionErrors.push(summary);
  console.error(`[rolePermissions.test] unexpected connection error (${summary})`);
}

function createManagedPool(connectionString: string): PgPool {
  const pool = createPool(connectionString);
  const database = safeDatabaseName(connectionString);
  const scope = `pool#${++managedPoolSequence}(${database})`;
  managedPools.add({ pool, database });
  pool.on('error', (error, client) => {
    if (isExpectedCleanupTermination(pool, error, client)) return;
    recordUnexpectedConnectionError(scope, error);
  });
  return pool;
}

function trackClient(client: PgClient, scope: string, pool?: PgPool): PgClient {
  client.on('error', (error) => {
    if (isExpectedCleanupTermination(pool, error, client)) return;
    recordUnexpectedConnectionError(`client(${scope})`, error);
  });
  return client;
}

async function connectTrackedClient(pool: PgPool, scope: string): Promise<PgClient> {
  return trackClient(await pool.connect(), scope, pool);
}

async function endManagedPoolsForDatabase(database: string): Promise<void> {
  for (const entry of [...managedPools]) {
    if (entry.database !== database || entry.pool.ending) continue;
    await entry.pool.end().catch(() => {});
  }
}

async function waitForDatabaseBackendsToExit(
  admin: PgPool,
  database: string,
  timeoutMs: number,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await admin.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [database],
    ).catch(() => ({ rows: [{ count: '0' }] }));
    const remaining = Number(res.rows[0]?.count ?? '0');
    if (remaining === 0 || !Number.isFinite(remaining) || Date.now() >= deadline) {
      return Number.isFinite(remaining) ? remaining : 0;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, CLEANUP_BACKEND_POLL_INTERVAL_MS);
    });
  }
}

interface IsolatedDatabase {
  database: string;
  databaseOid: string;
  adminUrl: string;
  owner: PgPool;
  runtimeRole: string;
  runtimePassword: string;
  runtimeUrl: string;
  identity: RuntimeIdentity;
}

function makeRuntimeUrl(adminUrl: string, user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  return url.toString();
}

function adminRoleName(adminUrl: string): string {
  return decodeURIComponent(new URL(adminUrl).username);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function ensureDefaultRoleAbsent(admin: PgPool): Promise<void> {
  const res = await admin.query<{ purpose: string | null }>(
    "SELECT shobj_description(oid, 'pg_authid') AS purpose FROM pg_roles WHERE rolname = 'smartpack_app'",
  );
  if (res.rows.length > 0) {
    throw new Error(
      'Isolated test refuses to operate on a pre-existing cluster account named smartpack_app; use a fresh isolated cluster.',
    );
  }
}

async function createIsolatedDatabase(admin: PgPool, prefix: string, databaseOwner?: string): Promise<IsolatedDatabase> {
  const database = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const adminUrl = new URL(livePg.adminUrl);
  adminUrl.pathname = `/${database}`;
  const ownerClause = databaseOwner ? ` OWNER ${quoteIdent(databaseOwner)}` : '';
  await admin.query(`CREATE DATABASE ${quoteIdent(database)}${ownerClause}`);
  const owner = createManagedPool(adminUrl.toString());
  const oidRow = (await owner.query<{ oid: string }>(
    'SELECT oid::text AS oid FROM pg_database WHERE datname = current_database()',
  )).rows[0];
  if (!oidRow) throw new Error('Isolated database OID unavailable.');
  const suffix = randomUUID().replaceAll('-', '');
  const runtimeRole = `${prefix}_rt_${suffix}`;
  const runtimePassword = `pw_${randomUUID().replaceAll('-', '')}`;
  const runtimeUrl = makeRuntimeUrl(adminUrl.toString(), runtimeRole, runtimePassword);
  return {
    database,
    databaseOid: oidRow.oid,
    adminUrl: adminUrl.toString(),
    owner,
    runtimeRole,
    runtimePassword,
    runtimeUrl,
    identity: { adminUrl: adminUrl.toString(), appUrl: runtimeUrl },
  };
}

async function cleanupIsolated(
  admin: PgPool,
  isolated: IsolatedDatabase,
  runtimeRoles: readonly string[],
  fixtureRoles: readonly string[] = [],
): Promise<void> {
  await endManagedPoolsForDatabase(isolated.database);
  if (!isolated.owner.ending) {
    await isolated.owner.end().catch(() => {});
  }
  const remaining = await waitForDatabaseBackendsToExit(
    admin,
    isolated.database,
    CLEANUP_BACKEND_DRAIN_TIMEOUT_MS,
  );
  if (remaining > 0) {
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [isolated.database],
    ).catch(() => {});
    await waitForDatabaseBackendsToExit(admin, isolated.database, CLEANUP_BACKEND_DRAIN_TIMEOUT_MS);
  }
  await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(isolated.database)}`).catch(() => {});
  for (const role of fixtureRoles) {
    await admin.query(`DROP ROLE IF EXISTS ${quoteIdent(role)}`).catch(() => {});
  }
  for (const role of runtimeRoles) {
    const res = await admin.query<{ purpose: string | null }>(
      "SELECT shobj_description(oid, 'pg_authid') AS purpose FROM pg_roles WHERE rolname = $1",
      [role],
    ).catch(() => ({ rows: [] as { purpose: string | null }[] }));
    if (res.rows.length > 0 && res.rows[0].purpose === `smartpack-runtime:${isolated.databaseOid}`) {
      await admin.query(`DROP ROLE ${quoteIdent(role)}`).catch(() => {});
    }
  }
}

async function snapshotFor(owner: PgPool, roles: readonly string[]): Promise<string[]> {
  const client = await connectTrackedClient(owner, 'snapshotFor');
  try {
    return await captureAuthorizationSnapshot(client, { monitoredRoles: roles });
  } finally {
    client.release();
  }
}

function wrapPool(
  inner: PgPool,
  intercept: (
    sql: string,
    values: unknown[] | undefined,
    proceed: () => Promise<QueryResultLike<Record<string, unknown>>>,
  ) => Promise<QueryResultLike<Record<string, unknown>>>,
): DbPool {
  const innerDb: DbPool = inner;
  return {
    query: <T = Record<string, unknown>>(text: string, values?: unknown[]) => innerDb.query<T>(text, values),
    async connect(): Promise<DbClient> {
      const base = trackClient(await inner.connect(), 'wrapPool', inner);
      return {
        async query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResultLike<T>> {
          const result = await intercept(text, values, () => base.query<Record<string, unknown>>(text, values));
          return result as QueryResultLike<T>;
        },
        release() {
          base.release();
        },
      };
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function assertMatrixForRuntime(
  adminPool: PgPool,
  runtimePool: PgPool,
  role: string,
  databaseName: string,
): Promise<void> {
  for (const [table, allowed] of Object.entries(EXPECTED_TABLE_PERMISSIONS)) {
    const column = (await adminPool.query<{ name: string }>(
      'SELECT attname AS name FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum LIMIT 1',
      [`public.${table}`],
    )).rows[0]!.name;
    const target = `public.${quoteIdent(table)}`;
    const statements = {
      SELECT: `SELECT * FROM ${target} LIMIT 0`,
      INSERT: `EXPLAIN INSERT INTO ${target} DEFAULT VALUES RETURNING *`,
      UPDATE: `EXPLAIN UPDATE ${target} SET ${quoteIdent(column)} = ${quoteIdent(column)} WHERE false RETURNING *`,
      DELETE: `EXPLAIN DELETE FROM ${target} WHERE false RETURNING *`,
    };
    for (const [operation, statement] of Object.entries(statements)) {
      const expected = (allowed as readonly string[]).includes(operation);
      const actual = await runtimePool.query<{ permitted: boolean }>(
        'SELECT has_table_privilege(current_user, $1, $2) AS permitted',
        [`public.${table}`, operation],
      );
      expect(actual.rows[0]?.permitted, `${role} ${table} ${operation}`).toBe(expected);
      if (expected) {
        await expect(runtimePool.query(statement), `${role} ${table} ${operation}`).resolves.toBeDefined();
      } else {
        await expect(runtimePool.query(statement), `${role} ${table} ${operation}`).rejects.toMatchObject({ code: '42501' });
      }
    }
    for (const forbidden of ['TRUNCATE', 'REFERENCES', 'TRIGGER']) {
      const denied = await runtimePool.query<{ permitted: boolean }>(
        'SELECT has_table_privilege(current_user, $1, $2) AS permitted',
        [`public.${table}`, forbidden],
      );
      expect(denied.rows[0]?.permitted, `${role} ${table} ${forbidden}`).toBe(false);
    }
  }
  await expect(runtimePool.query('SELECT * FROM public.schema_migrations')).rejects.toMatchObject({ code: '42501' });
  const privileges = await runtimePool.query<{ create: boolean; temp: boolean }>(
    "SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS create, has_database_privilege(current_user, current_database(), 'TEMP') AS temp",
  );
  expect(privileges.rows[0]?.create).toBe(false);
  expect(privileges.rows[0]?.temp).toBe(true);
  const schemaCreate = await runtimePool.query<{ allowed: boolean }>(
    "SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS allowed",
  );
  expect(schemaCreate.rows[0]?.allowed).toBe(false);
  const access = await runtimePool.query<{ connect: boolean; usage: boolean }>(`
    SELECT has_database_privilege(current_user, current_database(), 'CONNECT') AS connect,
      has_schema_privilege(current_user, 'public', 'USAGE') AS usage
  `);
  expect(access.rows[0]?.connect).toBe(true);
  expect(access.rows[0]?.usage).toBe(true);
  await expect(runtimePool.query('SELECT gen_random_uuid() AS id')).resolves.toBeDefined();
  const directAccess = await adminPool.query<{ con: boolean; usage: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a
      WHERE d.datname = $1 AND pg_get_userbyid(a.grantee) = $2 AND a.privilege_type = 'CONNECT'
    ) AS con,
    EXISTS (
      SELECT 1 FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
      WHERE n.nspname = 'public' AND pg_get_userbyid(a.grantee) = $2 AND a.privilege_type = 'USAGE'
    ) AS usage
  `, [databaseName, role]);
  expect(directAccess.rows[0]?.con).toBe(true);
  expect(directAccess.rows[0]?.usage).toBe(true);
  const directTemp = await adminPool.query(
    `SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a
     WHERE d.datname = $1 AND pg_get_userbyid(a.grantee) = $2 AND a.privilege_type IN ('TEMP', 'TEMPORARY')`,
    [databaseName, role],
  );
  expect(directTemp.rows).toEqual([]);
}

async function assertMatrixForRole(
  isolated: IsolatedDatabase,
  role: string,
  runtimeUrl: string,
): Promise<void> {
  const runtimePool = createManagedPool(runtimeUrl);
  try {
    await assertMatrixForRuntime(isolated.owner, runtimePool, role, isolated.database);
  } finally {
    await runtimePool.end();
  }
}

async function assertFutureObjectsDenied(isolated: IsolatedDatabase, runtimeUrl: string): Promise<void> {
  await isolated.owner.query('CREATE TABLE public.closure_future (id integer)');
  await isolated.owner.query('CREATE SEQUENCE public.closure_future_seq');
  const runtimePool = createManagedPool(runtimeUrl);
  try {
    await expect(runtimePool.query('SELECT * FROM public.closure_future')).rejects.toMatchObject({ code: '42501' });
    await expect(runtimePool.query('SELECT * FROM public.schema_migrations')).rejects.toMatchObject({ code: '42501' });
    await expect(runtimePool.query("SELECT nextval('public.closure_future_seq')")).rejects.toMatchObject({ code: '42501' });
  } finally {
    await runtimePool.end();
  }
  const defaultAcl = await isolated.owner.query(
    `SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
     WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)`,
    [new URL(runtimeUrl).username],
  );
  expect(defaultAcl.rows).toEqual([]);
  expect(isolated.databaseOid).toBeTruthy();
}

describe.skipIf(!livePg.enabled)('formal runtime effective privileges', () => {
  afterAll(() => {
    expect(
      unexpectedConnectionErrors,
      'unexpected connection errors observed during live PostgreSQL tests',
    ).toEqual([]);
  });

  it('compensates immutable legacy grants with default and custom roles coexisting, leaving sentinel and future objects private', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_coexist');
    const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    const defaultUrl = makeRuntimeUrl(isolated.adminUrl, 'smartpack_app', defaultPassword);
    const defaultIdentity: RuntimeIdentity = { adminUrl: isolated.adminUrl, appUrl: defaultUrl };
    try {
      await ensureDefaultRoleAbsent(admin);
      const owner = isolated.owner;
      const customUrl = new URL(isolated.runtimeUrl);
      const defaultUrlObj = new URL(defaultUrl);
      const customIdentity = isolated.identity;

      for (const migrateOnBoot of ['true', 'false']) {
        for (const entry of ['server/index.ts', 'server/db/migrate.ts']) {
          const rejected = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', entry, ...(migrateOnBoot === 'false' && entry.endsWith('migrate.ts') ? ['--down', '0001_init'] : [])], {
            encoding: 'utf8', timeout: 15000,
            env: { PATH: process.env.PATH, NODE_ENV: 'test', AUTO_MIGRATE_ON_BOOT: migrateOnBoot,
              DATABASE_ADMIN_URL: isolated.adminUrl, DATABASE_URL: isolated.adminUrl },
          });
          expect(rejected.status, entry).toBe(1);
          expect(rejected.stdout + rejected.stderr).toContain('Invalid database identity configuration');
          expect(rejected.stdout + rejected.stderr).not.toContain(decodeURIComponent(new URL(isolated.adminUrl).password));
          expect((await owner.query("SELECT to_regclass('public.schema_migrations') AS object")).rows[0]?.object).toBeNull();
        }
      }
      await owner.query('CREATE TABLE public.closure_sentinel (id integer)');
      await initializeRole(owner, defaultIdentity);
      await initializeRole(owner, customIdentity);
      const defaultPool = createManagedPool(defaultUrl);
      try {
        await expect(runMigrations(owner, customIdentity)).resolves.toContain('0001_init.sql');
        // The default role existed during 0001; the legacy broad grant block was reverted by savepoint.
        await expect(defaultPool.query('SELECT * FROM public.audit_logs')).rejects.toMatchObject({ code: '42501' });
        await expect(defaultPool.query('SELECT * FROM public.closure_sentinel')).rejects.toMatchObject({ code: '42501' });
      } finally {
        await defaultPool.end();
      }
      await expect(runMigrations(owner, defaultIdentity)).resolves.toEqual([]);
      await owner.query('ALTER TABLE public.audit_logs OWNER TO smartpack_app');
      await expect(runMigrations(owner, customIdentity)).resolves.toEqual([]);
      await expect(runMigrations(owner, defaultIdentity)).rejects.toThrow('dedicated restricted identity');
      await owner.query(`ALTER TABLE public.audit_logs OWNER TO ${quoteIdent(decodeURIComponent(new URL(isolated.adminUrl).username))}`);
      await expect(runMigrations(owner, defaultIdentity)).resolves.toEqual([]);

      const snapshot = async () => (await owner.query(`SELECT relname, relacl::text AS relacl FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY relname`)).rows;
      const before = await snapshot();
      const failingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'closure-a-migration-'));
      try {
        fs.writeFileSync(path.join(failingDir, '0002_closure_failure.sql'),
          `CREATE TABLE public.closure_failed (id integer); ALTER TABLE public.audit_logs OWNER TO ${quoteIdent(customUrl.username)};`);
        await expect(runMigrations(owner, customIdentity, failingDir)).rejects.toThrow('dedicated restricted identity');
        expect((await owner.query("SELECT to_regclass('public.closure_failed') AS object")).rows[0]?.object).toBeNull();
        expect((await owner.query("SELECT version FROM schema_migrations WHERE version = '0002_closure_failure.sql'")).rows).toEqual([]);
        expect(await snapshot()).toEqual(before);
      } finally { fs.rmSync(failingDir, { recursive: true, force: true }); }

      const insufficient = createManagedPool(defaultUrl);
      try {
        await expect(runMigrations(insufficient, { adminUrl: defaultUrl, appUrl: customUrl.toString() }))
          .rejects.toThrow(/permission denied|grant authority/);
        expect(await snapshot()).toEqual(before);
      } finally { await insufficient.end(); }

      await expect(runMigrations(owner, customIdentity)).resolves.toEqual([]);
      expect(await snapshot()).toEqual(before);
      await owner.query('CREATE TABLE public.closure_future (id integer)');
      for (const url of [customUrl.toString(), defaultUrl]) {
        const pool = createManagedPool(url);
        try {
          for (const table of ['closure_sentinel', 'closure_future', 'schema_migrations']) {
            await expect(pool.query(`SELECT * FROM public.${quoteIdent(table)}`)).rejects.toMatchObject({ code: '42501' });
          }
        } finally { await pool.end(); }
      }
      const defaultAcl = await owner.query(`SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE a.grantee IN (SELECT oid FROM pg_roles WHERE rolname = ANY($1::text[]))`,
      [[customUrl.username, defaultUrlObj.username]]);
      expect(defaultAcl.rows).toEqual([]);

      const preSync = await snapshotFor(owner, [isolated.runtimeRole, defaultUrlObj.username, 'smartpack_app', decodeURIComponent(new URL(isolated.adminUrl).username)]);
      await expect(initializeRole(owner, { ...customIdentity, appUrl: customUrl.toString().replace(customUrl.password, 'wrong-password') })).rejects.toThrow('initialization failed');
      const oldPasswordPool = createManagedPool(customUrl.toString());
      try {
        await expect(oldPasswordPool.query('SELECT 1')).resolves.toBeDefined();
      } finally {
        await oldPasswordPool.end();
      }
      await expect(runMigrations(owner, { adminUrl: customUrl.toString(), appUrl: defaultUrl.toString() })).rejects.toThrow('connection verification failed');
      expect(await snapshot()).toEqual(expect.arrayContaining(before));
      expect(await snapshotFor(owner, [isolated.runtimeRole, defaultUrlObj.username, 'smartpack_app', decodeURIComponent(new URL(isolated.adminUrl).username)])).toEqual(preSync);
    } finally {
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole, 'smartpack_app']);
      await admin.end();
    }
  }, 30_000);

  it('verifies the exact 46/26 matrix independently for default and non-default roles with future objects denied', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    try {
      // Default role name.
      await ensureDefaultRoleAbsent(admin);
      const defaultDb = await createIsolatedDatabase(admin, 'closure_a_default_matrix');
      const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
      const defaultUrl = makeRuntimeUrl(defaultDb.adminUrl, 'smartpack_app', defaultPassword);
      const defaultIdentity: RuntimeIdentity = { adminUrl: defaultDb.adminUrl, appUrl: defaultUrl };
      try {
        await initializeRole(defaultDb.owner, defaultIdentity);
        await expect(runMigrations(defaultDb.owner, defaultIdentity)).resolves.toContain('0001_init.sql');
        await assertMatrixForRole(defaultDb, 'smartpack_app', defaultUrl);
        await assertFutureObjectsDenied(defaultDb, defaultUrl);
        const client = await connectTrackedClient(defaultDb.owner, 'default-matrix-drift');
        try {
          const report = await inspectAuthorizationDrift(client, 'smartpack_app');
          expect(report.dangerous).toEqual([]);
          expect(report.baseline.some((finding) => finding.object.startsWith('database:') && /TEMP/.test(finding.privilege) && finding.source === 'public-default')).toBe(true);
        } finally { client.release(); }
      } finally {
        await cleanupIsolated(admin, defaultDb, ['smartpack_app']);
      }

      // Non-default role name in a separate database.
      const customDb = await createIsolatedDatabase(admin, 'closure_a_custom_matrix');
      try {
        await initializeRole(customDb.owner, customDb.identity);
        await expect(runMigrations(customDb.owner, customDb.identity)).resolves.toContain('0001_init.sql');
        await assertMatrixForRole(customDb, customDb.runtimeRole, customDb.runtimeUrl);
        await assertFutureObjectsDenied(customDb, customDb.runtimeUrl);
      } finally {
        await cleanupIsolated(admin, customDb, [customDb.runtimeRole]);
      }
    } finally {
      await admin.end();
    }
  }, 30_000);

  it('checks the configured live TEST_DATABASE_URL runtime against the independent 46/26 matrix', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const runtime = createManagedPool(livePg.appUrl);
    try {
      const identity = (await runtime.query<{ role: string; database: string }>(
        'SELECT current_user AS role, current_database() AS database',
      )).rows[0]!;
      await assertMatrixForRuntime(admin, runtime, identity.role, identity.database);
      await expect(runtime.query('SELECT * FROM public.schema_migrations')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await runtime.end();
      await admin.end();
    }
  }, 30_000);

  it('preserves external authorization while isolating the 0001 tail with a real second connection and barriers', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_conc_ok');
    const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    const defaultUrl = makeRuntimeUrl(isolated.adminUrl, 'smartpack_app', defaultPassword);
    const defaultIdentity: RuntimeIdentity = { adminUrl: isolated.adminUrl, appUrl: defaultUrl };
    const externalRole = `closure_a_ext_${randomUUID().replaceAll('-', '')}`;
    const logs: string[] = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
    try {
      await ensureDefaultRoleAbsent(admin);
      await admin.query(`CREATE ROLE ${quoteIdent(externalRole)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      await isolated.owner.query('CREATE TABLE public.closure_sentinel (id integer)');
      await initializeRole(isolated.owner, defaultIdentity);

      const snapshotGate = deferred();
      const snapshotRelease = deferred();
      const rollbackGate = deferred();
      const rollbackRelease = deferred();
      let blockedSnapshot = false;
      const wrapped = wrapPool(isolated.owner, async (sql, _values, proceed) => {
        if (!blockedSnapshot && sql.includes('SELECT current_database() AS name')) {
          blockedSnapshot = true;
          snapshotGate.resolve();
          await snapshotRelease.promise;
        }
        if (sql.trim() === 'ROLLBACK TO SAVEPOINT legacy_authorization') {
          rollbackGate.resolve();
          await rollbackRelease.promise;
        }
        return proceed();
      });

      const migration = runMigrations(wrapped, defaultIdentity);
      await snapshotGate.promise;
      // External authorization committed from a real second connection while the migration transaction is open.
      await isolated.owner.query(`GRANT SELECT ON TABLE public.closure_sentinel TO ${quoteIdent(externalRole)}`);
      snapshotRelease.resolve();
      await rollbackGate.promise;

      // While the tail grants are still uncommitted, a second connection must not observe them.
      const committedAcl = await isolated.owner.query<{ relname: string; relacl: string | null }>(`
        SELECT c.relname, c.relacl::text AS relacl
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('closure_sentinel', 'schema_migrations')
        ORDER BY c.relname
      `);
      for (const row of committedAcl.rows) {
        expect(row.relacl ?? '', row.relname).not.toContain('smartpack_app=');
      }
      expect(committedAcl.rows.find((row) => row.relname === 'closure_sentinel')?.relacl ?? '').toContain(externalRole);
      rollbackRelease.resolve();

      await expect(migration).resolves.toContain('0001_init.sql');
      const externalPreserved = await isolated.owner.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        [externalRole, 'public.closure_sentinel', 'SELECT'],
      );
      expect(externalPreserved.rows[0]?.allowed).toBe(true);
      const sentinelAfter = await isolated.owner.query<{ relacl: string | null }>(`
        SELECT c.relacl::text AS relacl FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'closure_sentinel'
      `);
      expect(sentinelAfter.rows[0]?.relacl ?? '').toContain(externalRole);
      expect(sentinelAfter.rows[0]?.relacl ?? '').not.toContain('smartpack_app=');
      const defaultPool = createManagedPool(defaultUrl);
      try {
        await expect(defaultPool.query('SELECT * FROM public.closure_sentinel')).rejects.toMatchObject({ code: '42501' });
        await expect(defaultPool.query('SELECT * FROM public.schema_migrations')).rejects.toMatchObject({ code: '42501' });
      } finally {
        await defaultPool.end();
      }
      await assertMatrixForRole(isolated, 'smartpack_app', defaultUrl);
      const joinedLogs = logs.join('\n');
      expect(joinedLogs).toContain('[authorization-diff] 0001_init legacy authorization block');
      expect(joinedLogs).toContain('public.closure_sentinel');
      expect(joinedLogs).not.toContain(defaultPassword);
    } finally {
      infoSpy.mockRestore();
      await cleanupIsolated(admin, isolated, ['smartpack_app'], [externalRole]);
      await admin.end();
    }
  }, 30_000);

  it('fails closed when concurrent authorization drift cannot be attributed, then re-enters safely', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_conc_fail');
    const externalRole = `closure_a_ext_${randomUUID().replaceAll('-', '')}`;
    try {
      await admin.query(`CREATE ROLE ${quoteIdent(externalRole)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      await isolated.owner.query('CREATE TABLE public.closure_sentinel (id integer)');
      await initializeRole(isolated.owner, isolated.identity);

      const gate = deferred();
      const release = deferred();
      const wrapped = wrapPool(isolated.owner, async (sql, _values, proceed) => {
        if (sql.trim() === 'SAVEPOINT legacy_authorization') {
          gate.resolve();
          await release.promise;
        }
        return proceed();
      });
      const migration = runMigrations(wrapped, isolated.identity);
      await gate.promise;
      await isolated.owner.query(`GRANT SELECT ON TABLE public.closure_sentinel TO ${quoteIdent(externalRole)}`);
      release.resolve();
      await expect(migration).rejects.toThrow(/concurrent or unexpected drift cannot be attributed/);

      expect((await isolated.owner.query<{ version: string }>('SELECT version FROM schema_migrations')).rows).toEqual([]);
      expect((await isolated.owner.query("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present")).rows[0]?.present).toBe(true);
      const externalPreserved = await isolated.owner.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        [externalRole, 'public.closure_sentinel', 'SELECT'],
      );
      expect(externalPreserved.rows[0]?.allowed).toBe(true);

      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
      await assertMatrixForRole(isolated, isolated.runtimeRole, isolated.runtimeUrl);
    } finally {
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole], [externalRole]);
      await admin.end();
    }
  }, 30_000);

  it('isolates 0001 with a different-owner sentinel using verified grant authority without changing ownership', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_owner');
    const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    const defaultUrl = makeRuntimeUrl(isolated.adminUrl, 'smartpack_app', defaultPassword);
    const defaultIdentity: RuntimeIdentity = { adminUrl: isolated.adminUrl, appUrl: defaultUrl };
    const otherOwner = `closure_a_owner_${randomUUID().replaceAll('-', '')}`;
    const logs: string[] = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
    try {
      await ensureDefaultRoleAbsent(admin);
      await admin.query(`CREATE ROLE ${quoteIdent(otherOwner)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      await isolated.owner.query('CREATE TABLE public.closure_sentinel (id integer)');
      await isolated.owner.query(`ALTER TABLE public.closure_sentinel OWNER TO ${quoteIdent(otherOwner)}`);
      await initializeRole(isolated.owner, defaultIdentity);
      await initializeRole(isolated.owner, isolated.identity);
      const before = await isolated.owner.query<{ owner: string; relacl: string | null }>(`
        SELECT pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS relacl
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'closure_sentinel'
      `);
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
      const after = await isolated.owner.query<{ owner: string; relacl: string | null }>(`
        SELECT pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS relacl
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'closure_sentinel'
      `);
      expect(after.rows).toEqual(before.rows);
      expect(after.rows[0]?.owner).toBe(otherOwner);
      expect(after.rows[0]?.relacl ?? '').not.toContain('smartpack_app=');
      const runtimePool = createManagedPool(isolated.runtimeUrl);
      try {
        await expect(runtimePool.query('SELECT * FROM public.closure_sentinel')).rejects.toMatchObject({ code: '42501' });
      } finally { await runtimePool.end(); }
      expect(logs.join('\n')).toContain('public.closure_sentinel');
      expect(logs.join('\n')).toContain(otherOwner);
      expect(logs.join('\n')).toMatch(new RegExp(`relation:public\\.closure_sentinel[^\\n]*smartpack_app=arwd/${otherOwner}`));
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toEqual([]);
      await assertMatrixForRole(isolated, isolated.runtimeRole, isolated.runtimeUrl);
    } finally {
      infoSpy.mockRestore();
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole, 'smartpack_app'], [otherOwner]);
      await admin.end();
    }
  }, 30_000);

  it('rejects insufficient legacy-tail grant authority before any write and distinguishes the no-pending case', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const migrationAdmin = `closure_a_migadm_${randomUUID().replaceAll('-', '')}`;
    const sentinelOwner = `closure_a_sentinel_${randomUUID().replaceAll('-', '')}`;
    const migrationPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    let isolated: IsolatedDatabase | undefined;
    const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    try {
      await ensureDefaultRoleAbsent(admin);
      await admin.query(`CREATE ROLE ${quoteIdent(migrationAdmin)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${migrationPassword}'`);
      await admin.query(`CREATE ROLE ${quoteIdent(sentinelOwner)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      isolated = await createIsolatedDatabase(admin, 'closure_a_auth', migrationAdmin);
      await isolated.owner.query('CREATE TABLE public.closure_sentinel (id integer)');
      await isolated.owner.query(`ALTER TABLE public.closure_sentinel OWNER TO ${quoteIdent(sentinelOwner)}`);
      const defaultUrl = makeRuntimeUrl(isolated.adminUrl, 'smartpack_app', defaultPassword);
      const defaultIdentity: RuntimeIdentity = { adminUrl: isolated.adminUrl, appUrl: defaultUrl };
      await initializeRole(isolated.owner, defaultIdentity);
      await initializeRole(isolated.owner, isolated.identity);
      const migrationAdminPool = createManagedPool(makeRuntimeUrl(isolated.adminUrl, migrationAdmin, migrationPassword));
      try {
        await expect(runMigrations(migrationAdminPool, {
          adminUrl: makeRuntimeUrl(isolated.adminUrl, migrationAdmin, migrationPassword),
          appUrl: isolated.runtimeUrl,
        })).rejects.toThrow(/missing on public\.closure_sentinel[\s\S]*Existing owners were not changed/);
        expect((await isolated.owner.query("SELECT to_regclass('public.schema_migrations') AS object")).rows[0]?.object).toBeNull();
        expect((await isolated.owner.query("SELECT to_regclass('public.organizations') AS object")).rows[0]?.object).toBeNull();
        const sentinelBefore = await isolated.owner.query<{ owner: string; relacl: string | null }>(`
          SELECT pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS relacl
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'closure_sentinel'
        `);
        expect(sentinelBefore.rows[0]?.owner).toBe(sentinelOwner);

        await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
        const sentinelAfter = await isolated.owner.query<{ owner: string; relacl: string | null }>(`
          SELECT pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS relacl
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'closure_sentinel'
        `);
        expect(sentinelAfter.rows).toEqual(sentinelBefore.rows);
        expect(sentinelAfter.rows[0]?.relacl ?? '').not.toContain('smartpack_app=');

        // No pending migration: the legacy boundary check is not entered; only grant authority is required.
        await isolated.owner.query(`GRANT SELECT ON TABLE public.schema_migrations TO ${quoteIdent(migrationAdmin)}`);
        await expect(runMigrations(migrationAdminPool, {
          adminUrl: makeRuntimeUrl(isolated.adminUrl, migrationAdmin, migrationPassword),
          appUrl: isolated.runtimeUrl,
        })).rejects.toThrow(/Migration identity lacks required object grant authority/);
      } finally {
        await migrationAdminPool.end();
      }
    } finally {
      if (isolated) await cleanupIsolated(admin, isolated, [isolated.runtimeRole, 'smartpack_app'], [sentinelOwner, migrationAdmin]);
      await admin.end();
    }
  }, 30_000);

  it('reports legacy role drift as retained without revoking old rights or blocking a clean dedicated role', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_legacy');
    const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    const defaultUrl = makeRuntimeUrl(isolated.adminUrl, 'smartpack_app', defaultPassword);
    const defaultIdentity: RuntimeIdentity = { adminUrl: isolated.adminUrl, appUrl: defaultUrl };
    try {
      await ensureDefaultRoleAbsent(admin);
      await initializeRole(isolated.owner, defaultIdentity);
      await initializeRole(isolated.owner, isolated.identity);
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
      // Simulate legacy deployment grants retained by the old role, including the old script's sequence defaults.
      await isolated.owner.query('CREATE SEQUENCE public.legacy_old_seq');
      await isolated.owner.query('GRANT USAGE, SELECT ON SEQUENCE public.legacy_old_seq TO smartpack_app');
      await isolated.owner.query('GRANT USAGE ON SCHEMA public TO smartpack_app');
      await isolated.owner.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO smartpack_app');
      await isolated.owner.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smartpack_app');
      await isolated.owner.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO smartpack_app');
      const snapshot = async () => snapshotFor(isolated.owner, [isolated.runtimeRole, 'smartpack_app', adminRoleName(isolated.adminUrl)]);
      const before = await snapshot();
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toEqual([]);
      expect(await snapshot()).toEqual(before);
      const oldStillBroad = await isolated.owner.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        ['smartpack_app', 'public.audit_logs', 'DELETE'],
      );
      expect(oldStillBroad.rows[0]?.allowed).toBe(true);
      const oldSequence = await isolated.owner.query<{ allowed: boolean }>(
        'SELECT has_sequence_privilege($1, $2, $3) AS allowed',
        ['smartpack_app', 'public.legacy_old_seq', 'SELECT'],
      );
      expect(oldSequence.rows[0]?.allowed).toBe(true);
      const oldDefaultAcl = await isolated.owner.query(
        `SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
         WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'smartpack_app')`,
      );
      expect(oldDefaultAcl.rows.length).toBeGreaterThan(0);
      const targetStillDenied = await isolated.owner.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        [isolated.runtimeRole, 'public.audit_logs', 'DELETE'],
      );
      expect(targetStillDenied.rows[0]?.allowed).toBe(false);

      // A grant option on the legacy role is a dangerous escalation, not retained drift.
      await isolated.owner.query('GRANT SELECT ON public.audit_logs TO smartpack_app WITH GRANT OPTION');
      await expect(runMigrations(isolated.owner, isolated.identity)).rejects.toThrow(/grant option/);
      const stillGrantable = await isolated.owner.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        ['smartpack_app', 'public.audit_logs', 'SELECT WITH GRANT OPTION'],
      );
      expect(stillGrantable.rows[0]?.allowed).toBe(true);
    } finally {
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole, 'smartpack_app']);
      await admin.end();
    }
  }, 30_000);

  it('rejects legacy future-grant escalation in default ACL without revoking it', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_legacy_default');
    const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    const defaultUrl = makeRuntimeUrl(isolated.adminUrl, 'smartpack_app', defaultPassword);
    const defaultIdentity: RuntimeIdentity = { adminUrl: isolated.adminUrl, appUrl: defaultUrl };
    try {
      await ensureDefaultRoleAbsent(admin);
      await initializeRole(isolated.owner, defaultIdentity);
      await initializeRole(isolated.owner, isolated.identity);
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
      await isolated.owner.query(
        'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO smartpack_app WITH GRANT OPTION',
      );
      await expect(runMigrations(isolated.owner, isolated.identity)).rejects.toThrow(/grant option|default ACL|Legacy default ACL/i);
      const preserved = await isolated.owner.query<{ count: string }>(`
        SELECT count(*)::text AS count FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'smartpack_app') AND a.is_grantable
      `);
      expect(preserved.rows[0]?.count).not.toBe('0');
    } finally {
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole, 'smartpack_app']);
      await admin.end();
    }
  }, 30_000);

  it('treats legacy column privileges outside SELECT/INSERT/UPDATE as dangerous and keeps SELECT/INSERT/UPDATE retained', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_legacy_column');
    const defaultPassword = `pw_${randomUUID().replaceAll('-', '')}`;
    const defaultUrl = makeRuntimeUrl(isolated.adminUrl, 'smartpack_app', defaultPassword);
    const defaultIdentity: RuntimeIdentity = { adminUrl: isolated.adminUrl, appUrl: defaultUrl };
    try {
      await ensureDefaultRoleAbsent(admin);
      await initializeRole(isolated.owner, defaultIdentity);
      await initializeRole(isolated.owner, isolated.identity);
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
      const roles = [isolated.runtimeRole, 'smartpack_app', adminRoleName(isolated.adminUrl)];
      await isolated.owner.query('GRANT REFERENCES (id) ON TABLE public.organizations TO smartpack_app');
      const before = await snapshotFor(isolated.owner, roles);
      await expect(runMigrations(isolated.owner, isolated.identity))
        .rejects.toThrow(/\[dangerous\] legacy-role column:public\.organizations\.id REFERENCES/);
      expect(await snapshotFor(isolated.owner, roles)).toEqual(before);
      const retainedReferences = await isolated.owner.query<{ allowed: boolean }>(
        "SELECT has_column_privilege($1, 'public.organizations', 'id', 'REFERENCES') AS allowed",
        ['smartpack_app'],
      );
      expect(retainedReferences.rows[0]?.allowed).toBe(true);

      await isolated.owner.query('REVOKE REFERENCES (id) ON TABLE public.organizations FROM smartpack_app');
      await isolated.owner.query('GRANT SELECT (code) ON TABLE public.organizations TO smartpack_app');
      const beforeSelect = await snapshotFor(isolated.owner, roles);
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toEqual([]);
      expect(await snapshotFor(isolated.owner, roles)).toEqual(beforeSelect);
      const retainedSelect = await isolated.owner.query<{ allowed: boolean }>(
        "SELECT has_column_privilege($1, 'public.organizations', 'code', 'SELECT') AS allowed",
        ['smartpack_app'],
      );
      expect(retainedSelect.rows[0]?.allowed).toBe(true);
    } finally {
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole, 'smartpack_app']);
      await admin.end();
    }
  }, 30_000);

  const dangerousCases: Array<{
    name: string;
    fixture: string;
    expected: RegExp;
    retained: (admin: PgPool, isolated: IsolatedDatabase, role: string) => Promise<boolean>;
  }> = [
    {
      name: 'target database CREATE',
      fixture: 'GRANT CREATE ON DATABASE {db} TO {role}',
      expected: /Database CREATE\/TEMP|CREATE/,
      retained: async (admin, isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_database_privilege($1, $2, $3) AS allowed', [role, isolated.database, 'CREATE'])).rows[0]?.allowed === true,
    },
    {
      name: 'target schema CREATE',
      fixture: 'GRANT CREATE ON SCHEMA public TO {role}',
      expected: /Schema CREATE|CREATE/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_schema_privilege($1, $2, $3) AS allowed', [role, 'public', 'CREATE'])).rows[0]?.allowed === true,
    },
    {
      name: 'target schema_migrations access',
      fixture: 'GRANT SELECT ON TABLE public.schema_migrations TO {role}',
      expected: /schema_migrations/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [role, 'public.schema_migrations', 'SELECT'])).rows[0]?.allowed === true,
    },
    {
      name: 'target unlisted DML on a matrix table',
      fixture: 'GRANT UPDATE ON TABLE public.audit_logs TO {role}',
      expected: /audit_logs UPDATE|Unlisted runtime DML/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [role, 'public.audit_logs', 'UPDATE'])).rows[0]?.allowed === true,
    },
    {
      name: 'target unrelated sentinel DML',
      fixture: 'CREATE TABLE public.closure_sentinel (id integer); GRANT SELECT ON public.closure_sentinel TO {role}',
      expected: /unrelated object/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [role, 'public.closure_sentinel', 'SELECT'])).rows[0]?.allowed === true,
    },
    {
      name: 'target unrelated prototype-key constructor table',
      fixture: 'CREATE TABLE public."constructor" (id integer); GRANT SELECT ON public."constructor" TO {role}',
      expected: /\[dangerous\] unrelated-object relation:public\.constructor SELECT/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [role, 'public."constructor"', 'SELECT'])).rows[0]?.allowed === true,
    },
    {
      name: 'target unrelated prototype-key __proto__ table',
      fixture: 'CREATE TABLE public."__proto__" (id integer); GRANT SELECT ON public."__proto__" TO {role}',
      expected: /\[dangerous\] unrelated-object relation:public\.__proto__ SELECT/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [role, 'public."__proto__"', 'SELECT'])).rows[0]?.allowed === true,
    },
    {
      name: 'target sequence privilege',
      fixture: 'CREATE SEQUENCE public.closure_seq; GRANT USAGE ON SEQUENCE public.closure_seq TO {role}',
      expected: /sequence/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_sequence_privilege($1, $2, $3) AS allowed', [role, 'public.closure_seq', 'USAGE'])).rows[0]?.allowed === true,
    },
    {
      name: 'target default ACL future grants',
      fixture: 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO {role}',
      expected: /Default ACL|default-acl|future objects/,
      retained: async (admin, _isolated, role) => (await admin.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
         WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)`, [role])).rows[0]?.count !== '0',
    },
    {
      name: 'target grant option',
      fixture: 'GRANT SELECT ON TABLE public.organizations TO {role} WITH GRANT OPTION',
      expected: /grant option/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [role, 'public.organizations', 'SELECT WITH GRANT OPTION'])).rows[0]?.allowed === true,
    },
    {
      name: 'target direct TEMP database grant',
      fixture: 'GRANT TEMP ON DATABASE {db} TO {role}',
      expected: /Database CREATE\/TEMP|TEMPORARY/,
      retained: async (admin, isolated, role) => {
        const res = await admin.query(
          `SELECT 1 FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a
           WHERE d.datname = $1 AND pg_get_userbyid(a.grantee) = $2 AND a.privilege_type IN ('TEMP', 'TEMPORARY')`,
          [isolated.database, role],
        );
        return res.rows.length > 0;
      },
    },
    {
      name: 'target TRUNCATE outside matrix',
      fixture: 'GRANT TRUNCATE ON TABLE public.kd_orders TO {role}',
      expected: /TRUNCATE|outside the approved matrix/,
      retained: async (admin, _isolated, role) => (await admin.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [role, 'public.kd_orders', 'TRUNCATE'])).rows[0]?.allowed === true,
    },
    {
      name: 'PUBLIC explicit table privilege',
      fixture: 'GRANT SELECT ON TABLE public.audit_logs TO PUBLIC',
      expected: /PUBLIC|public-explicit/,
      retained: async (admin) => {
        const res = await admin.query(
          `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN LATERAL aclexplode(c.relacl) a
           WHERE n.nspname = 'public' AND c.relname = 'audit_logs' AND a.grantee = 0`,
        );
        return res.rows.length > 0;
      },
    },
    {
      name: 'PUBLIC explicit schema CREATE',
      fixture: 'GRANT CREATE ON SCHEMA public TO PUBLIC',
      expected: /PUBLIC|public-explicit|schema/,
      retained: async (admin) => {
        const res = await admin.query(
          `SELECT 1 FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
           WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE'`,
        );
        return res.rows.length > 0;
      },
    },
    {
      name: 'target dangerous role attribute',
      fixture: 'ALTER ROLE {role} CREATEDB',
      expected: /CREATEDB|dedicated restricted identity/,
      retained: async (admin, _isolated, role) => (await admin.query<{ v: boolean }>(
        'SELECT rolcreatedb AS v FROM pg_roles WHERE rolname = $1', [role])).rows[0]?.v === true,
    },
    {
      name: 'target role membership/inheritance',
      fixture: 'GRANT {helper} TO {role}',
      expected: /member|dedicated restricted identity/,
      retained: async (admin, _isolated, role) => {
        const res = await admin.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM pg_auth_members m
           JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = $1`, [role]);
        return res.rows[0]?.count !== '0';
      },
    },
  ];

  it('rejects every dangerous escalation category without revoking existing privileges', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    try {
      for (const testCase of dangerousCases) {
        const isolated = await createIsolatedDatabase(admin, 'closure_a_drift');
        const helperRole = `closure_a_member_${randomUUID().replaceAll('-', '')}`;
        const needsHelper = testCase.name.includes('membership');
        try {
          await initializeRole(isolated.owner, isolated.identity);
          await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
          if (needsHelper) {
            await admin.query(`CREATE ROLE ${quoteIdent(helperRole)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
          }
          const sql = testCase.fixture
            .replaceAll('{role}', quoteIdent(isolated.runtimeRole))
            .replaceAll('{db}', quoteIdent(isolated.database))
            .replaceAll('{helper}', quoteIdent(helperRole));
          await isolated.owner.query(sql);
          const beforeFailure = await snapshotFor(isolated.owner, [isolated.runtimeRole, helperRole, 'smartpack_app']);
          await expect(runMigrations(isolated.owner, isolated.identity), testCase.name).rejects.toThrow(testCase.expected);
          expect(await snapshotFor(isolated.owner, [isolated.runtimeRole, helperRole, 'smartpack_app'])).toEqual(beforeFailure);
          expect(await testCase.retained(isolated.owner, isolated, isolated.runtimeRole), testCase.name).toBe(true);
        } finally {
          if (needsHelper) {
            await admin.query(`REVOKE ${quoteIdent(helperRole)} FROM ${quoteIdent(isolated.runtimeRole)}`).catch(() => {});
          }
          await cleanupIsolated(admin, isolated, [isolated.runtimeRole], needsHelper ? [helperRole] : []);
        }
      }
    } finally {
      await admin.end();
    }
  }, 60_000);

  it('rejects wrong-pool initialization before creating a cluster role or DDL', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const dbA = await createIsolatedDatabase(admin, 'closure_a_pool_a');
    const dbB = await createIsolatedDatabase(admin, 'closure_a_pool_b');
    try {
      await initializeRole(dbB.owner, dbB.identity);
      const newRoleB = `closure_a_new_${randomUUID().replaceAll('-', '')}`;
      const wrongConfig: RuntimeIdentity = {
        adminUrl: dbB.adminUrl,
        appUrl: makeRuntimeUrl(dbB.adminUrl, newRoleB, `pw_${randomUUID().replaceAll('-', '')}`),
      };
      const beforeA = await snapshotFor(dbA.owner, [newRoleB]);
      await expect(initializeRole(dbA.owner, wrongConfig)).rejects.toThrow(/failed before transaction[\s\S]*no changes were made/);
      const created = await admin.query<{ count: string }>('SELECT count(*)::text AS count FROM pg_roles WHERE rolname = $1', [newRoleB]);
      expect(created.rows[0]?.count).toBe('0');
      expect(await snapshotFor(dbA.owner, [newRoleB])).toEqual(beforeA);
      expect((await dbA.owner.query("SELECT to_regclass('public.schema_migrations') AS object")).rows[0]?.object).toBeNull();
      expect((await dbB.owner.query("SELECT to_regclass('public.schema_migrations') AS object")).rows[0]?.object).toBeNull();
      await expect(runMigrations(dbA.owner, wrongConfig)).rejects.toThrow(/Admin connection verification failed/);
      expect((await admin.query<{ count: string }>('SELECT count(*)::text AS count FROM pg_roles WHERE rolname = $1', [newRoleB])).rows[0]?.count).toBe('0');

      const wrongAdminConfig: RuntimeIdentity = {
        adminUrl: makeRuntimeUrl(dbA.adminUrl, 'not_the_admin', 'synthetic'),
        appUrl: makeRuntimeUrl(dbA.adminUrl, newRoleB, 'synthetic_app'),
      };
      await expect(initializeRole(dbA.owner, wrongAdminConfig)).rejects.toThrow(/failed before transaction/);
      expect((await admin.query<{ count: string }>('SELECT count(*)::text AS count FROM pg_roles WHERE rolname = $1', [newRoleB])).rows[0]?.count).toBe('0');
    } finally {
      await cleanupIsolated(admin, dbA, [dbA.runtimeRole]);
      await cleanupIsolated(admin, dbB, [dbB.runtimeRole]);
      await admin.end();
    }
  }, 30_000);

  it('classifies pre-transaction, rolled-back and post-COMMIT connectivity failures distinctly', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    try {
      // Pre-transaction failure: existing role with wrong password, old password still connects.
      const isolated = await createIsolatedDatabase(admin, 'closure_a_phases');
      const wrongUrl = makeRuntimeUrl(isolated.adminUrl, isolated.runtimeRole, `wrong_${randomUUID().replaceAll('-', '')}`);
      try {
        await initializeRole(isolated.owner, isolated.identity);
        const before = await snapshotFor(isolated.owner, [isolated.runtimeRole, adminRoleName(isolated.adminUrl)]);
        const wrongPasswordError = initializeRole(isolated.owner, { adminUrl: isolated.adminUrl, appUrl: wrongUrl });
        await expect(wrongPasswordError).rejects.toThrow(/failed before transaction[\s\S]*no changes were made/);
        await expect(wrongPasswordError).rejects.toThrow(/initialization failed/);
        const stillWorks = createManagedPool(isolated.runtimeUrl);
        try {
          await expect(stillWorks.query('SELECT 1')).resolves.toBeDefined();
        } finally { await stillWorks.end(); }
        expect(await snapshotFor(isolated.owner, [isolated.runtimeRole, adminRoleName(isolated.adminUrl)])).toEqual(before);
      } finally {
        await cleanupIsolated(admin, isolated, [isolated.runtimeRole]);
      }

      // Transaction failure: a write inside the transaction is rolled back and reported as rolled back.
      const rollbackDb = await createIsolatedDatabase(admin, 'closure_a_rollback');
      const rollbackWrapped: DbPool = {
        query: <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
          rollbackDb.owner.query(text, values) as unknown as Promise<QueryResultLike<T>>,
        async connect(): Promise<DbClient> {
          const base = trackClient(await rollbackDb.owner.connect(), 'rollbackWrapped', rollbackDb.owner);
          return {
            async query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResultLike<T>> {
              if (text.includes('CREATE ROLE %I')) {
                await base.query('CREATE TABLE public.closure_tx_probe (id integer)');
                throw new Error('simulated transaction failure after a write');
              }
              return (await base.query(text, values)) as unknown as QueryResultLike<T>;
            },
            release() {
              base.release();
            },
          };
        },
      };
      try {
        const before = await snapshotFor(rollbackDb.owner, [rollbackDb.runtimeRole, adminRoleName(rollbackDb.adminUrl)]);
        await expect(initializeRole(rollbackWrapped, rollbackDb.identity))
          .rejects.toThrow(/transaction rolled back; no role or privilege changes were committed/);
        expect((await admin.query<{ count: string }>('SELECT count(*)::text AS count FROM pg_roles WHERE rolname = $1', [rollbackDb.runtimeRole])).rows[0]?.count).toBe('0');
        expect((await rollbackDb.owner.query("SELECT to_regclass('public.closure_tx_probe') AS object")).rows[0]?.object).toBeNull();
        expect(await snapshotFor(rollbackDb.owner, [rollbackDb.runtimeRole, adminRoleName(rollbackDb.adminUrl)])).toEqual(before);
        await expect(initializeRole(rollbackDb.owner, rollbackDb.identity)).resolves.toBeUndefined();
        await expect(runMigrations(rollbackDb.owner, rollbackDb.identity)).resolves.toContain('0001_init.sql');
      } finally {
        await cleanupIsolated(admin, rollbackDb, [rollbackDb.runtimeRole]);
      }

      // Rollback itself fails: must not claim the existing identity is unmodified.
      const rbFailDb = await createIsolatedDatabase(admin, 'closure_a_rbfail');
      let rawBase: DbClient | undefined;
      const rbFailWrapped: DbPool = {
        query: <T = Record<string, unknown>>(text: string, values?: unknown[]) =>
          rbFailDb.owner.query(text, values) as unknown as Promise<QueryResultLike<T>>,
        async connect(): Promise<DbClient> {
          const base = trackClient(await rbFailDb.owner.connect(), 'rbFailWrapped', rbFailDb.owner);
          rawBase = base;
          return {
            async query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResultLike<T>> {
              if (text.includes('CREATE ROLE %I')) {
                await base.query('CREATE TABLE public.closure_rb_probe (id integer)');
                throw new Error('simulated failure before commit');
              }
              if (text.trim() === 'ROLLBACK') {
                throw new Error('simulated rollback failure');
              }
              return (await base.query(text, values)) as unknown as QueryResultLike<T>;
            },
            release() {
              // Retained for explicit cleanup after the simulated rollback failure.
            },
          };
        },
      };
      try {
        const rbError: unknown = await initializeRole(rbFailWrapped, rbFailDb.identity).then(
          () => null,
          (err: unknown) => err,
        );
        expect(String(rbError)).toMatch(/ROLLBACK could not be confirmed/);
        expect(String(rbError)).toMatch(/uncertain state/);
        expect(String(rbError)).not.toContain('no changes were made');
        expect((await admin.query<{ count: string }>('SELECT count(*)::text AS count FROM pg_roles WHERE rolname = $1', [rbFailDb.runtimeRole])).rows[0]?.count).toBe('0');
      } finally {
        if (rawBase) {
          await rawBase.query('ROLLBACK').catch(() => {});
          rawBase.release();
          rawBase = undefined;
        }
      }
      expect((await rbFailDb.owner.query("SELECT to_regclass('public.closure_rb_probe') AS object")).rows[0]?.object).toBeNull();
      await cleanupIsolated(admin, rbFailDb, [rbFailDb.runtimeRole]);

      // COMMIT succeeds, then connectivity verification fails: must report possibly committed state.
      const commitDb = await createIsolatedDatabase(admin, 'closure_a_commit');
      const changedPassword = `pw_${randomUUID().replaceAll('-', '')}`;
      const commitWrapped = wrapPool(commitDb.owner, async (sql, _values, proceed) => {
        const result = await proceed();
        if (sql.trim() === 'COMMIT') {
          await admin.query(`ALTER ROLE ${quoteIdent(commitDb.runtimeRole)} PASSWORD '${changedPassword}'`);
        }
        return result;
      });
      try {
        const commitError: unknown = await initializeRole(commitWrapped, commitDb.identity).then(
          () => null,
          (err: unknown) => err,
        );
        expect(String(commitError)).toMatch(/committed changes, but post-commit connectivity verification failed/);
        expect(String(commitError)).toMatch(/may have been committed/);
        expect(String(commitError)).toContain('Recovery:');
        expect(String(commitError)).not.toContain('no changes were made');
        expect(String(commitError)).not.toContain('transaction rolled back');
        const roleRes = await admin.query<{ purpose: string | null }>(
          "SELECT shobj_description(oid, 'pg_authid') AS purpose FROM pg_roles WHERE rolname = $1",
          [commitDb.runtimeRole],
        );
        expect(roleRes.rows.length).toBe(1);
        expect(roleRes.rows[0]?.purpose).toBe(`smartpack-runtime:${commitDb.databaseOid}`);
        const oldPasswordPool = createManagedPool(commitDb.runtimeUrl);
        const newPasswordPool = createManagedPool(makeRuntimeUrl(commitDb.adminUrl, commitDb.runtimeRole, changedPassword));
        try {
          await expect(oldPasswordPool.query('SELECT 1')).rejects.toBeDefined();
          await expect(newPasswordPool.query('SELECT 1')).resolves.toBeDefined();
        } finally {
          await oldPasswordPool.end();
          await newPasswordPool.end();
        }
      } finally {
        await cleanupIsolated(admin, commitDb, [commitDb.runtimeRole]);
      }
    } finally {
      await admin.end();
    }
  }, 30_000);

  it('records redacted authorization snapshots and diffs including PUBLIC defaults, owners and default ACLs', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_diff');
    const logs: string[] = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
    try {
      const adminRole = adminRoleName(isolated.adminUrl);
      await isolated.owner.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC');
      const before = await snapshotFor(isolated.owner, [isolated.runtimeRole, adminRole, 'smartpack_app']);
      expect(before.some((line) => line.startsWith('database:'))).toBe(true);
      expect(before.some((line) => line.startsWith('schema:public '))).toBe(true);
      expect(before.some((line) => line.startsWith('default-acl:'))).toBe(true);
      expect(before.some((line) => line.includes(`owner=${adminRole}`))).toBe(true);
      expect(before.some((line) => line.startsWith(`role:${adminRole} `))).toBe(true);
      const roleLines = before.filter((line) => line.startsWith('role:'));
      expect(roleLines.length).toBeGreaterThan(0);
      expect(
        roleLines.every((line) => !line.includes('pg_catalog') && !line.includes('information_schema')),
      ).toBe(true);
      const beforeText = before.join('\n');
      expect(beforeText).toMatch(/database:.*acl=NULL acl-null=true/);
      expect(beforeText).toMatch(/schema:public owner=pg_database_owner acl=.*pg_database_owner/);

      await initializeRole(isolated.owner, isolated.identity);
      const after = await snapshotFor(isolated.owner, [isolated.runtimeRole, adminRole, 'smartpack_app']);
      const afterText = after.join('\n');
      const adminRe = escapeRegExp(adminRole);
      expect(afterText).toMatch(new RegExp(`database:.*acl=\\{=Tc/${adminRe},${adminRe}=CTc/${adminRe},[^\\n]*`));
      expect(afterText).toMatch(new RegExp(`schema:public .*${isolated.runtimeRole}=U/`));
      const diff = diffSnapshots(before, after);
      expect(diff.some((line) => line.includes(`role:${isolated.runtimeRole}`))).toBe(true);
      expect(diff.some((line) => line.includes('database:') && line.includes(isolated.runtimeRole))).toBe(true);
      expect(diff.some((line) => line.includes('schema:public') && line.includes(isolated.runtimeRole))).toBe(true);
      expect(diff.some((line) => line.includes('default-acl:'))).toBe(false);
      const joined = logs.join('\n');
      expect(joined).toContain('[authorization-diff] initializeRole:');
      expect(joined).not.toContain(isolated.runtimePassword);
      await expect(runMigrations(isolated.owner, isolated.identity)).rejects.toBeDefined(); // pre-existing PUBLIC default ACL is dangerous drift
      expect(joined).not.toContain(isolated.runtimePassword);
    } finally {
      infoSpy.mockRestore();
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole]);
      await admin.end();
    }
  }, 30_000);

  it('keeps shared psql initialization first-boot only and rejects unverifiable existing roles without changing passwords', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_psql');
    const sharedSql = fs.readFileSync('deploy/postgres-init.sql', 'utf8').split('-- BEGIN SHARED INITIALIZATION')[1]!;
    try {
      await initializeRole(isolated.owner, isolated.identity);
      const alteredPassword = `pw_${randomUUID().replaceAll('-', '')}`;
      const client = await connectTrackedClient(isolated.owner, 'psql-primary');
      try {
        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('smartpack.init_app_user', $1, true), set_config('smartpack.init_app_password', $2, true)",
          [isolated.runtimeRole, alteredPassword],
        );
        await client.query(sharedSql);
        await client.query('COMMIT');
      } finally { client.release(); }
      const oldPasswordPool = createManagedPool(isolated.runtimeUrl);
      const alteredPool = createManagedPool(makeRuntimeUrl(isolated.adminUrl, isolated.runtimeRole, alteredPassword));
      try {
        await expect(oldPasswordPool.query('SELECT 1')).resolves.toBeDefined();
        await expect(alteredPool.query('SELECT 1')).rejects.toBeDefined();
      } finally {
        await oldPasswordPool.end();
        await alteredPool.end();
      }

      // Existing role without a verifiable purpose comment must be rejected untouched.
      const legacyRole = `closure_a_legacy_${randomUUID().replaceAll('-', '')}`;
      const legacyPassword = `pw_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE ROLE ${quoteIdent(legacyRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${legacyPassword}'`);
      const legacyClient = await connectTrackedClient(isolated.owner, 'psql-legacy');
      try {
        await legacyClient.query('BEGIN');
        await legacyClient.query(
          "SELECT set_config('smartpack.init_app_user', $1, true), set_config('smartpack.init_app_password', $2, true)",
          [legacyRole, `other_${legacyPassword}`],
        );
        await expect(legacyClient.query(sharedSql)).rejects.toThrow(/Existing runtime identity requires dedicated ownership verification/);
        await legacyClient.query('ROLLBACK');
      } finally { legacyClient.release(); }
      const legacyPool = createManagedPool(makeRuntimeUrl(isolated.adminUrl, legacyRole, legacyPassword));
      try {
        await expect(legacyPool.query('SELECT 1')).resolves.toBeDefined();
      } finally {
        await legacyPool.end();
      }
      await admin.query(`DROP ROLE IF EXISTS ${quoteIdent(legacyRole)}`).catch(() => {});

      // Existing role with a purpose comment bound to another database is rejected untouched.
      const wrongDbRole = `closure_a_wrongdb_${randomUUID().replaceAll('-', '')}`;
      const wrongDbPassword = `pw_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE ROLE ${quoteIdent(wrongDbRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${wrongDbPassword}'`);
      await admin.query(`COMMENT ON ROLE ${quoteIdent(wrongDbRole)} IS 'smartpack-runtime:999999999'`);
      const wrongDbClient = await connectTrackedClient(isolated.owner, 'psql-wrong-db');
      try {
        await wrongDbClient.query('BEGIN');
        await wrongDbClient.query(
          "SELECT set_config('smartpack.init_app_user', $1, true), set_config('smartpack.init_app_password', $2, true)",
          [wrongDbRole, `other_${wrongDbPassword}`],
        );
        await expect(wrongDbClient.query(sharedSql)).rejects.toThrow(/Existing runtime identity requires dedicated ownership verification/);
        await wrongDbClient.query('ROLLBACK');
      } finally { wrongDbClient.release(); }
      const wrongDbPool = createManagedPool(makeRuntimeUrl(isolated.adminUrl, wrongDbRole, wrongDbPassword));
      try {
        await expect(wrongDbPool.query('SELECT 1')).resolves.toBeDefined();
      } finally {
        await wrongDbPool.end();
      }
      await admin.query(`DROP ROLE IF EXISTS ${quoteIdent(wrongDbRole)}`).catch(() => {});

      // Existing role with matching purpose comment but dangerous attribute is rejected.
      const badRole = `closure_a_badattr_${randomUUID().replaceAll('-', '')}`;
      const badPassword = `pw_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE ROLE ${quoteIdent(badRole)} LOGIN NOSUPERUSER CREATEDB NOCREATEROLE NOINHERIT PASSWORD '${badPassword}'`);
      await admin.query(`COMMENT ON ROLE ${quoteIdent(badRole)} IS 'smartpack-runtime:${isolated.databaseOid}'`);
      const badClient = await connectTrackedClient(isolated.owner, 'psql-bad-attr');
      try {
        await badClient.query('BEGIN');
        await badClient.query(
          "SELECT set_config('smartpack.init_app_user', $1, true), set_config('smartpack.init_app_password', $2, true)",
          [badRole, badPassword],
        );
        await expect(badClient.query(sharedSql)).rejects.toThrow(/Runtime identity is not dedicated and restricted/);
        await badClient.query('ROLLBACK');
      } finally { badClient.release(); }
      await admin.query(`DROP ROLE ${quoteIdent(badRole)}`).catch(() => {});
    } finally {
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole]);
      await admin.end();
    }
  }, 30_000);

  it('enforces explicit dual identity and a formally initialized role even when AUTO_MIGRATE_ON_BOOT=false', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_spawn');
    try {
      const onlyApp = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
        encoding: 'utf8', timeout: 15000,
        env: { PATH: process.env.PATH, NODE_ENV: 'test', AUTO_MIGRATE_ON_BOOT: 'false', DATABASE_URL: isolated.runtimeUrl },
      });
      expect(onlyApp.status).toBe(1);
      expect(onlyApp.stdout + onlyApp.stderr).toContain('Invalid database identity configuration');

      const onlyAdmin = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
        encoding: 'utf8', timeout: 15000,
        env: { PATH: process.env.PATH, NODE_ENV: 'test', AUTO_MIGRATE_ON_BOOT: 'false', DATABASE_ADMIN_URL: isolated.adminUrl },
      });
      expect(onlyAdmin.status).toBe(1);
      expect(onlyAdmin.stdout + onlyAdmin.stderr).toContain('Invalid database identity configuration');

      const missingRole = `closure_a_spawn_missing_${randomUUID().replaceAll('-', '')}`;
      const missingUrl = makeRuntimeUrl(isolated.adminUrl, missingRole, `pw_${randomUUID().replaceAll('-', '')}`);
      const rejected = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
        encoding: 'utf8', timeout: 15000,
        env: {
          PATH: process.env.PATH, NODE_ENV: 'test', AUTO_MIGRATE_ON_BOOT: 'false',
          DATABASE_ADMIN_URL: isolated.adminUrl, DATABASE_URL: missingUrl,
        },
      });
      expect(rejected.status).toBe(1);
      expect(rejected.stdout + rejected.stderr).toMatch(/dedicated restricted identity|role does not exist/);
      expect((await admin.query<{ count: string }>('SELECT count(*)::text AS count FROM pg_roles WHERE rolname = $1', [missingRole])).rows[0]?.count).toBe('0');
      expect((await isolated.owner.query("SELECT to_regclass('public.schema_migrations') AS object")).rows[0]?.object).toBeNull();
      expect((await isolated.owner.query("SELECT to_regclass('public.organizations') AS object")).rows[0]?.object).toBeNull();
    } finally {
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole]);
      await admin.end();
    }
  }, 30_000);

  it('records an empty schema_migrations bootstrap residue after rollback and re-enters safely', async () => {
    const admin = createManagedPool(livePg.adminUrl);
    const isolated = await createIsolatedDatabase(admin, 'closure_a_residue');
    const failingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'closure-a-residue-'));
    try {
      await initializeRole(isolated.owner, isolated.identity);
      fs.writeFileSync(
        path.join(failingDir, '0001_virtual_failure.sql'),
        'CREATE TABLE public.closure_virtual_attempt (id integer); SELECT 1 / 0;',
      );
      await expect(runMigrations(isolated.owner, isolated.identity, failingDir)).rejects.toBeDefined();
      const state = await isolated.owner.query<{ present: boolean }>(
        "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present",
      );
      expect(state.rows[0]?.present).toBe(true);
      expect((await isolated.owner.query('SELECT version FROM schema_migrations')).rows).toEqual([]);
      expect((await isolated.owner.query("SELECT to_regclass('public.closure_virtual_attempt') AS object")).rows[0]?.object).toBeNull();
      expect((await isolated.owner.query("SELECT to_regclass('public.organizations') AS object")).rows[0]?.object).toBeNull();

      // Re-entry: the empty bootstrap table exists and production 0001 applies cleanly once.
      await expect(runMigrations(isolated.owner, isolated.identity)).resolves.toContain('0001_init.sql');
      expect((await isolated.owner.query<{ version: string }>('SELECT version FROM schema_migrations')).rows).toEqual([{ version: '0001_init.sql' }]);
    } finally {
      fs.rmSync(failingDir, { recursive: true, force: true });
      await cleanupIsolated(admin, isolated, [isolated.runtimeRole]);
      await admin.end();
    }
  }, 30_000);
});
