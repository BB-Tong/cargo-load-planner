import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { TABLE_PERMISSIONS, initializeRole, parseRuntimeIdentity, quoteIdent } from './initializeRole';
import { runMigrations } from './migrate';
import { resolveLivePgFull } from './livePgGuard';
import { createPool } from './pool';

describe('formal role initialization safety', () => {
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
  it('matches the approved 46 allowed and 26 denied table operations', () => {
    expect(Object.keys(TABLE_PERMISSIONS)).toHaveLength(18);
    expect(Object.values(TABLE_PERMISSIONS).flat()).toHaveLength(46);
  });
});

const livePg = resolveLivePgFull();
describe.skipIf(!livePg.enabled)('formal runtime effective privileges', () => {
  it('compensates immutable legacy grants with default and custom roles coexisting, leaving sentinel and future objects private', async () => {
    const admin = createPool(livePg.adminUrl);
    const database = `closure_a_test_${randomUUID().replaceAll('-', '')}`;
    const adminUrl = new URL(livePg.adminUrl);
    adminUrl.pathname = `/${database}`;
    const owner = createPool(adminUrl.toString());
    const customUrl = new URL(adminUrl);
    customUrl.username = `closure_a_${randomUUID().replaceAll('-', '')}`;
    customUrl.password = randomUUID();
    const defaultUrl = new URL(customUrl);
    defaultUrl.username = 'smartpack_app';
    const customIdentity = { adminUrl: adminUrl.toString(), appUrl: customUrl.toString() };
    const defaultIdentity = { adminUrl: adminUrl.toString(), appUrl: defaultUrl.toString() };
    try {
      await admin.query(`CREATE DATABASE ${quoteIdent(database)}`);
      for (const migrateOnBoot of ['true', 'false']) {
      for (const entry of ['server/index.ts', 'server/db/migrate.ts']) {
        const rejected = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', entry, ...(migrateOnBoot === 'false' && entry.endsWith('migrate.ts') ? ['--down', '0001_init'] : [])], {
          encoding: 'utf8', timeout: 15000,
          env: { PATH: process.env.PATH, NODE_ENV: 'test', AUTO_MIGRATE_ON_BOOT: migrateOnBoot,
            DATABASE_ADMIN_URL: adminUrl.toString(), DATABASE_URL: adminUrl.toString() },
        });
        expect(rejected.status, entry).toBe(1);
        expect(rejected.stdout + rejected.stderr).toContain('Invalid database identity configuration');
        expect(rejected.stdout + rejected.stderr).not.toContain(decodeURIComponent(adminUrl.password));
        expect((await owner.query('SELECT to_regclass(\'public.schema_migrations\') AS object')).rows[0]?.object).toBeNull();
      }
      }
      await owner.query('CREATE TABLE public.closure_sentinel (id integer)');
      await initializeRole(owner, defaultIdentity);
      await initializeRole(owner, customIdentity);
      await expect(runMigrations(owner, customIdentity)).resolves.toContain('0001_init.sql');
      await expect(runMigrations(owner, defaultIdentity)).resolves.toEqual([]);
      await owner.query('ALTER TABLE public.audit_logs OWNER TO smartpack_app');
      await expect(runMigrations(owner, customIdentity)).resolves.toEqual([]);
      await expect(runMigrations(owner, defaultIdentity)).rejects.toThrow('dedicated restricted identity');
      await owner.query(`ALTER TABLE public.audit_logs OWNER TO ${quoteIdent(decodeURIComponent(adminUrl.username))}`);
      await expect(runMigrations(owner, defaultIdentity)).resolves.toEqual([]);
      const snapshot = async () => (await owner.query(`SELECT relname, relacl::text FROM pg_class c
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
      const insufficient = createPool(defaultUrl.toString());
      try {
        await expect(runMigrations(insufficient, { adminUrl: defaultUrl.toString(), appUrl: customUrl.toString() })).rejects.toBeDefined();
        expect(await snapshot()).toEqual(before);
      } finally { await insufficient.end(); }
      await expect(runMigrations(owner, customIdentity)).resolves.toEqual([]);
      expect(await snapshot()).toEqual(before);
      await owner.query('CREATE TABLE public.closure_future (id integer)');
      for (const url of [customUrl, defaultUrl]) {
        const pool = createPool(url.toString());
        try {
          for (const table of ['closure_sentinel', 'closure_future', 'schema_migrations']) {
            await expect(pool.query(`SELECT * FROM public.${quoteIdent(table)}`)).rejects.toMatchObject({ code: '42501' });
          }
        } finally { await pool.end(); }
      }
      const defaultAcl = await owner.query(`SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE a.grantee IN (SELECT oid FROM pg_roles WHERE rolname = ANY($1::text[]))`,
      [[customUrl.username, defaultUrl.username]]);
      expect(defaultAcl.rows).toEqual([]);
      await expect(initializeRole(owner, { ...customIdentity, appUrl: customUrl.toString().replace(customUrl.password, 'wrong-password') })).rejects.toThrow('initialization failed');
      await expect(runMigrations(owner, { adminUrl: customUrl.toString(), appUrl: defaultUrl.toString() })).rejects.toThrow('connection verification failed');
      expect(await snapshot()).toEqual(expect.arrayContaining(before));
    } finally {
      const ownedRoles = (await owner.query<{ name: string }>(`SELECT rolname AS name FROM pg_roles
        WHERE rolname = ANY($1::text[]) AND shobj_description(oid, 'pg_authid') =
        'smartpack-runtime:' || (SELECT oid::text FROM pg_database WHERE datname = current_database())`,
      [[customUrl.username, defaultUrl.username]])).rows;
      await owner.end();
      await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(database)}`);
      for (const role of ownedRoles) await admin.query(`DROP ROLE ${quoteIdent(role.name)}`);
      await admin.end();
    }
  });
  it('checks all 72 combinations and plans controlled SQL so RLS filtering cannot masquerade as privilege denial', async () => {
    const pool = createPool(livePg.appUrl);
    const admin = createPool(livePg.adminUrl);
    try {
      for (const [table, allowed] of Object.entries(TABLE_PERMISSIONS)) {
        const column = (await admin.query<{ name: string }>(
          'SELECT attname AS name FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum LIMIT 1', [`public.${table}`],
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
          const actual = await pool.query<{ permitted: boolean }>('SELECT has_table_privilege(current_user, $1, $2) AS permitted', [`public.${table}`, operation]);
          expect(actual.rows[0]?.permitted, `${table} ${operation}`).toBe(expected);
          if (expected) await expect(pool.query(statement), `${table} ${operation}`).resolves.toBeDefined();
          else await expect(pool.query(statement), `${table} ${operation}`).rejects.toMatchObject({ code: '42501' });
        }
      }
      await expect(pool.query('SELECT * FROM public.schema_migrations')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await pool.end();
      await admin.end();
    }
  });
});
