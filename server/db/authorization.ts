import type { DbClient } from './pool';

export const DEFAULT_RUNTIME_ROLE = 'smartpack_app';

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

export type RuntimeTable = keyof typeof TABLE_PERMISSIONS;
export const ALL_TABLE_OPERATIONS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const;

export const quoteIdent = (value: string) => `"${value.replaceAll('"', '""')}"`;

export interface AuthorizationFinding {
  severity: 'dangerous' | 'retained' | 'baseline';
  scope: 'target' | 'legacy-role' | 'public' | 'default-acl' | 'unrelated-object' | 'baseline';
  object: string;
  privilege: string;
  source: string;
  grantor?: string;
  grantable?: boolean;
  detail: string;
}

export interface AuthorizationDriftReport {
  findings: AuthorizationFinding[];
  dangerous: AuthorizationFinding[];
  retained: AuthorizationFinding[];
  baseline: AuthorizationFinding[];
}

function buildReport(findings: AuthorizationFinding[]): AuthorizationDriftReport {
  return {
    findings,
    dangerous: findings.filter((finding) => finding.severity === 'dangerous'),
    retained: findings.filter((finding) => finding.severity === 'retained'),
    baseline: findings.filter((finding) => finding.severity === 'baseline'),
  };
}

export function formatFinding(finding: AuthorizationFinding): string {
  const flags = [`source=${finding.source}`];
  if (finding.grantor) flags.push(`grantor=${finding.grantor}`);
  if (finding.grantable) flags.push('grantable=true');
  return `[${finding.severity}] ${finding.scope} ${finding.object} ${finding.privilege} ${flags.join(' ')} (${finding.detail})`;
}

export function formatFindings(findings: readonly AuthorizationFinding[]): string {
  return findings.map(formatFinding).join(' ; ');
}

interface RoleDiagnostics {
  rolname: string;
  rolcanlogin: boolean;
  rolsuper: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolinherit: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  purpose: string | null;
  database_oid: string;
  member_of: string | null;
  has_members: string | null;
  owned_relations: string | null;
  owned_namespaces: string | null;
  owned_databases: string | null;
  owned_procedures: string | null;
  owned_types: string | null;
  grantable_relations: string | null;
  grantable_namespaces: string | null;
  grantable_databases: string | null;
  grantable_default_acl: string | null;
  grantable_columns: string | null;
  owned_default_acl: string | null;
}

const ROLE_DIAGNOSTICS_SQL = `
  SELECT r.rolname, r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolinherit,
    r.rolreplication, r.rolbypassrls,
    shobj_description(r.oid, 'pg_authid') AS purpose,
    d.oid::text AS database_oid,
    (SELECT string_agg(m.member::regrole::text || '<-' || m.roleid::regrole::text, ', '
        ORDER BY m.roleid::regrole::text, m.member::regrole::text)
       FROM pg_auth_members m WHERE m.member = r.oid) AS member_of,
    (SELECT string_agg(m.member::regrole::text || '->' || m.roleid::regrole::text, ', '
        ORDER BY m.roleid::regrole::text, m.member::regrole::text)
       FROM pg_auth_members m WHERE m.roleid = r.oid) AS has_members,
    (SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY n.nspname, c.relname)
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relowner = r.oid) AS owned_relations,
    (SELECT string_agg(format('%I', n.nspname), ', ' ORDER BY n.nspname)
       FROM pg_namespace n WHERE n.nspowner = r.oid) AS owned_namespaces,
    (SELECT string_agg(format('%I', db.datname), ', ' ORDER BY db.datname)
       FROM pg_database db WHERE db.datdba = r.oid) AS owned_databases,
    (SELECT string_agg(format('%I.%I', n.nspname, p.proname), ', ' ORDER BY n.nspname, p.proname)
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proowner = r.oid) AS owned_procedures,
    (SELECT string_agg(format('%I.%I', n.nspname, t.typname), ', ' ORDER BY n.nspname, t.typname)
       FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typowner = r.oid) AS owned_types,
    (SELECT string_agg(format('%I.%I:%s', n.nspname, c.relname, a.privilege_type), ', ')
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(c.relacl) a
       WHERE a.grantee = r.oid AND a.is_grantable) AS grantable_relations,
    (SELECT string_agg(format('%I:%s', n.nspname, a.privilege_type), ', ')
       FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
       WHERE a.grantee = r.oid AND a.is_grantable) AS grantable_namespaces,
    (SELECT string_agg(format('%I:%s', db.datname, a.privilege_type), ', ')
       FROM pg_database db CROSS JOIN LATERAL aclexplode(db.datacl) a
       WHERE a.grantee = r.oid AND a.is_grantable) AS grantable_databases,
    (SELECT string_agg(format('%s:%s:%s', pg_get_userbyid(d.defaclrole), COALESCE(n.nspname, '*'), a.privilege_type), ', ')
       FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
       CROSS JOIN LATERAL aclexplode(d.defaclacl) a
       WHERE a.grantee = r.oid AND a.is_grantable) AS grantable_default_acl,
    (SELECT string_agg(format('%I.%I:%s', n.nspname, c.relname, a.privilege_type), ', ')
       FROM pg_attribute att JOIN pg_class c ON c.oid = att.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(att.attacl) a
       WHERE att.attacl IS NOT NULL AND att.attnum > 0 AND NOT att.attisdropped
         AND a.grantee = r.oid AND a.is_grantable) AS grantable_columns,
    (SELECT string_agg(format('%s:%s:%s', pg_get_userbyid(d.defaclrole), COALESCE(n.nspname, '*'), d.defaclobjtype), ', ')
       FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
       WHERE d.defaclrole = r.oid) AS owned_default_acl
  FROM pg_roles r CROSS JOIN pg_database d
  WHERE r.rolname = ANY($1::text[]) AND d.datname = current_database()
  ORDER BY r.rolname
`;

