import { parseRuntimeIdentity, verifyRuntimeConnection } from './db/initializeRole';
import { buildApp } from './app';
import { loadEnv } from './config/env';
import { runMigrations } from './db/migrate';
import { createPool } from './db/pool';
import { runInitialSeed } from './db/seed';

async function bootstrap() {
  const env = loadEnv();
  const identity = { adminUrl: env.DATABASE_ADMIN_URL, appUrl: env.DATABASE_URL };
  parseRuntimeIdentity(identity);
  if (!env.AUTO_MIGRATE_ON_BOOT) {
    const verificationPool = createPool(env.DATABASE_ADMIN_URL);
    try {
      const client = await verificationPool.connect();
      try { await verifyRuntimeConnection(client, identity); } finally { client.release(); }
    } finally { await verificationPool.end(); }
  }

  if (env.AUTO_MIGRATE_ON_BOOT) {
    const adminPool = createPool(env.DATABASE_ADMIN_URL);
    try {
      await runMigrations(adminPool, identity);
      await runInitialSeed(adminPool, env);
    } finally {
      await adminPool.end();
    }
  }

  const pool = createPool(env.DATABASE_URL);
  const app = await buildApp({ env, pool });

  const shutdown = async (signal: string) => {
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: env.HOST, port: env.PORT });
}

bootstrap().catch((err) => {
  console.error('Failed to start SmartPack backend:', err);
  process.exit(1);
});
