import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  pageSessionIdentityMatches,
  signPageSessionToken,
  verifyPageSessionToken,
} from './pageSession';

const SECRET = 'test-page-session-secret-at-least-32-characters';

const identityA = {
  userId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  role: 'LOAD_PLANNER' as const,
  allowedBrands: ['GAC_TRUMPCHI', 'GAC_AION'],
};

describe('page-bound session tokens (R4-P0-1)', () => {
  it('signs and verifies an identity-bound token with normalized brands and a unique page sid', async () => {
    const first = await signPageSessionToken(identityA, SECRET);
    const second = await signPageSessionToken(identityA, SECRET);
    expect(first).not.toBe(second);

    const claims = await verifyPageSessionToken(first, SECRET);
    expect(claims).not.toBeNull();
    expect(claims).toMatchObject({
      userId: identityA.userId,
      organizationId: identityA.organizationId,
      role: identityA.role,
      allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'],
    });
    expect(typeof claims?.sid).toBe('string');

    const other = await verifyPageSessionToken(second, SECRET);
    expect(other?.sid).not.toBe(claims?.sid);
    expect(pageSessionIdentityMatches(claims!, identityA)).toBe(true);
  });

  it('rejects mismatched identity claims for user, organization, role, and brand scope', async () => {
    const token = await signPageSessionToken(identityA, SECRET);
    const claims = (await verifyPageSessionToken(token, SECRET))!;

    expect(
      pageSessionIdentityMatches(claims, { ...identityA, userId: '33333333-3333-4333-8333-333333333333' }),
    ).toBe(false);
    expect(
      pageSessionIdentityMatches(claims, {
        ...identityA,
        organizationId: '44444444-4444-4444-8444-444444444444',
      }),
    ).toBe(false);
    expect(pageSessionIdentityMatches(claims, { ...identityA, role: 'OPERATOR' })).toBe(false);
    expect(pageSessionIdentityMatches(claims, { ...identityA, allowedBrands: ['GAC_AION'] })).toBe(false);
    expect(
      pageSessionIdentityMatches(claims, {
        ...identityA,
        allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI', 'GAC_AION'],
      }),
    ).toBe(true);
  });

  it('rejects tampered, wrongly signed, malformed, and expired page session tokens', async () => {
    const token = await signPageSessionToken(identityA, SECRET);
    expect(await verifyPageSessionToken(`${token}x`, SECRET)).toBeNull();
    expect(await verifyPageSessionToken(token, 'another-secret-that-is-also-long-enough-1234')).toBeNull();
    expect(await verifyPageSessionToken('not-a-jwt', SECRET)).toBeNull();

    const expired = await new SignJWT({
      orgId: identityA.organizationId,
      role: identityA.role,
      allowedBrands: [...identityA.allowedBrands],
      sid: 'page-sid',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(identityA.userId)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 120)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(SECRET));

    expect(await verifyPageSessionToken(expired, SECRET)).toBeNull();
  });
});