async function readRoleDiagnostics(client: DbClient, users: readonly string[]): Promise<RoleDiagnostics[]> {
  const result = await client.query<RoleDiagnostics>(ROLE_DIAGNOSTICS_SQL, [Array.from(new Set(users))]);
  return result.rows;
}

function targetUnsafeReasons(row: RoleDiagnostics): string[] {
  const reasons: string[] = [];
  if (!row.rolcanlogin) reasons.push('role cannot login');
  if (row.rolsuper) reasons.push('role has SUPERUSER');
  if (row.rolcreatedb) reasons.push('role has CREATEDB');
  if (row.rolcreaterole) reasons.push('role has CREATEROLE');
  if (row.rolinherit) reasons.push('role has INHERIT');
  if (row.rolreplication) reasons.push('role has REPLICATION');
  if (row.rolbypassrls) reasons.push('role has BYPASSRLS');
  if (row.purpose !== `smartpack-runtime:${row.database_oid}`) reasons.push('role purpose comment missing or mismatched');
  if (row.member_of) reasons.push(`role is a member of another role (${row.member_of})`);
  if (row.has_members) reasons.push(`other roles are members of this role (${row.has_members})`);
  if (row.owned_relations) reasons.push(`owns relation(s) ${row.owned_relations}`);
  if (row.owned_namespaces) reasons.push(`owns namespace(s) ${row.owned_namespaces}`);
  if (row.owned_databases) reasons.push(`owns database(s) ${row.owned_databases}`);
  if (row.owned_procedures) reasons.push(`owns procedure(s) ${row.owned_procedures}`);
  if (row.owned_types) reasons.push(`owns type(s) ${row.owned_types}`);
  if (row.grantable_relations) reasons.push(`has grant option on relation(s) ${row.grantable_relations}`);
  if (row.grantable_namespaces) reasons.push(`has grant option on namespace(s) ${row.grantable_namespaces}`);
  if (row.grantable_databases) reasons.push(`has grant option on database(s) ${row.grantable_databases}`);
  if (row.grantable_default_acl) reasons.push(`has grant option in default ACL ${row.grantable_default_acl}`);
  if (row.grantable_columns) reasons.push(`has grant option on column(s) ${row.grantable_columns}`);
  if (row.owned_default_acl) reasons.push(`owns default ACL definition(s) ${row.owned_default_acl}`);
  return reasons;
}

function legacyStructuralReasons(row: RoleDiagnostics): { dangerous: string[]; retained: string[] } {
  const dangerous: string[] = [];
  const retained: string[] = [];
  if (row.rolsuper) dangerous.push('role has SUPERUSER');
  if (row.rolcreatedb) dangerous.push('role has CREATEDB');
  if (row.rolcreaterole) dangerous.push('role has CREATEROLE');
  if (row.rolinherit) dangerous.push('role has INHERIT');
  if (row.rolreplication) dangerous.push('role has REPLICATION');
  if (row.rolbypassrls) dangerous.push('role has BYPASSRLS');
  if (row.member_of) dangerous.push(`role is a member of another role (${row.member_of})`);
  if (row.has_members) dangerous.push(`other roles are members of this role (${row.has_members})`);
  if (row.grantable_relations) dangerous.push(`has grant option on relation(s) ${row.grantable_relations}`);
  if (row.grantable_namespaces) dangerous.push(`has grant option on namespace(s) ${row.grantable_namespaces}`);
  if (row.grantable_databases) dangerous.push(`has grant option on database(s) ${row.grantable_databases}`);
  if (row.grantable_default_acl) dangerous.push(`has grant option in default ACL ${row.grantable_default_acl}`);
  if (row.grantable_columns) dangerous.push(`has grant option on column(s) ${row.grantable_columns}`);
  if (row.owned_default_acl) dangerous.push(`owns default ACL definition(s) ${row.owned_default_acl}`);
  if (row.purpose !== `smartpack-runtime:${row.database_oid}`) retained.push('legacy purpose comment missing or unverified');
  if (row.owned_relations) retained.push(`owns relation(s) ${row.owned_relations}`);
  if (row.owned_namespaces) retained.push(`owns namespace(s) ${row.owned_namespaces}`);
  if (row.owned_databases) retained.push(`owns database(s) ${row.owned_databases}`);
  if (row.owned_procedures) retained.push(`owns procedure(s) ${row.owned_procedures}`);
  if (row.owned_types) retained.push(`owns type(s) ${row.owned_types}`);
  return { dangerous, retained };
}

