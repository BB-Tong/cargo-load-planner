import { z } from 'zod';

const boolFromEnv = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return fallback;
      return v === 'true' || v === '1';
    });

const DEV_JWT_FALLBACK = 'dev-only-jwt-secret-change-in-production-32chars';
const EXAMPLE_JWT_PLACEHOLDER = 'replace-with-32-plus-char-random-secret';
const DEV_DEFAULT_ADMIN_PASSWORD = 'Admin@123456';
const PLACEHOLDER_SECRET_RE = /replace[-_]?with|change[-_]?me|change[-_]?in[-_]?production/i;
const KNOWN_WEAK_DB_PASSWORDS = new Set([
  'smartpack_app_dev',
  'smartpack_app_change_me',
  'change_me_admin_password',
]);

export function isForbiddenProductionJwtSecret(value: string | undefined): boolean {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length < 32) return true;
  if (trimmed === DEV_JWT_FALLBACK || trimmed === EXAMPLE_JWT_PLACEHOLDER) return true;
  return PLACEHOLDER_SECRET_RE.test(trimmed);
}

export function isForbiddenProductionAdminPassword(value: string | undefined): boolean {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length < 8) return true;
  if (trimmed.toLowerCase() === DEV_DEFAULT_ADMIN_PASSWORD.toLowerCase()) return true;
  return PLACEHOLDER_SECRET_RE.test(trimmed);
}

export function buildPostgresUrl(parts: {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}): string {
  const safeHost =
    parts.host.includes(':') && !parts.host.startsWith('[') ? `[${parts.host}]` : parts.host;
  return `postgres://${encodeURIComponent(parts.user)}:${encodeURIComponent(parts.password)}@${safeHost}:${parts.port}/${encodeURIComponent(parts.database)}`;
}

export function isForbiddenProductionDbUrl(value: string | undefined): boolean {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    const password = decodeURIComponent(parsed.password ?? '');
    if (!password || KNOWN_WEAK_DB_PASSWORDS.has(password) || PLACEHOLDER_SECRET_RE.test(password)) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

export function assertSafeProductionAdminPassword(env: Pick<AppEnv, 'NODE_ENV' | 'DEFAULT_ADMIN_PASSWORD'>): void {
  if (env.NODE_ENV === 'production' && isForbiddenProductionAdminPassword(env.DEFAULT_ADMIN_PASSWORD)) {
    throw new Error(
      'Production environment requires a non-default DEFAULT_ADMIN_PASSWORD (not Admin@123456 or placeholder).',
    );
  }
}

export interface AppEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  HOST: string;
  DATABASE_URL: string;
  DATABASE_ADMIN_URL: string;
  JWT_SECRET: string;
  CORS_ORIGIN: string;
  COOKIE_SECURE: boolean;
  AUTO_MIGRATE_ON_BOOT: boolean;
  DEFAULT_ORG_CODE: string;
  DEFAULT_ORG_NAME: string;
  DEFAULT_ADMIN_USERNAME: string;
  DEFAULT_ADMIN_PASSWORD: string;
}

