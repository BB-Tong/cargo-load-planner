import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { hashPassword } from '../auth/password';
import { loadEnv } from '../config/env';
import { runMigrations } from '../db/migrate';
import { createPool, withTenantTx, withTx } from '../db/pool';

const hasLivePg = Boolean(
  process.env.TEST_DATABASE_ADMIN_URL && process.env.TEST_DATABASE_URL,
);

function serializeCookies(cookies: Array<{ name: string; value: string }>): string {
  return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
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
    }, 20_000);
  },
);
