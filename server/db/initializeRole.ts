import fs from 'node:fs';
import { createPool, type DbClient, type DbPool } from './pool';
import {
  DEFAULT_RUNTIME_ROLE,
  TABLE_PERMISSIONS,
  captureAuthorizationSnapshot,
  checkRuntimeRole,
  diffSnapshots,
  formatFindings,
  inspectAuthorizationDrift,
  logAuthorizationDiff,
  logAuthorizationReport,
  quoteIdent,
  verifyGrantAuthority,
  verifyRuntimeEffectiveMatrix,
  type AuthorizationDriftReport,
  type AuthorizationFinding,
} from './authorization';

export {
  TABLE_PERMISSIONS,
  checkRuntimeRole,
  quoteIdent,
  verifyGrantAuthority,
  verifyRuntimeEffectiveMatrix,
};
export type { AuthorizationDriftReport, AuthorizationFinding };

export interface RuntimeIdentity {
  adminUrl: string;
  appUrl: string;
}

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

function configuredAdminIdentity(config: RuntimeIdentity) {
  const parsed = parseRuntimeIdentity(config);
  const adminUrl = new URL(config.adminUrl);
  const database = decodeURIComponent(adminUrl.pathname.replace(/^\//, ''));
  const port = adminUrl.port ? Number(adminUrl.port) : 5432;
  return { ...parsed, database, port };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function redactSecrets(message: string, secrets: readonly string[]): string {
  let output = message;
  for (const secret of secrets) {
    if (!secret) continue;
    output = output.replaceAll(secret, '[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) output = output.replaceAll(encoded, '[REDACTED]');
  }
  return output;
}

/**
 * Read-only comparison of the live admin connection with the explicit
 * configuration. Prevents a wrong pool (e.g. database A) from creating cluster
 * roles or DDL for a configuration targeting database B.
 */
export async function verifyAdminConnection(client: DbClient, config: RuntimeIdentity): Promise<string> {
  const parsed = configuredAdminIdentity(config);
  let row: { identity: string; database: string; port: number | null } | undefined;
  try {
    const result = await client.query<{ identity: string; database: string; port: number | null }>(
      'SELECT current_user AS identity, current_database() AS database, inet_server_port() AS port',
    );
    row = result.rows[0];
  } catch {
    throw new Error('Admin connection verification failed: unable to read the active admin connection identity.');
  }
  const portMatches = row?.port === null || row?.port === undefined || Number(row.port) === parsed.port;
  if (!row || row.identity !== parsed.adminUser || row.database !== parsed.database || !portMatches) {
    throw new Error(
      'Admin connection verification failed: the active admin connection does not match the configured admin identity and database; no changes were made.',
    );
  }
  return parsed.adminUser;
}

export async function verifyRuntimeConnection(client: DbClient, config: RuntimeIdentity): Promise<string> {
  const parsed = parseRuntimeIdentity(config);
  await verifyAdminConnection(client, config);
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

export async function inspectRuntimeAuthorization(
  client: DbClient,
  user: string,
): Promise<AuthorizationDriftReport> {
  return inspectAuthorizationDrift(client, user);
}

export function assertNoDangerousAuthorizationDrift(
  report: AuthorizationDriftReport,
  label: string,
): void {
  logAuthorizationReport(label, report);
  if (report.dangerous.length > 0) {
    throw new Error(
      `Dangerous runtime authorization drift requires approved targeted maintenance; no privileges were revoked. ${formatFindings(report.dangerous)}`,
    );
  }
}

export async function coordinatePermissions(client: DbClient, user: string): Promise<void> {
  const report = await inspectRuntimeAuthorization(client, user);
  assertNoDangerousAuthorizationDrift(report, 'coordinatePermissions');
  await verifyGrantAuthority(client);

  const dbRes = await client.query<{ name: string }>('SELECT current_database() AS name');
  const db = dbRes.rows[0]?.name;
  if (!db) throw new Error('Database identity unavailable.');
  const adminRes = await client.query<{ identity: string }>('SELECT current_user AS identity');
  const monitoredRoles = Array.from(new Set([user, DEFAULT_RUNTIME_ROLE, adminRes.rows[0]?.identity ?? ''])).filter(Boolean);
  const before = await captureAuthorizationSnapshot(client, { monitoredRoles });

  await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(db)} TO ${quoteIdent(user)}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${quoteIdent(user)}`);
  for (const [table, operations] of Object.entries(TABLE_PERMISSIONS)) {
    await client.query(
      `GRANT ${operations.join(', ')} ON TABLE public.${quoteIdent(table)} TO ${quoteIdent(user)}`,
    );
  }

  await verifyRuntimeEffectiveMatrix(client, user);
  const after = await captureAuthorizationSnapshot(client, { monitoredRoles });
  logAuthorizationDiff('coordinatePermissions', diffSnapshots(before, after));
}

function loadSharedInitializationSql(): string {
  const sql = fs.readFileSync('deploy/postgres-init.sql', 'utf8').split('-- BEGIN SHARED INITIALIZATION')[1];
  if (!sql) throw new Error('Formal role initialization SQL is unavailable.');
  return sql;
}

async function verifyInitializationAuthority(client: DbClient, roleExists: boolean): Promise<void> {
  const attrs = await client.query<{ rolsuper: boolean; rolcreaterole: boolean }>(
    'SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user',
  );
  const row = attrs.rows[0];
  if (!row) throw new Error('Admin connection role attributes are unavailable.');
  if (!roleExists && !row.rolsuper && !row.rolcreaterole) {
    throw new Error('Admin identity lacks required role creation authority; no changes were made.');
  }
  const grants = await client.query<{
    db_ok: boolean;
    schema_ok: boolean;
    schema_usage: boolean;
  }>(`
    SELECT has_database_privilege(current_user, current_database(), 'CONNECT WITH GRANT OPTION') AS db_ok,
      has_schema_privilege(current_user, 'public', 'USAGE WITH GRANT OPTION') AS schema_ok,
      has_schema_privilege(current_user, 'public', 'USAGE') AS schema_usage
  `);
  const grantsRow = grants.rows[0];
  if (!grantsRow?.db_ok || !grantsRow.schema_ok || !grantsRow.schema_usage) {
    throw new Error(
      'Admin identity lacks required database/schema grant authority for formal initialization; no changes were made.',
    );
  }
}

/**
 * Explicit formal provisioning only. Reuses the same DO block as first-boot
 * Compose initialization. Existing roles are verified read-only before the
 * transaction and are never re-passworded, have owners changed, or have
 * privileges revoked. Error phases are reported separately:
 *  - before transaction: no changes were made;
 *  - transaction/rollback: rollback confirmed, no committed changes;
 *  - after COMMIT: changes may be committed and recovery steps are reported.
 */
export async function initializeRole(pool: DbPool, config: RuntimeIdentity): Promise<void> {
  const parsed = parseRuntimeIdentity(config);
  const { user, password } = parsed;
  const adminUrl = new URL(config.adminUrl);
  const adminPassword = adminUrl.password ? decodeURIComponent(adminUrl.password) : '';
  const secrets = [password, adminPassword].filter((secret) => secret.length > 0);
  const monitoredRoles = [user, parsed.adminUser, DEFAULT_RUNTIME_ROLE];

  let sql: string;
  try {
    sql = loadSharedInitializationSql();
  } catch (err) {
    throw new Error(
      `Formal runtime initialization failed before transaction; no changes were made: ${redactSecrets(errorMessage(err), secrets)}`,
    );
  }

  const client = await pool.connect();
  try {
    let beforeSnapshot: string[];
    try {
      await verifyAdminConnection(client, config);
      const existing = await client.query<{ present: boolean }>(
        'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS present',
        [user],
      );
      const roleExists = existing.rows[0]?.present === true;
      if (roleExists) {
        await verifyRuntimeConnection(client, config);
        const existingDrift = await inspectAuthorizationDrift(client, user);
        assertNoDangerousAuthorizationDrift(existingDrift, 'initializeRole.preflight');
      }
      await verifyInitializationAuthority(client, roleExists);
      beforeSnapshot = await captureAuthorizationSnapshot(client, { monitoredRoles });
    } catch (err) {
      throw new Error(
        `Formal runtime initialization failed before transaction; no changes were made: ${redactSecrets(errorMessage(err), secrets)}`,
      );
    }

    let commitAttempted = false;
    let afterSnapshot: string[] = [];
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('smartpack.init_app_user', $1, true), set_config('smartpack.init_app_password', $2, true)",
        [user, password],
      );
      await client.query(sql);
      await checkRuntimeRole(client, user);
      afterSnapshot = await captureAuthorizationSnapshot(client, { monitoredRoles });
      commitAttempted = true;
      await client.query('COMMIT');
    } catch (err) {
      let rollbackSucceeded = false;
      let rollbackCause = '';
      try {
        await client.query('ROLLBACK');
        rollbackSucceeded = true;
      } catch (rollbackErr) {
        rollbackCause = errorMessage(rollbackErr);
      }
      const cause = redactSecrets(errorMessage(err), secrets);
      if (commitAttempted) {
        throw new Error(
          `Formal runtime initialization COMMIT outcome could not be confirmed; role or privilege changes may have been committed. Recovery: inspect pg_roles, database/schema ACLs and default ACLs for ${user} before retrying. Cause: ${cause}`,
        );
      }
      if (!rollbackSucceeded) {
        throw new Error(
          `Formal runtime initialization failed and ROLLBACK could not be confirmed; role or privilege changes may have been committed or left in an uncertain state. Recovery: inspect pg_roles, database/schema ACLs and default ACLs for ${user} before retrying. Cause: ${cause}; rollback error: ${redactSecrets(rollbackCause, secrets)}`,
        );
      }
      try {
        const afterRollback = await captureAuthorizationSnapshot(client, { monitoredRoles });
        logAuthorizationDiff('initializeRole rollback', diffSnapshots(beforeSnapshot, afterRollback));
      } catch {
        // Rollback was confirmed; snapshot diagnostics are best-effort here.
      }
      throw new Error(
        `Formal runtime initialization transaction rolled back; no role or privilege changes were committed. Cause: ${cause}`,
      );
    }

    logAuthorizationDiff('initializeRole', diffSnapshots(beforeSnapshot, afterSnapshot));

    try {
      await verifyRuntimeConnection(client, config);
    } catch (err) {
      throw new Error(
        `Formal runtime initialization committed changes, but post-commit connectivity verification failed; the role and its grants may have been committed. Recovery: inspect pg_roles, database/schema ACLs and default ACLs for ${user}, verify credentials and connectivity, then re-run formal initialization or verification without assuming rollback. Cause: ${redactSecrets(errorMessage(err), secrets)}`,
      );
    }
  } finally {
    client.release();
  }
}
