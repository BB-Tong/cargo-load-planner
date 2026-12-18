import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, setLocale, t, type MessageKey } from '../i18n';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
import workbenchSource from './pages/Workbench3DPage.tsx?raw';

const cjkPattern = /[\u4e00-\u9fff]/;
const unresolvedPlaceholderPattern = /\{[a-zA-Z0-9_]+\}/;
const translationCallPattern = /\bt\(\s*(['"])([^'"]+)\1/g;

/** Keys the page passes to t(...), extracted without relying on JSX comment markers. */
function extractTranslationKeys(source: string): Set<string> {
  const keys = new Set<string>();
  for (const match of source.matchAll(translationCallPattern)) {
    keys.add(match[2]);
  }
  return keys;
}

const referencedTranslationKeys = extractTranslationKeys(workbenchSource);

function expectKeyReferenced(key: MessageKey): void {
  expect(referencedTranslationKeys.has(key), `${key} should be referenced via t('...')`).toBe(true);
}

function interpolateTemplate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Verifies that a translation string comes from the en/zh dictionary for the
 * given key (with `{param}` interpolation), rather than matching a literal
 * source snippet in the page.
 */
function expectTranslationFromDictionary(
  key: MessageKey,
  params?: Record<string, string | number>,
  locale: 'en' | 'zh' = 'en',
): string {
  const dictionary = locale === 'en' ? en : zh;
  expect(dictionary, `${key} missing from ${locale} dictionary`).toHaveProperty(key);
  const expected = interpolateTemplate(dictionary[key], params);
  const actual = t(key, params, locale);
  expect(actual, `${key} should resolve from the ${locale} dictionary`).toBe(expected);
  expect(actual, `${key} should not fall back to the raw key`).not.toBe(key);
  return actual;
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
  it('routes conflict banner and refresh button through i18n keys with no hardcoded CJK', () => {
    for (const key of [
      'sp.workbench.versionConflict',
      'sp.workbench.versionConflictLocalBackup',
      'sp.workbench.refreshToLatest',
    ] as const) {
      expectKeyReferenced(key);
    }

    setLocale('en');
    expect(getLocale()).toBe('en');
    const message = 'Plan was updated by another user (expected v6, server v7)';
    const conflict = expectTranslationFromDictionary('sp.workbench.versionConflict', { message }, 'en');
    expect(conflict).toContain(message);
    expect(conflict).not.toMatch(unresolvedPlaceholderPattern);
    expect(conflict).not.toMatch(cjkPattern);
    expect(expectTranslationFromDictionary('sp.workbench.versionConflictLocalBackup', undefined, 'en')).not.toMatch(
      cjkPattern,
    );
    expect(expectTranslationFromDictionary('sp.workbench.refreshToLatest', undefined, 'en')).not.toMatch(cjkPattern);

    const conflictZh = expectTranslationFromDictionary('sp.workbench.versionConflict', { message: 'X' }, 'zh');
    expect(conflictZh).toContain('X');
    expect(conflictZh).not.toMatch(unresolvedPlaceholderPattern);
    expect(conflictZh).not.toBe(conflict);
  });

  it('routes draft recovery banner copy and buttons through i18n with interpolated version details', () => {
    for (const key of [
      'sp.workbench.draftRecoveryDetected',
      'sp.workbench.draftRecoveryVersionStale',
      'sp.workbench.draftRecoveryVersionCurrent',
      'sp.workbench.draftRecoveryDiscard',
      'sp.workbench.draftRecoveryRestore',
    ] as const) {
      expectKeyReferenced(key);
    }

    setLocale('en');
    expect(getLocale()).toBe('en');

    const savedAt = '12/18/2026, 11:00:00 PM';
    const staleDetailEn = expectTranslationFromDictionary(
      'sp.workbench.draftRecoveryVersionStale',
      { baseVersion: 3, currentVersionNo: 7 },
      'en',
    );
    const staleEn = expectTranslationFromDictionary(
      'sp.workbench.draftRecoveryDetected',
      { savedAt, versionDetail: staleDetailEn },
      'en',
    );
    expect(staleEn).toContain(savedAt);
    expect(staleEn).toContain('v3');
    expect(staleEn).toContain('v7');
    expect(staleEn).not.toMatch(unresolvedPlaceholderPattern);
    expect(staleEn).not.toMatch(cjkPattern);

    const currentDetailEn = expectTranslationFromDictionary(
      'sp.workbench.draftRecoveryVersionCurrent',
      { baseVersion: 4 },
      'en',
    );
    const currentEn = expectTranslationFromDictionary(
      'sp.workbench.draftRecoveryDetected',
      { savedAt, versionDetail: currentDetailEn },
      'en',
    );
    expect(currentEn).toContain(savedAt);
    expect(currentEn).toContain('v4');
    expect(currentEn).not.toMatch(unresolvedPlaceholderPattern);
    expect(currentEn).not.toContain('server is currently at');
    expect(staleEn).not.toBe(currentEn);

    const discardEn = expectTranslationFromDictionary('sp.workbench.draftRecoveryDiscard', undefined, 'en');
    const restoreEn = expectTranslationFromDictionary('sp.workbench.draftRecoveryRestore', undefined, 'en');
    for (const copy of [staleEn, currentEn, discardEn, restoreEn]) {
      expect(copy).not.toMatch(cjkPattern);
    }
    for (const locale of ['en', 'zh'] as const) {
      const copy = expectTranslationFromDictionary(
        'sp.workbench.draftRecoveryDetected',
        {
          savedAt,
          versionDetail: expectTranslationFromDictionary(
            'sp.workbench.draftRecoveryVersionStale',
            { baseVersion: 3, currentVersionNo: 7 },
            locale,
          ),
        },
        locale,
      );
      expect(copy).toContain(savedAt);
      expect(copy).toContain('v3');
      expect(copy).toContain('v7');
      expect(copy).not.toMatch(unresolvedPlaceholderPattern);
    }
  });

  it('routes detail switch label and tab labels through i18n with interpolated counts', () => {
    expectKeyReferenced('sp.workbench.detailSwitchLabel');
    expect(expectTranslationFromDictionary('sp.workbench.detailSwitchLabel', undefined, 'en')).not.toMatch(cjkPattern);
    expect(expectTranslationFromDictionary('sp.workbench.detailSwitchLabel', undefined, 'zh')).toMatch(cjkPattern);

    const tabCases = [
      ['sp.workbench.detailTabInside', 12],
      ['sp.workbench.detailTabRemoved', 3],
      ['sp.workbench.detailTabUnplanned', 0],
    ] as const;
    for (const [key, count] of tabCases) {
      expectKeyReferenced(key);
      const enCopy = expectTranslationFromDictionary(key, { count }, 'en');
      expect(enCopy).toContain(String(count));
      expect(enCopy).not.toMatch(unresolvedPlaceholderPattern);
      expect(enCopy).not.toMatch(cjkPattern);
      const zhCopy = expectTranslationFromDictionary(key, { count }, 'zh');
      expect(zhCopy).toContain(String(count));
      expect(zhCopy).not.toMatch(unresolvedPlaceholderPattern);
      expect(zhCopy).toMatch(cjkPattern);
    }
    for (const [key, count] of tabCases) {
      expect(t(key, { count }, 'en')).not.toBe(t(key, { count }, 'zh'));
    }
  });

  it('routes system recommended and veto triggered badges through i18n', () => {
    for (const key of ['sp.workbench.badgeSystemRecommended', 'sp.workbench.badgeVetoTriggered'] as const) {
      expectKeyReferenced(key);
      const enCopy = expectTranslationFromDictionary(key, undefined, 'en');
      const zhCopy = expectTranslationFromDictionary(key, undefined, 'zh');
      expect(enCopy).not.toMatch(cjkPattern);
      expect(zhCopy).toMatch(cjkPattern);
      expect(enCopy).not.toBe(zhCopy);
    }
  });

  it('keeps zh and en copy for all four groups distinct and free of missing parameters', () => {
    setLocale('en');
    for (const key of WORKBENCH_COPY_KEYS) {
      const enCopy = expectTranslationFromDictionary(key, undefined, 'en');
      const zhCopy = expectTranslationFromDictionary(key, undefined, 'zh');
      expect(enCopy, `${key} en should not contain CJK`).not.toMatch(cjkPattern);
      expect(enCopy, `${key} en/zh should be distinct`).not.toBe(zhCopy);
    }
    for (const [key, params] of [
      ['sp.workbench.versionConflict', { message: 'X' }],
      ['sp.workbench.draftRecoveryVersionStale', { baseVersion: 2, currentVersionNo: 5 }],
      ['sp.workbench.detailTabInside', { count: 9 }],
      ['sp.workbench.detailTabRemoved', { count: 4 }],
      ['sp.workbench.detailTabUnplanned', { count: 6 }],
    ] as const) {
      const zhCopy = expectTranslationFromDictionary(key, params, 'zh');
      expect(zhCopy).not.toMatch(unresolvedPlaceholderPattern);
      expect(zhCopy).toMatch(cjkPattern);
    }
  });

  it('resolves every sp.workbench.* key referenced by the page through the dictionary', () => {
    const workbenchKeys = [...referencedTranslationKeys].filter((key) => key.startsWith('sp.workbench.'));
    expect(workbenchKeys.length).toBeGreaterThan(0);
    for (const key of workbenchKeys) {
      const typed = key as MessageKey;
      expect(en, `${key} missing from en`).toHaveProperty(typed);
      expect(zh, `${key} missing from zh`).toHaveProperty(typed);
      expect(t(typed, undefined, 'en')).toBe(en[typed]);
      expect(t(typed, undefined, 'zh')).toBe(zh[typed]);
      expect(t(typed, undefined, 'en')).not.toBe(typed);
      expect(t(typed, undefined, 'zh')).not.toBe(typed);
    }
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
