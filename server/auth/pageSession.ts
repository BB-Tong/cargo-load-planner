import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { REFRESH_TTL_SEC, type AppRoleCode } from './jwt';

/**
 * Page-bound session identity (R4-P0-1).
 *
 * Access and refresh cookies are shared by every same-origin browser tab, so a
 * cookie alone cannot tell which account a particular tab believes it is
 * acting for. Every authenticated server response hands the page a signed
 * token bound to the server-verified identity (user, organization, role and
 * authorized brands). Session-scoped business requests echo that token in the
 * `x-sp-page-session` header; the auth middleware rejects any request whose
 * page identity no longer matches the current cookie identity.
 */
export const PAGE_SESSION_HEADER = 'x-sp-page-session';
export const PAGE_SESSION_TTL_SEC = REFRESH_TTL_SEC;

export interface PageSessionIdentity {
  userId: string;
  organizationId: string;
  role: AppRoleCode;
  allowedBrands: readonly string[];
}

export interface PageSessionClaims extends PageSessionIdentity {
  sid: string;
  allowedBrands: string[];
}

const textEncoder = new TextEncoder();

export function normalizePageSessionBrands(brands: readonly string[]): string[] {
  return Array.from(new Set(brands.filter((b) => typeof b === 'string'))).sort();
}

export async function signPageSessionToken(
  identity: PageSessionIdentity,
  secret: string,
): Promise<string> {
  return new SignJWT({
    orgId: identity.organizationId,
    role: identity.role,
    allowedBrands: normalizePageSessionBrands(identity.allowedBrands),
    sid: crypto.randomUUID(),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(identity.userId)
    .setIssuedAt()
    .setExpirationTime(`${PAGE_SESSION_TTL_SEC}s`)
    .sign(textEncoder.encode(secret));
}

export async function verifyPageSessionToken(
  token: string,
  secret: string,
): Promise<PageSessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, textEncoder.encode(secret), {
      algorithms: ['HS256'],
    });
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.orgId !== 'string' ||
      typeof payload.role !== 'string' ||
      typeof payload.sid !== 'string' ||
      !Array.isArray(payload.allowedBrands)
    ) {
      return null;
    }
    return {
      userId: payload.sub,
      organizationId: payload.orgId,
      role: payload.role as AppRoleCode,
      allowedBrands: normalizePageSessionBrands(
        payload.allowedBrands.filter((b): b is string => typeof b === 'string'),
      ),
      sid: payload.sid,
    };
  } catch {
    return null;
  }
}

export function pageSessionIdentityMatches(
  claims: PageSessionClaims,
  identity: PageSessionIdentity,
): boolean {
  if (
    claims.userId !== identity.userId ||
    claims.organizationId !== identity.organizationId ||
    claims.role !== identity.role
  ) {
    return false;
  }
  const expected = normalizePageSessionBrands(claims.allowedBrands);
  const actual = normalizePageSessionBrands(identity.allowedBrands);
  if (expected.length !== actual.length) return false;
  return expected.every((brand, idx) => brand === actual[idx]);
}
