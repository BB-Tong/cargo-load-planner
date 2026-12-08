import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  clearAuthCookies,
  REFRESH_COOKIE,
  REFRESH_TTL_SEC,
  setAuthCookies,
  signAccessToken,
  type AppRoleCode,
} from '../auth/jwt';
import {
  generateRefreshToken,
  hashPassword,
  hashToken,
  parseRefreshTokenOrgId,
  verifyPassword,
} from '../auth/password';
import type { AppEnv } from '../config/env';
import { withTenantTx, withTx, type DbPool } from '../db/pool';
import {
  AppHttpError,
  normalizeAllowedBrands,
  type AuthContext,
  type AuthGuards,
} from '../middleware/auth';
import { recordAuditLog } from '../services/audit';

const loginSchema = z.object({
  username: z.string().trim().min(1, '请输入账号').max(64),
  password: z.string().min(1, '请输入密码').max(128),
  orgCode: z.string().trim().min(1).max(64).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(128),
  newPassword: z.string().min(8, '新密码长度至少 8 位').max(128),
});

interface FullUserRow {
  id: string;
  organization_id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role_code: AppRoleCode;
  allowed_brands: string[];
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
  version?: number;
}

function toAuthContext(row: FullUserRow): AuthContext {
  return {
    userId: row.id,
    organizationId: row.organization_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role_code,
    allowedBrands: normalizeAllowedBrands(row.allowed_brands),
    mustChangePassword: row.must_change_password,
  };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { env: AppEnv; pool: DbPool; guards: AuthGuards },
): void {
  const { env, pool, guards } = deps;

  app.post(
    '/api/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const body = loginSchema.parse(req.body);
      const targetOrgCode = body.orgCode ?? env.DEFAULT_ORG_CODE;

      const org = await withTx(pool, async (client) => {
        const res = await client.query<{ id: string; status: string }>(
          'SELECT id, status FROM organizations WHERE code = $1',
          [targetOrgCode],
        );
        return res.rows[0] ?? null;
      });

      if (!org || org.status !== 'ACTIVE') {
        throw new AppHttpError(401, 'INVALID_CREDENTIALS', '账号或密码错误');
      }

      const authResult = await withTenantTx(pool, org.id, async (client) => {
        const userRes = await client.query<FullUserRow>(
          `SELECT id, organization_id, username, display_name, password_hash,
                  role_code, allowed_brands, status, must_change_password, version
           FROM users
           WHERE organization_id = $1 AND username = $2`,
          [org.id, body.username],
        );
        const user = userRes.rows[0];
        if (!user || user.status !== 'ACTIVE') {
          return null;
        }
        const ok = await verifyPassword(body.password, user.password_hash);
        if (!ok) {
          return null;
        }

        await client.query('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [
          user.id,
        ]);

        const rawRefresh = generateRefreshToken(user.organization_id);
        const tokenHash = hashToken(rawRefresh);
        const expiresAt = new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString();

        await client.query(
          `INSERT INTO auth_refresh_tokens (organization_id, user_id, token_hash, expires_at)
           VALUES ($1, $2, $3, $4)`,
          [user.organization_id, user.id, tokenHash, expiresAt],
        );

        await recordAuditLog(client, {
          organizationId: user.organization_id,
          actorUserId: user.id,
          actorUsername: user.username,
          action: 'LOGIN',
          resourceType: 'AUTH',
          resourceId: user.id,
          summary: `用户 ${user.username} 登录系统`,
        });

        return { user: toAuthContext(user), userVersion: user.version ?? 1, rawRefresh };
      });

      if (!authResult) {
        throw new AppHttpError(401, 'INVALID_CREDENTIALS', '账号或密码错误，或账号已被禁用');
      }

      const accessToken = await signAccessToken(
        {
          sub: authResult.user.userId,
          orgId: authResult.user.organizationId,
          role: authResult.user.role,
          username: authResult.user.username,
          ver: authResult.userVersion,
        },
        env.JWT_SECRET,
      );

      setAuthCookies(reply, env, accessToken, authResult.rawRefresh);
      return reply.status(200).send({ user: authResult.user });
    },
  );

  app.post('/api/v1/auth/refresh', async (req, reply) => {
    const rawRefresh = req.cookies?.[REFRESH_COOKIE];
    if (!rawRefresh) {
      throw new AppHttpError(401, 'REFRESH_MISSING', '登录会话已失效，请重新登录');
    }

    const orgId = parseRefreshTokenOrgId(rawRefresh);
    if (!orgId) {
      clearAuthCookies(reply, env);
      throw new AppHttpError(401, 'REFRESH_INVALID', '无效的刷新令牌');
    }

    const tokenHash = hashToken(rawRefresh);

    const rotated = await withTenantTx(pool, orgId, async (client) => {
      const tokenRes = await client.query<{
        token_id: string;
        user_id: string;
        revoked_at: string | null;
        expires_at: string;
        username: string;
        display_name: string;
        role_code: AppRoleCode;
        allowed_brands: string[];
        user_status: 'ACTIVE' | 'DISABLED';
        must_change_password: boolean;
        user_version?: number;
      }>(
        `SELECT t.id AS token_id, t.user_id, t.revoked_at, t.expires_at,
                u.username, u.display_name, u.role_code, u.allowed_brands,
                u.status AS user_status, u.must_change_password, u.version AS user_version
         FROM auth_refresh_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = $1 AND t.organization_id = $2`,
        [tokenHash, orgId],
      );

      const rec = tokenRes.rows[0];
      if (
        !rec ||
        rec.revoked_at !== null ||
        new Date(rec.expires_at).getTime() <= Date.now() ||
        rec.user_status !== 'ACTIVE'
      ) {
        return null;
      }

      const revokeRes = await client.query<{ id: string }>(
        'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING id',
        [rec.token_id],
      );
      if (revokeRes.rows.length === 0) {
        return null;
      }

      const nextRefresh = generateRefreshToken(orgId);
      const nextHash = hashToken(nextRefresh);
      const nextExpires = new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString();

      await client.query(
        `INSERT INTO auth_refresh_tokens (organization_id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [orgId, rec.user_id, nextHash, nextExpires],
      );

      const user: AuthContext = {
        userId: rec.user_id,
        organizationId: orgId,
        username: rec.username,
        displayName: rec.display_name,
        role: rec.role_code,
        allowedBrands: normalizeAllowedBrands(rec.allowed_brands),
        mustChangePassword: rec.must_change_password,
      };

      return { user, userVersion: rec.user_version ?? 1, nextRefresh };
    });

    if (!rotated) {
      clearAuthCookies(reply, env);
      throw new AppHttpError(401, 'REFRESH_EXPIRED', '登录会话已过期，请重新登录');
    }

    const accessToken = await signAccessToken(
      {
        sub: rotated.user.userId,
        orgId: rotated.user.organizationId,
        role: rotated.user.role,
        username: rotated.user.username,
        ver: rotated.userVersion,
      },
      env.JWT_SECRET,
    );

    setAuthCookies(reply, env, accessToken, rotated.nextRefresh);
    return reply.status(200).send({ user: rotated.user });
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const rawRefresh = req.cookies?.[REFRESH_COOKIE];
    if (rawRefresh) {
      const orgId = parseRefreshTokenOrgId(rawRefresh);
      if (orgId) {
        const tokenHash = hashToken(rawRefresh);
        await withTenantTx(pool, orgId, async (client) => {
          await client.query(
            'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL',
            [tokenHash],
          );
        }).catch(() => {});
      }
    }
    clearAuthCookies(reply, env);
    return reply.status(200).send({ ok: true });
  });

  app.get('/api/v1/auth/me', { preHandler: [guards.requireAuth] }, async (req, reply) => {
    return reply.status(200).send({ user: req.auth });
  });

  app.post(
    '/api/v1/auth/change-password',
    { preHandler: [guards.requireAuth] },
    async (req, reply) => {
      const auth = req.auth!;
      const body = changePasswordSchema.parse(req.body);
      if (body.currentPassword === body.newPassword) {
        throw new AppHttpError(400, 'SAME_PASSWORD', '新密码不能与当前密码相同');
      }

      const nextHash = await hashPassword(body.newPassword);

      const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
        const userRes = await client.query<FullUserRow>(
          `SELECT id, organization_id, username, display_name, password_hash,
                  role_code, allowed_brands, status, must_change_password, version
           FROM users WHERE id = $1 AND organization_id = $2`,
          [auth.userId, auth.organizationId],
        );
        const user = userRes.rows[0];
        if (!user || user.status !== 'ACTIVE') {
          throw new AppHttpError(401, 'USER_DISABLED_OR_MISSING', '账号不存在或已被禁用');
        }
        const ok = await verifyPassword(body.currentPassword, user.password_hash);
        if (!ok) {
          throw new AppHttpError(400, 'CURRENT_PASSWORD_WRONG', '当前密码不正确');
        }

        const updUserRes = await client.query<{ version: number }>(
          `UPDATE users
           SET password_hash = $1, must_change_password = FALSE, version = version + 1, updated_at = NOW()
           WHERE id = $2 AND organization_id = $3
           RETURNING version`,
          [nextHash, auth.userId, auth.organizationId],
        );
        const nextVersion = updUserRes.rows[0]?.version ?? (user.version ?? 1) + 1;

        await client.query(
          'UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
          [auth.userId],
        );

        const nextRefresh = generateRefreshToken(auth.organizationId);
        const nextRefreshHash = hashToken(nextRefresh);
        const expiresAt = new Date(Date.now() + REFRESH_TTL_SEC * 1000).toISOString();

        await client.query(
          `INSERT INTO auth_refresh_tokens (organization_id, user_id, token_hash, expires_at)
           VALUES ($1, $2, $3, $4)`,
          [auth.organizationId, auth.userId, nextRefreshHash, expiresAt],
        );

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'CHANGE_PASSWORD',
          resourceType: 'USER',
          resourceId: auth.userId,
          summary: `用户 ${auth.username} 修改了登录密码`,
        });

        return {
          user: { ...auth, mustChangePassword: false },
          userVersion: nextVersion,
          nextRefresh,
        };
      });

      const accessToken = await signAccessToken(
        {
          sub: updated.user.userId,
          orgId: updated.user.organizationId,
          role: updated.user.role,
          username: updated.user.username,
          ver: updated.userVersion,
        },
        env.JWT_SECRET,
      );
      setAuthCookies(reply, env, accessToken, updated.nextRefresh);
      return reply.status(200).send({ ok: true, user: updated.user });
    },
  );
}
