export interface TemporaryAuditAllowlist {
  readonly packageName: string;
  readonly lockedVersion: string;
  readonly advisoryIds: readonly string[];
  readonly reason: string;
  readonly removalCondition: string;
}

export interface AuditMetadataCounts {
  info: number;
  low: number;
  moderate: number;
  high: number;
  critical: number;
  total: number;
}

export interface AllowlistedAdvisory {
  packageName: string;
  version: string;
  ghsaId: string;
  severity: string;
  title: string;
  url: string;
  nodes: string[];
}

export interface BlockedAdvisory {
  packageName: string;
  entryName: string;
  ghsaId: string;
  severity: string;
  title: string;
  url: string;
  versionSummary: string;
}

export interface AuditEvaluationResult {
  ok: boolean;
  errors: string[];
  unallowlisted: BlockedAdvisory[];
  allowlisted: AllowlistedAdvisory[];
  metadata: AuditMetadataCounts | null;
}

export interface AuditExecResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error: Error | null;
}

export interface RunProdAuditOptions {
  cwd?: string;
  lockfilePath?: string;
  lockPackages?: Record<string, { version?: string }>;
  execAudit?: (cwd: string) => AuditExecResult;
}

export interface ProdAuditRunResult extends AuditEvaluationResult {
  exitCode: number | null;
}

export const TEMPORARY_AUDIT_ALLOWLIST: TemporaryAuditAllowlist;

export function extractGhsaId(url: unknown): string | null;

export function loadLockfilePackages(
  lockfilePath?: string,
): Record<string, { version?: string }>;

export function evaluateAuditReport(
  report: unknown,
  lockPackages: Record<string, { version?: string }>,
): AuditEvaluationResult;

export function defaultExecAudit(cwd?: string): AuditExecResult;

export function runProdAuditCheck(options?: RunProdAuditOptions): ProdAuditRunResult;

export function formatAuditResult(result: AuditEvaluationResult): string;
