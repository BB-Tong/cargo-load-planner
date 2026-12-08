import { beforeEach, describe, expect, it } from 'vitest';
import {
  evaluateContainer,
  reevaluateContainersWithOceanRules,
  resolveOceanDestRuleForContainer,
} from './engine';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from './seedData';
import { useSmartPackStore } from './store';
import type { KdOrder, LoadingPlanCandidate, LoadingUnit, OceanDestRule, SolvedContainer } from './types';

function makeOrder(id: string, orderNo: string, destCountry: string, shippingLine: string): KdOrder {
  return {
    id,
    orderNo,
    orderBatchNo: `OB-${id}`,
    prodBatchNo: `PB-${id}`,
    shipBatchNo: `SB-${id}`,
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry,
    destCountryName: destCountry,
    shippingLine,
    vehicleModel: 'AION Y',
    setQty: 10,
    etdDate: '2026-12-30',
    planStatus: 'CANDIDATE',
    version: 1,
  };
}

function makeUnit(id: string, order: KdOrder, grossWeightKg: number, lengthMm = 5000): LoadingUnit {
  return {
    id,
    orderId: order.id,
    orderNo: order.orderNo,
    unitCode: `PLT-${id}`,
    unitName: `Pallet ${id}`,
    partSummary: 'Part',
    lengthMm,
    widthMm: 1000,
    heightMm: 900,
    grossWeightKg,
    bearingLevel: 'A',
    bearingSource: 'MANUAL',
    allowYaw90: true,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat: false,
    isIrregular: false,
    planStatus: 'UNPLANNED',
  };
}

