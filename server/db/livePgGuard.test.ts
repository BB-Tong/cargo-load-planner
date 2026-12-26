import { describe, expect, it } from 'vitest';
import {
  REQUIRED_LIVE_PG_FILES,
  verifyLivePgReport,
} from '../../scripts/verify-live-pg-report.mjs';
import {
  getLivePgEnv,
  hasAnyLivePgEnv,
  isLivePgRequired,
  LIVE_PG_TEST_FILES,
  resolveLivePgAdmin,
  resolveLivePgFull,
} from './livePgGuard';

function buildPassingVitestReport(files: readonly string[]) {
  return {
    success: true,
    numTotalTests: files.length,
    numPassedTests: files.length,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: files.map((relPath) => ({
      name: `/workspace/${relPath}`,
      status: 'passed',
      assertionResults: [
        {
          fullName: `${relPath} > passes`,
          title: 'passes',
          status: 'passed',
        },
      ],
    })),
  };
}

describe('livePgGuard', () => {
  it('detects REQUIRE_LIVE_PG truthy flags and ignores falsy/unset values', () => {
    expect(isLivePgRequired({})).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: '' })).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: '0' })).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: 'false' })).toBe(false);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: '1' })).toBe(true);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: ' 1 ' })).toBe(true);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: 'true' })).toBe(true);
    expect(isLivePgRequired({ REQUIRE_LIVE_PG: 'TRUE' })).toBe(true);
  });

  it('trims live-PG environment variables consistently', () => {
    expect(
      getLivePgEnv({
        TEST_DATABASE_ADMIN_URL: '  postgres://admin@localhost:5432/db  ',
        TEST_DATABASE_URL: '\tpostgres://app@localhost:5432/db\n',
      }),
    ).toEqual({
      adminUrl: 'postgres://admin@localhost:5432/db',
      appUrl: 'postgres://app@localhost:5432/db',
    });

    expect(
      hasAnyLivePgEnv({
        TEST_DATABASE_ADMIN_URL: '   ',
        TEST_DATABASE_URL: '',
      }),
    ).toBe(false);
    expect(
      hasAnyLivePgEnv({
        TEST_DATABASE_ADMIN_URL: 'postgres://admin@localhost:5432/db',
      }),
    ).toBe(true);
  });

  it('allows skipping when REQUIRE_LIVE_PG is not enabled', () => {
    expect(resolveLivePgAdmin({})).toEqual({ enabled: false, adminUrl: '' });
    expect(resolveLivePgAdmin({ TEST_DATABASE_ADMIN_URL: '   ' })).toEqual({
      enabled: false,
      adminUrl: '',
    });

    expect(resolveLivePgFull({})).toEqual({ enabled: false, adminUrl: '', appUrl: '' });
    expect(
      resolveLivePgFull({
        TEST_DATABASE_ADMIN_URL: 'postgres://admin@localhost:5432/db',
        TEST_DATABASE_URL: '   ',
      }),
    ).toEqual({ enabled: false, adminUrl: '', appUrl: '' });
  });

  it('throws loudly when REQUIRE_LIVE_PG is enabled and required env vars are missing or whitespace-only', () => {
    expect(() => resolveLivePgAdmin({ REQUIRE_LIVE_PG: '1' })).toThrow(
      /TEST_DATABASE_ADMIN_URL/,
    );
    expect(() =>
      resolveLivePgAdmin({ REQUIRE_LIVE_PG: 'true', TEST_DATABASE_ADMIN_URL: '   ' }),
    ).toThrow(/TEST_DATABASE_ADMIN_URL/);

    expect(() => resolveLivePgFull({ REQUIRE_LIVE_PG: '1' })).toThrow(
      /TEST_DATABASE_ADMIN_URL.*TEST_DATABASE_URL/,
    );
    expect(() =>
      resolveLivePgFull({
        REQUIRE_LIVE_PG: '1',
        TEST_DATABASE_ADMIN_URL: 'postgres://admin@localhost:5432/db',
      }),
    ).toThrow(/TEST_DATABASE_URL/);
    expect(() =>
      resolveLivePgFull({
        REQUIRE_LIVE_PG: '1',
        TEST_DATABASE_ADMIN_URL: 'postgres://admin@localhost:5432/db',
        TEST_DATABASE_URL: '   \t  ',
      }),
    ).toThrow(/missing or empty: TEST_DATABASE_URL$/);
    expect(() =>
      resolveLivePgFull({
        REQUIRE_LIVE_PG: '1',
        TEST_DATABASE_ADMIN_URL: ' \t ',
        TEST_DATABASE_URL: '   ',
      }),
    ).toThrow(/TEST_DATABASE_ADMIN_URL, TEST_DATABASE_URL/);
    expect(() =>
      resolveLivePgFull({
        REQUIRE_LIVE_PG: 'true',
        TEST_DATABASE_URL: 'postgres://app@localhost:5432/db',
      }),
    ).toThrow(/TEST_DATABASE_ADMIN_URL/);
  });

  it('returns enabled trimmed URLs when required variables are present', () => {
    expect(
      resolveLivePgAdmin({
        REQUIRE_LIVE_PG: '1',
        TEST_DATABASE_ADMIN_URL: ' postgres://admin@localhost:5432/db ',
      }),
    ).toEqual({
      enabled: true,
      adminUrl: 'postgres://admin@localhost:5432/db',
    });

    expect(
      resolveLivePgFull({
        REQUIRE_LIVE_PG: 'true',
        TEST_DATABASE_ADMIN_URL: ' postgres://admin@localhost:5432/db ',
        TEST_DATABASE_URL: ' postgres://app@localhost:5432/db ',
      }),
    ).toEqual({
      enabled: true,
      adminUrl: 'postgres://admin@localhost:5432/db',
      appUrl: 'postgres://app@localhost:5432/db',
    });
  });

  it('keeps admin-only guard semantics consistent with the full dual-URL guard', () => {
    const adminUrl = 'postgres://admin@localhost:5432/db';
    expect(resolveLivePgAdmin({ TEST_DATABASE_ADMIN_URL: adminUrl })).toEqual({
      enabled: true,
      adminUrl,
    });
    expect(resolveLivePgFull({ TEST_DATABASE_ADMIN_URL: adminUrl })).toEqual({
      enabled: false,
      adminUrl: '',
      appUrl: '',
    });
    expect(resolveLivePgAdmin({ TEST_DATABASE_URL: 'postgres://app@localhost:5432/db' })).toEqual({
      enabled: false,
      adminUrl: '',
    });
    expect(resolveLivePgFull({ TEST_DATABASE_URL: 'postgres://app@localhost:5432/db' })).toEqual({
      enabled: false,
      adminUrl: '',
      appUrl: '',
    });
    expect(() => resolveLivePgFull({ REQUIRE_LIVE_PG: '1', TEST_DATABASE_ADMIN_URL: adminUrl })).toThrow(
      /missing or empty: TEST_DATABASE_URL$/,
    );
    expect(() => resolveLivePgFull({ REQUIRE_LIVE_PG: '1', TEST_DATABASE_ADMIN_URL: adminUrl })).not.toThrow(
      /TEST_DATABASE_ADMIN_URL/,
    );
  });

  it('shares the exact 8 live-PG test files list with scripts/verify-live-pg-report.mjs and rejects missing or skipped runs', () => {
    expect(LIVE_PG_TEST_FILES).toHaveLength(8);
    expect(REQUIRED_LIVE_PG_FILES).toEqual(LIVE_PG_TEST_FILES);

    const passing = verifyLivePgReport(buildPassingVitestReport(LIVE_PG_TEST_FILES));
    expect(passing.ok).toBe(true);
    expect(passing.errors).toEqual([]);
    expect(passing.liveSummary).toHaveLength(8);

    const missingOne = verifyLivePgReport(
      buildPassingVitestReport(LIVE_PG_TEST_FILES.slice(1)),
    );
    expect(missingOne.ok).toBe(false);
    expect(missingOne.errors.some((e) => e.includes(LIVE_PG_TEST_FILES[0]))).toBe(true);

    const skippedReport = buildPassingVitestReport(LIVE_PG_TEST_FILES);
    skippedReport.numPendingTests = 1;
    skippedReport.numPassedTests = LIVE_PG_TEST_FILES.length - 1;
    skippedReport.testResults[0].assertionResults[0].status = 'pending';
    const skipped = verifyLivePgReport(skippedReport);
    expect(skipped.ok).toBe(false);
    expect(skipped.errors.some((e) => e.includes('numPendingTests'))).toBe(true);
    expect(skipped.errors.some((e) => e.includes('non-passed/skipped'))).toBe(true);
  });
});
