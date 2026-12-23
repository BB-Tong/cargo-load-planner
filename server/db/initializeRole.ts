import fs from 'node:fs';
import { createPool, type DbClient, type DbPool } from './pool';

export interface RuntimeIdentity {
  adminUrl: string;
  appUrl: string;
}

export const TABLE_PERMISSIONS = {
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

export function parseRuntimeIdentity(config: RuntimeIdentity) {
  try {
    const admin = new URL(config.adminUrl);
    const app = new URL(config.appUrl);
    if (![admin, app].every((url) => ['postgres:', 'postgresql:'].includes(url.protocol)
      && url.hostname && url.pathname.length > 1 && url.username && !url.search && !url.hash)) {
      throw new Error();
    }
    const user = decodeURIComponent(app.username);
    if (admin.hostname !== app.hostname || (admin.port || '5432') !== (app.port || '5432')
      || decodeURIComponent(admin.pathname) !== decodeURIComponent(app.pathname)
      || decodeURIComponent(admin.username) === user || !app.password) throw new Error();
    return { user, password: decodeURIComponent(app.password), adminUser: decodeURIComponent(admin.username) };
  } catch {
    throw new Error('Invalid database identity configuration: require explicit same-database URLs with distinct identities.');
  }
}

export const quoteIdent = (value: string) => `"${value.replaceAll('"', '""')}"`;

interface AclEntry {
  object: string;
  privilege: string;
  grantor: string;
  grantable: boolean;
}

export async function readLegacyAcl(client: DbClient): Promise<AclEntry[]> {
  const result = await client.query<AclEntry>(`
    SELECT 'table:' || c.relname AS object, a.privilege_type AS privilege,
      pg_get_userbyid(a.grantor) AS grantor, a.is_grantable AS grantable
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'smartpack_app')
    UNION ALL
    SELECT 'schema:' || n.nspname, a.privilege_type,
      pg_get_userbyid(a.grantor), a.is_grantable
    FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
    WHERE n.nspname = 'public' AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'smartpack_app')
    UNION ALL
    SELECT 'default:' || d.defaclrole::text || ':' || d.defaclnamespace::text || ':' || d.defaclobjtype::text,
      a.privilege_type, pg_get_userbyid(a.grantor), a.is_grantable
    FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'smartpack_app')
    ORDER BY 1, 2, 3, 4
  `);
  return result.rows;
}

/** Undo only privileges introduced by immutable 0001 in this transaction. */
export async function compensateLegacyAcl(client: DbClient, before: AclEntry[]): Promise<void> {
  const after = await readLegacyAcl(client);
  const key = (row: AclEntry) => JSON.stringify(row);
  const previous = new Set(before.map(key));
  const current = (await client.query<{ identity: string }>('SELECT current_user AS identity')).rows[0]?.identity;
  for (const row of after) {
    if (previous.has(key(row))) continue;
    if (row.grantor !== current || row.grantable
      || !['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'USAGE'].includes(row.privilege)) {
      throw new Error('Cannot prove legacy ACL delta; migration rolled back.');
    }
    if (row.object.startsWith('table:')) {
      await client.query(`REVOKE ${row.privilege} ON TABLE public.${quoteIdent(row.object.slice(6))} FROM smartpack_app`);
    } else if (row.object === 'schema:public' && row.privilege === 'USAGE') {
      await client.query('REVOKE USAGE ON SCHEMA public FROM smartpack_app');
    } else {
      const [, owner, namespace, kind] = row.object.split(':');
      const target = (await client.query<{ valid: boolean }>(`
        SELECT $1::oid = (SELECT oid FROM pg_roles WHERE rolname = current_user)
          AND $2::oid = 'public'::regnamespace AS valid`, [owner, namespace])).rows[0];
      if (!target?.valid || kind !== 'r') throw new Error('Unrecognized legacy default ACL delta.');
      await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ${row.privilege} ON TABLES FROM smartpack_app`);
    }
  }
  if (JSON.stringify(await readLegacyAcl(client)) !== JSON.stringify(before)) {
    throw new Error('Legacy ACL compensation did not restore the exact prior state.');
  }
}

export async function coordinatePermissions(client: DbClient, user: string): Promise<void> {
  await checkRuntimeRole(client, user);
  const role = quoteIdent(user);
  const db = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name;
  if (!db) throw new Error('Database identity unavailable.');
  await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(db)} TO ${role}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  const drift: string[] = [];
  for (const [table, operations] of Object.entries(TABLE_PERMISSIONS)) {
    const available = (await client.query<{ present: boolean }>('SELECT to_regclass($1) IS NOT NULL AS present', [`public.${table}`])).rows[0]?.present;
    if (!available) throw new Error('Required business relation is missing; permission coordination stopped.');
    for (const operation of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      if ((operations as readonly string[]).includes(operation)) continue;
      if ((await client.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [user, `public.${table}`, operation],
      )).rows[0]?.allowed) drift.push(`${table}:${operation}`);
    }
    for (const operation of operations) {
      const canGrant = (await client.query<{ allowed: boolean }>(
        'SELECT has_table_privilege(current_user, $1, $2) AS allowed',
        [`public.${table}`, `${operation} WITH GRANT OPTION`],
      )).rows[0]?.allowed;
      if (!canGrant) throw new Error('Migration identity lacks required object grant authority.');
    }
    await client.query(`GRANT ${operations.join(', ')} ON TABLE public.${quoteIdent(table)} TO ${role}`);
    for (const operation of operations) {
      if (!(await client.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed', [user, `public.${table}`, operation],
      )).rows[0]?.allowed) throw new Error('Required runtime permission was not established.');
    }
  }
  const defaults = await client.query(`SELECT 1 FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)`, [user]);
  if (defaults.rows.length) drift.push('existing-default-acl');
  if (drift.length) {
    console.warn('[runtime-permission-drift] Existing privileges retained; approved targeted maintenance required:', drift.join(', '));
  }
  const dangerous = await client.query<{ unsafe: boolean }>(`
    SELECT has_schema_privilege($1, 'public', 'CREATE')
      OR EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') AND (
          has_table_privilege($1, c.oid, 'TRUNCATE,REFERENCES,TRIGGER')
          OR (c.relname = 'schema_migrations' AND has_table_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,DELETE'))
        )) AS unsafe
  `, [user]);
  if (dangerous.rows[0]?.unsafe !== false) throw new Error('Runtime effective privileges require approved targeted maintenance.');
}

export async function checkRuntimeRole(client: DbClient, user: string): Promise<void> {
  const result = await client.query<{ safe: boolean }>(`
    SELECT r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
      OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
      AND shobj_description(r.oid, 'pg_authid') = 'smartpack-runtime:' || d.oid::text
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = r.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datdba = r.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE a.grantee = r.oid AND a.is_grantable)
      AND NOT EXISTS (SELECT 1 FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
        WHERE a.grantee = r.oid AND a.is_grantable)
      AND NOT EXISTS (SELECT 1 FROM pg_database db CROSS JOIN LATERAL aclexplode(db.datacl) a
        WHERE a.grantee = r.oid AND a.is_grantable)
      AS safe
    FROM pg_roles r CROSS JOIN pg_database d
    WHERE r.rolname = $1 AND d.datname = current_database()
  `, [user]);
  if (result.rows[0]?.safe !== true) {
    throw new Error('Runtime identity is missing or not a dedicated restricted identity; use formal initialization with a new dedicated role.');
  }
}

export async function verifyRuntimeConnection(client: DbClient, config: RuntimeIdentity): Promise<string> {
  const parsed = parseRuntimeIdentity(config);
  await checkRuntimeRole(client, parsed.user);
  const runtimePool = createPool(config.appUrl);
  try {
    const sql = `SELECT current_user AS identity, current_database() AS database,
      (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS oid,
      inet_server_addr()::text AS address, inet_server_port() AS port`;
    const admin = (await client.query(sql)).rows[0];
    const runtime = (await runtimePool.query(sql)).rows[0];
    if (!admin || !runtime || admin.identity !== parsed.adminUser || runtime.identity !== parsed.user
      || ['database', 'oid', 'address', 'port'].some((key) => admin[key] !== runtime[key])) {
      throw new Error();
    }
    return parsed.user;
  } catch {
    throw new Error('Runtime identity connection verification failed.');
  } finally {
    await runtimePool.end();
  }
}

/** Explicit provisioning only. The same SQL is executed by first-boot Compose. */
export async function initializeRole(pool: DbPool, config: RuntimeIdentity): Promise<void> {
  const { user, password } = parseRuntimeIdentity(config);
  const sql = fs.readFileSync('deploy/postgres-init.sql', 'utf8').split('-- BEGIN SHARED INITIALIZATION')[1];
  if (!sql) throw new Error('Formal role initialization SQL is unavailable.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user]);
    if (existing.rows.length) await verifyRuntimeConnection(client, config);
    await client.query("SELECT set_config('smartpack.init_app_user', $1, true), set_config('smartpack.init_app_password', $2, true)", [user, password]);
    await client.query(sql);
    await checkRuntimeRole(client, user);
    await client.query('COMMIT');
    await verifyRuntimeConnection(client, config);
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    throw new Error('Formal runtime initialization failed; no existing identity was modified.');
  } finally {
    client.release();
  }
}
