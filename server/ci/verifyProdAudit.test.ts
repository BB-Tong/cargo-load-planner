import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateAuditReport,
  extractGhsaId,
  formatAuditResult,
  loadLockfilePackages,
  runProdAuditCheck,
  TEMPORARY_AUDIT_ALLOWLIST,
  type AuditExecResult,
} from '../../scripts/verify-prod-audit.mjs';

const BASE_LOCK_PACKAGES: Record<string, { version: string }> = {
  'node_modules/cross-spawn': { version: '7.0.6' },
  'node_modules/cross-env': { version: '7.0.3' },
  'node_modules/@react-three/drei': { version: '10.7.9' },
  'node_modules/fastify': { version: '5.12.8' },
  'node_modules/lodash-es': { version: '4.17.21' },
};

function makeAdvisory(overrides: {
  name?: string;
  ghsaId: string;
  severity?: string;
  title?: string;
}) {
  return {
    source: 100001,
    name: overrides.name ?? 'cross-spawn',
    dependency: overrides.name ?? 'cross-spawn',
    title: overrides.title ?? `Advisory ${overrides.ghsaId}`,
    url: `https://github.com/advisories/${overrides.ghsaId}`,
    severity: overrides.severity ?? 'critical',
    range: '>=7.0.0 <=7.1.0',
  };
}

function makeAllowlistedCrossSpawnReport(includeParents = true) {
  const vulnerabilities: Record<string, unknown> = {
    'cross-spawn': {
      name: 'cross-spawn',
      severity: 'critical',
      isDirect: false,
      via: [
        makeAdvisory({
          ghsaId: 'GHSA-ghv9-86vm-4v8m',
          severity: 'critical',
          title: 'cross-spawn: Command injection on Windows when spawning batch files',
        }),
        makeAdvisory({
          ghsaId: 'GHSA-m6qr-m48x-3xhh',
          severity: 'high',
          title: 'cross-spawn: Argument injection on Windows via backslashes before a double quote',
        }),
        makeAdvisory({
          ghsaId: 'GHSA-w3gc-668g-rf8f',
          severity: 'critical',
          title: 'cross-spawn: Command injection on Windows when the command is not a plain program name or path',
        }),
      ],
      effects: includeParents ? ['cross-env'] : [],
      range: '7.0.0 - 7.1.0',
      nodes: ['node_modules/cross-spawn'],
      fixAvailable: true,
    },
  };

  if (includeParents) {
    vulnerabilities['cross-env'] = {
      name: 'cross-env',
      severity: 'critical',
      isDirect: false,
      via: ['cross-spawn'],
      effects: ['@react-three/drei'],
      range: '*',
      nodes: ['node_modules/cross-env'],
      fixAvailable: true,
    };
    vulnerabilities['@react-three/drei'] = {
      name: '@react-three/drei',
      severity: 'critical',
      isDirect: true,
      via: ['cross-env'],
      effects: [],
      range: '*',
      nodes: ['node_modules/@react-three/drei'],
      fixAvailable: true,
    };
  }

  return {
    auditReportVersion: 2,
    vulnerabilities,
    metadata: {
      vulnerabilities: {
        info: 0,
        low: 0,
        moderate: 0,
        high: 0,
        critical: 1,
        total: 1,
      },
    },
  };
}

function makeExec(overrides: Partial<AuditExecResult>): () => AuditExecResult {
  return () => ({
    status: 0,
    signal: null,
    stdout: '',
    stderr: '',
    error: null,
    ...overrides,
  });
}

