import type { DbClient } from '../db/pool';
import { REFRESH_TTL_SEC, type AppRoleCode } from './jwt';
import { generateRefreshToken, hashToken } from './password';

/**
 * Shared session issuance / revocation boundary (R3-P0-2).
 *
 * Every path that mints a session (login, refresh rotation, change-password)
 * and every path that withdraws one (change-password, admin reset-password,
 * admin disable) must first take the same per-user row lock via
 * `lockSessionUser`. Holding that lock while touching `auth_refresh_tokens`
 * guarantees a successor token can never be inserted after a concurrent
 * revocation scan has run, and that issuance re-validates the user's current
 * status / password state inside the transaction instead of trusting a value
 * read before it.
 *
 * Lock order: `users` row first, then `auth_refresh_tokens`. All callers
 * follow it, so these transactions cannot deadlock against each other.
 */

export interface SessionUserRow {
  id: string;
  organization_id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role_code: AppRoleCode;
  allowed_brands: string[];
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
  version: number;
}

export async function lockSessionUser(
  client: DbClient,
  userId: string,
  organizationId: string,
): Promise<SessionUserRow | null> {
  const res = await client.query<SessionUserRow>(
    `SELECT id, organization_id, username, display_name, password_hash,
            role_code, allowed_brands, status, must_change_password, version
     FROM users
     WHERE id = $1 AND organization_id = $2
     FOR UPDATE`,
    [userId, organizationId],
  );
  return res.rows[0] ?? null;
}

export async function lockSessionUserByUsername(
  client: DbClient,
  organizationId: string,
  username: string,
): Promise<SessionUserRow | null> {
  const res = await client.query<SessionUserRow>(
    `SELECT id, organization_id, username, display_name, password_hash,
            role_code, allowed_brands, status, must_change_password, version
     FROM users
     WHERE organization_id = $1 AND username = $2
     FOR UPDATE`,
    [organizationId, username],
  );
  return res.rows[0] ?? null;
}

export async function revokeAllRefreshTokens(client: DbClient, userId: string): Promise<void> {
  await client.query(
    'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
}

export async function revokeRefreshTokenById(client: DbClient, tokenId: string): Promise<boolean> {
  const res = await client.query<{ id: string }>(
    'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING id',
    [tokenId],
  );
  return res.rows.length > 0;
}

export async function issueRefreshToken(
  client: DbClient,
  organizationId: string,
  userId: string,
): Promise<string> {
  const rawRefresh = generateRefreshToken(organizationId);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString();
  await client.query(
    `INSERT INTO auth_refresh_tokens (organization_id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [organizationId, userId, hashToken(rawRefresh), expiresAt],
  );
  return rawRefresh;
}
