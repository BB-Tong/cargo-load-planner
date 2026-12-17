import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ACCESS_COOKIE,
  ALL_BRANDS,
  clearAccessCookie,
  clearAuthCookies,
  verifyAccessToken,
  type AppRoleCode,
  type ConcreteBrandCode,
} from '../auth/jwt';
import {
  PAGE_SESSION_HEADER,
  pageSessionIdentityMatches,
  verifyPageSessionToken,
} from '../auth/pageSession';
import type { AppEnv } from '../config/env';
import { UUID_RE, withTenantTx, type DbPool } from '../db/pool';

export class AppHttpError extends Error {
  statusCode: number;
  code: string;
  details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppHttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface AuthContext {
  userId: string;
  organizationId: string;
  username: string;
  displayName: string;
  role: AppRoleCode;
  allowedBrands: ConcreteBrandCode[];
  mustChangePassword: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

export interface UserRow {
  id: string;
  organization_id: string;
  username: string;
  display_name: string;
  role_code: AppRoleCode;
  allowed_brands: string[];
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
  version?: number;
}

export interface AuthGuards {
  requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireRoles: (...roles: AppRoleCode[]) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function normalizeAllowedBrands(brands: readonly string[]): ConcreteBrandCode[] {
  const valid = brands.filter((b): b is ConcreteBrandCode => b === 'GAC_AION' || b === 'GAC_TRUMPCHI');
  return valid.length > 0 ? valid : [];
}

export function effectiveAllowedBrands(auth: AuthContext): ConcreteBrandCode[] {
  if (auth.role === 'BIZ_ADMIN') {
    return [...ALL_BRANDS];
  }
  return auth.allowedBrands;
}

export function assertBrandAllowed(auth: AuthContext, brandCode: string): void {
  if (auth.role === 'BIZ_ADMIN') return;
  if (!auth.allowedBrands.includes(brandCode as ConcreteBrandCode)) {
    throw new AppHttpError(403, 'FORBIDDEN_BRAND', `无权访问品牌 ${brandCode} 的数据`);
  }
}

const PASSWORD_CHANGE_ALLOWED_PATHS = new Set([
  '/api/v1/auth/change-password',
  '/api/v1/auth/logout',
  '/api/v1/auth/me',
]);

export function createAuthGuards(env: AppEnv, pool: DbPool): AuthGuards {
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    const cookieToken = req.cookies?.[ACCESS_COOKIE];
    const headerAuth = req.headers.authorization;
    const bearerToken =
      typeof headerAuth === 'string' && headerAuth.startsWith('Bearer ')
        ? headerAuth.slice('Bearer '.length).trim()
        : undefined;
    const rawToken = cookieToken || bearerToken;

    if (!rawToken) {
      throw new AppHttpError(401, 'UNAUTHORIZED', '请先登录系统');
    }

    let claims;
    try {
      claims = await verifyAccessToken(rawToken, env.JWT_SECRET);
    } catch {
      clearAccessCookie(reply, env);
      throw new AppHttpError(401, 'TOKEN_INVALID', '登录态已失效或过期，请重新登录');
    }

    if (!UUID_RE.test(claims.orgId) || !UUID_RE.test(claims.sub)) {
      clearAccessCookie(reply, env);
      throw new AppHttpError(401, 'TOKEN_INVALID', '无效的登录凭证');
    }

    const user = await withTenantTx(pool, claims.orgId, async (client) => {
      const res = await client.query<UserRow>(
        `SELECT id, organization_id, username, display_name, role_code, allowed_brands, status, must_change_password, version
         FROM users
         WHERE id = $1 AND organization_id = $2`,
        [claims.sub, claims.orgId],
      );
      return res.rows[0] ?? null;
    });

    if (!user || user.status !== 'ACTIVE') {
      clearAuthCookies(reply, env);
      throw new AppHttpError(401, 'USER_DISABLED_OR_MISSING', '账号不存在或已被禁用');
    }

    if (
      claims.ver !== undefined &&
      typeof user.version === 'number' &&
      claims.ver !== user.version
    ) {
      clearAuthCookies(reply, env);
      throw new AppHttpError(401, 'TOKEN_INVALID', '登录态已失效或过期，请重新登录');
    }

    req.auth = {
      userId: user.id,
      organizationId: user.organization_id,
      username: user.username,
      displayName: user.display_name,
      role: user.role_code,
      allowedBrands: normalizeAllowedBrands(user.allowed_brands),
      mustChangePassword: user.must_change_password,
    };

    const routePath = req.routeOptions?.url ?? req.url.split('?')[0];
    if (user.must_change_password && !PASSWORD_CHANGE_ALLOWED_PATHS.has(routePath)) {
      throw new AppHttpError(403, 'PASSWORD_CHANGE_REQUIRED', '首次登录或密码重置后必须先修改密码');
    }

    // R4-P0-1: cookies are shared across same-origin tabs, so browser-cookie
    // business requests must carry the page-bound session token issued for
    // this tab and its identity must still match the current cookie account.
    // Auth endpoints keep their existing behaviour (`/auth/me` bootstraps the
    // page binding and `/auth/login` / `/auth/refresh` rotate it).
    if (!routePath.startsWith('/api/v1/auth/')) {
      const rawHeader = req.headers[PAGE_SESSION_HEADER];
      const headerToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
      // Anchor-navigated downloads (e.g. steps.csv) cannot attach custom
      // headers, so the same signed page token may travel in the query string.
      const query = req.query as Record<string, unknown> | undefined;
      const queryParam = query?.pageSession;
      const queryToken =
        typeof queryParam === 'string'
          ? queryParam
          : Array.isArray(queryParam) && typeof queryParam[0] === 'string'
            ? queryParam[0]
            : undefined;
      const pageSessionToken = headerToken || queryToken;

      if (cookieToken && !pageSessionToken) {
        throw new AppHttpError(401, 'PAGE_SESSION_REQUIRED', '页面会话标识缺失，请重新登录');
      }

      if (pageSessionToken) {
        const claims = await verifyPageSessionToken(pageSessionToken, env.JWT_SECRET);
        if (!claims || !pageSessionIdentityMatches(claims, req.auth)) {
          throw new AppHttpError(
            401,
            'SESSION_IDENTITY_MISMATCH',
            '页面会话身份与当前登录身份不一致，请重新加载页面',
          );
        }
      }
    }
  };

  const requireRoles = (...roles: AppRoleCode[]) => {
    return async (req: FastifyRequest, _reply: FastifyReply) => {
      if (!req.auth) {
        throw new AppHttpError(401, 'UNAUTHORIZED', '请先登录系统');
      }
      if (req.auth.mustChangePassword) {
        throw new AppHttpError(403, 'PASSWORD_CHANGE_REQUIRED', '首次登录或密码重置后必须先修改密码');
      }
      if (!roles.includes(req.auth.role)) {
        throw new AppHttpError(403, 'FORBIDDEN', '当前角色无权执行此操作');
      }
    };
  };

  return { requireAuth, requireRoles };
}
