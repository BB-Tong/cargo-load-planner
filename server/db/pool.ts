import { Pool } from 'pg';

export interface QueryResultLike<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface DbClient {
  query: <T = Record<string, unknown>>(text: string, values?: unknown[]) => Promise<QueryResultLike<T>>;
  release: () => void;
}

export interface DbPool {
  query: <T = Record<string, unknown>>(text: string, values?: unknown[]) => Promise<QueryResultLike<T>>;
  connect: () => Promise<DbClient>;
  end?: () => Promise<void>;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createPool(connectionString: string): Pool {
  return new Pool({
    connectionString,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis:
      process.env.VITEST || process.env.NODE_ENV === 'test' ? 30_000 : 10_000,
  });
}

/** Execute a transaction without tenant RLS context (e.g., migrations or org lookup). */
export async function withTx<T>(pool: DbPool, fn: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Execute a transaction with PostgreSQL RLS tenant context (`app.current_org_id`).
 * `is_local = true` ensures the setting is strictly scoped to this transaction.
 */
export async function withTenantTx<T>(
  pool: DbPool,
  organizationId: string,
  fn: (client: DbClient) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(organizationId)) {
    throw new Error(`Invalid organization_id UUID: ${organizationId}`);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [organizationId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function checkDbHealth(pool: DbPool): Promise<boolean> {
  try {
    const res = await pool.query<{ ok: number }>('SELECT 1 AS ok');
    return res.rows.length > 0;
  } catch {
    return false;
  }
}
