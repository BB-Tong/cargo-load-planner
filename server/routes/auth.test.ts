import crypto from 'node:crypto';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { PAGE_SESSION_HEADER, signPageSessionToken, verifyPageSessionToken } from '../auth/pageSession';
import { hashPassword, verifyPassword } from '../auth/password';
import { loadEnv } from '../config/env';
import type { DbClient, DbPool, QueryResultLike } from '../db/pool';

interface StoredUser {
  id: string;
  organization_id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role_code: 'BIZ_ADMIN' | 'LOAD_PLANNER' | 'PACK_ENG' | 'OPERATOR';
  allowed_brands: string[];
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
  last_login_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

interface StoredRefreshToken {
  id: string;
  organization_id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
}

function createAuthTestPool(orgId: string, initialUsers: StoredUser[]): DbPool {
  const users = [...initialUsers];
  const tokens: StoredRefreshToken[] = [];
  const audits: Array<Record<string, unknown>> = [];

  const runQuery = async <T = Record<string, unknown>>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResultLike<T>> => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK' || q.startsWith("SELECT set_config('app.current_org_id'")) {
      return { rows: [], rowCount: 0 };
    }
    if (q.startsWith('SELECT id, status FROM organizations WHERE code = $1')) {
      return {
        rows: (values[0] === 'GAC_DEFAULT' ? [{ id: orgId, status: 'ACTIVE' }] : []) as T[],
        rowCount: values[0] === 'GAC_DEFAULT' ? 1 : 0,
      };
    }
    if (q.includes('FROM users WHERE organization_id = $1 AND username = $2')) {
      const found = users.filter((u) => u.organization_id === values[0] && u.username === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.includes('FROM users WHERE id = $1 AND organization_id = $2')) {
      const found = users.filter((u) => u.id === values[0] && u.organization_id === values[1]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.includes('FROM users WHERE organization_id = $1 ORDER BY created_at ASC')) {
      const found = users.filter((u) => u.organization_id === values[0]);
      return { rows: found as unknown as T[], rowCount: found.length };
    }
    if (q.startsWith('UPDATE users SET last_login_at = NOW()')) {
      const u = users.find((x) => x.id === values[0]);
      if (u) u.last_login_at = new Date().toISOString();
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (q.startsWith('INSERT INTO auth_refresh_tokens')) {
      tokens.push({
        id: crypto.randomUUID(),
        organization_id: String(values[0]),
        user_id: String(values[1]),
        token_hash: String(values[2]),
        expires_at: String(values[3]),
        revoked_at: null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('SELECT t.id AS token_id, t.user_id FROM auth_refresh_tokens t')) {
      const t = tokens.find((x) => x.token_hash === values[0] && x.organization_id === values[1]);
      if (!t) return { rows: [], rowCount: 0 };
      return {
        rows: [{ token_id: t.id, user_id: t.user_id }] as unknown as T[],
        rowCount: 1,
      };
    }
    if (q.startsWith('SELECT user_id FROM auth_refresh_tokens WHERE token_hash = $1')) {
      const t = tokens.find((x) => x.token_hash === values[0] && x.organization_id === values[1]);
      if (!t) return { rows: [], rowCount: 0 };
      return { rows: [{ user_id: t.user_id }] as unknown as T[], rowCount: 1 };
    }
    if (q.startsWith('SELECT revoked_at, expires_at FROM auth_refresh_tokens WHERE id = $1')) {
      const t = tokens.find((x) => x.id === values[0] && x.user_id === values[1]);
      if (!t) return { rows: [], rowCount: 0 };
      return {
        rows: [{ revoked_at: t.revoked_at, expires_at: t.expires_at }] as unknown as T[],
        rowCount: 1,
      };
    }
    if (q.startsWith('SELECT EXISTS (') && q.includes('revoked_at IS NULL AND expires_at > NOW()')) {
      const hasLive = tokens.some(
        (t) =>
          t.organization_id === values[0] &&
          t.user_id === values[1] &&
          t.revoked_at === null &&
          new Date(t.expires_at).getTime() > Date.now(),
      );
      return { rows: [{ has_live: hasLive }] as unknown as T[], rowCount: 1 };
    }
    if (q.includes('FROM auth_refresh_tokens t JOIN users u ON u.id = t.user_id')) {
      const t = tokens.find((x) => x.token_hash === values[0] && x.organization_id === values[1]);
      if (!t) return { rows: [], rowCount: 0 };
      const u = users.find((x) => x.id === t.user_id);
      if (!u) return { rows: [], rowCount: 0 };
      return {
        rows: [
          {
            token_id: t.id,
            user_id: t.user_id,
            revoked_at: t.revoked_at,
            expires_at: t.expires_at,
            username: u.username,
            display_name: u.display_name,
            role_code: u.role_code,
            allowed_brands: u.allowed_brands,
            user_status: u.status,
            must_change_password: u.must_change_password,
            user_version: u.version,
          },
        ] as unknown as T[],
        rowCount: 1,
      };
    }
    if (q.startsWith('UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE id = $1')) {
      const t = tokens.find((x) => x.id === values[0] && x.revoked_at === null);
      if (t) t.revoked_at = new Date().toISOString();
      return { rows: (t ? [{ id: t.id }] : []) as unknown as T[], rowCount: t ? 1 : 0 };
    }
    if (q.startsWith('UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1')) {
      const t = tokens.find((x) => x.token_hash === values[0] && x.revoked_at === null);
      if (t) t.revoked_at = new Date().toISOString();
      return { rows: [], rowCount: t ? 1 : 0 };
    }
    if (q.startsWith('UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1')) {
      let count = 0;
      for (const t of tokens) {
        if (t.user_id === values[0] && t.revoked_at === null) {
          t.revoked_at = new Date().toISOString();
          count++;
        }
      }
      return { rows: [], rowCount: count };
    }
    if (q.startsWith('UPDATE users SET password_hash = $1, must_change_password = FALSE')) {
      const u = users.find((x) => x.id === values[1] && x.organization_id === values[2]);
      if (u) {
        u.password_hash = String(values[0]);
        u.must_change_password = false;
        u.version += 1;
      }
      return { rows: (u ? [{ version: u.version }] : []) as unknown as T[], rowCount: u ? 1 : 0 };
    }
    if (q.startsWith('INSERT INTO audit_logs')) {
      audits.push({ action: values[3], summary: values[6] });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unhandled query in auth test mock: ${q}`);
  };

  return {
    query: runQuery,
    async connect(): Promise<DbClient> {
      return {
        query: runQuery,
        release() {},
      };
    },
  };
}

function cookieHeaderFromRes(res: { cookies: Array<{ name: string; value: string }> }): string {
  return res.cookies.filter((c) => c.value).map((c) => `${c.name}=${c.value}`).join('; ');
}

function applySetCookiesToJar(
  jar: Map<string, string>,
  cookies: Array<{ name: string; value: string; maxAge?: number }>,
): void {
  for (const c of cookies) {
    if (!c.value || c.maxAge === 0) {
      jar.delete(c.name);
    } else {
      jar.set(c.name, c.value);
    }
  }
}

function serializeCookieJar(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

describe('auth routes & scrypt password security', () => {
  it('hashes and verifies passwords with scrypt and rejects malformed hashes', async () => {
    const hash = await hashPassword('StrongPass@2026');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('StrongPass@2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPass', hash)).toBe(false);
    expect(await verifyPassword('StrongPass@2026', 'plain-text')).toBe(false);
  });

  it('completes login -> /me -> refresh rotation (blocking replay) -> change-password -> logout', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const disabledId = '33333333-3333-4333-8333-333333333333';
    const passHash = await hashPassword('Admin@123456');

    const users: StoredUser[] = [
      {
        id: userId,
        organization_id: orgId,
        username: 'admin',
        display_name: '系统管理员',
        password_hash: passHash,
        role_code: 'BIZ_ADMIN',
        allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
        status: 'ACTIVE',
        must_change_password: true,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: disabledId,
        organization_id: orgId,
        username: 'disabled_user',
        display_name: '已停用',
        password_hash: passHash,
        role_code: 'OPERATOR',
        allowed_brands: ['GAC_AION'],
        status: 'DISABLED',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const pool = createAuthTestPool(orgId, users);
    const app = await buildApp({ env: loadEnv({ NODE_ENV: 'test' }), pool, logger: false });

    try {
      // Disabled user rejected
      const disabledLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'disabled_user', password: 'Admin@123456' },
      });
      expect(disabledLogin.statusCode).toBe(401);

      // Valid login
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin', password: 'Admin@123456' },
      });
      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.json().user).toMatchObject({
        userId,
        organizationId: orgId,
        role: 'BIZ_ADMIN',
        mustChangePassword: true,
      });

      const initialCookies = cookieHeaderFromRes(loginRes);
      expect(initialCookies).toContain('sp_access_token=');
      expect(initialCookies).toContain('sp_refresh_token=');

      // /me
      const meRes = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: initialCookies },
      });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().user.username).toBe('admin');

      // Refresh rotates token
      const refreshRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: initialCookies },
      });
      expect(refreshRes.statusCode).toBe(200);
      const rotatedCookies = cookieHeaderFromRes(refreshRes);

      // Replay of old refresh token fails
      const replayRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: initialCookies },
      });
      expect(replayRes.statusCode).toBe(401);

      // Change password
      const wrongChange = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: { cookie: rotatedCookies },
        payload: { currentPassword: 'WrongPassword', newPassword: 'NewStrong@2026' },
      });
      expect(wrongChange.statusCode).toBe(400);

      const changeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: { cookie: rotatedCookies },
        payload: { currentPassword: 'Admin@123456', newPassword: 'NewStrong@2026' },
      });
      expect(changeRes.statusCode).toBe(200);
      expect(changeRes.json().user.mustChangePassword).toBe(false);

      const newCookies = cookieHeaderFromRes(changeRes);

      // Logout revokes refresh token
      const logoutRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie: newCookies },
      });
      expect(logoutRes.statusCode).toBe(200);

      const postLogoutRefresh = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: newCookies },
      });
      expect(postLogoutRefresh.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('locks down business/admin APIs until must_change_password is cleared (P0 #1)', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const passHash = await hashPassword('InitPass@2026');

    const pool = createAuthTestPool(orgId, [
      {
        id: userId,
        organization_id: orgId,
        username: 'admin',
        display_name: '系统管理员',
        password_hash: passHash,
        role_code: 'BIZ_ADMIN',
        allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
        status: 'ACTIVE',
        must_change_password: true,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);

    const app = await buildApp({ env: loadEnv({ NODE_ENV: 'test' }), pool, logger: false });
    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin', password: 'InitPass@2026' },
      });
      expect(loginRes.statusCode).toBe(200);
      const cookies = cookieHeaderFromRes(loginRes);

      const meRes = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: cookies },
      });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().user.mustChangePassword).toBe(true);

      const blockedAdmin = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookies },
      });
      expect(blockedAdmin.statusCode).toBe(403);
      expect(blockedAdmin.json().error.code).toBe('PASSWORD_CHANGE_REQUIRED');

      const blockedOrders = await app.inject({
        method: 'GET',
        url: '/api/v1/orders',
        headers: { cookie: cookies },
      });
      expect(blockedOrders.statusCode).toBe(403);
      expect(blockedOrders.json().error.code).toBe('PASSWORD_CHANGE_REQUIRED');

      const changeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: { cookie: cookies },
        payload: { currentPassword: 'InitPass@2026', newPassword: 'RotatedStrong@2026' },
      });
      expect(changeRes.statusCode).toBe(200);
      expect(changeRes.json().user.mustChangePassword).toBe(false);

      const newCookies = cookieHeaderFromRes(changeRes);
      const newPageSessionToken = changeRes.json().pageSessionToken;
      expect(typeof newPageSessionToken).toBe('string');
      const allowedAdmin = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: {
          cookie: newCookies,
          'x-sp-page-session': newPageSessionToken,
        },
      });
      expect(allowedAdmin.statusCode).toBe(200);
      expect(Array.isArray(allowedAdmin.json().users)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('preserves refresh cookie when access token expires so 401 -> /auth/refresh -> retry succeeds (P1 #3)', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const passHash = await hashPassword('StrongAdmin@2026');
    const env = loadEnv({ NODE_ENV: 'test' });

    const pool = createAuthTestPool(orgId, [
      {
        id: userId,
        organization_id: orgId,
        username: 'admin',
        display_name: '系统管理员',
        password_hash: passHash,
        role_code: 'BIZ_ADMIN',
        allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
        status: 'ACTIVE',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);

    const app = await buildApp({ env, pool, logger: false });
    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin', password: 'StrongAdmin@2026' },
      });
      expect(loginRes.statusCode).toBe(200);

      const jar = new Map<string, string>();
      applySetCookiesToJar(jar, loginRes.cookies);
      expect(jar.has('sp_access_token')).toBe(true);
      expect(jar.has('sp_refresh_token')).toBe(true);

      const expiredAccess = await new SignJWT({
        orgId,
        role: 'BIZ_ADMIN',
        username: 'admin',
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(userId)
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
        .sign(new TextEncoder().encode(env.JWT_SECRET));

      jar.set('sp_access_token', expiredAccess);

      const expiredCall = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: serializeCookieJar(jar) },
      });
      expect(expiredCall.statusCode).toBe(401);
      expect(expiredCall.json().error.code).toBe('TOKEN_INVALID');

      // Must NOT clear sp_refresh_token when access token expires
      const clearedRefresh = expiredCall.cookies.find((c) => c.name === 'sp_refresh_token');
      expect(clearedRefresh).toBeUndefined();

      applySetCookiesToJar(jar, expiredCall.cookies);
      expect(jar.has('sp_refresh_token')).toBe(true);

      const refreshRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: serializeCookieJar(jar) },
      });
      expect(refreshRes.statusCode).toBe(200);
      const refreshPageSessionToken = refreshRes.json().pageSessionToken;
      expect(typeof refreshPageSessionToken).toBe('string');
      applySetCookiesToJar(jar, refreshRes.cookies);
      expect(jar.has('sp_access_token')).toBe(true);
      expect(jar.has('sp_refresh_token')).toBe(true);

      const retryRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: {
          cookie: serializeCookieJar(jar),
          'x-sp-page-session': refreshPageSessionToken,
        },
      });
      expect(retryRes.statusCode).toBe(200);
      expect(Array.isArray(retryRes.json().users)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('revokes pre-change-password access tokens immediately after change-password while keeping the new session active (R2-P1-4)', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const env = loadEnv({ NODE_ENV: 'test' });
    const pwHash = await hashPassword('OldPass#2026');
    const pool = createAuthTestPool(orgId, [
      {
        id: userId,
        organization_id: orgId,
        username: 'planner1',
        display_name: 'Plan User',
        password_hash: pwHash,
        role_code: 'LOAD_PLANNER',
        allowed_brands: ['GAC_AION'],
        status: 'ACTIVE',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'planner1', password: 'OldPass#2026' },
      });
      expect(loginRes.statusCode).toBe(200);
      const oldJar = new Map<string, string>();
      applySetCookiesToJar(oldJar, loginRes.cookies);
      const preChangeAccessCookie = `sp_access_token=${oldJar.get('sp_access_token')}`;

      // Old access token works before password change
      const beforeMe = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: preChangeAccessCookie },
      });
      expect(beforeMe.statusCode).toBe(200);

      // Change password -> bumps user.version from 1 to 2 and issues new tokens
      const changeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: { cookie: serializeCookieJar(oldJar) },
        payload: { currentPassword: 'OldPass#2026', newPassword: 'NewPass#2026' },
      });
      expect(changeRes.statusCode).toBe(200);

      // Stale pre-change access token must be rejected with 401 TOKEN_INVALID
      const staleMe = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: preChangeAccessCookie },
      });
      expect(staleMe.statusCode).toBe(401);
      expect(staleMe.json().error.code).toBe('TOKEN_INVALID');

      // New access & refresh cookies from change-password response succeed
      const newJar = new Map<string, string>();
      applySetCookiesToJar(newJar, changeRes.cookies);
      const freshMe = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: serializeCookieJar(newJar) },
      });
      expect(freshMe.statusCode).toBe(200);
      expect(freshMe.json().user.username).toBe('planner1');

      const refreshRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: serializeCookieJar(newJar) },
      });
      expect(refreshRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('rejects cross-tab page-session identity mismatches for reads and writes while accepting same-account requests (R4-P0-1)', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userAId = '22222222-2222-4222-8222-222222222222';
    const userBId = '44444444-4444-4444-8444-444444444444';
    const passHash = await hashPassword('CrossTab@123456');
    const env = loadEnv({ NODE_ENV: 'test' });
    const pool = createAuthTestPool(orgId, [
      {
        id: userAId,
        organization_id: orgId,
        username: 'admin_a',
        display_name: 'Admin A',
        password_hash: passHash,
        role_code: 'BIZ_ADMIN',
        allowed_brands: ['GAC_AION', 'GAC_TRUMPCHI'],
        status: 'ACTIVE',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: userBId,
        organization_id: orgId,
        username: 'admin_b',
        display_name: 'Admin B',
        password_hash: passHash,
        role_code: 'BIZ_ADMIN',
        allowed_brands: ['GAC_AION'],
        status: 'ACTIVE',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);
    const app = await buildApp({ env, pool, logger: false });

    try {
      // Tab A signs in as admin_a and binds its page session token.
      const loginA = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin_a', password: 'CrossTab@123456' },
      });
      expect(loginA.statusCode).toBe(200);
      const bodyA = loginA.json();
      expect(typeof bodyA.pageSessionToken).toBe('string');
      const cookiesA = cookieHeaderFromRes(loginA);

      const claimsA = await verifyPageSessionToken(bodyA.pageSessionToken, env.JWT_SECRET);
      expect(claimsA).not.toBeNull();
      expect(claimsA?.userId).toBe(userAId);
      expect(claimsA?.organizationId).toBe(orgId);

      // Same-account control: tab A reads and reaches write validation normally.
      const readA = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesA, [PAGE_SESSION_HEADER]: bodyA.pageSessionToken },
      });
      expect(readA.statusCode).toBe(200);
      const writeA = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesA, [PAGE_SESSION_HEADER]: bodyA.pageSessionToken },
        payload: {},
      });
      expect(writeA.statusCode).toBe(400);
      expect(writeA.json().error.code).toBe('VALIDATION_ERROR');

      // Tab B signs in as admin_b in the same browser; the shared cookie jar now belongs to admin_b.
      const loginB = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'admin_b', password: 'CrossTab@123456' },
      });
      expect(loginB.statusCode).toBe(200);
      const bodyB = loginB.json();
      const cookiesB = cookieHeaderFromRes(loginB);
      expect(bodyB.pageSessionToken).not.toBe(bodyA.pageSessionToken);
      const claimsB = await verifyPageSessionToken(bodyB.pageSessionToken, env.JWT_SECRET);
      expect(claimsB?.userId).toBe(userBId);
      expect(claimsB?.sid).not.toBe(claimsA?.sid);

      // Tab A's bound page session is now stale: both reads and writes must be rejected,
      // never executed under admin_b's cookie identity.
      const staleRead = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: bodyA.pageSessionToken },
      });
      expect(staleRead.statusCode).toBe(401);
      expect(staleRead.json().error.code).toBe('SESSION_IDENTITY_MISMATCH');

      const staleWrite = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: bodyA.pageSessionToken },
        payload: {
          username: 'intruder',
          displayName: 'Intruder',
          password: 'StrongPass@2026',
          role: 'OPERATOR',
          allowedBrands: ['GAC_AION'],
        },
      });
      expect(staleWrite.statusCode).toBe(401);
      expect(staleWrite.json().error.code).toBe('SESSION_IDENTITY_MISMATCH');

      // Cookie-authenticated business requests without a page session identifier are also rejected.
      const missingHeader = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB },
      });
      expect(missingHeader.statusCode).toBe(401);
      expect(missingHeader.json().error.code).toBe('PAGE_SESSION_REQUIRED');

      // Tampered tokens and authorization claims that differ from the live account are rejected.
      const tampered = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: `${bodyB.pageSessionToken}x` },
      });
      expect(tampered.statusCode).toBe(401);
      expect(tampered.json().error.code).toBe('SESSION_IDENTITY_MISMATCH');

      const widenedBrandsToken = await signPageSessionToken(
        {
          userId: userBId,
          organizationId: orgId,
          role: 'BIZ_ADMIN',
          allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'],
        },
        env.JWT_SECRET,
      );
      const narrowedRequest = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: widenedBrandsToken },
      });
      expect(narrowedRequest.statusCode).toBe(401);
      expect(narrowedRequest.json().error.code).toBe('SESSION_IDENTITY_MISMATCH');

      const roleMismatchToken = await signPageSessionToken(
        {
          userId: userBId,
          organizationId: orgId,
          role: 'LOAD_PLANNER',
          allowedBrands: ['GAC_AION'],
        },
        env.JWT_SECRET,
      );
      const roleMismatch = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: roleMismatchToken },
      });
      expect(roleMismatch.statusCode).toBe(401);
      expect(roleMismatch.json().error.code).toBe('SESSION_IDENTITY_MISMATCH');

      // Same-account control with admin_b's own page session token succeeds.
      const readB = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: bodyB.pageSessionToken },
      });
      expect(readB.statusCode).toBe(200);
      const writeB = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: bodyB.pageSessionToken },
        payload: {},
      });
      expect(writeB.statusCode).toBe(400);
      expect(writeB.json().error.code).toBe('VALIDATION_ERROR');

      // R10-P1-6: the signed page session is header-only; a query-string token alone
      // must no longer authenticate downloads or any other business request.
      const queryReadB = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/users?pageSession=${encodeURIComponent(bodyB.pageSessionToken)}`,
        headers: { cookie: cookiesB },
      });
      expect(queryReadB.statusCode).toBe(401);
      expect(queryReadB.json().error.code).toBe('PAGE_SESSION_REQUIRED');
      const queryMismatch = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/users?pageSession=${encodeURIComponent(bodyA.pageSessionToken)}`,
        headers: { cookie: cookiesB },
      });
      expect(queryMismatch.statusCode).toBe(401);
      expect(queryMismatch.json().error.code).toBe('PAGE_SESSION_REQUIRED');

      // Identity probe returns the server-verified user and a fresh page session token
      // so the browser can detect a cross-tab account switch on reload.
      const meB = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: cookiesB, [PAGE_SESSION_HEADER]: bodyA.pageSessionToken },
      });
      expect(meB.statusCode).toBe(200);
      expect(meB.json().user.userId).toBe(userBId);
      expect(typeof meB.json().pageSessionToken).toBe('string');
      expect(meB.json().pageSessionToken).not.toBe(bodyA.pageSessionToken);
    } finally {
      await app.close();
    }
  });

  it('does not clear shared cookies for the losing side of a concurrent refresh rotation (R10-P1-5)', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const passHash = await hashPassword('RotateRace@2026');
    const env = loadEnv({ NODE_ENV: 'test' });
    const pool = createAuthTestPool(orgId, [
      {
        id: userId,
        organization_id: orgId,
        username: 'race_user',
        display_name: 'Race User',
        password_hash: passHash,
        role_code: 'LOAD_PLANNER',
        allowed_brands: ['GAC_AION'],
        status: 'ACTIVE',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'race_user', password: 'RotateRace@2026' },
      });
      expect(loginRes.statusCode).toBe(200);
      const initialJar = new Map<string, string>();
      applySetCookiesToJar(initialJar, loginRes.cookies);
      const oldRefresh = initialJar.get('sp_refresh_token')!;
      expect(oldRefresh).toBeTruthy();

      // Winner rotates the token and returns fresh shared cookies.
      const winner = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: `sp_refresh_token=${oldRefresh}` },
      });
      expect(winner.statusCode).toBe(200);
      const winnerJar = new Map<string, string>();
      applySetCookiesToJar(winnerJar, winner.cookies);
      const winnerRefresh = winnerJar.get('sp_refresh_token')!;
      const winnerAccess = winnerJar.get('sp_access_token')!;
      expect(winnerRefresh).toBeTruthy();
      expect(winnerRefresh).not.toBe(oldRefresh);
      expect(winnerAccess).toBeTruthy();

      // Loser (same old refresh token) must fail without emitting cookie clears.
      const loser = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: `sp_refresh_token=${oldRefresh}` },
      });
      expect(loser.statusCode).toBe(401);
      expect(loser.json().error.code).toBe('REFRESH_CONFLICT');
      expect(
        loser.cookies.some((c) => c.name === 'sp_refresh_token' || c.name === 'sp_access_token'),
      ).toBe(false);

      // Shared jar: success response applied first, then late failure response.
      const successFirst = new Map(initialJar);
      applySetCookiesToJar(successFirst, winner.cookies);
      applySetCookiesToJar(successFirst, loser.cookies);
      expect(successFirst.get('sp_refresh_token')).toBe(winnerRefresh);
      expect(successFirst.get('sp_access_token')).toBe(winnerAccess);

      // Shared jar: failure response applied first, then success response.
      const failureFirst = new Map(initialJar);
      applySetCookiesToJar(failureFirst, loser.cookies);
      applySetCookiesToJar(failureFirst, winner.cookies);
      expect(failureFirst.get('sp_refresh_token')).toBe(winnerRefresh);
      expect(failureFirst.get('sp_access_token')).toBe(winnerAccess);

      // The winner's rotated refresh cookie still works.
      const nextRefresh = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: `sp_refresh_token=${successFirst.get('sp_refresh_token')}` },
      });
      expect(nextRefresh.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('still clears cookies when refresh fails due to confirmed revocation/expiry (R10-P1-5)', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const passHash = await hashPassword('Revoked@2026');
    const env = loadEnv({ NODE_ENV: 'test' });
    const pool = createAuthTestPool(orgId, [
      {
        id: userId,
        organization_id: orgId,
        username: 'revoked_user',
        display_name: 'Revoked User',
        password_hash: passHash,
        role_code: 'LOAD_PLANNER',
        allowed_brands: ['GAC_AION'],
        status: 'ACTIVE',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'revoked_user', password: 'Revoked@2026' },
      });
      expect(loginRes.statusCode).toBe(200);
      const jar = new Map<string, string>();
      applySetCookiesToJar(jar, loginRes.cookies);
      const refreshToken = jar.get('sp_refresh_token')!;

      // Logout revokes the only live token; no live successor remains.
      const logoutRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie: `sp_refresh_token=${refreshToken}` },
      });
      expect(logoutRes.statusCode).toBe(200);

      const refreshRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/refresh',
        headers: { cookie: `sp_refresh_token=${refreshToken}` },
      });
      expect(refreshRes.statusCode).toBe(401);
      expect(refreshRes.json().error.code).toBe('REFRESH_EXPIRED');
      applySetCookiesToJar(jar, refreshRes.cookies);
      expect(jar.has('sp_refresh_token')).toBe(false);
      expect(jar.has('sp_access_token')).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('requires the page session header for CSV template download and rejects query-string tokens (R10-P1-6)', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const passHash = await hashPassword('Template@2026');
    const env = loadEnv({ NODE_ENV: 'test' });
    const pool = createAuthTestPool(orgId, [
      {
        id: userId,
        organization_id: orgId,
        username: 'planner_template',
        display_name: 'Planner Template',
        password_hash: passHash,
        role_code: 'LOAD_PLANNER',
        allowed_brands: ['GAC_AION'],
        status: 'ACTIVE',
        must_change_password: false,
        last_login_at: null,
        version: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ]);
    const app = await buildApp({ env, pool, logger: false });

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'planner_template', password: 'Template@2026' },
      });
      expect(loginRes.statusCode).toBe(200);
      const pageSessionToken = loginRes.json().pageSessionToken as string;
      const cookies = cookieHeaderFromRes(loginRes);

      // No access token at all -> still 401.
      const anonymous = await app.inject({
        method: 'GET',
        url: '/api/v1/orders/import-template',
        headers: { [PAGE_SESSION_HEADER]: pageSessionToken },
      });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.json().error.code).toBe('UNAUTHORIZED');

      // Valid cookie but no page session identifier -> rejected.
      const missingHeader = await app.inject({
        method: 'GET',
        url: '/api/v1/orders/import-template',
        headers: { cookie: cookies },
      });
      expect(missingHeader.statusCode).toBe(401);
      expect(missingHeader.json().error.code).toBe('PAGE_SESSION_REQUIRED');

      // Query-string page session is no longer accepted for downloads.
      const queryOnly = await app.inject({
        method: 'GET',
        url: `/api/v1/orders/import-template?pageSession=${encodeURIComponent(pageSessionToken)}`,
        headers: { cookie: cookies },
      });
      expect(queryOnly.statusCode).toBe(401);
      expect(queryOnly.json().error.code).toBe('PAGE_SESSION_REQUIRED');

      // Controlled download: cookie + page session header succeeds.
      const ok = await app.inject({
        method: 'GET',
        url: '/api/v1/orders/import-template',
        headers: { cookie: cookies, [PAGE_SESSION_HEADER]: pageSessionToken },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.headers['content-type']).toContain('text/csv');
      expect(String(ok.headers['content-disposition'])).toContain('attachment;');
      expect(ok.body.length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});
