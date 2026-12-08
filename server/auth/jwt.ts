import type { FastifyReply } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import type { AppEnv } from '../config/env';

export const ACCESS_COOKIE = 'sp_access_token';
export const REFRESH_COOKIE = 'sp_refresh_token';

export const ACCESS_TTL_SEC = 15 * 60;
export const REFRESH_TTL_SEC = 7 * 24 * 60 * 60;

export type AppRoleCode = 'BIZ_ADMIN' | 'LOAD_PLANNER' | 'PACK_ENG' | 'OPERATOR';
export type ConcreteBrandCode = 'GAC_AION' | 'GAC_TRUMPCHI';
export const ALL_BRANDS: readonly ConcreteBrandCode[] = ['GAC_AION', 'GAC_TRUMPCHI'];

export interface AccessTokenClaims {
  sub: string;
  orgId: string;
  role: AppRoleCode;
  username: string;
  ver?: number;
}

const textEncoder = new TextEncoder();

export async function signAccessToken(claims: AccessTokenClaims, secret: string): Promise<string> {
  return new SignJWT({
    orgId: claims.orgId,
    role: claims.role,
    username: claims.username,
    ...(claims.ver !== undefined ? { ver: claims.ver } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_SEC}s`)
    .sign(textEncoder.encode(secret));
}

export async function verifyAccessToken(token: string, secret: string): Promise<AccessTokenClaims> {
  const { payload } = await jwtVerify(token, textEncoder.encode(secret), {
    algorithms: ['HS256'],
  });
  if (
    typeof payload.sub !== 'string' ||
    typeof payload.orgId !== 'string' ||
    typeof payload.role !== 'string' ||
    typeof payload.username !== 'string'
  ) {
    throw new Error('Malformed access token claims');
  }
  return {
    sub: payload.sub,
    orgId: payload.orgId,
    role: payload.role as AppRoleCode,
    username: payload.username,
    ver: typeof payload.ver === 'number' && Number.isInteger(payload.ver) ? payload.ver : undefined,
  };
}

function buildCookieBaseOpts(env: Pick<AppEnv, 'NODE_ENV' | 'COOKIE_SECURE'>) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.NODE_ENV === 'production' ? true : env.COOKIE_SECURE,
    path: '/api',
  };
}

export function setAuthCookies(
  reply: FastifyReply,
  env: AppEnv,
  accessToken: string,
  refreshToken: string,
): void {
  const baseOpts = buildCookieBaseOpts(env);
  reply.setCookie(ACCESS_COOKIE, accessToken, {
    ...baseOpts,
    maxAge: ACCESS_TTL_SEC,
  });
  reply.setCookie(REFRESH_COOKIE, refreshToken, {
    ...baseOpts,
    maxAge: REFRESH_TTL_SEC,
  });
}

export function clearAccessCookie(reply: FastifyReply, env: AppEnv): void {
  reply.clearCookie(ACCESS_COOKIE, buildCookieBaseOpts(env));
}

export function clearAuthCookies(reply: FastifyReply, env: AppEnv): void {
  const baseOpts = buildCookieBaseOpts(env);
  reply.clearCookie(ACCESS_COOKIE, baseOpts);
  reply.clearCookie(REFRESH_COOKIE, baseOpts);
}
