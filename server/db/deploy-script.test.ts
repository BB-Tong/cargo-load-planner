/**
 * Repeatable dynamic regression suite for deploy/deploy.sh (P3-4 / P1-4).
 *
 * Runs the real deploy.sh inside a throwaway temp directory with:
 *   - real `openssl` + synthetic self-signed certificates,
 *   - stub `docker` and `curl` executables that only record their arguments.
 *
 * No Docker daemon and no network access are required.
 *
 * How to run:
 *   npm test -- server/db/deploy-script.test.ts
 *   npx vitest run server/db/deploy-script.test.ts
 * It is also part of the regular `npm test` run (server/**\/*.test.ts).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();
const DEPLOY_SH_SOURCE = path.join(ROOT_DIR, 'deploy/deploy.sh');
const HTTPS_PORT = 18443;
const HTTP_PORT = 18080;

const hasBash = spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0;
const hasOpenssl = spawnSync('openssl', ['version'], { encoding: 'utf8' }).status === 0;

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface DeploySandbox {
  run: () => { status: number | null; stdout: string; stderr: string };
  certPath: string;
  dockerLogPath: string;
  curlLogPath: string;
}

function writeExecutable(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o755 });
  fs.chmodSync(filePath, 0o755);
}

function createSandbox(options: { san: string; publicHost: string }): DeploySandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpack-deploy-p3-'));
  tempDirs.push(dir);
  const binDir = path.join(dir, 'bin');
  const logDir = path.join(dir, 'logs');
  const certDir = path.join(dir, 'certs');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(certDir, { recursive: true });

  const scriptPath = path.join(dir, 'deploy.sh');
  fs.copyFileSync(DEPLOY_SH_SOURCE, scriptPath);
  fs.chmodSync(scriptPath, 0o755);

  const dockerLogPath = path.join(logDir, 'docker.log');
  const curlLogPath = path.join(logDir, 'curl.log');
  writeExecutable(
    path.join(binDir, 'docker'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "${STUB_LOG_DIR}/docker.log"\nexit 0\n',
  );
  writeExecutable(
    path.join(binDir, 'curl'),
    '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "${STUB_LOG_DIR}/curl.log"\nexit 0\n',
  );

  const keyPath = path.join(certDir, 'tls.key');
  const certPath = path.join(certDir, 'tls.crt');
  const certRes = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-nodes',
      '-newkey',
      'rsa:2048',
      '-days',
      '1',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-subj',
      '/CN=smartpack.test',
      '-addext',
      `subjectAltName=${options.san}`,
    ],
    { encoding: 'utf8' },
  );
  if (certRes.status !== 0) {
    throw new Error(`openssl failed to create test certificate: ${certRes.stderr}`);
  }

  fs.writeFileSync(
    path.join(dir, '.env'),
    [
      'JWT_SECRET=test-jwt-secret-0123456789abcdef0123456789abcdef',
      'POSTGRES_ADMIN_PASSWORD=test-admin-password-123',
      'POSTGRES_APP_PASSWORD=test-app-password-456',
      'DEFAULT_ADMIN_PASSWORD=TestAdmin@123',
      'COOKIE_SECURE=true',
      `WEB_HTTPS_PORT=${HTTPS_PORT}`,
      `WEB_HTTP_PORT=${HTTP_PORT}`,
      'TLS_CERT_DIR=certs',
      '',
    ].join('\n'),
  );

  return {
    certPath,
    dockerLogPath,
    curlLogPath,
    run: () =>
      spawnSync('bash', [scriptPath], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 20_000,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          STUB_LOG_DIR: logDir,
          PUBLIC_HOST: options.publicHost,
        },
      }),
  };
}

function readLog(filePath: string): string {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
}

describe.skipIf(!hasBash || !hasOpenssl)('deploy.sh dynamic TLS probe scenarios (P1-4 / P3-4)', () => {
  it('exits 1 before starting the stack or probing when the certificate SAN does not cover PUBLIC_HOST', () => {
    const sandbox = createSandbox({
      san: 'DNS:localhost,IP:127.0.0.1',
      publicHost: '10.10.20.99',
    });

    const result = sandbox.run();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("does not cover the access host '10.10.20.99'");
    expect(result.stdout).not.toContain('Building and starting SmartPack KD');
    // Only the preflight `docker compose version` / `docker info` checks may run;
    // the stack must not be started (no `compose --env-file ... up/ps`) and curl
    // must never be invoked.
    const dockerLog = readLog(sandbox.dockerLogPath);
    expect(dockerLog).not.toContain('--env-file');
    expect(dockerLog).not.toMatch(/\bup\b/);
    expect(dockerLog).not.toMatch(/\bps\b/);
    expect(readLog(sandbox.curlLogPath)).toBe('');
  }, 30_000);

  it('verifies the generated HTTPS probe with --cacert and never passes -k / --insecure', () => {
    const sandbox = createSandbox({
      san: 'DNS:localhost,IP:127.0.0.1',
      publicHost: '127.0.0.1',
    });

    const result = sandbox.run();

    expect(result.status).toBe(0);
    const curlLog = readLog(sandbox.curlLogPath);
    const httpsProbe = curlLog
      .split('\n')
      .find((line) => line.includes('https://'));
    expect(httpsProbe, `expected an HTTPS probe in curl log:\n${curlLog}`).toBeDefined();

    const tokens = httpsProbe!.trim().split(/\s+/);
    expect(tokens).toContain('--cacert');
    expect(tokens[tokens.indexOf('--cacert') + 1]).toBe(sandbox.certPath);
    expect(tokens).not.toContain('-k');
    expect(tokens).not.toContain('--insecure');
    expect(httpsProbe).not.toContain('-kfsS');
    expect(tokens).toContain(`https://127.0.0.1:${HTTPS_PORT}/api/v1/health`);
    expect(readLog(sandbox.dockerLogPath)).toContain('compose');
  }, 30_000);

  it('uses --connect-to when the certificate only covers PUBLIC_HOST (not loopback)', () => {
    const sandbox = createSandbox({
      san: 'DNS:app.example.com',
      publicHost: 'app.example.com',
    });

    const result = sandbox.run();

    expect(result.status).toBe(0);
    const curlLog = readLog(sandbox.curlLogPath);
    const httpsProbe = curlLog
      .split('\n')
      .find((line) => line.includes('https://'));
    expect(httpsProbe, `expected an HTTPS probe in curl log:\n${curlLog}`).toBeDefined();

    const tokens = httpsProbe!.trim().split(/\s+/);
    expect(tokens).toContain('--cacert');
    expect(tokens[tokens.indexOf('--cacert') + 1]).toBe(sandbox.certPath);
    expect(tokens).toContain('--connect-to');
    expect(tokens[tokens.indexOf('--connect-to') + 1]).toBe(
      `app.example.com:${HTTPS_PORT}:127.0.0.1:${HTTPS_PORT}`,
    );
    expect(tokens).toContain(`https://app.example.com:${HTTPS_PORT}/api/v1/health`);
    expect(tokens).not.toContain('-k');
    expect(tokens).not.toContain('--insecure');
    expect(httpsProbe).not.toContain('-kfsS');
  }, 30_000);
});
