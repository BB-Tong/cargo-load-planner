export interface LivePgReportVerification {
  ok: boolean;
  errors: string[];
  liveSummary: string[];
  totalFiles: number;
  numPassedTests: number;
  numTotalTests: number;
}

export const REQUIRED_LIVE_PG_FILES: readonly string[];

export function verifyLivePgReport(
  report: unknown,
  requiredFiles?: readonly string[],
): LivePgReportVerification;
