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
  packingRunner?: PackingRunner;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? opts.env.NODE_ENV !== 'test',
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
