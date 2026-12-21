#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEMPORARY_AUDIT_ALLOWLIST = Object.freeze({
  packageName: 'cross-spawn',
  lockedVersion: '7.0.6',
  advisoryIds: Object.freeze([
    'GHSA-ghv9-86vm-4v8m',
    'GHSA-m6qr-m48x-3xhh',
    'GHSA-w3gc-668g-rf8f',
  ]),
  reason:
    'Pre-existing Windows-only advisory on main pulled transitively via @react-three/drei -> cross-env -> cross-spawn@7.0.6.',
  removalCondition:
    'Upgrade cross-spawn beyond 7.0.6 in package-lock.json via a dedicated `npm audit fix` / Dependabot PR, then remove TEMPORARY_AUDIT_ALLOWLIST from scripts/verify-prod-audit.mjs.',
});

const ALLOWED_GHSA_SET = new Set(TEMPORARY_AUDIT_ALLOWLIST.advisoryIds);
const BLOCKING_SEVERITIES = new Set(['high', 'critical']);
const KNOWN_SEVERITIES = new Set(['info', 'low', 'moderate', 'high', 'critical']);
const GHSA_URL_RE = /^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function extractGhsaId(url) {
  if (typeof url !== 'string') return null;
  const match = url.trim().match(GHSA_URL_RE);
  if (!match) return null;
  const raw = match[1];
  return `GHSA-${raw.slice(5).toLowerCase()}`;
}