export async function checkRuntimeRole(client: DbClient, user: string): Promise<void> {
  const rows = await readRoleDiagnostics(client, [user]);
  const row = rows[0];
  const reasons = row ? targetUnsafeReasons(row) : ['role does not exist'];
  if (reasons.length > 0) {
    throw new Error(
      `Dangerous runtime authorization drift: runtime identity is missing or not a dedicated restricted identity (${reasons.join('; ')}); use formal initialization with a new dedicated role.`,
    );
  }
}

export interface SnapshotOptions {
  monitoredRoles?: readonly string[];
  /**
   * Diagnostic display defaults to filtering system-schema ownership noise
   * (pg_catalog/information_schema/pg_toast) from role snapshot lines. Set to
   * false for security-critical exact-state comparisons; the underlying role
   * diagnostics and drift checks are never filtered.
   */
  filterSystemForDisplay?: boolean;
}

const SYSTEM_DISPLAY_OBJECT_RE = /^"?(?:pg_catalog|information_schema|pg_toast)"?\./;
const SYSTEM_DISPLAY_NAMESPACE_RE = /^"?(?:pg_catalog|information_schema|pg_toast)"?$/;

/**
 * Display-only filtering for the large cached diagnostic snapshot. Safety
 * decisions (checkRuntimeRole and drift inspection) continue to consume the
 * unfiltered role diagnostics so their collection scope is not narrowed.
 */
function filterSystemObjectsForDisplay(value: string | null): string | null {
  if (!value) return value;
  const entries = value.split(', ').filter((entry) => !SYSTEM_DISPLAY_OBJECT_RE.test(entry));
  return entries.length > 0 ? entries.join(', ') : null;
}

function filterSystemNamespacesForDisplay(value: string | null): string | null {
  if (!value) return value;
  const entries = value.split(', ').filter((entry) => !SYSTEM_DISPLAY_NAMESPACE_RE.test(entry));
  return entries.length > 0 ? entries.join(', ') : null;
}

