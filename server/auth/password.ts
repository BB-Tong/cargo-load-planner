import crypto from 'node:crypto';
import { UUID_RE } from '../db/pool';

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(`scrypt$${salt}$${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      resolve(false);
      return;
    }
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex || expectedHex.length % 2 !== 0) {
      resolve(false);
      return;
    }
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    crypto.scrypt(password, salt, expectedBuf.length, (err, derivedKey) => {
      if (err || derivedKey.length !== expectedBuf.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derivedKey, expectedBuf));
    });
  });
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateRefreshToken(organizationId: string): string {
  return `${organizationId}.${crypto.randomBytes(32).toString('base64url')}`;
}

export function parseRefreshTokenOrgId(rawToken: string): string | null {
  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0) return null;
  const orgId = rawToken.slice(0, dotIdx);
  return UUID_RE.test(orgId) ? orgId : null;
}
