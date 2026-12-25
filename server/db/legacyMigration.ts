import { createHash } from 'node:crypto';
import type { DbClient } from './pool';
import { DEFAULT_RUNTIME_ROLE } from './authorization';

export const LEGACY_MIGRATION_FILE = '0001_init.sql';
export const LEGACY_0001_SHA256 =
  'bfbc1f95cca0362e39ac2fc5d1426d3a44f252df7aed3d8568fa51f3c7c57b45';

/**
 * The unique trailing pure-authorization DO block of the immutable original
 * 0001_init.sql (lines 415-423). It is the only section that grants broad
 * privileges and default privileges to the default role name `smartpack_app`.
 */
export const LEGACY_TAIL_BLOCK = `-- Grant DML privileges to non-superuser runtime role smartpack_app when present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smartpack_app') THEN
    GRANT USAGE ON SCHEMA public TO smartpack_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO smartpack_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smartpack_app;
  END IF;
END $$;
`;

export interface LegacyMigrationPlan {
  fileName: string;
  sha256: string;
  prefix: string;
  tail: string;
}

/**
 * Recognizes only the byte-verified original 0001_init.sql with its exact,
 * unique trailing authorization block. Any other file named 0001_init.sql is
 * rejected before any SQL executes so a modified boundary cannot silently
 * inherit savepoint handling. Test fixtures use different file names.
 */
export function analyzeLegacyMigration(
  fileName: string,
  content: Buffer | string,
): LegacyMigrationPlan | null {
  if (fileName !== LEGACY_MIGRATION_FILE) return null;
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== LEGACY_0001_SHA256) {
    throw new Error(
      'Legacy 0001_init.sql failed byte verification (sha256 mismatch); refusing to infer authorization boundaries or execute an altered legacy migration.',
    );
  }
  const text = bytes.toString('utf8');
  if (Buffer.byteLength(text, 'utf8') !== bytes.length) {
    throw new Error('Legacy 0001_init.sql is not valid UTF-8; refusing to infer authorization boundaries.');
  }
  const tailIndex = text.lastIndexOf(LEGACY_TAIL_BLOCK);
  if (
    tailIndex < 0
    || text.indexOf(LEGACY_TAIL_BLOCK) !== tailIndex
    || tailIndex !== text.length - LEGACY_TAIL_BLOCK.length
  ) {
    throw new Error(
      'Legacy 0001_init.sql does not end with the single verified authorization DO block boundary; refusing to split the immutable migration.',
    );
  }
  const prefix = text.slice(0, tailIndex);
  if (!prefix.trim()) {
    throw new Error('Legacy 0001_init.sql authorization block has no preceding DDL; refusing to isolate it.');
  }
  if ((text.match(/DO\s*\$\$/gi) ?? []).length !== 1) {
    throw new Error('Legacy 0001_init.sql does not contain a unique authorization DO block; refusing to isolate it.');
  }
  if (/ALTER\s+DEFAULT\s+PRIVILEGES/i.test(prefix) || /(?:^|\n)\s*GRANT\b/i.test(prefix)) {
    throw new Error('Legacy 0001_init.sql contains authorization statements outside the verified tail block; refusing to isolate it.');
  }
  if (prefix + LEGACY_TAIL_BLOCK !== text) {
    throw new Error('Legacy 0001_init.sql prefix and tail do not reconstruct the original bytes in order.');
  }
  return { fileName, sha256, prefix, tail: LEGACY_TAIL_BLOCK };
}

/**
 * Verifies that the active admin identity can execute every authorization
 * statement in the immutable tail block without changing any object owner.
 * The check is read-only and uses real catalog grant options, not inferred
 * grantor provenance. Missing authority fails the whole step.
 */
export async function verifyLegacyTailGrantAuthority(client: DbClient): Promise<void> {
  const role = await client.query<{ present: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS present',
    [DEFAULT_RUNTIME_ROLE],
  );
  if (!role.rows[0]?.present) return;

  const schema = await client.query<{
    usage: boolean;
    usage_grantable: boolean;
  }>(`
    SELECT has_schema_privilege(current_user, 'public', 'USAGE') AS usage,
      has_schema_privilege(current_user, 'public', 'USAGE WITH GRANT OPTION') AS usage_grantable
  `);
  if (schema.rows[0]?.usage !== true || schema.rows[0]?.usage_grantable !== true) {
    throw new Error(
      'Legacy authorization block requires verified schema USAGE grant authority on public; existing owners were not changed and migration stopped before altering ACLs.',
    );
  }

  const relations = await client.query<{ name: string; select_ok: boolean; insert_ok: boolean; update_ok: boolean; delete_ok: boolean }>(`
    SELECT c.relname AS name,
      has_table_privilege(current_user, c.oid, 'SELECT WITH GRANT OPTION') AS select_ok,
      has_table_privilege(current_user, c.oid, 'INSERT WITH GRANT OPTION') AS insert_ok,
      has_table_privilege(current_user, c.oid, 'UPDATE WITH GRANT OPTION') AS update_ok,
      has_table_privilege(current_user, c.oid, 'DELETE WITH GRANT OPTION') AS delete_ok
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    ORDER BY c.relname
  `);
  const missing = relations.rows
    .filter((row) => !(row.select_ok && row.insert_ok && row.update_ok && row.delete_ok))
    .map((row) => `public.${row.name}`);
  if (missing.length > 0) {
    throw new Error(
      `Legacy authorization block requires grant authority on every table in schema public; missing on ${missing.join(', ')}. Existing owners were not changed and no wide grant was issued; migration stopped before altering ACLs.`,
    );
  }
}