export async function captureAuthorizationSnapshot(
  client: DbClient,
  options: SnapshotOptions = {},
): Promise<string[]> {
  const monitored = Array.from(new Set((options.monitoredRoles ?? []).filter(Boolean))).sort();
  const lines: string[] = [];

  const db = await client.query<{
    name: string; owner: string; acl: string | null; acl_null: boolean;
  }>(`
    SELECT current_database() AS name, pg_get_userbyid(datdba) AS owner,
      datacl::text AS acl, (datacl IS NULL) AS acl_null
    FROM pg_database WHERE datname = current_database()
  `);
  for (const row of db.rows) {
    lines.push(`database:${row.name} owner=${row.owner} acl=${row.acl ?? 'NULL'} acl-null=${row.acl_null}`);
  }

  const schemas = await client.query<{
    nspname: string; owner: string; acl: string | null; acl_null: boolean;
  }>(`
    SELECT n.nspname, pg_get_userbyid(n.nspowner) AS owner,
      n.nspacl::text AS acl, (n.nspacl IS NULL) AS acl_null
    FROM pg_namespace n
    WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
    ORDER BY n.nspname
  `);
  for (const row of schemas.rows) {
    lines.push(`schema:${row.nspname} owner=${row.owner} acl=${row.acl ?? 'NULL'} acl-null=${row.acl_null}`);
  }

  const relations = await client.query<{
    schema: string; name: string; kind: string; owner: string; acl: string | null; acl_null: boolean;
  }>(`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
      pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS acl, (c.relacl IS NULL) AS acl_null
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ORDER BY n.nspname, c.relname
  `);
  for (const row of relations.rows) {
    lines.push(
      `relation:${row.schema}.${row.name} kind=${row.kind} owner=${row.owner} acl=${row.acl ?? 'NULL'} acl-null=${row.acl_null}`,
    );
  }

  const defaultAcl = await client.query<{
    owner: string; schema: string; objtype: string; acl: string | null;
  }>(`
    SELECT pg_get_userbyid(d.defaclrole) AS owner, COALESCE(n.nspname, '*') AS schema,
      d.defaclobjtype AS objtype, d.defaclacl::text AS acl
    FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    ORDER BY pg_get_userbyid(d.defaclrole), COALESCE(n.nspname, '*'), d.defaclobjtype
  `);
  for (const row of defaultAcl.rows) {
    lines.push(`default-acl:owner=${row.owner} schema=${row.schema} type=${row.objtype} acl=${row.acl ?? 'NULL'}`);
  }

  if (monitored.length > 0) {
    const roles = await readRoleDiagnostics(client, monitored);
    const filterForDisplay = options.filterSystemForDisplay !== false;
    for (const row of roles) {
      const purposeVerified = row.purpose === `smartpack-runtime:${row.database_oid}`;
      const displayOwnedRelations = filterForDisplay ? filterSystemObjectsForDisplay(row.owned_relations) : row.owned_relations;
      const displayOwnedNamespaces = filterForDisplay ? filterSystemNamespacesForDisplay(row.owned_namespaces) : row.owned_namespaces;
      const displayOwnedProcedures = filterForDisplay ? filterSystemObjectsForDisplay(row.owned_procedures) : row.owned_procedures;
      const displayOwnedTypes = filterForDisplay ? filterSystemObjectsForDisplay(row.owned_types) : row.owned_types;
      lines.push(
        `role:${row.rolname} login=${row.rolcanlogin} super=${row.rolsuper} createdb=${row.rolcreatedb}` +
        ` createrole=${row.rolcreaterole} inherit=${row.rolinherit} replication=${row.rolreplication}` +
        ` bypassrls=${row.rolbypassrls} purpose=${purposeVerified ? 'verified' : 'unverified'}` +
        ` member_of=${row.member_of ?? 'NULL'} has_members=${row.has_members ?? 'NULL'}` +
        ` owned_relations=${displayOwnedRelations ?? 'NULL'} owned_namespaces=${displayOwnedNamespaces ?? 'NULL'}` +
        ` owned_databases=${row.owned_databases ?? 'NULL'} owned_procedures=${displayOwnedProcedures ?? 'NULL'}` +
        ` owned_types=${displayOwnedTypes ?? 'NULL'} owned_default_acl=${row.owned_default_acl ?? 'NULL'}` +
        ` grantable_relations=${row.grantable_relations ?? 'NULL'}` +
        ` grantable_namespaces=${row.grantable_namespaces ?? 'NULL'}` +
        ` grantable_databases=${row.grantable_databases ?? 'NULL'}` +
        ` grantable_default_acl=${row.grantable_default_acl ?? 'NULL'}` +
        ` grantable_columns=${row.grantable_columns ?? 'NULL'}`,
      );
    }
  }

  return Array.from(new Set(lines)).sort();
}

export function diffSnapshots(before: readonly string[], after: readonly string[]): string[] {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const removed = before.filter((line) => !afterSet.has(line)).sort();
  const added = after.filter((line) => !beforeSet.has(line)).sort();
  return [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)];
}

export function logAuthorizationDiff(
  label: string,
  diff: readonly string[],
  log: (message: string) => void = (message) => console.info(message),
): void {
  if (diff.length === 0) {
    log(`[authorization-diff] ${label}: no catalog or ACL change`);
    return;
  }
  log(`[authorization-diff] ${label}: ${diff.join(' | ')}`);
}

interface AclEntryRow {
  grantee: string;
  privilege: string;
  grantor: string;
  grantable: boolean;
}

interface RelationAclRow extends AclEntryRow {
  schema: string;
  name: string;
  kind: string;
  owner: string;
  acl_null: boolean;
}

interface DatabaseAclRow extends AclEntryRow {
  name: string;
  owner: string;
  acl_null: boolean;
}

interface SchemaAclRow extends AclEntryRow {
  name: string;
  owner: string;
  acl_null: boolean;
}

interface DefaultAclRow extends AclEntryRow {
  owner: string;
  schema: string;
  objtype: string;
}

interface ColumnAclRow extends AclEntryRow {
  schema: string;
  table: string;
  column: string;
  owner: string;
}

function pushFinding(findings: AuthorizationFinding[], finding: AuthorizationFinding): void {
  findings.push(finding);
}