describe('browser per-container ocean rule resolution across store and viewport (R2-P1-3)', () => {
  const customOceanRules: OceanDestRule[] = [
    {
      id: 'rule-sa-wildcard',
      destCountry: 'SA',
      destCountryName: '沙特阿拉伯',
      shippingLine: '*',
      containerCode: '*',
      maxVgmOverrideKg: 28000,
      maxCogEccentricMm: 600,
      allowCoLoad: true,
      allowAboveRack: true,
      ippcWoodNotice: '',
    },
    {
      id: 'rule-it-cosco-20gp',
      destCountry: 'IT',
      destCountryName: '意大利',
      shippingLine: 'COSCO',
      containerCode: '20GP',
      maxVgmOverrideKg: 14500,
      maxCogEccentricMm: 500,
      allowCoLoad: true,
      allowAboveRack: true,
      ippcWoodNotice: 'ISPM15',
    },
    {
      id: 'rule-it-msk-40hc',
      destCountry: 'IT',
      destCountryName: '意大利',
      shippingLine: 'MSK',
      containerCode: '40HQ',
      maxVgmOverrideKg: 21000,
      maxCogEccentricMm: 500,
      allowCoLoad: true,
      allowAboveRack: true,
      ippcWoodNotice: 'ISPM15',
    },
  ];

  beforeEach(() => {
    useSmartPackStore.getState().clearAuthScope();
  });

  it('resolves strictest per-container rules in viewport helper, store edits and container-type changes', () => {
    const saOrder = makeOrder('ord-sa', 'ORD-SA', 'SA', '*');
    const itCoscoOrder = makeOrder('ord-it-cosco', 'ORD-IT-C', 'IT', 'COSCO');
    const itMskOrder = makeOrder('ord-it-msk', 'ORD-IT-M', 'IT', 'MSK');
    const orders = [saOrder, itCoscoOrder, itMskOrder];

    const uSa = makeUnit('u-sa', saOrder, 18000, 5000);
    const uItCosco = makeUnit('u-it-c', itCoscoOrder, 13000, 5000); // 13000 + 2230 = 15230 > 14500 on 20GP -> FAIL
    const uItMsk = makeUnit('u-it-m', itMskOrder, 16000, 5000); // 16000 + 3900 = 19900 <= 21000 on 40HQ -> PASS
    const uItMskExtra = makeUnit('u-it-m2', itMskOrder, 2000, 2000); // adding pushes 40HQ to 21900 > 21000 -> FAIL!
    const allUnits = [uSa, uItCosco, uItMsk, uItMskExtra];

    const makeCtn = (id: string, seq: number, code: string, u: LoadingUnit, posXMm: number): SolvedContainer => ({
      id,
      planId: 'plan-parity',
      orderId: u.orderId,
      orderNo: u.orderNo,
      virtualCtnNo: null,
      containerSeq: seq,
      containerCode: code,
      status: 'WAIT_OP',
      hasHazmat: false,
      unitCount: 1,
      volumeLoadPct: 30,
      usedVolumeM3: 10,
      cargoWeightKg: u.grossWeightKg,
      placements: [
        {
          unitId: u.id,
          unitCode: u.unitCode,
          unitName: u.unitName,
          partSummary: u.partSummary,
          orderId: u.orderId,
          orderNo: u.orderNo,
          posXMm,
          posYMm: 676,
          posZMm: 0,
          sizeXMm: u.lengthMm,
          sizeYMm: u.widthMm,
          sizeZMm: u.heightMm,
          grossWeightKg: u.grossWeightKg,
          bearingLevel: 'A',
          isHazmat: false,
          rotated90: false,
          layerNo: 1,
          loadStepNo: 1,
          pinned: false,
        },
      ],
      checks: {
        triState: 'PASS',
        cogXMm: posXMm + 600,
        cogYMm: 1176,
        cogZMm: 450,
        cogXOffsetPct: 0,
        cogYOffsetPct: 0,
        segmentSharesPct: [33, 34, 33],
        maxEndSharePct: 34,
        floorPeakKgPerM: 1000,
        dunnageEstKg: 10,
        vgmWeightKg: 20000,
        vgmLimitKg: 30480,
        highwayAxleRatioPct: 50,
        maxVoidGapMm: 0,
        braceSuggestions: [],
        items: [],
      },
    });

    const baseContainers: SolvedContainer[] = [
      makeCtn('ctn-1', 1, '40HQ', uSa, 3516),
      makeCtn('ctn-2', 2, '20GP', uItCosco, 449),
      makeCtn('ctn-3', 3, '40HQ', uItMsk, 3516),
    ];

    const plan: LoadingPlanCandidate = {
      id: 'plan-parity',
      planNo: 'PLAN-PARITY-01',
      taskNo: 'TASK-PARITY',
      brandCode: 'GAC_AION',
      kdMode: 'SKD',
      destCountry: 'SA',
      orderIds: orders.map((o) => o.id),
      orderNos: orders.map((o) => o.orderNo),
      candidateIdx: 1,
      strategyCode: 'MIN_TEU',
      strategyLabel: '最少当量',
      isRecommended: true,
      vetoFlag: false,
      planStatus: 'CANDIDATE',
      totalContainers: 3,
      totalTeu: 5,
      weightedLoadPct: 30,
      minCtnLoadPct: 30,
      totalCargoKg: 47000,
      unplacedCount: 0,
      unplacedUnitIds: [],
      version: 1,
      currentVersionNo: 1,
      strategySnapshot: DEFAULT_STRATEGY,
      ruleHits: [],
      createdAt: '2026-12-08T00:00:00Z',
      containers: baseContainers,
    };

    const viewportResult = reevaluateContainersWithOceanRules({
      containers: baseContainers,
      containerSpecs: SEED_CONTAINERS,
      orders,
      oceanRules: customOceanRules,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      fallbackDestCountry: plan.destCountry,
    });
    const getVgmStatus = (c: SolvedContainer) => c.checks.items.find((i) => i.code === 'VGM')?.status;
    expect(viewportResult.map((c) => c.checks.vgmLimitKg)).toEqual([28000, 14500, 21000]);
    expect(viewportResult.map(getVgmStatus)).toEqual(['PASS', 'FAIL', 'PASS']);

    useSmartPackStore.setState({
      containers: SEED_CONTAINERS,
      orders,
      units: allUnits,
      oceanRules: customOceanRules,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      plans: [plan],
      activePlanId: plan.id,
      editorDraft: {
        planId: plan.id,
        baseVersion: 1,
        activeContainerId: 'ctn-2',
        containers: baseContainers,
        removedUnits: [uItMskExtra],
        selectedUnitId: null,
        dirty: false,
      },
    });

    // Store drag move on ctn-2 retains COSCO/20GP rule -> 14500 FAIL
    useSmartPackStore.getState().updatePlacementInDraft('ctn-2', uItCosco.id, {
      x: 400,
      y: 676,
      z: 0,
      rotated90: false,
    });
    expect(useSmartPackStore.getState().editorDraft!.containers[1].checks.vgmLimitKg).toBe(14500);
    expect(getVgmStatus(useSmartPackStore.getState().editorDraft!.containers[1])).toBe('FAIL');

    // Add unit on ctn-3 keeps MSK/40HQ rule -> 21000 FAIL once 21900 > 21000
    useSmartPackStore.getState().addUnitToDraft('ctn-3', uItMskExtra.id);
    expect(useSmartPackStore.getState().editorDraft!.containers[2].checks.vgmLimitKg).toBe(21000);
    expect(getVgmStatus(useSmartPackStore.getState().editorDraft!.containers[2])).toBe('FAIL');

    // Remove unit restores PASS with 21000
    useSmartPackStore.getState().removeUnitFromDraft('ctn-3', uItMskExtra.id);
    expect(useSmartPackStore.getState().editorDraft!.containers[2].checks.vgmLimitKg).toBe(21000);
    expect(getVgmStatus(useSmartPackStore.getState().editorDraft!.containers[2])).toBe('PASS');

    // Switch ctn-3 from 40HC to 20GP -> resolves to standard 20GP limit 24000 matching evaluateContainer+resolveOceanDestRuleForContainer
    useSmartPackStore.getState().changeDraftContainerType('ctn-3', '20GP');
    const ctn3 = useSmartPackStore.getState().editorDraft!.containers[2];
    const expectedRule = resolveOceanDestRuleForContainer({
      containerCode: '20GP',
      destRules: customOceanRules,
      orders,
      placements: ctn3.placements,
      fallbackOrderId: ctn3.orderId,
      fallbackDestCountry: plan.destCountry,
    });
    const expectedEval = evaluateContainer(
      ctn3.placements,
      SEED_CONTAINERS.find((s) => s.code === '20GP')!,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      expectedRule,
    );
    expect(ctn3.checks.vgmLimitKg).toBe(expectedEval.checks.vgmLimitKg);
    expect(ctn3.checks.triState).toBe(expectedEval.checks.triState);
  });
});
