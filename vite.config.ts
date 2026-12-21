/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Keep empty/whitespace-only env handling aligned with server/db/livePgGuard.ts
// without importing server/ (deploy/Dockerfile.web intentionally omits server/).
const hasLivePg = Boolean(
  process.env.TEST_DATABASE_URL?.trim() || process.env.TEST_DATABASE_ADMIN_URL?.trim(),
);

// `base: './'` keeps every asset path relative, so the static build works on
// GitHub Pages (served from /<repo>/) or any other sub-path without changes.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  worker: { format: 'es' },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    // One migration pass for the whole run; the live-PG suites otherwise race
    // on an empty database (R3-P1-4). No-op when TEST_DATABASE_ADMIN_URL is unset
    // (or throws loudly when REQUIRE_LIVE_PG is enabled).
    globalSetup: ['server/db/testGlobalSetup.ts'],
    ...(hasLivePg ? { maxWorkers: 1, hookTimeout: 180_000 } : {}),
  },
});
