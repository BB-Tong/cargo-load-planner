import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import type { AppEnv } from './config/env';
import { checkDbHealth, type DbPool } from './db/pool';
import { AppHttpError, createAuthGuards } from './middleware/auth';
import { registerAdminRoutes } from './routes/admin';
import { registerAuthRoutes } from './routes/auth';
import { registerIntegrationRoutes } from './routes/integration';
import { registerMasterDataRoutes } from './routes/masterData';
import { registerOrderRoutes } from './routes/orders';
import { registerPlanRoutes } from './routes/plans';
import { createWorkerPackingRunner, type PackingRunner } from './services/packingWorker';

export interface BuildAppOptions {
  env: AppEnv;
  pool: DbPool;
  logger?: boolean;
  loggerStream?: { write(msg: string): void };
  packingRunner?: PackingRunner;
}

const SENSITIVE_QUERY_KEYS = new Set([
  'pagesession',
  'token',
  'access_token',
  'refresh_token',
  'password',
  'pagesessiontoken',
]);

// R10-P1-6: redact session/auth material from structured logs.
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-sp-page-session"]',
  'req.headers["set-cookie"]',
  'res.headers["set-cookie"]',
  'req.query.pageSession',
  'headers.authorization',
  'headers.cookie',
  'headers["x-sp-page-session"]',
  'headers["set-cookie"]',
  '*.headers.authorization',
  '*.headers.cookie',
  '*.headers["x-sp-page-session"]',
  '*.headers["set-cookie"]',
  'password',
  '*.password',
  'newPassword',
  '*.newPassword',
  'currentPassword',
  '*.currentPassword',
  'oldPassword',
  '*.oldPassword',
  'token',
  '*.token',
  'accessToken',
  '*.accessToken',
  'refreshToken',
  '*.refreshToken',
  'pageSessionToken',
  '*.pageSessionToken',
  'authorization',
  '*.authorization',
  'cookie',
  '*.cookie',
];

export function sanitizeLogUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return '';
  const queryIndex = rawUrl.indexOf('?');
  if (queryIndex === -1) return rawUrl;
  const pathPart = rawUrl.slice(0, queryIndex);
  const queryPart = rawUrl.slice(queryIndex + 1);
  if (!queryPart) return pathPart;
  const sanitized = queryPart.split('&').map((pair) => {
    const eqIndex = pair.indexOf('=');
    if (eqIndex === -1) return pair;
    const rawKey = pair.slice(0, eqIndex);
    let decodedKey = rawKey;
    try {
      decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    } catch {
      // keep the raw key when it cannot be decoded
    }
    return SENSITIVE_QUERY_KEYS.has(decodedKey.toLowerCase())
      ? `${rawKey}=REDACTED`
      : pair;
  });
  return `${pathPart}?${sanitized.join('&')}`;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const loggerEnabled = opts.logger ?? opts.env.NODE_ENV !== 'test';
  const app = Fastify({
    logger: loggerEnabled
      ? {
          redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
          serializers: {
            req(req: {
              method?: string;
              url?: string;
              host?: string;
              ip?: string;
              headers?: Record<string, unknown>;
              socket?: { remotePort?: number } | null;
            }) {
              return {
                method: req.method,
                url: sanitizeLogUrl(req.url),
                version: req.headers && (req.headers['accept-version'] as string | undefined),
                host: req.host,
                remoteAddress: req.ip,
                remotePort: req.socket ? req.socket.remotePort : undefined,
              };
            },
          },
          ...(opts.loggerStream ? { stream: opts.loggerStream } : {}),
        }
      : false,
  });

  await app.register(cookie);
  await app.register(cors, {
    origin: opts.env.CORS_ORIGIN,
    credentials: true,
  });
  await app.register(rateLimit, {
    global: false,
  });
  await app.register(multipart, {
    limits: {
      fileSize: 20 * 1024 * 1024,
      files: 1,
    },
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppHttpError) {
      return reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: '请求参数校验失败',
          details: err.issues,
        },
      });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    const code =
      typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : statusCode >= 500
          ? 'INTERNAL_ERROR'
          : 'REQUEST_ERROR';
    const message =
      statusCode >= 500 && opts.env.NODE_ENV === 'production'
        ? '服务器内部错误，请稍后重试'
        : err instanceof Error
          ? err.message
          : '未知错误';

    return reply.status(statusCode).send({
      error: { code, message },
    });
  });

  app.get('/api/v1/health', async (_req, reply) => {
    const ok = await checkDbHealth(opts.pool);
    const payload = {
      status: ok ? 'ok' : 'degraded',
      db: ok ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    };
    return reply.status(ok ? 200 : 503).send(payload);
  });

  const guards = createAuthGuards(opts.env, opts.pool);
  const packingRunner = opts.packingRunner ?? createWorkerPackingRunner();
  registerAuthRoutes(app, { env: opts.env, pool: opts.pool, guards });
  registerAdminRoutes(app, { env: opts.env, pool: opts.pool, guards });
  registerMasterDataRoutes(app, { env: opts.env, pool: opts.pool, guards });
  registerOrderRoutes(app, { env: opts.env, pool: opts.pool, guards });
  registerPlanRoutes(app, { env: opts.env, pool: opts.pool, guards, packingRunner });
  registerIntegrationRoutes(app, { env: opts.env, pool: opts.pool, guards });

  return app;
}