export function loadLockfilePackages(lockfilePath = path.resolve(process.cwd(), 'package-lock.json')) {
  if (!fs.existsSync(lockfilePath)) {
    throw new Error(`Lockfile not found: ${lockfilePath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'));
  if (!isPlainObject(parsed) || !isPlainObject(parsed.packages)) {
    throw new Error(`Invalid package-lock.json structure (missing "packages" map): ${lockfilePath}`);
  }
  return parsed.packages;
}

function validateMetadataCounts(metaVulns, errors) {
  if (!isPlainObject(metaVulns)) {
    errors.push('Invalid audit report: missing metadata.vulnerabilities object.');
    return null;
  }
  const keys = ['info', 'low', 'moderate', 'high', 'critical', 'total'];
  for (const key of keys) {
    const val = metaVulns[key];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
      errors.push(`Invalid audit report: metadata.vulnerabilities.${key} must be a non-negative integer.`);
    }
  }
  return metaVulns;
}

function getLockedVersionsForNodes(nodes, lockPackages) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return { ok: false, versions: [], missingNodes: ['<empty nodes>'] };
  }
  const versions = [];
  const missingNodes = [];
  for (const nodePath of nodes) {
    if (typeof nodePath !== 'string' || !nodePath.trim()) {
      missingNodes.push(String(nodePath));
      continue;
    }
    const pkgMeta = lockPackages[nodePath];
    if (!isPlainObject(pkgMeta) || typeof pkgMeta.version !== 'string' || !pkgMeta.version.trim()) {
      missingNodes.push(nodePath);
      continue;
    }
    versions.push({ nodePath, version: pkgMeta.version.trim() });
  }
  return { ok: missingNodes.length === 0, versions, missingNodes };
}

export function evaluateAuditReport(report, lockPackages) {
  const errors = [];
  const unallowlisted = [];
  const allowlistedMap = new Map();

  if (!isPlainObject(report)) {
    return {
      ok: false,
      errors: ['Invalid audit report: root value must be a JSON object.'],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
    };
  }

  if (report.error) {
    const summary = isPlainObject(report.error)
      ? `${report.error.code || 'ERROR'}: ${report.error.summary || report.error.detail || 'unknown error'}`
      : String(report.error);
    return {
      ok: false,
      errors: [`npm audit reported an execution error: ${summary}`],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
    };
  }

  if (report.auditReportVersion !== 2) {
    errors.push(
      `Invalid audit report: expected auditReportVersion === 2, got ${String(report.auditReportVersion)}.`,
    );
  }

  if (!isPlainObject(report.vulnerabilities)) {
    errors.push('Invalid audit report: missing vulnerabilities object.');
  }

  const metaVulns = validateMetadataCounts(report.metadata?.vulnerabilities, errors);

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      unallowlisted,
      allowlisted: [],
      metadata: metaVulns,
    };
  }

  const vulnerabilities = report.vulnerabilities;
  let inspectedBlockingDirectCount = 0;

  // Step 1: Validate every vulnerability entry and inspect all direct advisory objects.
  for (const [pkgKey, entry] of Object.entries(vulnerabilities)) {
    if (!isPlainObject(entry)) {
      errors.push(`Invalid vulnerability entry for "${pkgKey}": expected object.`);
      continue;
    }
    const entryName = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : pkgKey;
    if (typeof entry.severity !== 'string' || !KNOWN_SEVERITIES.has(entry.severity)) {
      errors.push(`Invalid severity "${String(entry.severity)}" on package "${entryName}".`);
      continue;
    }
    if (!Array.isArray(entry.via) || entry.via.length === 0) {
      if (BLOCKING_SEVERITIES.has(entry.severity)) {
        errors.push(`Invalid blocking vulnerability entry for "${entryName}": "via" must be a non-empty array.`);
      }
      continue;
    }

    const nodeInfo = getLockedVersionsForNodes(entry.nodes, lockPackages);

    for (const viaItem of entry.via) {
      if (typeof viaItem === 'string') continue;

      if (!isPlainObject(viaItem)) {
        errors.push(`Invalid "via" element on package "${entryName}": expected string or advisory object.`);
        continue;
      }

      if (typeof viaItem.severity !== 'string' || !KNOWN_SEVERITIES.has(viaItem.severity)) {
        errors.push(
          `Invalid advisory severity "${String(viaItem.severity)}" on package "${entryName}".`,
        );
        continue;
      }

      if (!BLOCKING_SEVERITIES.has(viaItem.severity)) {
        continue;
      }

      inspectedBlockingDirectCount += 1;
      const advisoryPkg =
        typeof viaItem.name === 'string' && viaItem.name.trim() ? viaItem.name.trim() : entryName;
      const ghsaId = extractGhsaId(viaItem.url);
      const title = typeof viaItem.title === 'string' ? viaItem.title : '(no title)';
      const url = typeof viaItem.url === 'string' ? viaItem.url : '(no url)';

      const allNodesMatchLockedVersion =
        nodeInfo.ok &&
        nodeInfo.versions.length > 0 &&
        nodeInfo.versions.every((n) => n.version === TEMPORARY_AUDIT_ALLOWLIST.lockedVersion);

      const isAllowlisted =
        entryName === TEMPORARY_AUDIT_ALLOWLIST.packageName &&
        advisoryPkg === TEMPORARY_AUDIT_ALLOWLIST.packageName &&
        allNodesMatchLockedVersion &&
        ghsaId !== null &&
        ALLOWED_GHSA_SET.has(ghsaId);

      if (isAllowlisted) {
        if (!allowlistedMap.has(ghsaId)) {
          allowlistedMap.set(ghsaId, {
            packageName: entryName,
            version: TEMPORARY_AUDIT_ALLOWLIST.lockedVersion,
            ghsaId,
            severity: viaItem.severity,
            title,
            url,
            nodes: nodeInfo.versions.map((n) => n.nodePath),
          });
        }
      } else {
        const versionSummary = nodeInfo.ok
          ? nodeInfo.versions.map((n) => `${n.nodePath}@${n.version}`).join(', ')
          : `unresolved nodes (${nodeInfo.missingNodes.join(', ')})`;
        unallowlisted.push({
          packageName: advisoryPkg,
          entryName,
          ghsaId: ghsaId || 'UNKNOWN_GHSA',
          severity: viaItem.severity,
          title,
          url,
          versionSummary,
        });
      }
    }
  }

  // Step 2: Verify every high/critical entry's transitive `via` chain resolves cleanly
  // to valid entries in `vulnerabilities` and traces to at least one blocking direct advisory.
  const memo = new Map();

  function traceBlockingChain(pkgKey, stack = new Set()) {
    if (memo.has(pkgKey)) return memo.get(pkgKey);
    if (stack.has(pkgKey)) {
      return { valid: false, hasBlockingRoot: false, reason: `cycle detected at "${pkgKey}"` };
    }
    const entry = vulnerabilities[pkgKey];
    if (!isPlainObject(entry) || !Array.isArray(entry.via) || entry.via.length === 0) {
      return { valid: false, hasBlockingRoot: false, reason: `missing or malformed entry "${pkgKey}"` };
    }

    stack.add(pkgKey);
    let hasBlockingRoot = false;
    for (const viaItem of entry.via) {
      if (isPlainObject(viaItem)) {
        if (typeof viaItem.severity === 'string' && BLOCKING_SEVERITIES.has(viaItem.severity)) {
          hasBlockingRoot = true;
        }
      } else if (typeof viaItem === 'string') {
        if (!Object.prototype.hasOwnProperty.call(vulnerabilities, viaItem)) {
          stack.delete(pkgKey);
          const result = {
            valid: false,
            hasBlockingRoot: false,
            reason: `dangling transitive reference "${pkgKey}" -> "${viaItem}"`,
          };
          memo.set(pkgKey, result);
          return result;
        }
        const child = traceBlockingChain(viaItem, stack);
        if (!child.valid) {
          stack.delete(pkgKey);
          memo.set(pkgKey, child);
          return child;
        }
        if (child.hasBlockingRoot) {
          hasBlockingRoot = true;
        }
      }
    }
    stack.delete(pkgKey);

    const result = { valid: true, hasBlockingRoot, reason: null };
    memo.set(pkgKey, result);
    return result;
  }

  for (const [pkgKey, entry] of Object.entries(vulnerabilities)) {
    if (!isPlainObject(entry) || !BLOCKING_SEVERITIES.has(entry.severity)) continue;
    const chain = traceBlockingChain(pkgKey);
    if (!chain.valid) {
      errors.push(`Invalid blocking dependency chain for "${pkgKey}": ${chain.reason}.`);
    } else if (!chain.hasBlockingRoot) {
      errors.push(
        `Inconsistent audit report: blocking package "${pkgKey}" (${entry.severity}) does not trace to any high/critical advisory.`,
      );
    }
  }

  // Step 3: Cross-check metadata totals against inspected blocking advisories.
  const metaBlockingCount = (metaVulns?.high ?? 0) + (metaVulns?.critical ?? 0);
  if (metaBlockingCount > 0 && inspectedBlockingDirectCount === 0) {
    errors.push(
      `Inconsistent audit report: metadata reports ${metaBlockingCount} high/critical vulnerability(ies), but no high/critical direct advisories were found in vulnerabilities.`,
    );
  }

  const allowlisted = Array.from(allowlistedMap.values());
  return {
    ok: errors.length === 0 && unallowlisted.length === 0,
    errors,
    unallowlisted,
    allowlisted,
    metadata: metaVulns,
  };
}

export function defaultExecAudit(cwd = process.cwd()) {
  const result = spawnSync('npm', ['audit', '--omit=dev', '--json'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ?? null,
  };
}

export function runProdAuditCheck(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const lockfilePath = options.lockfilePath ?? path.resolve(cwd, 'package-lock.json');
  const execAudit = options.execAudit ?? defaultExecAudit;

  let lockPackages;
  try {
    lockPackages = options.lockPackages ?? loadLockfilePackages(lockfilePath);
  } catch (err) {
    return {
      ok: false,
      errors: [err instanceof Error ? err.message : String(err)],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
      exitCode: null,
    };
  }

  const execRes = execAudit(cwd);
  if (execRes.error) {
    return {
      ok: false,
      errors: [`Failed to execute npm audit: ${execRes.error.message || String(execRes.error)}`],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
      exitCode: execRes.status,
    };
  }
  if (execRes.signal) {
    return {
      ok: false,
      errors: [`npm audit terminated unexpectedly by signal: ${execRes.signal}`],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
      exitCode: execRes.status,
    };
  }
  if (execRes.status !== 0 && execRes.status !== 1) {
    return {
      ok: false,
      errors: [
        `npm audit exited with unexpected status ${String(execRes.status)}${
          execRes.stderr?.trim() ? `: ${execRes.stderr.trim()}` : ''
        }`,
      ],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
      exitCode: execRes.status,
    };
  }

  const rawStdout = typeof execRes.stdout === 'string' ? execRes.stdout.trim() : '';
  if (!rawStdout) {
    return {
      ok: false,
      errors: [
        `npm audit produced empty JSON output (exit=${String(execRes.status)})${
          execRes.stderr?.trim() ? `: ${execRes.stderr.trim()}` : ''
        }`,
      ],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
      exitCode: execRes.status,
    };
  }

  let report;
  try {
    report = JSON.parse(rawStdout);
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Failed to parse npm audit JSON output (exit=${String(execRes.status)}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      ],
      unallowlisted: [],
      allowlisted: [],
      metadata: null,
      exitCode: execRes.status,
    };
  }

  const evaluation = evaluateAuditReport(report, lockPackages);

  if (
    evaluation.ok &&
    execRes.status === 1 &&
    (evaluation.metadata?.total ?? 0) === 0
  ) {
    evaluation.ok = false;
    evaluation.errors.push(
      'npm audit exited with status 1 despite reporting 0 total vulnerabilities (treating as abnormal execution).',
    );
  }

  return {
    ...evaluation,
    exitCode: execRes.status,
  };
}

export function formatAuditResult(result) {
  const lines = [];
  if (!result.ok) {
    lines.push('[verify-prod-audit] FAILED: production dependency audit gate did not pass.');
    for (const err of result.errors) {
      lines.push(`  [error] ${err}`);
    }
    for (const item of result.unallowlisted) {
      lines.push(
        `  [blocked] ${item.packageName} (${item.versionSummary}) | ${item.severity.toUpperCase()} | ${item.ghsaId} | ${item.title} | ${item.url}`,
      );
    }
    if (result.allowlisted.length > 0) {
      lines.push(
        `  [note] ${result.allowlisted.length} temporary allowlisted advisory(ies) also present (${result.allowlisted
          .map((a) => `${a.packageName}@${a.version}:${a.ghsaId}`)
          .join(', ')}).`,
      );
    }
    return lines.join('\n');
  }

  const meta = result.metadata;
  const countsSummary = meta
    ? `critical=${meta.critical}, high=${meta.high}, moderate=${meta.moderate}, low=${meta.low}, info=${meta.info}`
    : 'unknown counts';

  if (result.allowlisted.length > 0) {
    lines.push(
      `[verify-prod-audit] PASSED with temporary targeted allowlist (${countsSummary}; 0 unallowlisted high/critical).`,
    );
    lines.push(
      `[verify-prod-audit] Temporary allowlist scope: ${TEMPORARY_AUDIT_ALLOWLIST.packageName}@${TEMPORARY_AUDIT_ALLOWLIST.lockedVersion} (${TEMPORARY_AUDIT_ALLOWLIST.advisoryIds.join(', ')})`,
    );
    for (const item of result.allowlisted) {
      lines.push(
        `  - ALLOWLISTED ${item.packageName}@${item.version} [${item.nodes.join(', ')}] | ${item.severity.toUpperCase()} | ${item.ghsaId} | ${item.title} | ${item.url}`,
      );
    }
    lines.push(`[verify-prod-audit] Reason: ${TEMPORARY_AUDIT_ALLOWLIST.reason}`);
    lines.push(`[verify-prod-audit] Removal condition: ${TEMPORARY_AUDIT_ALLOWLIST.removalCondition}`);
  } else {
    lines.push(
      `[verify-prod-audit] PASSED: 0 high/critical production vulnerabilities (${countsSummary}).`,
    );
    lines.push(
      `[verify-prod-audit] Note: no temporary allowlisted advisories were matched; TEMPORARY_AUDIT_ALLOWLIST in scripts/verify-prod-audit.mjs can now be removed.`,
    );
  }
  return lines.join('\n');
}

function isCliEntry(argv1, moduleUrl) {
  if (!argv1) return false;
  return path.resolve(argv1) === fileURLToPath(moduleUrl);
}

if (isCliEntry(process.argv[1], import.meta.url)) {
  const result = runProdAuditCheck();
  const output = formatAuditResult(result);
  if (result.ok) {
    console.log(output);
    process.exit(0);
  } else {
    console.error(output);
    process.exit(1);
  }
}
