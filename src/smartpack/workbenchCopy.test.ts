import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, setLocale, t, type MessageKey } from '../i18n';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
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

const REMAINING_WORKBENCH_COPY_KEYS: MessageKey[] = [
  'sp.workbench.syncingTitle',
  'sp.workbench.syncingHint',
  'sp.workbench.noPlanTitle',
  'sp.workbench.noPlanHint',
  'sp.workbench.goToOrders',
  'sp.workbench.switchingPlanTitle',
  'sp.workbench.switchingPlanHint',
  'sp.workbench.taskSwitcherAriaLabel',
  'sp.workbench.strategyMaxUtil',
  'sp.workbench.strategyMinTeu',
  'sp.workbench.strategyBalanced',
  'sp.workbench.compareButton',
  'sp.workbench.ruleTraceButton',
  'sp.workbench.containerSummaryButton',
  'sp.workbench.statusLabel',
  'sp.workbench.historyButton',
  'sp.workbench.selectPlan',
  'sp.workbench.voidOrderPlans',
  'sp.workbench.lockedStatusBanner',
  'sp.workbench.lockedStatusReplanHint',
  'sp.workbench.readOnlyRoleBanner',
  'sp.workbench.containerListTitle',
  'sp.workbench.unsavedBadge',
  'sp.workbench.repackOrderBusy',
  'sp.workbench.repackOrderButton',
  'sp.workbench.containerUnitsMeta',
  'sp.workbench.draftLabel',
  'sp.workbench.bearingLegendTitle',
  'sp.workbench.bearingLegendA',
  'sp.workbench.bearingLegendB',
  'sp.workbench.bearingLegendC',
  'sp.workbench.bearingLegendD',
  'sp.workbench.editHintDrag',
  'sp.workbench.editHintAfterRotateKey',
  'sp.workbench.editHintAfterDelKey',
  'sp.workbench.readOnlyViewportHint',
  'sp.workbench.containerTypeLabel',
  'sp.workbench.repackContainerButton',
  'sp.workbench.savingButton',
  'sp.workbench.saveButton',
  'sp.workbench.stepBadge',
  'sp.workbench.unitMetaLine',
  'sp.workbench.unitSizeLine',
  'sp.workbench.unitPositionLine',
  'sp.workbench.rotate90Button',
  'sp.workbench.removeButton',
  'sp.workbench.selectUnitHint',
  'sp.workbench.ctuBalanceTitle',
  'sp.workbench.ctuBalanceLimit',
  'sp.workbench.segmentFront',
  'sp.workbench.segmentMiddle',
  'sp.workbench.segmentDoor',
  'sp.workbench.triStateTitle',
  'sp.workbench.braceSuggestionsTitle',
  'sp.workbench.currentVgmPrefix',
  'sp.workbench.currentVgmSeparator',
  'sp.workbench.colLoadingStep',
  'sp.workbench.colPalletNo',
  'sp.workbench.colPartName',
  'sp.workbench.colDimensionsMm',
  'sp.workbench.colPositionXyz',
  'sp.workbench.colBearingHazmat',
  'sp.workbench.colActions',
  'sp.workbench.stepCell',
  'sp.workbench.hazmatTag',
  'sp.workbench.generalCargoTag',
  'sp.workbench.readOnlyTag',
  'sp.workbench.colGrossWeightKg',
  'sp.workbench.colBearingLevel',
  'sp.workbench.loadIntoContainer',
  'sp.workbench.emptyList',
  'sp.workbench.compareModalTitle',
  'sp.workbench.compareWeightedLoad',
  'sp.workbench.compareMinContainerLoad',
  'sp.workbench.compareTotalContainers',
  'sp.workbench.compareTotalContainersValue',
  'sp.workbench.compareTotalCargoWeight',
  'sp.workbench.compareContainerMix',
  'sp.workbench.viewIn3d',
  'sp.workbench.rulesModalTitle',
  'sp.workbench.ruleStepLine',
  'sp.workbench.summaryModalTitle',
  'sp.workbench.colSelect',
  'sp.workbench.colVirtualCtnNo',
  'sp.workbench.colCargoWeightVgm',
  'sp.workbench.colVolumeLoad',
  'sp.workbench.colSegmentBalance',
  'sp.workbench.colStatus',
  'sp.workbench.draftContainerNo',
  'sp.workbench.containerStatusWaitOp',
  'sp.workbench.containerStatusOperated',
  'sp.workbench.containerStatusVoided',
  'sp.workbench.switchToContainer',
  'sp.workbench.voidSelectedContainers',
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

describe('Workbench3DPage remaining copy migration (P2-4)', () => {
  it('leaves only the engine rule-hit match literal in the page source and references every migrated key through t()', () => {
    const cjkLines = workbenchSource
      .split('\n')
      .map((line, index) => ({ line, lineNo: index + 1 }))
      .filter(({ line }) => cjkPattern.test(line));

    expect(cjkLines.map(({ lineNo }) => lineNo)).toHaveLength(1);
    expect(cjkLines[0].line).toContain("h.action.startsWith('无可行方案：')");

    for (const key of REMAINING_WORKBENCH_COPY_KEYS) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(workbenchSource, `${key} should be referenced via t('...')`).toMatch(
        new RegExp(`\\bt\\(\\s*'${escaped}'`),
      );
    }
  });

  it('keeps en and zh key sets identical for the migrated workbench copy', () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(enKeys.length).toBe(zhKeys.length);
    for (const key of REMAINING_WORKBENCH_COPY_KEYS) {
      expect(en, `${key} missing from en`).toHaveProperty(key);
      expect(zh, `${key} missing from zh`).toHaveProperty(key);
    }
  });

  it('resolves every migrated key from the dictionary without CJK in English and with CJK in Chinese', () => {
    setLocale('en');
    for (const key of REMAINING_WORKBENCH_COPY_KEYS) {
      const enCopy = t(key, undefined, 'en');
      const zhCopy = t(key, undefined, 'zh');
      expect(enCopy, `${key} en must resolve through the dictionary`).not.toBe(key);
      expect(zhCopy, `${key} zh must resolve through the dictionary`).not.toBe(key);
      expect(enCopy, `${key} en must not contain CJK`).not.toMatch(cjkPattern);
      expect(zhCopy, `${key} zh must contain CJK`).toMatch(cjkPattern);
    }
  });

  it('interpolates migrated workbench parameters correctly in the English locale', () => {
    setLocale('en');
    expect(getLocale()).toBe('en');

    expect(t('sp.workbench.ruleTraceButton', { count: 7 })).toBe('Rule Trace (7)');
    expect(t('sp.workbench.containerSummaryButton', { count: 2 })).toBe('Container Overview (2)');
    expect(t('sp.workbench.statusLabel', { status: 'SELECTED' })).toBe('Status: SELECTED');
    expect(t('sp.workbench.containerUnitsMeta', { unitCount: 3, cargoWeightKg: 1200, plural: 's' })).toBe(
      '3 pallets · 1200 kg',
    );
    expect(t('sp.workbench.containerUnitsMeta', { unitCount: 1, cargoWeightKg: 400, plural: '' })).toBe(
      '1 pallet · 400 kg',
    );
    expect(t('sp.workbench.stepBadge', { step: 4 })).toBe('Step 4');
    expect(t('sp.workbench.stepCell', { step: 4 })).toBe('Step 4');
    expect(
      t('sp.workbench.unitMetaLine', { unitCode: 'P-001', bearingLevel: 'C', grossWeightKg: 850 }),
    ).toBe('P-001 · Bearing C · 850 kg');
    expect(t('sp.workbench.unitSizeLine', { x: 1200, y: 800, z: 900 })).toBe('Size 1200×800×900 mm');
    expect(t('sp.workbench.unitPositionLine', { x: 10, y: 20, z: 30 })).toBe('Position (10, 20, 30) mm');
    expect(t('sp.workbench.currentVgmPrefix')).toBe('Current container VGM: ');
    expect(t('sp.workbench.currentVgmSeparator')).toBe(' · Volume Load ');
    expect(t('sp.workbench.compareTotalContainersValue', { containers: 2, teu: 4, plural: 's' })).toBe(
      '2 containers / 4 TEU',
    );
    expect(t('sp.workbench.compareTotalContainersValue', { containers: 1, teu: 2, plural: '' })).toBe(
      '1 container / 2 TEU',
    );
    expect(t('sp.workbench.rulesModalTitle', { planNo: 'PLN-20261219-001' })).toBe(
      'Rule Hit Trace (Steps 1–10) · PLN-20261219-001',
    );
    expect(t('sp.workbench.ruleStepLine', { step: 6, ruleName: 'Bearing' })).toBe('Step 6 · Bearing');
    expect(t('sp.workbench.summaryModalTitle', { planNo: 'PLN-20261219-001' })).toBe(
      'Container-Level Summary & Partial Void · PLN-20261219-001',
    );
    expect(t('sp.workbench.draftContainerNo', { seq: 2 })).toBe('Draft #2');
    expect(
      t('sp.workbench.lockedStatusBanner', {
        status: 'SELECTED',
        replanHint: t('sp.workbench.lockedStatusReplanHint'),
      }),
    ).toBe(
      'This plan is SELECTED and is now locked in read-only mode (you can only view 3D and export the construction sheet/step card, or click "Void & Re-solve" to re-pack).',
    );
    expect(
      t('sp.workbench.lockedStatusBanner', { status: 'PARTIAL_VOID', replanHint: '' }),
    ).toBe(
      'This plan is PARTIAL_VOID and is now locked in read-only mode (you can only view 3D and export the construction sheet/step card).',
    );
    expect(
      t('sp.workbench.editHintDrag') +
        'R' +
        t('sp.workbench.editHintAfterRotateKey') +
        'Del' +
        t('sp.workbench.editHintAfterDelKey'),
    ).toBe('Drag to reposition (red outline = blocked) · Drag in from dock · R to rotate · Del to move to dock');

    for (const copy of [
      t('sp.workbench.ruleTraceButton', { count: 7 }),
      t('sp.workbench.containerUnitsMeta', { unitCount: 3, cargoWeightKg: 1200, plural: 's' }),
      t('sp.workbench.unitMetaLine', { unitCode: 'P-001', bearingLevel: 'C', grossWeightKg: 850 }),
      t('sp.workbench.unitSizeLine', { x: 1200, y: 800, z: 900 }),
      t('sp.workbench.unitPositionLine', { x: 10, y: 20, z: 30 }),
      t('sp.workbench.compareTotalContainersValue', { containers: 2, teu: 4, plural: 's' }),
      t('sp.workbench.rulesModalTitle', { planNo: 'PLN-20261219-001' }),
      t('sp.workbench.ruleStepLine', { step: 6, ruleName: 'Bearing' }),
      t('sp.workbench.summaryModalTitle', { planNo: 'PLN-20261219-001' }),
      t('sp.workbench.draftContainerNo', { seq: 2 }),
      t('sp.workbench.lockedStatusBanner', {
        status: 'SELECTED',
        replanHint: t('sp.workbench.lockedStatusReplanHint'),
      }),
    ]) {
      expect(copy).not.toMatch(cjkPattern);
    }
  });

  it('preserves the previous Chinese copy verbatim for migrated workbench strings', () => {
    expect(
      t(
        'sp.workbench.lockedStatusBanner',
        {
          status: 'SELECTED',
          replanHint: t('sp.workbench.lockedStatusReplanHint', undefined, 'zh'),
        },
        'zh',
      ),
    ).toBe('当前方案状态为 SELECTED，已进入锁定只读模式（仅可查看 3D、导出施工图/步骤卡，或点击「废止重算」重新排柜）。');
    expect(
      t('sp.workbench.lockedStatusBanner', { status: 'PARTIAL_VOID', replanHint: '' }, 'zh'),
    ).toBe('当前方案状态为 PARTIAL_VOID，已进入锁定只读模式（仅可查看 3D、导出施工图/步骤卡）。');
    expect(t('sp.workbench.containerUnitsMeta', { unitCount: 3, cargoWeightKg: 1200 }, 'zh')).toBe(
      '3托 · 1200kg',
    );
    expect(t('sp.workbench.stepBadge', { step: 4 }, 'zh')).toBe('第4步');
    expect(t('sp.workbench.stepCell', { step: 4 }, 'zh')).toBe('第 4 步');
    expect(
      t('sp.workbench.unitMetaLine', { unitCode: 'P-001', bearingLevel: 'C', grossWeightKg: 850 }, 'zh'),
    ).toBe('P-001 · 承重 C · 850kg');
    expect(t('sp.workbench.unitSizeLine', { x: 1200, y: 800, z: 900 }, 'zh')).toBe('尺寸 1200×800×900mm');
    expect(t('sp.workbench.unitPositionLine', { x: 10, y: 20, z: 30 }, 'zh')).toBe('坐标 (10, 20, 30) mm');
    expect(t('sp.workbench.compareTotalContainersValue', { containers: 2, teu: 4 }, 'zh')).toBe('2 柜 / 4 TEU');
    expect(t('sp.workbench.rulesModalTitle', { planNo: 'PLN-20261219-001' }, 'zh')).toBe(
      '规则命中轨迹（第 1–10 步）· PLN-20261219-001',
    );
    expect(t('sp.workbench.ruleStepLine', { step: 6, ruleName: '承重规则' }, 'zh')).toBe('步骤 6 · 承重规则');
    expect(t('sp.workbench.summaryModalTitle', { planNo: 'PLN-20261219-001' }, 'zh')).toBe(
      '柜级方案总览与部分废止 · PLN-20261219-001',
    );
    expect(t('sp.workbench.draftContainerNo', { seq: 2 }, 'zh')).toBe('草稿#2');
    expect(
      t('sp.workbench.editHintDrag', undefined, 'zh') +
        'R' +
        t('sp.workbench.editHintAfterRotateKey', undefined, 'zh') +
        'Del' +
        t('sp.workbench.editHintAfterDelKey', undefined, 'zh'),
    ).toBe('拖拽调位（红框阻断）· 月台拖入 · R 旋转 · Del 移至月台');
    expect(t('sp.workbench.currentVgmPrefix', undefined, 'zh')).toBe('当前柜 VGM: ');
    expect(t('sp.workbench.currentVgmSeparator', undefined, 'zh')).toBe(' · 满载率 ');
  });
});