export function loadEnv(raw: Record<string, string | undefined> = process.env): AppEnv {
  const nodeEnvRaw = raw.NODE_ENV;
  const nodeEnv: 'development' | 'test' | 'production' =
    nodeEnvRaw === 'production' || nodeEnvRaw === 'test' ? nodeEnvRaw : 'development';

  const discreteHost = raw.POSTGRES_HOST?.trim() || 'localhost';
  const discretePortRaw = raw.POSTGRES_PORT?.trim();
  const discretePort = discretePortRaw ? Number(discretePortRaw) : 5432;
  const discreteDb = raw.POSTGRES_DB?.trim() || 'smartpack';
  const hasDiscretePortValid = Number.isInteger(discretePort) && discretePort >= 1 && discretePort <= 65535;

  const normalizedRaw: Record<string, string | undefined> = { ...raw };
  if (
    (!normalizedRaw.DATABASE_URL || normalizedRaw.DATABASE_URL.trim().length === 0) &&
    hasDiscretePortValid &&
    (raw.POSTGRES_APP_USER !== undefined || raw.POSTGRES_APP_PASSWORD !== undefined)
  ) {
    normalizedRaw.DATABASE_URL = buildPostgresUrl({
      host: discreteHost,
      port: discretePort,
      database: discreteDb,
      user: raw.POSTGRES_APP_USER?.trim() || 'smartpack_app',
      password: raw.POSTGRES_APP_PASSWORD ?? '',
    });
  }
  if (
    (!normalizedRaw.DATABASE_ADMIN_URL || normalizedRaw.DATABASE_ADMIN_URL.trim().length === 0) &&
    hasDiscretePortValid &&
    (raw.POSTGRES_ADMIN_USER !== undefined || raw.POSTGRES_ADMIN_PASSWORD !== undefined)
  ) {
    normalizedRaw.DATABASE_ADMIN_URL = buildPostgresUrl({
      host: discreteHost,
      port: discretePort,
      database: discreteDb,
      user: raw.POSTGRES_ADMIN_USER?.trim() || 'smartpack_admin',
      password: raw.POSTGRES_ADMIN_PASSWORD ?? '',
    });
  }

  const schema = z
    .object({
      NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
      PORT: z.coerce.number().int().min(1).max(65535).default(3001),
      HOST: z.string().min(1).default('0.0.0.0'),
      DATABASE_URL: z.string().optional(),
      DATABASE_ADMIN_URL: z.string().optional(),
      JWT_SECRET: z.string().optional(),
      CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
      COOKIE_SECURE: boolFromEnv(nodeEnv === 'production'),
      AUTO_MIGRATE_ON_BOOT: boolFromEnv(false),
      DEFAULT_ORG_CODE: z.string().min(1).default('GAC_DEFAULT'),
      DEFAULT_ORG_NAME: z.string().min(1).default('默认组织 · SmartPack KD'),
      DEFAULT_ADMIN_USERNAME: z.string().min(1).default('admin'),
      DEFAULT_ADMIN_PASSWORD: z.string().optional(),
    })
    .superRefine((val, ctx) => {
      if (val.NODE_ENV === 'production') {
        if (isForbiddenProductionJwtSecret(val.JWT_SECRET)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['JWT_SECRET'],
            message:
              'Production environment requires a non-placeholder JWT_SECRET with at least 32 characters.',
          });
        }
        if (isForbiddenProductionAdminPassword(val.DEFAULT_ADMIN_PASSWORD)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['DEFAULT_ADMIN_PASSWORD'],
            message:
              'Production environment requires a strong, non-default DEFAULT_ADMIN_PASSWORD (min 8 chars).',
          });
        }
        if (isForbiddenProductionDbUrl(val.DATABASE_URL)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['DATABASE_URL'],
            message:
              'Production environment requires DATABASE_URL with non-default database credentials.',
          });
        }
        if (
          val.DATABASE_ADMIN_URL &&
          val.DATABASE_ADMIN_URL.trim().length > 0 &&
          isForbiddenProductionDbUrl(val.DATABASE_ADMIN_URL)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['DATABASE_ADMIN_URL'],
            message:
              'Production environment requires DATABASE_ADMIN_URL with non-default database credentials.',
          });
        }
        if (!val.COOKIE_SECURE) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['COOKIE_SECURE'],
            message:
              'Production environment requires COOKIE_SECURE=true (HTTPS TLS entry).',
          });
        }
      } else if (
        val.DEFAULT_ADMIN_PASSWORD !== undefined &&
        val.DEFAULT_ADMIN_PASSWORD.length < 8
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DEFAULT_ADMIN_PASSWORD'],
          message: 'DEFAULT_ADMIN_PASSWORD must be at least 8 characters.',
        });
      }
    });

  const parsed = schema.parse(normalizedRaw);
  const databaseUrl =
    parsed.DATABASE_URL && parsed.DATABASE_URL.trim().length > 0
      ? parsed.DATABASE_URL
      : 'postgres://smartpack_app:smartpack_app_dev@localhost:5432/smartpack';
  const defaultAdminPassword =
    parsed.DEFAULT_ADMIN_PASSWORD && parsed.DEFAULT_ADMIN_PASSWORD.trim().length > 0
      ? parsed.DEFAULT_ADMIN_PASSWORD
      : DEV_DEFAULT_ADMIN_PASSWORD;

  return {
    NODE_ENV: parsed.NODE_ENV,
    PORT: parsed.PORT,
    HOST: parsed.HOST,
    DATABASE_URL: databaseUrl,
    DATABASE_ADMIN_URL:
      parsed.DATABASE_ADMIN_URL && parsed.DATABASE_ADMIN_URL.trim().length > 0
        ? parsed.DATABASE_ADMIN_URL
        : databaseUrl,
    JWT_SECRET:
      parsed.JWT_SECRET && parsed.JWT_SECRET.trim().length > 0
        ? parsed.JWT_SECRET
        : DEV_JWT_FALLBACK,
    CORS_ORIGIN: parsed.CORS_ORIGIN,
    COOKIE_SECURE: parsed.COOKIE_SECURE,
    AUTO_MIGRATE_ON_BOOT: parsed.AUTO_MIGRATE_ON_BOOT,
    DEFAULT_ORG_CODE: parsed.DEFAULT_ORG_CODE,
    DEFAULT_ORG_NAME: parsed.DEFAULT_ORG_NAME,
    DEFAULT_ADMIN_USERNAME: parsed.DEFAULT_ADMIN_USERNAME,
    DEFAULT_ADMIN_PASSWORD: defaultAdminPassword,
  };
}
