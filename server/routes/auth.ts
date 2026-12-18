import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  clearAuthCookies,
  REFRESH_COOKIE,
  setAuthCookies,
  signAccessToken,
} from '../auth/jwt';
import { signPageSessionToken } from '../auth/pageSession';
import {
  hashPassword,
  hashToken,
  parseRefreshTokenOrgId,
  verifyPassword,
} from '../auth/password';
import {
  issueRefreshToken,
  lockSessionUser,
  lockSessionUserByUsername,
  revokeAllRefreshTokens,
  revokeRefreshTokenById,
  type SessionUserRow,
} from '../auth/session';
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

function toAuthContext(row: SessionUserRow): AuthContext {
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

      // R3-P0-2: the credential check and token issuance happen under the same
      // `users` row lock that change-password / reset-password / disable take.
      // A password change that commits between reading and issuing therefore
      // cannot leave a successor refresh token behind.
      const authResult = await withTenantTx(pool, org.id, async (client) => {
        const user = await lockSessionUserByUsername(client, org.id, body.username);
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

        const rawRefresh = await issueRefreshToken(client, user.organization_id, user.id);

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
      const pageSessionToken = await signPageSessionToken(authResult.user, env.JWT_SECRET);
      return reply.status(200).send({ user: authResult.user, pageSessionToken });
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

    // R10-P1-5: distinguish a lost rotation race from a confirmed expired /
    // revoked session. A losing concurrent refresh can arrive after the winner
    // already rotated the shared cookies, so its failure response must not
    // clear them.
    type RefreshRotationResult =
      | { status: 'rotated'; user: AuthContext; userVersion: number; nextRefresh: string }
      | { status: 'conflict' }
      | { status: 'expired' }
      | { status: 'revoked' }
      | { status: 'invalid' };

    const result = await withTenantTx(pool, orgId, async (client): Promise<RefreshRotationResult> => {
      // Locate the presented token first only to learn which user row to lock.
      // Nothing is issued or revoked until that lock is held, and the token row
      // is re-read under the lock, so a concurrent change-password / reset /
      // disable either sees this rotation or is seen by it — never both blind.
      const tokenRes = await client.query<{ token_id: string; user_id: string }>(
        `SELECT t.id AS token_id, t.user_id
         FROM auth_refresh_tokens t
         WHERE t.token_hash = $1 AND t.organization_id = $2`,
        [tokenHash, orgId],
      );
      const located = tokenRes.rows[0];
      if (!located) {
        return { status: 'invalid' };
      }

      const user = await lockSessionUser(client, located.user_id, orgId);
      if (!user || user.status !== 'ACTIVE') {
        return { status: 'revoked' };
      }

      const tokenRes2 = await client.query<{
        revoked_at: string | null;
        expires_at: string;
      }>(
        `SELECT revoked_at, expires_at
         FROM auth_refresh_tokens
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [located.token_id, user.id],
      );
      const rec = tokenRes2.rows[0];
      if (!rec) {
        return { status: 'invalid' };
      }
      if (new Date(rec.expires_at).getTime() <= Date.now()) {
        return { status: 'expired' };
      }
      if (rec.revoked_at !== null) {
        // The token was already consumed. If another live refresh token exists
        // for this user (a concurrent rotation winner, or a newer session),
        // this is a race/no-op rather than a confirmed session revocation.
        const liveRes = await client.query<{ has_live: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM auth_refresh_tokens
             WHERE organization_id = $1 AND user_id = $2
               AND revoked_at IS NULL AND expires_at > NOW()
           ) AS has_live`,
          [orgId, user.id],
        );
        return liveRes.rows[0]?.has_live ? { status: 'conflict' } : { status: 'revoked' };
      }

      if (!(await revokeRefreshTokenById(client, located.token_id))) {
        // Defensive: revoked between the locked read and update. Never let a
        // losing writer clear cookies issued by the winner.
        return { status: 'conflict' };
      }

      const nextRefresh = await issueRefreshToken(client, orgId, user.id);

      return {
        status: 'rotated',
        user: toAuthContext(user),
        userVersion: user.version ?? 1,
        nextRefresh,
      };
    });

    if (result.status === 'conflict') {
      // No auth cookie changes on the losing side of a rotation race.
      throw new AppHttpError(401, 'REFRESH_CONFLICT', '登录会话正在续期，请稍后重试');
    }

    if (result.status === 'expired' || result.status === 'revoked') {
      clearAuthCookies(reply, env);
      throw new AppHttpError(401, 'REFRESH_EXPIRED', '登录会话已过期，请重新登录');
    }

    if (result.status !== 'rotated') {
      throw new AppHttpError(401, 'REFRESH_INVALID', '无效的刷新令牌');
    }

    const accessToken = await signAccessToken(
      {
        sub: result.user.userId,
        orgId: result.user.organizationId,
        role: result.user.role,
        username: result.user.username,
        ver: result.userVersion,
      },
      env.JWT_SECRET,
    );

    setAuthCookies(reply, env, accessToken, result.nextRefresh);
    const pageSessionToken = await signPageSessionToken(result.user, env.JWT_SECRET);
    return reply.status(200).send({ user: result.user, pageSessionToken });
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const rawRefresh = req.cookies?.[REFRESH_COOKIE];
    if (rawRefresh) {
      const orgId = parseRefreshTokenOrgId(rawRefresh);
      if (orgId) {
        const tokenHash = hashToken(rawRefresh);
        await withTenantTx(pool, orgId, async (client) => {
          const tokenRes = await client.query<{ user_id: string }>(
            'SELECT user_id FROM auth_refresh_tokens WHERE token_hash = $1 AND organization_id = $2',
            [tokenHash, orgId],
          );
          const located = tokenRes.rows[0];
          if (!located) return;
          // Same lock order as issuance/revocation (users -> auth_refresh_tokens).
          await lockSessionUser(client, located.user_id, orgId);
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
    const auth = req.auth!;
    const pageSessionToken = await signPageSessionToken(auth, env.JWT_SECRET);
    return reply.status(200).send({ user: auth, pageSessionToken });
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

      // R3-P0-2: lock the user row before validating the current password and
      // before revoking every refresh token, so any rotation that is in flight
      // either completes before the revocation scan or is rejected by it.
      const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
        const user = await lockSessionUser(client, auth.userId, auth.organizationId);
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

        await revokeAllRefreshTokens(client, auth.userId);
        const nextRefresh = await issueRefreshToken(client, auth.organizationId, auth.userId);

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
      const pageSessionToken = await signPageSessionToken(updated.user, env.JWT_SECRET);
      return reply.status(200).send({ ok: true, user: updated.user, pageSessionToken });
    },
  );
}