export async function inspectAuthorizationDrift(
  client: DbClient,
  targetUser: string,
): Promise<AuthorizationDriftReport> {
  const roleRows = await readRoleDiagnostics(
    client,
    targetUser === DEFAULT_RUNTIME_ROLE ? [targetUser] : [targetUser, DEFAULT_RUNTIME_ROLE],
  );
  const targetRow = roleRows.find((row) => row.rolname === targetUser);
  const targetReasons = targetRow ? targetUnsafeReasons(targetRow) : ['role does not exist'];
  if (targetReasons.length > 0) {
    throw new Error(
      `Dangerous runtime authorization drift: runtime identity is missing or not a dedicated restricted identity (${targetReasons.join('; ')}); use formal initialization with a new dedicated role.`,
    );
  }

  const findings: AuthorizationFinding[] = [];
  const legacyRole = targetUser === DEFAULT_RUNTIME_ROLE
    ? undefined
    : roleRows.find((row) => row.rolname === DEFAULT_RUNTIME_ROLE);

  if (legacyRole) {
    const structural = legacyStructuralReasons(legacyRole);
    for (const reason of structural.dangerous) {
      pushFinding(findings, {
        severity: 'dangerous',
        scope: 'legacy-role',
        object: `role:${DEFAULT_RUNTIME_ROLE}`,
        privilege: 'STRUCTURAL',
        source: 'structural',
        detail: reason,
      });
    }
    for (const reason of structural.retained) {
      pushFinding(findings, {
        severity: 'retained',
        scope: 'legacy-role',
        object: `role:${DEFAULT_RUNTIME_ROLE}`,
        privilege: 'OWNERSHIP_OR_PURPOSE',
        source: 'structural',
        detail: reason,
      });
    }
  }

  const dbRows = await client.query<DatabaseAclRow>(`
    SELECT d.datname AS name, pg_get_userbyid(d.datdba) AS owner, (d.datacl IS NULL) AS acl_null,
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
      a.privilege_type AS privilege, pg_get_userbyid(a.grantor) AS grantor, a.is_grantable AS grantable
    FROM pg_database d
    LEFT JOIN LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a ON true
    WHERE d.datname = current_database()
    ORDER BY grantee, privilege
  `);
  for (const row of dbRows.rows) {
    if (!row.grantee || row.grantee === row.owner) continue;
    const object = `database:${row.name}`;
    const defaultPublic = (row.privilege === 'CONNECT' || row.privilege === 'TEMP' || row.privilege === 'TEMPORARY')
      && row.grantor === row.owner && !row.grantable;
    if (row.grantee === 'PUBLIC') {
      if (defaultPublic) {
        pushFinding(findings, {
          severity: 'baseline', scope: 'baseline', object, privilege: row.privilege,
          source: 'public-default', grantor: row.grantor, grantable: row.grantable,
          detail: 'PostgreSQL default PUBLIC database privilege; not a direct runtime grant',
        });
      } else {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'public', object, privilege: row.privilege,
          source: 'public-explicit', grantor: row.grantor, grantable: row.grantable,
          detail: 'Explicit PUBLIC database privilege requires approved targeted maintenance',
        });
      }
      continue;
    }
    if (row.grantee === targetUser) {
      if (row.privilege === 'CONNECT') {
        pushFinding(findings, {
          severity: 'baseline', scope: 'target', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Approved runtime CONNECT grant',
        });
      } else {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'target', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Database CREATE/TEMP is not part of the approved runtime grants',
        });
      }
      continue;
    }
    if (legacyRole && row.grantee === DEFAULT_RUNTIME_ROLE) {
      if (row.privilege === 'CREATE') {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'legacy-role', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Legacy role has database CREATE',
        });
      } else if (row.privilege !== 'CONNECT' && row.privilege !== 'USAGE') {
        pushFinding(findings, {
          severity: 'retained', scope: 'legacy-role', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Existing legacy database privilege retained; approved targeted maintenance required',
        });
      }
    }
  }

  const schemaRows = await client.query<SchemaAclRow>(`
    SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner, (n.nspacl IS NULL) AS acl_null,
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
      a.privilege_type AS privilege, pg_get_userbyid(a.grantor) AS grantor, a.is_grantable AS grantable
    FROM pg_namespace n
    LEFT JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a ON true
    WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
    ORDER BY n.nspname, grantee, privilege
  `);
  for (const row of schemaRows.rows) {
    if (!row.grantee || row.grantee === row.owner) continue;
    const object = `schema:${row.name}`;
    const isPublicSchema = row.name === 'public';
    if (row.grantee === 'PUBLIC') {
      if (isPublicSchema && row.privilege === 'USAGE' && !row.grantable) {
        pushFinding(findings, {
          severity: 'baseline', scope: 'public', object, privilege: row.privilege,
          source: row.grantor === 'pg_database_owner' ? 'public-default' : 'public-explicit',
          grantor: row.grantor, grantable: row.grantable,
          detail: 'PUBLIC USAGE on public schema is the PostgreSQL 16 baseline',
        });
      } else {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'public', object, privilege: row.privilege,
          source: 'public-explicit', grantor: row.grantor, grantable: row.grantable,
          detail: 'Explicit PUBLIC schema privilege requires approved targeted maintenance',
        });
      }
      continue;
    }
    if (row.grantee === targetUser) {
      if (isPublicSchema && row.privilege === 'USAGE') {
        pushFinding(findings, {
          severity: 'baseline', scope: 'target', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Approved runtime public schema USAGE grant',
        });
      } else {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'target', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: isPublicSchema
            ? 'Schema CREATE is not part of the approved runtime grants'
            : 'Runtime role must not access unrelated schemas',
        });
      }
      continue;
    }
    if (legacyRole && row.grantee === DEFAULT_RUNTIME_ROLE) {
      if (row.privilege === 'CREATE') {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'legacy-role', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Legacy role has schema CREATE',
        });
      } else if (!(isPublicSchema && row.privilege === 'USAGE')) {
        pushFinding(findings, {
          severity: 'retained', scope: 'legacy-role', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Existing legacy schema privilege retained; approved targeted maintenance required',
        });
      }
    }
  }

  const relationRows = await client.query<RelationAclRow>(`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
      pg_get_userbyid(c.relowner) AS owner, (c.relacl IS NULL) AS acl_null,
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
      a.privilege_type AS privilege, pg_get_userbyid(a.grantor) AS grantor, a.is_grantable AS grantable
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN LATERAL aclexplode(
      COALESCE(c.relacl, acldefault((CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))
    ) a ON true
    WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ORDER BY n.nspname, c.relname, grantee, privilege
  `);

  const legacyRelationFindings = new Map<string, { privileges: string[]; grantor: string; grantable: boolean }>();
  for (const row of relationRows.rows) {
    if (!row.grantee || row.grantee === row.owner) continue;
    const isSequence = row.kind === 'S';
    const object = `relation:${row.schema}.${row.name}`;
    const isMatrixTable = row.schema === 'public' && !isSequence && Object.hasOwn(TABLE_PERMISSIONS, row.name);
    const isMigrationTable = row.schema === 'public' && !isSequence && row.name === 'schema_migrations';
    const allowed = isMatrixTable ? (TABLE_PERMISSIONS[row.name as RuntimeTable] as readonly string[]) : [];

    if (row.grantee === targetUser) {
      if (isMatrixTable) {
        if (!allowed.includes(row.privilege)) {
          const isDml = (ALL_TABLE_OPERATIONS as readonly string[]).includes(row.privilege);
          pushFinding(findings, {
            severity: 'dangerous', scope: 'target', object, privilege: row.privilege,
            source: 'direct', grantor: row.grantor, grantable: row.grantable,
            detail: isDml ? 'Unlisted runtime DML operation' : 'Privilege outside the approved matrix',
          });
        }
      } else if (isMigrationTable) {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'target', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Runtime role must not access schema_migrations',
        });
      } else {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'unrelated-object', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: isSequence
            ? 'Runtime role must not have sequence privileges (no sequences are currently approved)'
            : 'Runtime role must not access unrelated objects',
        });
      }
      continue;
    }

    if (row.grantee === 'PUBLIC') {
      pushFinding(findings, {
        severity: 'dangerous', scope: 'public', object, privilege: row.privilege,
        source: 'public-explicit', grantor: row.grantor, grantable: row.grantable,
        detail: isMigrationTable
          ? 'PUBLIC access to schema_migrations is forbidden'
          : 'Explicit PUBLIC relation privilege requires approved targeted maintenance',
      });
      continue;
    }

    if (legacyRole && row.grantee === DEFAULT_RUNTIME_ROLE) {
      const key = object;
      const current = legacyRelationFindings.get(key) ?? { privileges: [], grantor: row.grantor, grantable: false };
      const sequenceEscalation = isSequence && !['USAGE', 'SELECT'].includes(row.privilege);
      if (sequenceEscalation || row.privilege === 'TRUNCATE' || row.privilege === 'REFERENCES' || row.privilege === 'TRIGGER') {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'legacy-role', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: sequenceEscalation
            ? 'Legacy role has sequence privileges outside the approved matrix'
            : 'Legacy role has TRUNCATE/REFERENCES/TRIGGER outside the approved matrix',
        });
      } else if (!isMatrixTable || !allowed.includes(row.privilege)) {
        current.privileges.push(row.privilege);
        current.grantable = current.grantable || row.grantable;
        legacyRelationFindings.set(key, current);
      }
    }
  }
  for (const [object, entry] of Array.from(legacyRelationFindings.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    pushFinding(findings, {
      severity: 'retained', scope: 'legacy-role', object, privilege: entry.privileges.sort().join(','),
      source: 'direct', grantor: entry.grantor, grantable: entry.grantable,
      detail: 'Existing legacy wide DML retained; approved targeted maintenance required',
    });
  }

  const columnRows = await client.query<ColumnAclRow>(`
    SELECT n.nspname AS schema, c.relname AS table, att.attname AS column,
      pg_get_userbyid(c.relowner) AS owner,
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
      a.privilege_type AS privilege, pg_get_userbyid(a.grantor) AS grantor, a.is_grantable AS grantable
    FROM pg_attribute att JOIN pg_class c ON c.oid = att.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(att.attacl) a
    WHERE att.attacl IS NOT NULL AND att.attnum > 0 AND NOT att.attisdropped
      AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
      AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = ANY($1::text[]))
    ORDER BY n.nspname, c.relname, att.attname, grantee, privilege
  `, [Array.from(new Set([targetUser, DEFAULT_RUNTIME_ROLE]))]);
  for (const row of columnRows.rows) {
    if (row.grantee === row.owner) continue;
    const object = `column:${row.schema}.${row.table}.${row.column}`;
    if (row.grantee === targetUser) {
      pushFinding(findings, {
        severity: 'dangerous', scope: 'target', object, privilege: row.privilege,
        source: 'direct', grantor: row.grantor, grantable: row.grantable,
        detail: 'Column-level runtime privileges are outside the approved table matrix',
      });
    } else if (row.grantee === 'PUBLIC') {
      pushFinding(findings, {
        severity: 'dangerous', scope: 'public', object, privilege: row.privilege,
        source: 'public-explicit', grantor: row.grantor, grantable: row.grantable,
        detail: 'Explicit PUBLIC column privilege requires approved targeted maintenance',
      });
    } else if (legacyRole && row.grantee === DEFAULT_RUNTIME_ROLE) {
      const retainedLegacyColumn = ['SELECT', 'INSERT', 'UPDATE'].includes(row.privilege) && !row.grantable;
      if (retainedLegacyColumn) {
        pushFinding(findings, {
          severity: 'retained', scope: 'legacy-role', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Existing legacy column privilege retained; approved targeted maintenance required',
        });
      } else {
        pushFinding(findings, {
          severity: 'dangerous', scope: 'legacy-role', object, privilege: row.privilege,
          source: 'direct', grantor: row.grantor, grantable: row.grantable,
          detail: 'Legacy role column privilege outside the approved SELECT/INSERT/UPDATE set',
        });
      }
    }
  }

  const defaultAclRows = await client.query<DefaultAclRow>(`
    SELECT pg_get_userbyid(d.defaclrole) AS owner, COALESCE(n.nspname, '*') AS schema,
      d.defaclobjtype AS objtype,
      CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
      a.privilege_type AS privilege, pg_get_userbyid(a.grantor) AS grantor, a.is_grantable AS grantable
    FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
    LEFT JOIN LATERAL aclexplode(d.defaclacl) a ON true
    WHERE a.grantee IS NOT NULL
    ORDER BY owner, schema, objtype, grantee, privilege
  `);
  const defaultAgg = new Map<string, { row: DefaultAclRow; privileges: string[]; grantable: boolean }>();
  for (const row of defaultAclRows.rows) {
    if (!row.grantee) continue;
    const isTarget = row.grantee === targetUser;
    const isPublic = row.grantee === 'PUBLIC';
    const isLegacy = Boolean(legacyRole) && row.grantee === DEFAULT_RUNTIME_ROLE;
    if (!isTarget && !isPublic && !isLegacy) continue;
    const object = `default-acl:owner=${row.owner}:schema=${row.schema}:type=${row.objtype}`;
    if (isPublic) {
      pushFinding(findings, {
        severity: 'dangerous', scope: 'default-acl', object, privilege: row.privilege,
        source: 'public-explicit', grantor: row.grantor, grantable: row.grantable,
        detail: 'PUBLIC default ACL grants future objects without approval',
      });
      continue;
    }
    if (isTarget) {
      pushFinding(findings, {
        severity: 'dangerous', scope: 'default-acl', object, privilege: row.privilege,
        source: 'default-acl', grantor: row.grantor, grantable: row.grantable,
        detail: 'Default ACL pre-grants future objects to the runtime role',
      });
      continue;
    }
    const dangerousLegacy = row.grantable
      || (row.objtype === 'r'
        ? !['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(row.privilege)
        : row.objtype === 'S'
          ? !['USAGE', 'SELECT'].includes(row.privilege)
          : true);
    if (dangerousLegacy) {
      pushFinding(findings, {
        severity: 'dangerous', scope: 'legacy-role', object, privilege: row.privilege,
        source: 'default-acl', grantor: row.grantor, grantable: row.grantable,
        detail: 'Legacy default ACL includes future-grant escalation or non-table privileges',
      });
      continue;
    }
    const key = `${object}|${row.grantee}|${row.grantor}`;
    const current = defaultAgg.get(key) ?? { row, privileges: [], grantable: false };
    current.privileges.push(row.privilege);
    current.grantable = current.grantable || row.grantable;
    defaultAgg.set(key, current);
  }
  for (const [, entry] of Array.from(defaultAgg.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    pushFinding(findings, {
      severity: 'retained', scope: 'legacy-role',
      object: `default-acl:owner=${entry.row.owner}:schema=${entry.row.schema}:type=${entry.row.objtype}`,
      privilege: entry.privileges.sort().join(','),
      source: 'default-acl', grantor: entry.row.grantor, grantable: entry.grantable,
      detail: 'Existing legacy default ACL retained; approved targeted maintenance required',
    });
  }

  return buildReport(findings);
}

export function logAuthorizationReport(label: string, report: AuthorizationDriftReport): void {
  if (report.baseline.length > 0) {
    console.info(`[authorization-baseline] ${label}: ${formatFindings(report.baseline)}`);
  }
  if (report.retained.length > 0) {
    console.info(`[authorization-drift] ${label} retained (not revoked; approved targeted maintenance required): ${formatFindings(report.retained)}`);
  }
  if (report.dangerous.length > 0) {
    console.error(`[authorization-drift] ${label} dangerous: ${formatFindings(report.dangerous)}`);
  }
}

export async function verifyGrantAuthority(client: DbClient): Promise<void> {
  const dbRes = await client.query<{
    can_connect_go: boolean;
    schema_usage_go: boolean;
    schema_usage: boolean;
  }>(`
    SELECT has_database_privilege(current_user, current_database(), 'CONNECT WITH GRANT OPTION') AS can_connect_go,
      has_schema_privilege(current_user, 'public', 'USAGE WITH GRANT OPTION') AS schema_usage_go,
      has_schema_privilege(current_user, 'public', 'USAGE') AS schema_usage
  `);
  const dbRow = dbRes.rows[0];
  if (!dbRow?.can_connect_go) {
    throw new Error('Migration identity lacks required database CONNECT grant authority; no ACL changes were made.');
  }
  if (!dbRow.schema_usage_go || !dbRow.schema_usage) {
    throw new Error('Migration identity lacks required schema USAGE grant authority; no ACL changes were made.');
  }
  for (const [table, operations] of Object.entries(TABLE_PERMISSIONS)) {
    const exists = await client.query<{ present: boolean }>(
      'SELECT to_regclass($1) IS NOT NULL AS present',
      [`public.${table}`],
    );
    if (!exists.rows[0]?.present) {
      throw new Error('Required business relation is missing; permission coordination stopped.');
    }
    for (const operation of operations) {
      const grantable = await client.query<{ allowed: boolean }>(
        'SELECT has_table_privilege(current_user, $1, $2) AS allowed',
        [`public.${table}`, `${operation} WITH GRANT OPTION`],
      );
      if (!grantable.rows[0]?.allowed) {
        throw new Error(
          `Migration identity lacks required object grant authority: cannot grant ${operation} on public.${table}.`,
        );
      }
    }
  }
}

export async function verifyRuntimeEffectiveMatrix(client: DbClient, user: string): Promise<void> {
  const problems: string[] = [];
  for (const [table, allowed] of Object.entries(TABLE_PERMISSIONS)) {
    for (const operation of ALL_TABLE_OPERATIONS) {
      const res = await client.query<{ allowed: boolean }>(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        [user, `public.${table}`, operation],
      );
      const expected = (allowed as readonly string[]).includes(operation);
      if (res.rows[0]?.allowed !== expected) {
        problems.push(`${table}:${operation} expected=${expected} actual=${String(res.rows[0]?.allowed)}`);
      }
    }
  }
  const smExists = await client.query<{ present: boolean }>(
    "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present",
  );
  if (smExists.rows[0]?.present) {
    const sm = await client.query<{ allowed: boolean }>(`
      SELECT has_table_privilege($1, 'public.schema_migrations', 'SELECT')
        OR has_table_privilege($1, 'public.schema_migrations', 'INSERT')
        OR has_table_privilege($1, 'public.schema_migrations', 'UPDATE')
        OR has_table_privilege($1, 'public.schema_migrations', 'DELETE') AS allowed
    `, [user]);
    if (sm.rows[0]?.allowed) problems.push('schema_migrations:runtime-access');
  }
  const schemaCreate = await client.query<{ allowed: boolean }>(
    "SELECT has_schema_privilege($1, 'public', 'CREATE') AS allowed",
    [user],
  );
  if (schemaCreate.rows[0]?.allowed) problems.push('schema:public:CREATE');
  const dbCreate = await client.query<{ allowed: boolean }>(
    "SELECT has_database_privilege($1, current_database(), 'CREATE') AS allowed",
    [user],
  );
  if (dbCreate.rows[0]?.allowed) problems.push('database:CREATE');
  const access = await client.query<{ connect: boolean; usage: boolean }>(`
    SELECT has_database_privilege($1, current_database(), 'CONNECT') AS connect,
      has_schema_privilege($1, 'public', 'USAGE') AS usage
  `, [user]);
  if (access.rows[0]?.connect !== true) problems.push('database:CONNECT missing');
  if (access.rows[0]?.usage !== true) problems.push('schema:public:USAGE missing');
  if (problems.length > 0) {
    throw new Error(`Runtime effective privileges do not match the approved matrix: ${problems.join(', ')}`);
  }
}
