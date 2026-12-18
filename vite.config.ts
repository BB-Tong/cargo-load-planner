/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const hasLivePg = Boolean(
  process.env.TEST_DATABASE_URL || process.env.TEST_DATABASE_ADMIN_URL,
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
    // on an empty database (R3-P1-4). No-op when TEST_DATABASE_ADMIN_URL is unset.
    globalSetup: ['server/db/testGlobalSetup.ts'],
    ...(hasLivePg ? { maxWorkers: 2, hookTimeout: 120_000 } : {}),
  },
});
