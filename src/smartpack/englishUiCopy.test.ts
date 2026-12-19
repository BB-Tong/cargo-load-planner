import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyPlan } from '../data/emptyPlan';
import { getLocale, setLocale, t, type MessageKey } from '../i18n';
import { en } from '../i18n/en';
import {
  localizeBearingStopName,
  localizeBraceNote,
  localizeBraceSuggestion,
  localizeCheckActualText,
  localizeCheckLabel,
  localizeCheckThresholdText,
  type SmartPackCheckItemView,
} from '../i18n/smartpack';
import smartpackHelperSource from '../i18n/smartpack.ts?raw';
import { zh } from '../i18n/zh';
import { colorContext, legendEntries } from '../scene/palette';
import clientSource from './api/client.ts?raw';
import { ApiError, requestJson, translateApiError } from './api/client';
import CsvImportModalSource from './components/CsvImportModal.tsx?raw';
import OrderFormModalSource from './components/OrderFormModal.tsx?raw';
import PlanVersionsModalSource from './components/PlanVersionsModal.tsx?raw';
import SmartPackViewportSource from './components/SmartPackViewport.tsx?raw';
import UnitFormModalSource from './components/UnitFormModal.tsx?raw';
import { evaluateContainer } from './engine';
import AdminSystemPageSource from './pages/AdminSystemPage.tsx?raw';
import IntegrationAndSystemPageSource from './pages/IntegrationAndSystemPage.tsx?raw';
import MasterDataPageSource from './pages/MasterDataPage.tsx?raw';
import Workbench3DPageSource from './pages/Workbench3DPage.tsx?raw';
import { DEFAULT_STRATEGY, SEED_CONTAINERS, SEED_LOADING_RULE, SEED_REPACK_CONFIG } from './seedData';
import SmartPackAppSource from './SmartPackApp.tsx?raw';
import type { Placement3D } from './types';
import ViewportOverlaySource from '../scene/ViewportOverlay.tsx?raw';
import PaletteSource from '../scene/palette.ts?raw';
import PlanDiagramSource from '../ui/shell/PlanDiagram.tsx?raw';

const cjkPattern = /[\u4e00-\u9fff]/;
const unresolvedPlaceholderPattern = /\{[a-zA-Z0-9_]+\}/;

const MIGRATED_SOURCES: Record<string, string> = {
  'AdminSystemPage.tsx': AdminSystemPageSource,
  'IntegrationAndSystemPage.tsx': IntegrationAndSystemPageSource,
  'MasterDataPage.tsx': MasterDataPageSource,
  'CsvImportModal.tsx': CsvImportModalSource,
  'OrderFormModal.tsx': OrderFormModalSource,
  'UnitFormModal.tsx': UnitFormModalSource,
  'PlanVersionsModal.tsx': PlanVersionsModalSource,
  'SmartPackViewport.tsx': SmartPackViewportSource,
  'SmartPackApp.tsx': SmartPackAppSource,
  'ViewportOverlay.tsx': ViewportOverlaySource,
  'palette.ts': PaletteSource,
  'PlanDiagram.tsx': PlanDiagramSource,
  'api/client.ts': clientSource,
};

