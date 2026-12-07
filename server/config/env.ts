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

  const schema = z
    .object({
      NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
      PORT: z.coerce.number().int().min(1).max(65535).default(3001),
      HOST: z.string().min(1).default('0.0.0.0'),
      DATABASE_URL: z
        .string()
        .min(1)
        .default('postgres://smartpack_app:smartpack_app_dev@localhost:5432/smartpack'),
      DATABASE_ADMIN_URL: z.string().optional(),
      JWT_SECRET: z.string().optional(),
      CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
      COOKIE_SECURE: boolFromEnv(nodeEnv === 'production'),
      AUTO_MIGRATE_ON_BOOT: boolFromEnv(false),
      DEFAULT_ORG_CODE: z.string().min(1).default('GAC_DEFAULT'),
      DEFAULT_ORG_NAME: z.string().min(1).default('默认组织 · SmartPack KD'),
      DEFAULT_ADMIN_USERNAME: z.string().min(1).default('admin'),
      DEFAULT_ADMIN_PASSWORD: z.string().min(8).default('Admin@123456'),
    })
    .superRefine((val, ctx) => {
      if (val.NODE_ENV === 'production') {
        if (!val.JWT_SECRET || val.JWT_SECRET.trim().length < 32) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['JWT_SECRET'],
            message: 'Production environment requires JWT_SECRET with at least 32 characters.',
          });
        }
      }
    });

  const parsed = schema.parse(raw);
  return {
    NODE_ENV: parsed.NODE_ENV,
    PORT: parsed.PORT,
    HOST: parsed.HOST,
    DATABASE_URL: parsed.DATABASE_URL,
    DATABASE_ADMIN_URL:
      parsed.DATABASE_ADMIN_URL && parsed.DATABASE_ADMIN_URL.trim().length > 0
        ? parsed.DATABASE_ADMIN_URL
        : parsed.DATABASE_URL,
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
    DEFAULT_ADMIN_PASSWORD: parsed.DEFAULT_ADMIN_PASSWORD,
  };
}
