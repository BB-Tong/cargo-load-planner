import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, setLocale, t, type MessageKey } from '../i18n';
import workbenchSource from './pages/Workbench3DPage.tsx?raw';

const cjkPattern = /[\u4e00-\u9fff]/;

function sliceBetween(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  expect(start, `missing start marker: ${startMarker}`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf(endMarker, start + startMarker.length);
  expect(end, `missing end marker: ${endMarker}`).toBeGreaterThan(start);
  return source.slice(start, end);
}

const WORKBENCH_COPY_KEYS: MessageKey[] = [
  'sp.workbench.versionConflict',
  'sp.workbench.versionConflictLocalBackup',
  'sp.workbench.refreshToLatest',
  'sp.workbench.draftRecoveryDetected',
  'sp.workbench.draftRecoveryVersionStale',
  'sp.workbench.draftRecoveryVersionCurrent',
  'sp.workbench.draftRecoveryDiscard',
  'sp.workbench.draftRecoveryRestore',
  'sp.workbench.detailSwitchLabel',
  'sp.workbench.detailTabInside',
  'sp.workbench.detailTabRemoved',
  'sp.workbench.detailTabUnplanned',
  'sp.workbench.badgeSystemRecommended',
  'sp.workbench.badgeVetoTriggered',
];

afterEach(() => {
  setLocale('en');
});

describe('Workbench3DPage key operation copy (P1-1)', () => {
  it('routes conflict banner and refresh button through i18n with no hardcoded CJK', () => {
    const slice = sliceBetween(
      workbenchSource,
      '{/* Optimistic Lock Conflict Banner */}',
      '{/* Local Session Draft Recovery Banner */}',
    );

    expect(slice).not.toMatch(cjkPattern);
    expect(slice).toContain("t('sp.workbench.versionConflict', { message: activeConflict.message })");
    expect(slice).toContain("t('sp.workbench.versionConflictLocalBackup')");
    expect(slice).toContain("t('sp.workbench.refreshToLatest')");

    setLocale('en');
    expect(getLocale()).toBe('en');
    const message = 'Plan was updated by another user (expected v6, server v7)';
    expect(t('sp.workbench.versionConflict', { message })).toBe(`Version conflict: ${message}`);
    expect(t('sp.workbench.versionConflictLocalBackup')).toBe(
      ' (Your current 3D changes were automatically backed up to a browser draft)',
    );
    expect(t('sp.workbench.refreshToLatest')).toBe('Refresh to latest server version');
    for (const key of [
      'sp.workbench.versionConflict',
      'sp.workbench.versionConflictLocalBackup',
      'sp.workbench.refreshToLatest',
    ] as const) {
      expect(t(key, key === 'sp.workbench.versionConflict' ? { message } : undefined)).not.toMatch(cjkPattern);
    }
  });

  it('routes draft recovery banner copy and buttons through i18n with interpolated version details', () => {
    const slice = sliceBetween(
      workbenchSource,
      '{/* Local Session Draft Recovery Banner */}',
      '{/* Legacy selected-plan snapshot missing banner',
    );

    expect(slice).not.toMatch(cjkPattern);
    expect(slice).toContain("t('sp.workbench.draftRecoveryDetected', {");
    expect(slice).toContain("t('sp.workbench.draftRecoveryVersionStale', {");
    expect(slice).toContain("t('sp.workbench.draftRecoveryVersionCurrent', {");
    expect(slice).toContain("t('sp.workbench.draftRecoveryDiscard')");
    expect(slice).toContain("t('sp.workbench.draftRecoveryRestore')");

    setLocale('en');
    expect(getLocale()).toBe('en');

    const savedAt = '12/18/2026, 11:00:00 PM';
    const staleEn = t('sp.workbench.draftRecoveryDetected', {
      savedAt,
      versionDetail: t('sp.workbench.draftRecoveryVersionStale', { baseVersion: 3, currentVersionNo: 7 }),
    });
    expect(staleEn).toBe(
      'Unsaved local 3D draft from 12/18/2026, 11:00:00 PM detected (draft based on v3, server is currently at v7). Restore it?',
    );
    expect(staleEn).toContain('12/18/2026, 11:00:00 PM');
    expect(staleEn).toContain('v3');
    expect(staleEn).toContain('v7');

    const currentEn = t('sp.workbench.draftRecoveryDetected', {
      savedAt,
      versionDetail: t('sp.workbench.draftRecoveryVersionCurrent', { baseVersion: 4 }),
    });
    expect(currentEn).toBe(
      'Unsaved local 3D draft from 12/18/2026, 11:00:00 PM detected (based on v4). Restore it?',
    );
    expect(currentEn).not.toContain('server is currently at');

    expect(t('sp.workbench.draftRecoveryDiscard')).toBe('Ignore & clear');
    expect(t('sp.workbench.draftRecoveryRestore')).toBe('Restore local draft');
    for (const copy of [staleEn, currentEn, t('sp.workbench.draftRecoveryDiscard'), t('sp.workbench.draftRecoveryRestore')]) {
      expect(copy).not.toMatch(cjkPattern);
    }
  });

  it('routes detail switch label and tab labels through i18n with interpolated counts', () => {
    const slice = sliceBetween(
      workbenchSource,
      "<SegmentedControl<'inside' | 'removed' | 'unplanned'>",
      'className="num font-mono text-xs text-muted"',
    );

    expect(slice).not.toMatch(cjkPattern);
    expect(slice).toContain("t('sp.workbench.detailSwitchLabel')");
    expect(slice).toContain("t('sp.workbench.detailTabInside', { count: activeCtn.placements.length })");
    expect(slice).toContain("t('sp.workbench.detailTabRemoved', { count: matchedDraft.removedUnits.length })");
    expect(slice).toContain("t('sp.workbench.detailTabUnplanned', { count: unplannedUnits.length })");

    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(t('sp.workbench.detailSwitchLabel')).toBe('Detail view');
    expect(t('sp.workbench.detailTabInside', { count: 12 })).toBe('Container step details (12)');
    expect(t('sp.workbench.detailTabRemoved', { count: 3 })).toBe('Staged / removed units (3)');
    expect(t('sp.workbench.detailTabUnplanned', { count: 0 })).toBe('Unplanned order units (0)');

    expect(t('sp.workbench.detailTabInside', { count: 12 })).not.toMatch(cjkPattern);
    expect(t('sp.workbench.detailTabRemoved', { count: 3 })).not.toMatch(cjkPattern);
    expect(t('sp.workbench.detailTabUnplanned', { count: 0 })).not.toMatch(cjkPattern);
    expect(t('sp.workbench.detailSwitchLabel')).not.toMatch(cjkPattern);
  });

  it('routes system recommended and veto triggered badges through i18n', () => {
    const badgeStart = workbenchSource.indexOf('{effectiveRecommendedPlan?.id === p.id && <span');
    expect(badgeStart).toBeGreaterThanOrEqual(0);
    const vetoStart = workbenchSource.indexOf('{p.vetoFlag &&', badgeStart);
    expect(vetoStart).toBeGreaterThan(badgeStart);
    const badgeEnd = workbenchSource.indexOf('\n', vetoStart);
    const slice = workbenchSource.slice(badgeStart, badgeEnd);

    expect(slice).not.toMatch(cjkPattern);
    expect(slice).toContain("t('sp.workbench.badgeSystemRecommended')");
    expect(slice).toContain("t('sp.workbench.badgeVetoTriggered')");

    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(t('sp.workbench.badgeSystemRecommended')).toBe('System recommended');
    expect(t('sp.workbench.badgeVetoTriggered')).toBe('Veto triggered');
    expect(t('sp.workbench.badgeSystemRecommended')).not.toMatch(cjkPattern);
    expect(t('sp.workbench.badgeVetoTriggered')).not.toMatch(cjkPattern);
  });

  it('keeps zh and en copy for all four groups distinct and free of missing parameters', () => {
    setLocale('en');
    for (const key of WORKBENCH_COPY_KEYS) {
      expect(t(key, undefined, 'en'), `${key} en should be defined`).not.toBe(key);
      expect(t(key, undefined, 'zh'), `${key} zh should be defined`).not.toBe(key);
      expect(t(key, undefined, 'en')).not.toMatch(cjkPattern);
    }
    expect(t('sp.workbench.versionConflict', { message: 'X' }, 'zh')).toBe('版本冲突：X');
    expect(t('sp.workbench.draftRecoveryVersionStale', { baseVersion: 2, currentVersionNo: 5 }, 'zh')).toBe(
      '（草稿基于 v2，服务端当前为 v5）',
    );
    expect(t('sp.workbench.detailTabInside', { count: 9 }, 'zh')).toBe('柜内步骤明细 (9)');
    expect(t('sp.workbench.detailTabRemoved', { count: 4 }, 'zh')).toBe('货台暂存 / 已移除 (4)');
    expect(t('sp.workbench.detailTabUnplanned', { count: 6 }, 'zh')).toBe('订单未装柜明细 (6)');
  });
});
