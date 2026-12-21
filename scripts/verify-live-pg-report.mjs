#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIVE_PG_FILES_PATH = fileURLToPath(
  new URL('../server/db/livePgTestFiles.json', import.meta.url),
);

export const REQUIRED_LIVE_PG_FILES = Object.freeze(
  JSON.parse(fs.readFileSync(LIVE_PG_FILES_PATH, 'utf8')),
);

function normalizePath(filePath) {
  return String(filePath || '').replace(/\\/g, '/');
}

export function verifyLivePgReport(report, requiredFiles = REQUIRED_LIVE_PG_FILES) {
  const errors = [];
  const liveSummary = [];

  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return {
      ok: false,
      errors: ['Report root must be a JSON object.'],
      liveSummary,
      totalFiles: 0,
      numPassedTests: 0,
      numTotalTests: 0,
    };
  }

  if (report.success !== true) {
    errors.push(`Expected report.success === true, got ${String(report.success)}`);
  }
  if (report.numFailedTests !== 0) {
    errors.push(`Expected numFailedTests === 0, got ${String(report.numFailedTests)}`);
  }
  if (report.numPendingTests !== 0) {
    errors.push(`Expected numPendingTests === 0, got ${String(report.numPendingTests)}`);
  }
  if (report.numTodoTests !== 0) {
    errors.push(`Expected numTodoTests === 0, got ${String(report.numTodoTests)}`);
  }
  if (typeof report.numTotalTests !== 'number' || report.numTotalTests <= 0) {
    errors.push(`Expected numTotalTests > 0, got ${String(report.numTotalTests)}`);
  }
  if (report.numPassedTests !== report.numTotalTests) {
    errors.push(
      `Expected numPassedTests (${String(report.numPassedTests)}) === numTotalTests (${String(report.numTotalTests)})`,
    );
  }

  const testResults = Array.isArray(report.testResults) ? report.testResults : [];
  if (testResults.length === 0) {
    errors.push('Expected non-empty testResults array in Vitest JSON report.');
  }

  // Verify zero skipped/non-passed assertions across the entire run.
  for (const suite of testResults) {
    const suiteName = normalizePath(suite?.name);
    if (suite?.status !== 'passed') {
      errors.push(`Test file did not pass: ${suiteName} (status=${String(suite?.status)})`);
    }
    const assertions = Array.isArray(suite?.assertionResults) ? suite.assertionResults : [];
    for (const assertion of assertions) {
      if (assertion?.status !== 'passed') {
        errors.push(
          `Non-passed assertion in ${suiteName}: "${assertion?.fullName || assertion?.title}" (status=${String(assertion?.status)})`,
        );
      }
    }
  }

  // Verify all required live-PG test files ran, passed, and had zero skipped assertions.
  for (const relPath of requiredFiles) {
    const matched = testResults.filter((suite) => {
      const normalized = normalizePath(suite?.name);
      return normalized === relPath || normalized.endsWith(`/${relPath}`);
    });

    if (matched.length === 0) {
      errors.push(`Required live-PG test file missing from report: ${relPath}`);
      continue;
    }
    if (matched.length > 1) {
      errors.push(`Required live-PG test file matched multiple entries (${matched.length}): ${relPath}`);
      continue;
    }

    const suite = matched[0];
    const assertions = Array.isArray(suite.assertionResults) ? suite.assertionResults : [];
    const nonPassed = assertions.filter((a) => a?.status !== 'passed');

    if (suite.status !== 'passed') {
      errors.push(`Live-PG file failed: ${relPath} (status=${String(suite.status)})`);
    }
    if (assertions.length === 0) {
      errors.push(`Live-PG file reported 0 assertions: ${relPath}`);
    }
    if (nonPassed.length > 0) {
      errors.push(
        `Live-PG file has ${nonPassed.length} non-passed/skipped assertion(s): ${relPath}`,
      );
    }

    liveSummary.push(`  - ${relPath}: ${assertions.length} passed`);
  }

  return {
    ok: errors.length === 0,
    errors,
    liveSummary,
    totalFiles: testResults.length,
    numPassedTests: typeof report.numPassedTests === 'number' ? report.numPassedTests : 0,
    numTotalTests: typeof report.numTotalTests === 'number' ? report.numTotalTests : 0,
  };
}

function isCliEntry(argv1, moduleUrl) {
  if (!argv1) return false;
  return path.resolve(argv1) === fileURLToPath(moduleUrl);
}

if (isCliEntry(process.argv[1], import.meta.url)) {
  const reportPath = process.argv[2] || '/tmp/vitest-live.json';

  if (!fs.existsSync(reportPath)) {
    console.error(`[verify-live-pg] Report file not found: ${reportPath}`);
    process.exit(1);
  }

  let report;
  try {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  } catch (err) {
    console.error(
      `[verify-live-pg] Failed to parse JSON report at ${reportPath}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    process.exit(1);
  }

  const result = verifyLivePgReport(report);
  if (!result.ok) {
    console.error(
      `[verify-live-pg] FAILED (${result.errors.length} error(s)) for ${path.resolve(reportPath)}:`,
    );
    for (const err of result.errors) {
      console.error(`  * ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[verify-live-pg] PASSED: ${result.totalFiles} test files, ${result.numPassedTests}/${result.numTotalTests} tests passed, 0 failed, 0 pending/skipped, 0 todo.`,
  );
  console.log(`[verify-live-pg] Verified all ${REQUIRED_LIVE_PG_FILES.length} live-PG test files:`);
  for (const line of result.liveSummary) {
    console.log(line);
  }
}