/** Keys added for D-6 (component copy, workbench presentation, errors). */
const D6_KEYS: MessageKey[] = [
  // Shell
  'sp.shell.mainNavAria',
  'sp.shell.brandFilterAria',
  'sp.shell.accountLoadFailed',
  'sp.shell.reload',
  'sp.shell.switchLocale',
  // Workbench viewport / overlay / legend
  'sp.workbench.view3d',
  'sp.workbench.viewSide',
  'sp.workbench.viewTop',
  'sp.workbench.viewPlan',
  'sp.workbench.viewSwitchLabel',
  'sp.workbench.simExit',
  'sp.workbench.simStart',
  'sp.workbench.undoButton',
  'sp.workbench.redoButton',
  'sp.workbench.rotate90WithKey',
  'sp.workbench.moveToDockWithKey',
  'sp.workbench.syncingViewport',
  'sp.workbench.colorBearingLabel',
  'sp.workbench.colorBearingTitle',
  'sp.workbench.colorHazmatLabel',
  'sp.workbench.colorHazmatTitle',
  'sp.workbench.colorWeightLabel',
  'sp.workbench.colorWeightTitle',
  'sp.workbench.noFeasiblePlanDetail',
  // Check label / actual / threshold / brace keys
  'sp.check.COG_X',
  'sp.check.COG_Y',
  'sp.check.END_WEIGHT',
  'sp.check.LOAD_RATE',
  'sp.check.TAIL_DIFF',
  'sp.check.STALE_PLAN_INPUTS',
  'sp.check.actual.singleOrder',
  'sp.check.actual.mixedOrders',
  'sp.check.actual.noHazmat',
  'sp.check.actual.hazmatMixForbidden',
  'sp.check.actual.hazmatCrushed',
  'sp.check.actual.hazmatOutOfDoor',
  'sp.check.actual.hazmatOk',
  'sp.check.actual.hazmatMatrixNever',
  'sp.check.actual.hazmatMatrixSeparate',
  'sp.check.actual.hazmatMatrixPair',
  'sp.check.actual.unmarkedClass',
  'sp.check.actual.stalePlanInputs',
  'sp.check.actual.unavailable',
  'sp.check.threshold.passTol',
  'sp.check.threshold.tailDiff',
  'sp.check.threshold.strategyNoOrderMerge',
  'sp.check.threshold.routeNoCoLoad',
  'sp.check.threshold.hazmatIsolated',
  'sp.check.threshold.doorVisibleNoCrush',
  'sp.check.threshold.axleHard',
  'sp.check.threshold.axleWarn',
  'sp.check.threshold.stalePlanInputs',
  'sp.check.brace.sideGap',
  'sp.check.brace.doorGap',
  'sp.check.brace.hazmat',
  'sp.print.noteHazmatDoor',
  // API errors
  'sp.api.err.CSV_ROWS_EXCEEDED',
  'sp.api.err.CSV_ROWS_EXCEEDED_DETAIL',
  'sp.api.err.CSV_FILE_TOO_LARGE',
  'sp.api.err.CSV_FILE_TOO_LARGE_DETAIL',
  'sp.api.err.PALLET_LIMIT_EXCEEDED',
  'sp.api.err.PALLET_LIMIT_EXCEEDED_DETAIL',
  // CSV modal
  'sp.csv.modalTitle',
  'sp.csv.uploading',
  'sp.csv.startImport',
  'sp.csv.limitsTitle',
  'sp.csv.fileLimitPrefix',
  'sp.csv.fileLimitUnit',
  'sp.csv.rowLimitPrefix',
  'sp.csv.rowLimitUnit',
  'sp.csv.brandCheckNote',
  'sp.csv.downloadTemplate',
  'sp.csv.chooseFile',
  // Brand short names
  'sp.brandShort.GAC_AION',
  'sp.brandShort.GAC_TRUMPCHI',
  // Order / unit modal
  'sp.orders.orderModalTitleCreate',
  'sp.orders.orderModalTitleEdit',
  'sp.orders.fieldOrderNo',
  'sp.orders.fieldBrand',
  'sp.orders.fieldKdMode',
  'sp.orders.fieldDestCountry',
  'sp.orders.fieldDestCountryName',
  'sp.orders.fieldShippingLine',
  'sp.orders.fieldVehicleModel',
  'sp.orders.fieldSetQty',
  'sp.orders.fieldEtd',
  'sp.orders.saving',
  'sp.orders.btnConfirmCreate',
  'sp.orders.btnSaveEdit',
  'sp.orders.defaultDestCountryName',
  'sp.orders.defaultShippingLine',
  'sp.orders.defaultShippingLineFallback',
  'sp.orders.unitModalTitle',
  'sp.orders.unitFieldOrder',
  'sp.orders.unitFieldCode',
  'sp.orders.unitFieldName',
  'sp.orders.unitFieldPartSummary',
  'sp.orders.unitFieldLength',
  'sp.orders.unitFieldWidth',
  'sp.orders.unitFieldHeight',
  'sp.orders.unitFieldGrossWeight',
  'sp.orders.unitFieldBearing',
  'sp.orders.unitAllowYaw90',
  'sp.orders.unitAllowSideLying',
  'sp.orders.unitIsHazmat',
  'sp.orders.unitHazmatClass',
  'sp.orders.btnConfirmAdd',
  'sp.orders.unitDefaultName',
  'sp.orders.unitDefaultPartSummary',
  'sp.orders.bearingOptionA',
  'sp.orders.bearingOptionB',
  'sp.orders.bearingOptionC',
  'sp.orders.bearingOptionD',
  // Plan versions modal
  'sp.versions.title',
  'sp.versions.rollbackHintEditable',
  'sp.versions.rollbackHintReadOnly',
  'sp.versions.loading',
  'sp.versions.empty',
  'sp.versions.currentBadge',
  'sp.versions.defaultSummary',
  'sp.versions.rollbackButton',
  'sp.versions.changeInitialSolve',
  'sp.versions.changeEdit3d',
  'sp.versions.changeRepack',
  'sp.versions.changeRollback',
  'sp.versions.changeSelect',
  'sp.versions.changeVoid',
  'sp.versions.metricContainers',
  'sp.versions.metricWeightedLoad',
  'sp.versions.metricMinContainer',
  'sp.versions.metricCargoWeight',
  'sp.versions.metricUnplaced',
  'sp.versions.systemActor',
  // Admin page
  'sp.admin.title',
  'sp.admin.subtitle',
  'sp.admin.refresh',
  'sp.admin.usersTitle',
  'sp.admin.colUsername',
  'sp.admin.colDisplayName',
  'sp.admin.colRole',
  'sp.admin.colBrands',
  'sp.admin.colStatus',
  'sp.admin.colVersion',
  'sp.admin.colActions',
  'sp.admin.userStatusActive',
  'sp.admin.userStatusDisabled',
  'sp.admin.edit',
  'sp.admin.resetPassword',
  'sp.admin.thresholdsTitle',
  'sp.admin.thresholdsVersion',
  'sp.admin.thresholdMaxPallets',
  'sp.admin.thresholdSolveTimeout',
  'sp.admin.thresholdMaxCsvFileMb',
  'sp.admin.thresholdMaxCsvRows',
  'sp.admin.thresholdMaxPlanVersions',
  'sp.admin.seedDemoTitle',
  'sp.admin.seedDemoDesc',
  'sp.admin.auditTitle',
  'sp.admin.colTime',
  'sp.admin.colActor',
  'sp.admin.colAction',
  'sp.admin.colResource',
  'sp.admin.colSummary',
  'sp.admin.confirmCreate',
  'sp.admin.fieldUsername',
  'sp.admin.placeholderDisplayName',
  'sp.admin.fieldInitialPassword',
  'sp.admin.fieldRole',
  'sp.admin.fieldAllowedBrands',
  'sp.admin.editUserTitle',
  'sp.admin.saveChanges',
  'sp.admin.fieldDisplayName',
  'sp.admin.fieldAccountStatus',
  'sp.admin.statusActiveOption',
  'sp.admin.statusDisabledOption',
  'sp.admin.resetPasswordTitle',
  'sp.admin.confirmReset',
  'sp.admin.resetPasswordHint',
  'sp.admin.fieldTempPassword',
  'sp.toast.adminLoadFailed',
  'sp.toast.adminCreateUserOk',
  'sp.toast.adminCreateUserFailed',
  'sp.toast.adminUpdateUserOk',
  'sp.toast.adminUpdateUserFailed',
  'sp.toast.adminResetPasswordOk',
  'sp.toast.adminResetPasswordFailed',
  'sp.toast.adminSaveThresholdsOk',
  'sp.toast.adminSaveThresholdsFailed',
  'sp.toast.adminSeedDemoOk',
  'sp.toast.adminSeedDemoFailed',
  // Integration page
  'sp.integration.title',
  'sp.integration.subtitle',
  'sp.integration.btnMockOrder',
  'sp.integration.btnRecalcMock',
  'sp.integration.btnManualActual',
  'sp.integration.inboundTitle',
  'sp.integration.inboundEmpty',
  'sp.integration.outboundTitle',
  'sp.integration.outboundEmpty',
  'sp.integration.actualTitle',
  'sp.integration.actualEmpty',
  'sp.integration.colVirtualCtnNo',
  'sp.integration.colRealCtnNo',
  'sp.integration.colContainerType',
  'sp.integration.colPlannedLoadPct',
  'sp.integration.colActualLoadPct',
  'sp.integration.colDiffReason',
  'sp.integration.colRecalcTime',
  'sp.integration.securityTitle',
  'sp.integration.currentRoleLabel',
  'sp.integration.currentBrandScopeLabel',
  'sp.integration.securityDescSuffix',
  'sp.integration.manualModalTitle',
  'sp.integration.btnSaveRecord',
  'sp.integration.fieldBrand',
  'sp.integration.fieldPlannedLoadPct',
  'sp.integration.fieldActualLoadPct',
  'sp.integration.fieldDiffNote',
  'sp.integration.diffMatch',
  'sp.integration.diffShortLoad',
  'sp.integration.diffWrongLoad',
  'sp.integration.diffSwap',
  // Master data page
  'sp.master.rackSceneName',
  'sp.master.readOnlyBanner',
  'sp.master.tabsLabel',
  'sp.master.tabContainers',
  'sp.master.tabParts',
  'sp.master.tabRules',
  'sp.master.tabRepack',
  'sp.master.tabOcean',
  'sp.master.tabP2Rack',
  'sp.master.tabPackaging',
  'sp.master.colContainerCode',
  'sp.master.colInnerDims',
  'sp.master.colDoorDims',
  'sp.master.colVolumeTareVgm',
  'sp.master.colTargetLoadMin',
  'sp.master.colEndMaxShare',
  'sp.master.colUnitLengthLoad',
  'sp.master.partsNote',
  'sp.master.colPartNo',
  'sp.master.colPartName',
  'sp.master.colBrandMode',
  'sp.master.colBomDimsWeight',
  'sp.master.colBearingLevel',
  'sp.master.colMaxLoadOnTop',
  'sp.master.colHazmatAttr',
  'sp.master.hazmatClassTag',
  'sp.master.generalCargo',
  'sp.master.rulesTitle',
  'sp.master.ruleFlatFirst',
  'sp.master.ruleNoBigOnSmall',
  'sp.master.ruleDefaultGap',
  'sp.master.ruleVoidBraceWarn',
  'sp.master.ruleHighwayAxleMode',
  'sp.master.highwayAxleWarn',
  'sp.master.highwayAxleHard',
  'sp.master.hazmatMatrixTitle',
  'sp.master.matrixRule1',
  'sp.master.matrixRule2',
  'sp.master.matrixRule3',
  'sp.master.matrixNever',
  'sp.master.matrixSeparate',
  'sp.master.matrixDoorRule',
  'sp.master.matrixDoorValue',
  'sp.master.repackLabel.minSupportRatioPct',
  'sp.master.repackLabel.maxCenterOffsetPct',
  'sp.master.repackLabel.endWeightPassPct',
  'sp.master.repackLabel.endWeightTolPct',
  'sp.master.repackLabel.cogXPassPct',
  'sp.master.repackLabel.cogXTolPct',
  'sp.master.repackLabel.cogYPassPct',
  'sp.master.repackLabel.cogYTolPct',
  'sp.master.repackLabel.maxRepackRounds',
  'sp.master.colDestination',
  'sp.master.colShippingLine',
  'sp.master.colVgmOverride',
  'sp.master.colAllowCoLoad',
  'sp.master.colAllowAboveRack',
  'sp.master.colWoodNotice',
  'sp.master.oceanDefaultVgm',
  'sp.master.allowed',
  'sp.master.forbidden',
  'sp.master.p2RackTitle',
  'sp.master.p2RackAllowAbove',
  'sp.master.p2RackEngineTitle',
  'sp.master.p2Engine1Label',
  'sp.master.p2Engine1Text',
  'sp.master.p2Engine2Label',
  'sp.master.p2Engine2Text',
  'sp.master.p2Engine3Label',
  'sp.master.p2Engine3Text',
  'sp.master.p2Engine4Label',
  'sp.master.p2Engine4Text',
  'sp.master.pkgPlan1Name',
  'sp.master.pkgPlan2Name',
  'sp.master.pkgPlan3Name',
  'sp.master.pkgPlan1Box',
  'sp.master.pkgPlan2Box',
  'sp.master.pkgPlan3Box',
  'sp.master.pkgPlan1Pcs',
  'sp.master.pkgPlan2Pcs',
  'sp.master.pkgPlan3Pcs',
  'sp.master.pkgPlan1Cost',
  'sp.master.pkgPlan2Cost',
  'sp.master.pkgPlan3Cost',
  'sp.master.pkgRecommended',
  'sp.master.pkgBoxType',
  'sp.master.pkgPackCount',
  'sp.master.pkgUnitCost',
  'sp.master.pkgApprovalFlow',
];

