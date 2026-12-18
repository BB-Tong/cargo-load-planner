import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { signAccessToken } from '../auth/jwt';
import { hashPassword } from '../auth/password';
import { loadEnv } from '../config/env';
import { runMigrations } from '../db/migrate';
import { createPool, withTenantTx, withTx, type DbClient } from '../db/pool';

const hasLivePg = Boolean(
  process.env.TEST_DATABASE_ADMIN_URL && process.env.TEST_DATABASE_URL,
);

function serializeCookies(cookies: Array<{ name: string; value: string }>): string {
  return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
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

describe.skipIf(!hasLivePg)(
  'Live PostgreSQL atomic refresh rotation & password-change token revocation (R2-P1-4)',
  () => {
    const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? '';
    const appUrl = process.env.TEST_DATABASE_URL ?? '';
    const adminPool = createPool(adminUrl);
    const appPool = createPool(appUrl);
    const env = loadEnv({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: appUrl,
      DATABASE_ADMIN_URL: adminUrl,
    });

    let orgId = '';
    let orgCode = '';
    let userId = '';
    let username = '';
    let adminId = '';
    let adminUsername = '';

    beforeAll(async () => {
      await runMigrations(adminPool);
      const suffix = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      orgCode = `AUTH_ORG_${suffix}`;
      username = `auth_user_${suffix}`;

      orgId = await withTx(adminPool, async (client) => {
        const res = await client.query<{ id: string }>(
          'INSERT INTO organizations (code, name) VALUES ($1, $2) RETURNING id',
          [orgCode, 'Auth Concurrency Org'],
        );
        return res.rows[0].id;
      });

      const pwHash = await hashPassword('Initial#Pass2026');
      userId = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, '并发认证测试', $3, 'LOAD_PLANNER', ARRAY['GAC_AION']::TEXT[], 'ACTIVE', FALSE)
           RETURNING id`,
          [orgId, username, pwHash],
        );
        return res.rows[0].id;
      });

      adminUsername = `auth_admin_${suffix}`;
      const adminHash = await hashPassword('AdminAuth#2026');
      adminId = await withTenantTx(adminPool, orgId, async (client) => {
        const res = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, username, display_name, password_hash,
             role_code, allowed_brands, status, must_change_password
           ) VALUES ($1, $2, '认证测试管理员', $3, 'BIZ_ADMIN',
                     ARRAY['GAC_AION', 'GAC_TRUMPCHI']::TEXT[], 'ACTIVE', FALSE)
           RETURNING id`,
          [orgId, adminUsername, adminHash],
        );
        return res.rows[0].id;
      });
    });

    afterAll(async () => {
      if (orgId) {
        await withTenantTx(adminPool, orgId, async (client) => {
          await client.query('DELETE FROM auth_refresh_tokens WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM audit_logs WHERE organization_id = $1', [orgId]);
          await client.query('DELETE FROM users WHERE organization_id = $1', [orgId]);
        });
        await withTx(adminPool, async (client) => {
          await client.query('DELETE FROM organizations WHERE id = $1', [orgId]);
        });
      }
      await appPool.end();
      await adminPool.end();
    });

    it('issues only one successor token across concurrent refresh requests and invalidates old access tokens on change-password', async () => {
      const app = await buildApp({ env, pool: appPool, logger: false });
      try {
        const loginRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username, password: 'Initial#Pass2026', orgCode },
        });
        expect(loginRes.statusCode).toBe(200);

        const refreshCookie = loginRes.cookies.find((c) => c.name === 'sp_refresh_token');
        const accessCookieBefore = loginRes.cookies.find((c) => c.name === 'sp_access_token');
        expect(refreshCookie?.value).toBeTruthy();
        expect(accessCookieBefore?.value).toBeTruthy();

        // Fire 5 parallel refresh requests with the exact same refresh cookie
        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            app.inject({
              method: 'POST',
              url: '/api/v1/auth/refresh',
              headers: { cookie: `sp_refresh_token=${refreshCookie!.value}` },
            }),
          ),
        );

        const okResponses = results.filter((r) => r.statusCode === 200);
        const rejectedResponses = results.filter((r) => r.statusCode === 401);
        expect(okResponses).toHaveLength(1);
        expect(rejectedResponses).toHaveLength(4);

        // R10-P1-5: losing concurrent rotations report a conflict without
        // clearing the shared cookies set by the winner.
        const winnerRefresh = okResponses[0].cookies.find((c) => c.name === 'sp_refresh_token')!;
        const winnerAccess = okResponses[0].cookies.find((c) => c.name === 'sp_access_token')!;
        for (const rejected of rejectedResponses) {
          expect(rejected.json().error.code).toBe('REFRESH_CONFLICT');
          expect(
            rejected.cookies.some(
              (c) => c.name === 'sp_refresh_token' || c.name === 'sp_access_token',
            ),
          ).toBe(false);
        }
        const initialJar = new Map<string, string>([
          ['sp_refresh_token', refreshCookie!.value],
          ['sp_access_token', accessCookieBefore!.value],
        ]);
        const successFirstJar = new Map(initialJar);
        applySetCookiesToJar(successFirstJar, okResponses[0].cookies);
        applySetCookiesToJar(successFirstJar, rejectedResponses[0].cookies);
        expect(successFirstJar.get('sp_refresh_token')).toBe(winnerRefresh.value);
        expect(successFirstJar.get('sp_access_token')).toBe(winnerAccess.value);

        const failureFirstJar = new Map(initialJar);
        applySetCookiesToJar(failureFirstJar, rejectedResponses[0].cookies);
        applySetCookiesToJar(failureFirstJar, okResponses[0].cookies);
        expect(failureFirstJar.get('sp_refresh_token')).toBe(winnerRefresh.value);
        expect(failureFirstJar.get('sp_access_token')).toBe(winnerAccess.value);

        const activeCount = await withTenantTx(adminPool, orgId, async (client) => {
          const r = await client.query<{ cnt: string }>(
            'SELECT COUNT(*)::text AS cnt FROM auth_refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL',
            [userId],
          );
          return Number(r.rows[0].cnt);
        });
        expect(activeCount).toBe(1);

        // Use the surviving session's cookies for change-password, keeping an access token minted before password change
        const winnerAccessCookie = okResponses[0].cookies.find((c) => c.name === 'sp_access_token')!;
        const winnerRefreshCookie = okResponses[0].cookies.find((c) => c.name === 'sp_refresh_token')!;


        const changeRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/change-password',
          headers: { cookie: serializeCookies([winnerAccessCookie, winnerRefreshCookie]) },
          payload: { currentPassword: 'Initial#Pass2026', newPassword: 'Rotated#Pass2026' },
        });
        expect(changeRes.statusCode).toBe(200);

        // Both pre-change-password access tokens must now fail with 401 TOKEN_INVALID
        for (const oldAccess of [accessCookieBefore!, winnerAccessCookie]) {
          const res = await app.inject({
            method: 'GET',
            url: '/api/v1/auth/me',
            headers: { cookie: `sp_access_token=${oldAccess.value}` },
          });
          expect(res.statusCode).toBe(401);
          expect(res.json().error.code).toBe('TOKEN_INVALID');
        }

        // New session returned by change-password stays valid
        const newAccess = changeRes.cookies.find((c) => c.name === 'sp_access_token')!;
        const newRefresh = changeRes.cookies.find((c) => c.name === 'sp_refresh_token')!;
        const meAfter = await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: serializeCookies([newAccess, newRefresh]) },
        });
        expect(meAfter.statusCode).toBe(200);
        expect(meAfter.json().user.username).toBe(username);
      } finally {
        await app.close();
      }
    }, 180_000);

    async function activeRefreshCount(): Promise<number> {
      return withTenantTx(adminPool, orgId, async (client) => {
        const r = await client.query<{ cnt: string }>(
          'SELECT COUNT(*)::text AS cnt FROM auth_refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL',
          [userId],
        );
        return Number(r.rows[0].cnt);
      });
    }

    /** Restore a known password / ACTIVE status and drop every live session. */
    async function resetUserSessionState(plainPassword: string): Promise<void> {
      const hash = await hashPassword(plainPassword);
      await withTenantTx(adminPool, orgId, async (client) => {
        await client.query(
          `UPDATE users SET password_hash = $1, status = 'ACTIVE', must_change_password = FALSE,
                  version = version + 1, updated_at = NOW()
           WHERE id = $2 AND organization_id = $3`,
          [hash, userId, orgId],
        );
        await client.query(
          'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
          [userId],
        );
      });
    }

    /**
     * Emulate a competing session-boundary transaction (change-password /
     * reset-password / disable) that takes the users row lock and commits while
     * an app refresh request is waiting on that same lock.
     */
    async function commitCompetingSessionTx(mutate: (client: DbClient) => Promise<void>): Promise<void> {
      const client = await adminPool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
        await client.query('SELECT id FROM users WHERE id = $1 AND organization_id = $2 FOR UPDATE', [
          userId,
          orgId,
        ]);
        await mutate(client);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    it('a refresh blocked behind a committed password change fails instead of issuing a successor (R3-P0-2)', async () => {
      await resetUserSessionState('Initial#Pass2026');
      const app = await buildApp({ env, pool: appPool, logger: false });
      try {
        const loginRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username, password: 'Initial#Pass2026', orgCode },
        });
        expect(loginRes.statusCode).toBe(200);
        const oldRefresh = loginRes.cookies.find((c) => c.name === 'sp_refresh_token')!.value;
        const oldAccess = loginRes.cookies.find((c) => c.name === 'sp_access_token')!.value;

        const newHash = await hashPassword('Changed#Pass2026');
        const newRefreshRaw = `${orgId}.${crypto.randomBytes(32).toString('base64url')}`;
        const newRefreshHash = crypto.createHash('sha256').update(newRefreshRaw).digest('hex');

        const competing = commitCompetingSessionTx(async (client) => {
          await client.query(
            `UPDATE users SET password_hash = $1, must_change_password = FALSE,
                    version = version + 1, updated_at = NOW()
             WHERE id = $2 AND organization_id = $3`,
            [newHash, userId, orgId],
          );
          await client.query(
            'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
            [userId],
          );
          await client.query(
            `INSERT INTO auth_refresh_tokens (organization_id, user_id, token_hash, expires_at)
             VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')`,
            [orgId, userId, newRefreshHash],
          );
        });

        // Fire the refresh while the competing transaction is still open: the
        // route must wait for the users row lock, not mint a token past it.
        const refreshPromise = app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { cookie: `sp_refresh_token=${oldRefresh}` },
        });
        await new Promise((resolve) => setTimeout(resolve, 150));
        await competing;
        const refreshRes = await refreshPromise;

        expect(refreshRes.statusCode).toBe(401);
        expect(refreshRes.json().error.code).toBe('REFRESH_CONFLICT');
        // The losing rotation must not clear the live successor's shared cookies.
        expect(
          refreshRes.cookies.some(
            (c) => c.name === 'sp_refresh_token' || c.name === 'sp_access_token',
          ),
        ).toBe(false);
        // The losing rotation must not leave a successor behind.
        expect(await activeRefreshCount()).toBe(1);

        // Old access token is dead.
        const staleMe = await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: `sp_access_token=${oldAccess}` },
        });
        expect(staleMe.statusCode).toBe(401);
        expect(staleMe.json().error.code).toBe('TOKEN_INVALID');

        // Old refresh cannot be replayed; the change-password successor works.
        const replayRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { cookie: `sp_refresh_token=${oldRefresh}` },
        });
        expect(replayRes.statusCode).toBe(401);

        const successorRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { cookie: `sp_refresh_token=${newRefreshRaw}` },
        });
        expect(successorRes.statusCode).toBe(200);
        expect(await activeRefreshCount()).toBe(1);

        // Normal single rotation still works and stays single.
        const rotatedOnce = successorRes.cookies.find((c) => c.name === 'sp_refresh_token')!.value;
        const singleRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { cookie: `sp_refresh_token=${rotatedOnce}` },
        });
        expect(singleRes.statusCode).toBe(200);
        expect(await activeRefreshCount()).toBe(1);
      } finally {
        await app.close();
      }
    }, 180_000);

    it('a disabled account cannot continue issuing sessions through refresh or login (R3-P0-2)', async () => {
      await resetUserSessionState('Changed#Pass2026');
      const app = await buildApp({ env, pool: appPool, logger: false });
      try {
        const loginRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username, password: 'Changed#Pass2026', orgCode },
        });
        expect(loginRes.statusCode).toBe(200);
        const refresh = loginRes.cookies.find((c) => c.name === 'sp_refresh_token')!.value;
        const access = loginRes.cookies.find((c) => c.name === 'sp_access_token')!.value;

        const competing = commitCompetingSessionTx(async (client) => {
          await client.query(
            `UPDATE users SET status = 'DISABLED', version = version + 1, updated_at = NOW()
             WHERE id = $1 AND organization_id = $2`,
            [userId, orgId],
          );
          await client.query(
            'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
            [userId],
          );
        });

        const refreshPromise = app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { cookie: `sp_refresh_token=${refresh}` },
        });
        await new Promise((resolve) => setTimeout(resolve, 150));
        await competing;
        const refreshRes = await refreshPromise;

        expect(refreshRes.statusCode).toBe(401);
        expect(await activeRefreshCount()).toBe(0);

        const loginAgain = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username, password: 'Changed#Pass2026', orgCode },
        });
        expect(loginAgain.statusCode).toBe(401);
        expect(await activeRefreshCount()).toBe(0);

        const meRes = await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: `sp_access_token=${access}` },
        });
        expect(meRes.statusCode).toBe(401);
        expect(meRes.json().error.code).toBe('USER_DISABLED_OR_MISSING');
      } finally {
        await app.close();
      }
    }, 180_000);

    it('admin reset-password and disable share the session boundary with refresh and login (R3-P0-2)', async () => {
      await resetUserSessionState('Reset#Pass2026');
      const app = await buildApp({ env, pool: appPool, logger: false });
      try {
        const adminToken = await signAccessToken(
          { sub: adminId, orgId, role: 'BIZ_ADMIN', username: 'auth_admin' },
          env.JWT_SECRET,
        );

        const loginRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username, password: 'Reset#Pass2026', orgCode },
        });
        expect(loginRes.statusCode).toBe(200);
        const refresh = loginRes.cookies.find((c) => c.name === 'sp_refresh_token')!.value;
        const access = loginRes.cookies.find((c) => c.name === 'sp_access_token')!.value;

        // Reset-password through the real admin route.
        const resetRes = await app.inject({
          method: 'POST',
          url: `/api/v1/admin/users/${userId}/reset-password`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { newPassword: 'ResetByAdmin#2026' },
        });
        expect(resetRes.statusCode).toBe(200);
        expect(await activeRefreshCount()).toBe(0);

        const replayRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { cookie: `sp_refresh_token=${refresh}` },
        });
        expect(replayRes.statusCode).toBe(401);

        const staleMe = await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { cookie: `sp_access_token=${access}` },
        });
        expect(staleMe.statusCode).toBe(401);
        expect(staleMe.json().error.code).toBe('TOKEN_INVALID');

        // New login with the admin-set password is usable (must_change_password gates business APIs only).
        const reloginRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username, password: 'ResetByAdmin#2026', orgCode },
        });
        expect(reloginRes.statusCode).toBe(200);
        expect(await activeRefreshCount()).toBe(1);

        // Disable through the real admin route withdraws the live session.
        const currentVersion = await withTenantTx(adminPool, orgId, async (client) => {
          const r = await client.query<{ version: number }>(
            'SELECT version FROM users WHERE id = $1 AND organization_id = $2',
            [userId, orgId],
          );
          return r.rows[0].version;
        });
        const disableRes = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/users/${userId}`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { status: 'DISABLED', expectedVersion: currentVersion },
        });
        expect(disableRes.statusCode).toBe(200);
        expect(await activeRefreshCount()).toBe(0);

        const reloginRefresh = reloginRes.cookies.find((c) => c.name === 'sp_refresh_token')!.value;
        const disabledRefreshRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/refresh',
          headers: { cookie: `sp_refresh_token=${reloginRefresh}` },
        });
        expect(disabledRefreshRes.statusCode).toBe(401);

        const disabledLogin = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { username, password: 'ResetByAdmin#2026', orgCode },
        });
        expect(disabledLogin.statusCode).toBe(401);
        expect(await activeRefreshCount()).toBe(0);
      } finally {
        await app.close();
      }
    }, 180_000);
  },
);
