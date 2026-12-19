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
  run: (extraEnv?: Record<string, string>) => {
    status: number | null;
    stdout: string;
    stderr: string;
  };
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
  // Stub `docker` / `curl` record every invocation and simulate outcomes via
  // environment variables so deploy.sh's success/failure branches can be
  // exercised without a Docker daemon or network access:
  //   STUB_COMPOSE_SUPPORTS_WAIT  "1" (default) advertises `up --wait`; "0" hides it.
  //   STUB_DOCKER_UP_EXIT         exit code for `compose ... up ...` (default 0).
  //   STUB_CONTAINER_HEALTH       value returned by `docker inspect` (default healthy).
  //   STUB_CURL_HTTP_EXIT         exit code for the plain HTTP /healthz probe.
  //   STUB_CURL_HTTPS_EXIT        exit code for the HTTPS /api/v1/health probe.
  writeExecutable(
    path.join(binDir, 'docker'),
    [
      '#!/usr/bin/env bash',
      'printf \'%s\\n\' "$*" >> "${STUB_LOG_DIR}/docker.log"',
      'case " $* " in',
      '  *" compose up --help "*)',
      '    if [[ "${STUB_COMPOSE_SUPPORTS_WAIT:-1}" == "1" ]]; then',
      '      printf \'%s\\n\' "  --wait                         Wait for services to be running|healthy" "  --wait-timeout int             Maximum duration in seconds to wait"',
      '    fi',
      '    exit 0',
      '    ;;',
      '  *" inspect "*)',
      '    printf \'%s\\n\' "${STUB_CONTAINER_HEALTH:-healthy}"',
      '    exit 0',
      '    ;;',
      '  *" compose "*" logs "*)',
      '    printf \'%s\\n\' \'[stub] web-1 | nginx: [emerg] cannot load certificate "/etc/nginx/certs/tls.crt"\'',
      '    exit 0',
      '    ;;',
      '  *" compose "*" ps -q "*)',
      '    last="${!#}"',
      '    printf \'%s\\n\' "stub-${last}-container"',
      '    exit 0',
      '    ;;',
      '  *" compose "*" up "*)',
      '    if [[ "${STUB_DOCKER_UP_EXIT:-0}" != "0" ]]; then',
      '      printf \'%s\\n\' "container stub-web-1 is unhealthy" >&2',
      '      exit "${STUB_DOCKER_UP_EXIT}"',
      '    fi',
      '    exit 0',
      '    ;;',
      '  *" compose "*" ps "*)',
      '    printf \'%s\\n\' "NAME  SERVICE  STATUS"',
      '    exit 0',
      '    ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n'),
  );
  writeExecutable(
    path.join(binDir, 'curl'),
    [
      '#!/usr/bin/env bash',
      'printf \'%s\\n\' "$*" >> "${STUB_LOG_DIR}/curl.log"',
      'for arg in "$@"; do',
      '  case "${arg}" in',
      '    https://*)',
      '      if [[ "${STUB_CURL_HTTPS_EXIT:-0}" != "0" ]]; then',
      '        printf \'%s\\n\' "curl: (${STUB_CURL_HTTPS_EXIT}) stub HTTPS probe failure" >&2',
      '        exit "${STUB_CURL_HTTPS_EXIT}"',
      '      fi',
      '      ;;',
      '    http://*)',
      '      if [[ "${STUB_CURL_HTTP_EXIT:-0}" != "0" ]]; then',
      '        printf \'%s\\n\' "curl: (${STUB_CURL_HTTP_EXIT}) stub HTTP probe failure" >&2',
      '        exit "${STUB_CURL_HTTP_EXIT}"',
      '      fi',
      '      ;;',
      '  esac',
      'done',
      'exit 0',
      '',
    ].join('\n'),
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
    run: (extraEnv: Record<string, string> = {}) =>
      spawnSync('bash', [scriptPath], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 20_000,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          STUB_LOG_DIR: logDir,
          PUBLIC_HOST: options.publicHost,
          ...extraEnv,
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

  it('uses docker compose up --wait and exits 0 when containers are healthy and the HTTPS probe succeeds', () => {
    const sandbox = createSandbox({
      san: 'DNS:localhost,IP:127.0.0.1',
      publicHost: '127.0.0.1',
    });

    const result = sandbox.run();

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('SmartPack KD is live and healthy');
    const dockerLog = readLog(sandbox.dockerLogPath);
    expect(dockerLog).toContain('up -d --build --wait --wait-timeout');
    expect(dockerLog).toMatch(/compose .* ps -q postgres/);
    expect(dockerLog).toMatch(/compose .* ps -q api/);
    expect(dockerLog).toMatch(/compose .* ps -q web/);
  }, 30_000);

  it('exits non-zero with probe diagnostics when the HTTPS health probe keeps failing', () => {
    const sandbox = createSandbox({
      san: 'DNS:localhost,IP:127.0.0.1',
      publicHost: '127.0.0.1',
    });

    const result = sandbox.run({
      STUB_CURL_HTTPS_EXIT: '22',
      DEPLOY_PROBE_ATTEMPTS: '2',
      DEPLOY_PROBE_INTERVAL: '0',
    });

    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('SmartPack KD is live and healthy');
    expect(result.stderr).toContain('failed HTTPS health verification');
    expect(result.stderr).toContain('HTTPS probe https://127.0.0.1:18443/api/v1/health -> exit=22');
    expect(result.stderr).toContain('stub HTTPS probe failure');
    expect(result.stderr).toContain('Containers were left in place');
    expect(result.stderr).toContain('cannot load certificate');
    const dockerLog = readLog(sandbox.dockerLogPath);
    expect(dockerLog).toContain('logs --no-color --tail=50 web api postgres');
    expect(dockerLog).not.toMatch(/\bdown\b/);
  }, 30_000);

  it('exits non-zero with container diagnostics when web crashes during startup', () => {
    const sandbox = createSandbox({
      san: 'DNS:localhost,IP:127.0.0.1',
      publicHost: '127.0.0.1',
    });

    const result = sandbox.run({ STUB_DOCKER_UP_EXIT: '1' });

    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('SmartPack KD is live and healthy');
    expect(result.stderr).toContain('deployment failed while starting containers');
    expect(result.stderr).toContain('container stub-web-1 is unhealthy');
    expect(result.stderr).toContain('Containers were left in place');
    expect(result.stderr).toContain('cannot load certificate');
    const dockerLog = readLog(sandbox.dockerLogPath);
    expect(dockerLog).toContain('up -d --build --wait --wait-timeout');
    expect(dockerLog).toContain('ps -a');
    expect(dockerLog).toContain('logs --no-color --tail=50 web api postgres');
    expect(dockerLog).not.toMatch(/\bdown\b/);
    // The HTTPS probe must not be reached when startup already failed.
    expect(readLog(sandbox.curlLogPath)).toBe('');
  }, 30_000);

  it('falls back to health polling when --wait is unsupported and exits 0 only when containers are healthy', () => {
    const healthy = createSandbox({
      san: 'DNS:localhost,IP:127.0.0.1',
      publicHost: '127.0.0.1',
    });
    const healthyResult = healthy.run({
      STUB_COMPOSE_SUPPORTS_WAIT: '0',
      DEPLOY_WAIT_TIMEOUT: '0',
      DEPLOY_HEALTH_POLL_INTERVAL: '0',
    });

    expect(healthyResult.status).toBe(0);
    expect(healthyResult.stdout).toContain('SmartPack KD is live and healthy');
    expect(readLog(healthy.dockerLogPath)).toContain('up -d --build');

    const unhealthy = createSandbox({
      san: 'DNS:localhost,IP:127.0.0.1',
      publicHost: '127.0.0.1',
    });
    const unhealthyResult = unhealthy.run({
      STUB_COMPOSE_SUPPORTS_WAIT: '0',
      STUB_CONTAINER_HEALTH: 'unhealthy',
      DEPLOY_WAIT_TIMEOUT: '0',
      DEPLOY_HEALTH_POLL_INTERVAL: '0',
    });

    expect(unhealthyResult.status).toBe(1);
    expect(unhealthyResult.stderr).toContain('containers did not become healthy');
    expect(unhealthyResult.stderr).toContain('web=unhealthy');
    expect(unhealthyResult.stderr).toContain('Containers were left in place');
    const unhealthyDockerLog = readLog(unhealthy.dockerLogPath);
    expect(unhealthyDockerLog).not.toContain('--wait --wait-timeout');
    expect(unhealthyDockerLog).not.toMatch(/\bdown\b/);
    expect(readLog(unhealthy.curlLogPath)).toBe('');
  }, 30_000);
});