const extractParams = (s: string): string[] => {
  const set = new Set<string>();
  for (const m of s.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) set.add(m[1]);
  return [...set];
};

function sampleParams(template: string): Record<string, string> {
  return Object.fromEntries(extractParams(template).map((p) => [p, 'X']));
}

const translationCallPattern = /\bt\(\s*(['"])(sp\.[^'"]+)\1/g;

function extractStaticKeys(source: string): string[] {
  const keys: string[] = [];
  for (const match of source.matchAll(translationCallPattern)) keys.push(match[2]);
  return keys;
}

afterEach(() => {
  setLocale('en');
  vi.restoreAllMocks();
});

describe('D-6 English UI copy migration', () => {
  it('removes hardcoded CJK from the migrated component/toolbar/admin/master/API sources', () => {
    for (const [name, source] of Object.entries(MIGRATED_SOURCES)) {
      expect(source, `${name} still contains hardcoded CJK`).not.toMatch(cjkPattern);
    }
  });

  it('keeps the English workbench presentation wired to the localization helpers', () => {
    expect(extractStaticKeys(SmartPackViewportSource)).toEqual(
      expect.arrayContaining([
        'sp.workbench.view3d',
        'sp.workbench.viewSide',
        'sp.workbench.viewTop',
        'sp.workbench.viewPlan',
        'sp.workbench.viewSwitchLabel',
        'sp.workbench.simExit',
        'sp.workbench.simStart',
        'sp.workbench.undoButton',
        'sp.workbench.redoButton',
        'sp.workbench.rotate90WithKey',
        'sp.workbench.moveToDockWithKey',
        'sp.workbench.syncingViewport',
      ]),
    );
    expect(extractStaticKeys(ViewportOverlaySource)).toEqual(
      expect.arrayContaining([
        'sp.workbench.colorBearingLabel',
        'sp.workbench.colorHazmatLabel',
        'sp.workbench.colorWeightLabel',
      ]),
    );
    expect(extractStaticKeys(SmartPackAppSource)).toEqual(
      expect.arrayContaining([
        'sp.shell.mainNavAria',
        'sp.shell.brandFilterAria',
        'sp.shell.accountLoadFailed',
        'sp.shell.reload',
        'sp.shell.switchLocale',
      ]),
    );
    expect(extractStaticKeys(CsvImportModalSource)).toEqual(
      expect.arrayContaining(['sp.csv.modalTitle', 'sp.csv.startImport', 'sp.csv.downloadTemplate']),
    );
    expect(extractStaticKeys(OrderFormModalSource)).toEqual(
      expect.arrayContaining(['sp.orders.orderModalTitleCreate', 'sp.orders.fieldOrderNo']),
    );
    expect(extractStaticKeys(UnitFormModalSource)).toEqual(
      expect.arrayContaining(['sp.orders.unitModalTitle', 'sp.orders.bearingOptionA']),
    );
    expect(extractStaticKeys(PlanVersionsModalSource)).toEqual(
      expect.arrayContaining(['sp.versions.title', 'sp.versions.rollbackButton']),
    );
    expect(extractStaticKeys(AdminSystemPageSource)).toEqual(
      expect.arrayContaining(['sp.admin.title', 'sp.admin.usersTitle', 'sp.admin.resetPasswordTitle']),
    );
    expect(extractStaticKeys(IntegrationAndSystemPageSource)).toEqual(
      expect.arrayContaining(['sp.integration.title', 'sp.integration.colDiffReason']),
    );
    expect(extractStaticKeys(MasterDataPageSource)).toEqual(
      expect.arrayContaining(['sp.master.tabsLabel', 'sp.master.rulesTitle', 'sp.master.pkgApprovalFlow']),
    );
    expect(smartpackHelperSource).toContain('localizeCheckLabel');
    expect(smartpackHelperSource).toContain('localizeCheckActualText');
    expect(smartpackHelperSource).toContain('localizeCheckThresholdText');
    expect(smartpackHelperSource).toContain('localizeBraceSuggestion');
    expect(smartpackHelperSource).toContain('localizeBraceNote');
    expect(smartpackHelperSource).toContain('localizeBearingStopName');

    // The workbench page renders the localized labels/actuals/suggestions instead of raw engine text.
    expect(Workbench3DPageSource).toContain('localizeCheckLabel(item, locale)');
    expect(Workbench3DPageSource).toContain('localizeCheckActualText(item, locale)');
    expect(Workbench3DPageSource).toContain('localizeBraceSuggestion(suggestion, locale)');
    expect(Workbench3DPageSource).toContain('localizeBraceSuggestion(s, locale)');
    expect(Workbench3DPageSource).toContain('localizeBraceNote(p.braceNote, locale)');
    expect(Workbench3DPageSource).toContain("t('sp.workbench.noFeasiblePlanDetail')");
    expect(PaletteSource).toContain('localizeBearingStopName(s.id, name, locale)');
    expect(PlanDiagramSource).toContain('localizeBearingStopName(s.id, customers.get(s.customerId) ?? s.name, locale)');
  });

  it('defines every D-6 key in both dictionaries and keeps English free of CJK and unresolved placeholders', () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const key of D6_KEYS) {
      expect(en, `${key} missing from en`).toHaveProperty(key);
      expect(zh, `${key} missing from zh`).toHaveProperty(key);
      expect(t(key, undefined, 'en'), `${key} en should not fall back to raw key`).not.toBe(key);
      expect(t(key, undefined, 'zh'), `${key} zh should not fall back to raw key`).not.toBe(key);

      const enParams = sampleParams(en[key]);
      const zhParams = sampleParams(zh[key]);
      const enCopy = t(key, enParams, 'en');
      const zhCopy = t(key, zhParams, 'zh');
      expect(enCopy, `${key} en has unresolved placeholders`).not.toMatch(unresolvedPlaceholderPattern);
      expect(zhCopy, `${key} zh has unresolved placeholders`).not.toMatch(unresolvedPlaceholderPattern);

      if (key !== 'sp.shell.switchLocale') {
        expect(enCopy, `${key} en should not contain CJK`).not.toMatch(cjkPattern);
      }
    }

    // The only English dictionary entry allowed to contain CJK is the language endonym on the switch button.
    expect(t('sp.shell.switchLocale', undefined, 'en')).toBe('中文');
    expect(t('sp.shell.switchLocale', undefined, 'zh')).toBe('EN');
  });

  it('keeps every D-6 key referenced by the migrated sources or the check localization helper', () => {
    const combined = [
      ...Object.values(MIGRATED_SOURCES),
      smartpackHelperSource,
      Workbench3DPageSource,
    ].join('\n');
    for (const key of D6_KEYS) {
      if (key.startsWith('sp.brandShort.')) {
        expect(combined).toContain('sp.brandShort.');
        continue;
      }
      expect(combined, `${key} is not referenced by any migrated source`).toContain(key);
    }
    // Dynamic template keys used by the migrated pages must exist in both dictionaries.
    for (const role of ['BIZ_ADMIN', 'LOAD_PLANNER', 'PACK_ENG', 'OPERATOR'] as const) {
      expect(en[`sp.role.${role}` as MessageKey]).toBeTruthy();
      expect(zh[`sp.role.${role}` as MessageKey]).toBeTruthy();
    }
    for (const brand of ['ALL', 'GAC_AION', 'GAC_TRUMPCHI'] as const) {
      expect(en[`sp.brand.${brand}` as MessageKey]).toBeTruthy();
      expect(zh[`sp.brand.${brand}` as MessageKey]).toBeTruthy();
      expect(t(`sp.brand.${brand}` as MessageKey, undefined, 'en')).not.toMatch(cjkPattern);
    }
  });

  it('preserves the original Chinese copy for migrated screens', () => {
    expect(t('sp.shell.mainNavAria', undefined, 'zh')).toBe('主工作流导航');
    expect(t('sp.workbench.view3d', undefined, 'zh')).toBe('3D 视图');
    expect(t('sp.workbench.simStart', undefined, 'zh')).toBe('叉车装柜仿真');
    expect(t('sp.workbench.rotate90WithKey', undefined, 'zh')).toBe('旋转 90° (R)');
    expect(t('sp.workbench.colorBearingTitle', undefined, 'zh')).toBe('按货物承重等级 (A/B/C/D) 着色');
    expect(t('sp.csv.modalTitle', undefined, 'zh')).toBe('CSV 批量导入 KD 订单与托盘');
    expect(t('sp.csv.startImport', undefined, 'zh')).toBe('开始导入');
    expect(t('sp.orders.orderModalTitleCreate', undefined, 'zh')).toBe('手工新建 KD 订单');
    expect(t('sp.orders.orderModalTitleEdit', { orderNo: 'F6-1' }, 'zh')).toBe('编辑 KD 订单：F6-1');
    expect(t('sp.orders.fieldEtd', undefined, 'zh')).toBe('计划开船日 (ETD)');
    expect(t('sp.orders.unitDefaultName', undefined, 'zh')).toBe('KD 总成托盘');
    expect(t('sp.versions.title', { planNo: 'SP-1', version: 3 }, 'zh')).toBe(
      '方案版本历史 · SP-1（当前 v3）',
    );
    expect(t('sp.versions.rollbackButton', undefined, 'zh')).toBe('一键回滚');
    expect(t('sp.admin.title', undefined, 'zh')).toBe('系统管理、账号权限与运行阈值');
    expect(t('sp.admin.usersTitle', { count: 2 }, 'zh')).toBe('账号与授权品牌列表（2）');
    expect(t('sp.toast.adminSeedDemoOk', { orders: 4, units: 62, plans: 3 }, 'zh')).toBe(
      '演示数据加载完成：新增订单 4、托盘 62、方案 3',
    );
    expect(t('sp.integration.title', undefined, 'zh')).toBe('接口集成日志、Mock 接入与装柜实绩复盘');
    expect(t('sp.master.rulesTitle', undefined, 'zh')).toBe('通用与海运装载规则');
    expect(t('sp.master.pkgApprovalFlow', undefined, 'zh')).toBe(
      '审批流：工程师提交 → 主管审核 → 包装/物流会签锁定 → 生成 PDA 扫码 SOP 指导书',
    );
  });

  it('renders the migrated English copy through the dictionaries', () => {
    expect(t('sp.workbench.view3d', undefined, 'en')).toBe('3D View');
    expect(t('sp.workbench.viewSide', undefined, 'en')).toBe('Side View');
    expect(t('sp.workbench.viewTop', undefined, 'en')).toBe('Top View');
    expect(t('sp.workbench.viewPlan', undefined, 'en')).toBe('2D Plan');
    expect(t('sp.workbench.simStart', undefined, 'en')).toBe('Forklift Load Simulation');
    expect(t('sp.workbench.rotate90WithKey', undefined, 'en')).toBe('Rotate 90° (R)');
    expect(t('sp.workbench.moveToDockWithKey', undefined, 'en')).toBe('Move to Dock (Del)');
    expect(t('sp.workbench.colorBearingLabel', undefined, 'en')).toBe('Bearing A-D');
    expect(t('sp.workbench.colorHazmatLabel', undefined, 'en')).toBe('Hazmat');
    expect(t('sp.workbench.colorWeightLabel', undefined, 'en')).toBe('Weight heat');
    expect(t('sp.csv.modalTitle', undefined, 'en')).toBe('CSV Batch Import of KD Orders & Pallets');
    expect(t('sp.csv.startImport', undefined, 'en')).toBe('Start Import');
    expect(t('sp.orders.orderModalTitleCreate', undefined, 'en')).toBe('Create KD Order Manually');
    expect(t('sp.orders.orderModalTitleEdit', { orderNo: 'F6-1' }, 'en')).toBe('Edit KD Order: F6-1');
    expect(t('sp.orders.defaultDestCountryName', undefined, 'en')).toBe('Thailand');
    expect(t('sp.orders.unitDefaultName', undefined, 'en')).toBe('KD Assembly Pallet');
    expect(t('sp.versions.metricContainers', { containers: 2, teu: 4, plural: 's' }, 'en')).toBe(
      '2 containers / 4 TEU',
    );
    expect(t('sp.versions.metricContainers', { containers: 1, teu: 2, plural: '' }, 'en')).toBe(
      '1 container / 2 TEU',
    );
    expect(t('sp.versions.metricUnplaced', { count: 3, plural: 's' }, 'en')).toBe('3 pallets unplaced');
    expect(t('sp.admin.usersTitle', { count: 4 }, 'en')).toBe('Users & Brand Access List (4)');
    expect(t('sp.admin.thresholdMaxPallets', { min: 10, max: 1000 }, 'en')).toBe(
      'Max pallets per solve batch (range 10 ~ 1000)',
    );
    expect(t('sp.integration.diffShortLoad', undefined, 'en')).toBe('SHORT_LOAD · Short-loaded');
    expect(t('sp.master.pkgBoxType', { box: 'Box A' }, 'en')).toBe('Box type: Box A');
    expect(t('sp.master.pkgPackCount', { pcs: '12 pcs/carton', rate: '81.2%' }, 'en')).toBe(
      'Capacity: 12 pcs/carton · Fit load rate: 81.2%',
    );
  });
});

describe('D-6 CSV / pallet limit API errors', () => {
  const ROWS_ZH = '单次导入行数（12 行）超过系统上限（10 行），请拆分后导入';
  const FILE_ZH = 'CSV 文件体积超过系统上限（5 MB）';
  const PALLET_ZH = '本批待算托盘数（12 托）超过系统上限（300 托），请分批算柜';

  it('returns English messages that keep the error code and the actual/limit numbers', () => {
    const rows = translateApiError('CSV_ROWS_EXCEEDED', 400, ROWS_ZH, 'en');
    expect(rows).not.toMatch(cjkPattern);
    expect(rows).toContain('CSV_ROWS_EXCEEDED');
    expect(rows).toContain('12');
    expect(rows).toContain('10');
    expect(rows).toContain('limit');

    const file = translateApiError('CSV_FILE_TOO_LARGE', 413, FILE_ZH, 'en');
    expect(file).not.toMatch(cjkPattern);
    expect(file).toContain('CSV_FILE_TOO_LARGE');
    expect(file).toContain('5');

    const pallets = translateApiError('PALLET_LIMIT_EXCEEDED', 400, PALLET_ZH, 'en');
    expect(pallets).not.toMatch(cjkPattern);
    expect(pallets).toContain('PALLET_LIMIT_EXCEEDED');
    expect(pallets).toContain('12');
    expect(pallets).toContain('300');
  });

  it('preserves the original Chinese server wording for the same errors', () => {
    expect(translateApiError('CSV_ROWS_EXCEEDED', 400, ROWS_ZH, 'zh')).toBe(ROWS_ZH);
    expect(translateApiError('CSV_FILE_TOO_LARGE', 413, FILE_ZH, 'zh')).toBe(FILE_ZH);
    expect(translateApiError('PALLET_LIMIT_EXCEEDED', 400, PALLET_ZH, 'zh')).toBe(PALLET_ZH);
  });

  it('reads limits from structured details when present and falls back to generic keys without numbers', () => {
    const rows = translateApiError('CSV_ROWS_EXCEEDED', 400, undefined, 'en', {
      rowCount: 45,
      maxRows: 30,
    });
    expect(rows).toContain('45');
    expect(rows).toContain('30');
    expect(rows).not.toMatch(cjkPattern);

    const file = translateApiError('CSV_FILE_TOO_LARGE', 413, '', 'en', { maxCsvFileMb: 8 });
    expect(file).toContain('8');
    expect(file).not.toMatch(cjkPattern);

    const pallets = translateApiError('PALLET_LIMIT_EXCEEDED', 400, '', 'en', {
      unitCount: 420,
      maxPalletsPerSolve: 300,
    });
    expect(pallets).toContain('420');
    expect(pallets).toContain('300');
    expect(pallets).not.toMatch(cjkPattern);

    for (const [code, status] of [
      ['CSV_ROWS_EXCEEDED', 400],
      ['CSV_FILE_TOO_LARGE', 413],
      ['PALLET_LIMIT_EXCEEDED', 400],
    ] as const) {
      const generic = translateApiError(code, status, '', 'en');
      expect(generic).not.toBe(code);
      expect(generic).not.toMatch(cjkPattern);
      expect(generic).toContain(code);
      const zhGeneric = translateApiError(code, status, '', 'zh');
      expect(zhGeneric).toMatch(cjkPattern);
    }
  });

  it('surfaces the localized message through requestJson ApiError for HTTP error responses', async () => {
    const originalFetch = globalThis.fetch;
    const jsonResponse = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    try {
      setLocale('en');
      expect(getLocale()).toBe('en');
      const cases: Array<{ status: number; code: string; message: string; needles: string[] }> = [
        {
          status: 400,
          code: 'CSV_ROWS_EXCEEDED',
          message: ROWS_ZH,
          needles: ['CSV_ROWS_EXCEEDED', '12', '10'],
        },
        {
          status: 413,
          code: 'CSV_FILE_TOO_LARGE',
          message: FILE_ZH,
          needles: ['CSV_FILE_TOO_LARGE', '5'],
        },
        {
          status: 400,
          code: 'PALLET_LIMIT_EXCEEDED',
          message: PALLET_ZH,
          needles: ['PALLET_LIMIT_EXCEEDED', '12', '300'],
        },
      ];
      for (const tc of cases) {
        globalThis.fetch = vi.fn(async () =>
          jsonResponse(tc.status, { error: { code: tc.code, message: tc.message } }),
        ) as unknown as typeof fetch;
        let caught: unknown;
        try {
          await requestJson('/orders/import-csv', { method: 'POST', body: new FormData() });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ApiError);
        const apiErr = caught as ApiError;
        expect(apiErr.code).toBe(tc.code);
        expect(apiErr.message).not.toMatch(cjkPattern);
        for (const needle of tc.needles) expect(apiErr.message).toContain(needle);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('D-6 workbench check presentation helpers', () => {
  const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;

  function makePlacement(overrides: Partial<Placement3D> = {}): Placement3D {
    return {
      unitId: 'u-1',
      unitCode: 'PLT-1',
      unitName: 'Test Pallet',
      partSummary: 'Part',
      orderId: 'ord-1',
      orderNo: 'ORD-1',
      loadStepNo: 1,
      posXMm: 100,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 900,
      rotated90: false,
      layerNo: 1,
      grossWeightKg: 4000,
      bearingLevel: 'A',
      isHazmat: false,
      ...overrides,
    };
  }

  function makeCheck(overrides: Partial<SmartPackCheckItemView> & { code: string }): SmartPackCheckItemView {
    return {
      label: '标签',
      actualText: '实测值',
      thresholdText: '阈值',
      ...overrides,
    };
  }

  it('localizes every engine check label/actual/threshold to English without CJK and keeps zh raw', () => {
    const evalRes = evaluateContainer(
      [makePlacement()],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      50,
      { hazmatMixMode: DEFAULT_STRATEGY.hazmatMixMode, allowOrderMerge: false },
    );
    const items = evalRes.checks.items;
    expect(items.length).toBeGreaterThan(5);
    expect(items.some((i) => i.code === 'VGM')).toBe(true);
    expect(items.some((i) => i.code === 'FLOOR_LOAD')).toBe(true);
    expect(items.some((i) => i.code === 'HAZMAT')).toBe(true);
    expect(items.some((i) => i.code === 'CO_LOAD')).toBe(true);
    expect(items.some((i) => i.code === 'TAIL_DIFF')).toBe(true);

    for (const item of items) {
      expect(localizeCheckLabel(item, 'en'), `${item.code} label en`).not.toMatch(cjkPattern);
      expect(localizeCheckActualText(item, 'en'), `${item.code} actual en`).not.toMatch(cjkPattern);
      expect(localizeCheckThresholdText(item, 'en'), `${item.code} threshold en`).not.toMatch(cjkPattern);
      expect(localizeCheckLabel(item, 'zh')).toBe(item.label);
      expect(localizeCheckActualText(item, 'zh')).toBe(item.actualText);
      expect(localizeCheckThresholdText(item, 'zh')).toBe(item.thresholdText);
    }

    const floor = items.find((i) => i.code === 'FLOOR_LOAD')!;
    expect(localizeCheckLabel(floor, 'en')).toBe('Floor Load');
    expect(localizeCheckThresholdText(floor, 'en')).toBe('≤ 4,500 kg/m');

    const hazmat = items.find((i) => i.code === 'HAZMAT')!;
    expect(localizeCheckLabel(hazmat, 'en')).toBe('Hazmat (IMDG)');
    expect(localizeCheckActualText(hazmat, 'en')).toBe('No hazmat');

    const coLoad = items.find((i) => i.code === 'CO_LOAD')!;
    expect(localizeCheckLabel(coLoad, 'en')).toBe('Co-load / Segregation');
    expect(localizeCheckActualText(coLoad, 'en')).toBe('Single-order container');
    expect(localizeCheckThresholdText(coLoad, 'en')).toContain('≤ 1 order/container');

    const endWeight = items.find((i) => i.code === 'END_WEIGHT')!;
    expect(localizeCheckLabel(endWeight, 'en')).toBe('Axial End Weight Ratio (3 Segments)');
    expect(localizeCheckThresholdText(endWeight, 'en')).toContain('pass');
    expect(localizeCheckThresholdText(endWeight, 'en')).toContain('tolerate');

    const axle = items.find((i) => i.code === 'AXLE')!;
    expect(localizeCheckLabel(axle, 'en')).toBe('Axle Load');
    expect(localizeCheckThresholdText(axle, 'en')).toMatch(/hard constraint|warning/);

    const tailDiff = items.find((i) => i.code === 'TAIL_DIFF')!;
    expect(localizeCheckLabel(tailDiff, 'en')).toBe('Deviation from Average Load');
    expect(localizeCheckThresholdText(tailDiff, 'en')).toContain('-10pp');
  });

  it('localizes CO_LOAD mixed orders, HAZMAT matrix conflicts and stale-plan checks', () => {
    const mixed = makeCheck({
      code: 'CO_LOAD',
      actualText: '混装 3 笔订单',
      actualValue: 3,
      thresholdText: '方案策略禁止跨订单拼柜 (≤ 1 单/柜)',
      thresholdValue: { maxOrders: 1, rule: 'STRATEGY_NO_ORDER_MERGE' },
    });
    expect(localizeCheckActualText(mixed, 'en')).toBe('3 orders co-loaded');
    expect(localizeCheckThresholdText(mixed, 'en')).toContain('strategy');
    expect(localizeCheckActualText(mixed, 'zh')).toBe(mixed.actualText);

    const mixForbidden = makeCheck({
      code: 'HAZMAT',
      actualText: '危险品与普货混装',
      actualValue: 'MIX_FORBIDDEN',
      thresholdText: '危险品独立装柜，严禁与普货混装、靠门且严禁被压',
      thresholdValue: 'HAZMAT_ISOLATED',
    });
    expect(localizeCheckActualText(mixForbidden, 'en')).toBe('Hazmat mixed with general cargo');
    expect(localizeCheckThresholdText(mixForbidden, 'en')).toContain('dedicated container');

    const matrix = makeCheck({
      code: 'HAZMAT',
      actualText: '危规矩阵禁止同柜：3+9',
      actualValue: [
        { rule: 'never', classes: '3+9', requiredSeparationMm: null, actualSeparationMm: null },
        {
          rule: 'separate',
          classes: '8+9',
          requiredSeparationMm: 500,
          actualSeparationMm: 320,
        },
      ],
      thresholdText: '靠门可见且严禁被压',
      thresholdValue: 'DOOR_VISIBLE_NO_CRUSH',
    });
    const matrixEn = localizeCheckActualText(matrix, 'en');
    expect(matrixEn).not.toMatch(cjkPattern);
    expect(matrixEn).toContain('3+9');
    expect(matrixEn).toContain('8+9');
    expect(matrixEn).toContain('500');
    expect(matrixEn).toContain('320');

    const stale = makeCheck({
      code: 'STALE_PLAN_INPUTS',
      label: '方案输入已过期',
      actualText: '当前输入与方案快照不一致：VGM',
      thresholdText: '与当前规则输入一致',
    });
    expect(localizeCheckLabel(stale, 'en')).toBe('Stale plan inputs');
    expect(localizeCheckActualText(stale, 'en')).not.toMatch(cjkPattern);
    expect(localizeCheckThresholdText(stale, 'en')).not.toMatch(cjkPattern);
    expect(localizeCheckLabel(stale, 'zh')).toBe('方案输入已过期');

    const unknown = makeCheck({ code: 'CUSTOM_CHECK', label: '自定义检查', actualText: '1' });
    expect(localizeCheckLabel(unknown, 'en')).toBe('Hard constraint');
    expect(localizeCheckLabel(unknown, 'zh')).toBe('自定义检查');
  });

  it('localizes engine brace suggestions and hazmat brace notes without CJK in English', () => {
    const evalRes = evaluateContainer(
      [makePlacement()],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      50,
      { hazmatMixMode: DEFAULT_STRATEGY.hazmatMixMode, allowOrderMerge: false },
    );
    const suggestions = evalRes.checks.braceSuggestions;
    expect(suggestions.length).toBeGreaterThan(0);
    for (const suggestion of suggestions) {
      const en = localizeBraceSuggestion(suggestion, 'en');
      // The seeded IPPC wood notice is tenant data and passes through unchanged; engine-generated
      // gap/hazmat tips must be fully English.
      if (/^横向存在|^柜门尾端留白|^含危险品：/.test(suggestion)) {
        expect(en, suggestion).not.toMatch(cjkPattern);
      }
      expect(localizeBraceSuggestion(suggestion, 'zh')).toBe(suggestion);
    }
    const sideGap = suggestions.find((s) => s.startsWith('横向存在'));
    if (sideGap) {
      const mm = sideGap.match(/(\d+)mm/)![1];
      const en = localizeBraceSuggestion(sideGap, 'en');
      expect(en).toContain(mm);
      expect(en).toMatch(/Side gap/);
    }
    const doorGap = suggestions.find((s) => s.startsWith('柜门尾端留白'));
    if (doorGap) {
      const mm = doorGap.match(/(\d+)mm/)![1];
      const en = localizeBraceSuggestion(doorGap, 'en');
      expect(en).toContain(mm);
      expect(en).toMatch(/Door-end gap/);
    }

    expect(localizeBraceSuggestion('含危险品：柜门内侧需粘贴 IMDG 警示标牌并确保开箱优先查验通道', 'en')).toBe(
      'Hazmat present: affix IMDG warning placards inside the door and keep the opening inspection lane clear first',
    );
    expect(localizeBraceSuggestion('木质托盘须加盖 IPPC 熏蒸标识', 'en')).toBe('木质托盘须加盖 IPPC 熏蒸标识');

    const note = '危险品靠门区隔离，严禁上方压货';
    expect(localizeBraceNote(note, 'en')).toBe(
      'Keep hazmat isolated at the door zone; never stack cargo on top',
    );
    expect(localizeBraceNote(note, 'en')).not.toMatch(cjkPattern);
    expect(localizeBraceNote(note, 'zh')).toBe(note);
    expect(localizeBraceNote(undefined, 'en')).toBeUndefined();
  });

  it('localizes the KD bearing-stop legend in English while keeping Chinese unchanged', () => {
    const plan = createEmptyPlan('eu-rigid-18');
    const stops = [
      { level: 'A', id: 'stop-A', name: 'A · 只能放底', color: '#1e40af' },
      { level: 'B', id: 'stop-B', name: 'B · 可放底', color: '#0284c7' },
      { level: 'C', id: 'stop-C', name: 'C · 可叠放', color: '#15803d' },
      { level: 'D', id: 'stop-D', name: 'D · 必须顶层', color: '#f59e0b' },
    ];
    plan.customers = stops.map((s) => ({ id: `cust-${s.level}`, name: s.name, color: s.color }));
    plan.stops = stops.map((s) => ({
      id: s.id,
      name: s.name,
      customerId: `cust-${s.level}`,
      sequence: 1,
      distanceKm: 0,
    }));
    const ctx = colorContext(plan, [], 'stop');

    const enLabels = legendEntries(plan, [], ctx, 'en').map((e) => e.label);
    expect(enLabels).toEqual([
      '1 · A · Bottom only',
      '1 · B · Bottom allowed',
      '1 · C · Stackable',
      '1 · D · Top layer only',
    ]);
    for (const label of enLabels) expect(label).not.toMatch(cjkPattern);

    const zhLabels = legendEntries(plan, [], ctx, 'zh').map((e) => e.label);
    expect(zhLabels).toEqual([
      '1 · A · 只能放底',
      '1 · B · 可放底',
      '1 · C · 可叠放',
      '1 · D · 必须顶层',
    ]);

    // Non-bearing stop ids are not rewritten.
    expect(localizeBearingStopName('stop-1', 'Stop one', 'en')).toBe('Stop one');
    expect(localizeBearingStopName('stop-A', 'A · 只能放底', 'zh')).toBe('A · 只能放底');
  });
});