describe('verify-prod-audit', () => {
  it('extracts and normalizes valid GitHub Advisory GHSA IDs only', () => {
    expect(extractGhsaId('https://github.com/advisories/GHSA-ghv9-86vm-4v8m')).toBe(
      'GHSA-ghv9-86vm-4v8m',
    );
    expect(extractGhsaId('https://github.com/advisories/ghsa-M6QR-M48X-3XHH')).toBe(
      'GHSA-m6qr-m48x-3xhh',
    );
    expect(extractGhsaId('https://example.com/advisories/GHSA-ghv9-86vm-4v8m')).toBeNull();
    expect(extractGhsaId('not-a-url')).toBeNull();
    expect(extractGhsaId(null)).toBeNull();
  });

  it('passes on a clean zero-vulnerability audit report and notes the allowlist can be removed', () => {
    const cleanReport = {
      auditReportVersion: 2,
      vulnerabilities: {},
      metadata: {
        vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
      },
    };
    const res = runProdAuditCheck({
      lockPackages: BASE_LOCK_PACKAGES,
      execAudit: makeExec({ status: 0, stdout: JSON.stringify(cleanReport) }),
    });
    expect(res.ok).toBe(true);
    expect(res.allowlisted).toEqual([]);
    expect(res.unallowlisted).toEqual([]);
    expect(formatAuditResult(res)).toContain('can now be removed');
  });

  it('passes when only the three confirmed cross-spawn@7.0.6 advisories are present (with or without transitive parents) and prints allowlist + removal condition', () => {
    for (const includeParents of [false, true]) {
      const report = makeAllowlistedCrossSpawnReport(includeParents);
      const res = runProdAuditCheck({
        lockPackages: BASE_LOCK_PACKAGES,
        execAudit: makeExec({ status: 1, stdout: JSON.stringify(report) }),
      });

      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);
      expect(res.unallowlisted).toEqual([]);
      expect(res.allowlisted.map((a) => a.ghsaId)).toEqual(
        expect.arrayContaining([...TEMPORARY_AUDIT_ALLOWLIST.advisoryIds]),
      );

      const formatted = formatAuditResult(res);
      expect(formatted).toContain('cross-spawn@7.0.6');
      expect(formatted).toContain('GHSA-ghv9-86vm-4v8m');
      expect(formatted).toContain('GHSA-m6qr-m48x-3xhh');
      expect(formatted).toContain('GHSA-w3gc-668g-rf8f');
      expect(formatted).toContain('Removal condition:');
    }
  });

  it('passes when only moderate/low advisories are reported', () => {
    const moderateReport = {
      auditReportVersion: 2,
      vulnerabilities: {
        'lodash-es': {
          name: 'lodash-es',
          severity: 'moderate',
          via: [
            makeAdvisory({
              name: 'lodash-es',
              ghsaId: 'GHSA-1111-2222-3333',
              severity: 'moderate',
            }),
          ],
          nodes: ['node_modules/lodash-es'],
        },
      },
      metadata: {
        vulnerabilities: { info: 0, low: 0, moderate: 1, high: 0, critical: 0, total: 1 },
      },
    };
    const res = runProdAuditCheck({
      lockPackages: BASE_LOCK_PACKAGES,
      execAudit: makeExec({ status: 1, stdout: JSON.stringify(moderateReport) }),
    });
    expect(res.ok).toBe(true);
    expect(res.unallowlisted).toEqual([]);
  });

  it('fails on mixed old + new advisories on the SAME package (cross-spawn@7.0.6)', () => {
    const report = makeAllowlistedCrossSpawnReport(true);
    const crossSpawn = report.vulnerabilities['cross-spawn'] as { via: unknown[] };
    crossSpawn.via.push(
      makeAdvisory({
        name: 'cross-spawn',
        ghsaId: 'GHSA-aaaa-bbbb-cccc',
        severity: 'high',
        title: 'cross-spawn: newly disclosed high vulnerability',
      }),
    );
    report.metadata.vulnerabilities.high = 1;
    report.metadata.vulnerabilities.total = 2;

    const res = runProdAuditCheck({
      lockPackages: BASE_LOCK_PACKAGES,
      execAudit: makeExec({ status: 1, stdout: JSON.stringify(report) }),
    });
    expect(res.ok).toBe(false);
    expect(res.allowlisted).toHaveLength(3);
    expect(res.unallowlisted).toHaveLength(1);
    expect(res.unallowlisted[0]).toMatchObject({
      packageName: 'cross-spawn',
      ghsaId: 'GHSA-aaaa-bbbb-cccc',
      severity: 'high',
    });
    expect(formatAuditResult(res)).toContain('GHSA-aaaa-bbbb-cccc');
  });

  it('fails on mixed old allowlisted advisory + new high/critical advisory on another package', () => {
    const report = makeAllowlistedCrossSpawnReport(true);
    report.vulnerabilities['fastify'] = {
      name: 'fastify',
      severity: 'high',
      isDirect: true,
      via: [
        makeAdvisory({
          name: 'fastify',
          ghsaId: 'GHSA-9999-8888-7777',
          severity: 'high',
          title: 'fastify: request smuggling',
        }),
      ],
      nodes: ['node_modules/fastify'],
    };
    report.metadata.vulnerabilities.high = 1;
    report.metadata.vulnerabilities.total = 2;

    const res = runProdAuditCheck({
      lockPackages: BASE_LOCK_PACKAGES,
      execAudit: makeExec({ status: 1, stdout: JSON.stringify(report) }),
    });
    expect(res.ok).toBe(false);
    expect(res.allowlisted).toHaveLength(3);
    expect(res.unallowlisted).toHaveLength(1);
    expect(res.unallowlisted[0]).toMatchObject({
      packageName: 'fastify',
      ghsaId: 'GHSA-9999-8888-7777',
      severity: 'high',
    });
  });

  it('rejects the allowlist if cross-spawn is locked to any version other than 7.0.6 or missing from lockfile', () => {
    const report = makeAllowlistedCrossSpawnReport(false);

    const wrongVersion = evaluateAuditReport(report, {
      ...BASE_LOCK_PACKAGES,
      'node_modules/cross-spawn': { version: '7.0.5' },
    });
    expect(wrongVersion.ok).toBe(false);
    expect(wrongVersion.allowlisted).toEqual([]);
    expect(wrongVersion.unallowlisted).toHaveLength(3);

    const missingNode = evaluateAuditReport(report, {});
    expect(missingNode.ok).toBe(false);
    expect(missingNode.unallowlisted).toHaveLength(3);
  });

  it('fails when a transitive parent has a dangling reference or its own direct high advisory', () => {
    const danglingReport = makeAllowlistedCrossSpawnReport(true);
    (danglingReport.vulnerabilities['cross-env'] as { via: string[] }).via.push('ghost-pkg');
    const danglingRes = evaluateAuditReport(danglingReport, BASE_LOCK_PACKAGES);
    expect(danglingRes.ok).toBe(false);
    expect(danglingRes.errors.some((e) => e.includes('dangling transitive reference'))).toBe(true);

    const directOnParentReport = makeAllowlistedCrossSpawnReport(true);
    (directOnParentReport.vulnerabilities['cross-env'] as { via: unknown[] }).via.push(
      makeAdvisory({
        name: 'cross-env',
        ghsaId: 'GHSA-1234-5678-9abc',
        severity: 'critical',
      }),
    );
    const parentRes = evaluateAuditReport(directOnParentReport, BASE_LOCK_PACKAGES);
    expect(parentRes.ok).toBe(false);
    expect(parentRes.unallowlisted[0]?.packageName).toBe('cross-env');
  });

  it('fails on npm audit execution failures and malformed or inconsistent JSON reports', () => {
    // 1. Spawn error
    expect(
      runProdAuditCheck({
        lockPackages: BASE_LOCK_PACKAGES,
        execAudit: makeExec({ error: new Error('spawn npm ENOENT'), status: null }),
      }).ok,
    ).toBe(false);

    // 2. Signal termination
    expect(
      runProdAuditCheck({
        lockPackages: BASE_LOCK_PACKAGES,
        execAudit: makeExec({ signal: 'SIGKILL', status: null }),
      }).ok,
    ).toBe(false);

    // 3. Unexpected non-zero exit code
    expect(
      runProdAuditCheck({
        lockPackages: BASE_LOCK_PACKAGES,
        execAudit: makeExec({ status: 2, stderr: 'registry unreachable' }),
      }).ok,
    ).toBe(false);

    // 4. Empty output
    expect(
      runProdAuditCheck({
        lockPackages: BASE_LOCK_PACKAGES,
        execAudit: makeExec({ status: 1, stdout: '   ' }),
      }).ok,
    ).toBe(false);

    // 5. Invalid JSON
    expect(
      runProdAuditCheck({
        lockPackages: BASE_LOCK_PACKAGES,
        execAudit: makeExec({ status: 1, stdout: 'not valid json {' }),
      }).ok,
    ).toBe(false);

    // 6. npm audit JSON error object (e.g. ENOAUDIT / 503)
    const errorJsonRes = runProdAuditCheck({
      lockPackages: BASE_LOCK_PACKAGES,
      execAudit: makeExec({
        status: 1,
        stdout: JSON.stringify({
          error: { code: 'ENOAUDIT', summary: 'audit endpoint returned 503' },
        }),
      }),
    });
    expect(errorJsonRes.ok).toBe(false);
    expect(errorJsonRes.errors[0]).toContain('ENOAUDIT');

    // 7. Exit 1 with 0 total vulnerabilities (abnormal exit)
    const abnormalZeroRes = runProdAuditCheck({
      lockPackages: BASE_LOCK_PACKAGES,
      execAudit: makeExec({
        status: 1,
        stdout: JSON.stringify({
          auditReportVersion: 2,
          vulnerabilities: {},
          metadata: {
            vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
          },
        }),
      }),
    });
    expect(abnormalZeroRes.ok).toBe(false);

    // 8. Wrong auditReportVersion
    expect(
      evaluateAuditReport(
        {
          auditReportVersion: 1,
          vulnerabilities: {},
          metadata: {
            vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
          },
        },
        BASE_LOCK_PACKAGES,
      ).ok,
    ).toBe(false);

    // 9. Inconsistent metadata vs empty vulnerabilities
    const inconsistentRes = evaluateAuditReport(
      {
        auditReportVersion: 2,
        vulnerabilities: {},
        metadata: {
          vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 1, total: 1 },
        },
      },
      BASE_LOCK_PACKAGES,
    );
    expect(inconsistentRes.ok).toBe(false);
    expect(inconsistentRes.errors[0]).toContain('Inconsistent audit report');

    // 10. Blocking entry with empty via array
    expect(
      evaluateAuditReport(
        {
          auditReportVersion: 2,
          vulnerabilities: {
            'cross-spawn': {
              name: 'cross-spawn',
              severity: 'critical',
              via: [],
              nodes: ['node_modules/cross-spawn'],
            },
          },
          metadata: {
            vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 1, total: 1 },
          },
        },
        BASE_LOCK_PACKAGES,
      ).ok,
    ).toBe(false);
  });

  it('matches the real repository package-lock.json version for node_modules/cross-spawn', () => {
    const lockPackages = loadLockfilePackages(path.resolve(process.cwd(), 'package-lock.json'));
    expect(lockPackages['node_modules/cross-spawn']?.version).toBe('7.0.6');

    const res = evaluateAuditReport(makeAllowlistedCrossSpawnReport(true), lockPackages);
    expect(res.ok).toBe(true);
    expect(res.allowlisted).toHaveLength(3);
  });
});
