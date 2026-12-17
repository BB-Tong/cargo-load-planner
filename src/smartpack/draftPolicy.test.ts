import { beforeEach, describe, expect, it } from 'vitest';
import { getHardConstraintFailures, reevaluateContainersWithOceanRules } from './engine';
import {
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from './seedData';
import { useSmartPackStore } from './store';
import type {
  KdOrder,
  LoadingPlanCandidate,
  LoadingStrategy,
  LoadingUnit,
  OceanDestRule,
  SolvedContainer,
} from './types';

function makeOrder(id: string, orderNo: string): KdOrder {
  return {
    id,
    orderNo,
    orderBatchNo: `OB-${id}`,
    prodBatchNo: `PB-${id}`,
    shipBatchNo: `SB-${id}`,
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'KH',
    destCountryName: '柬埔寨',
    shippingLine: 'COSCO',
    vehicleModel: 'AION Y',
    setQty: 1,
    etdDate: '2026-12-30',
    planStatus: 'CANDIDATE',
    version: 1,
  };
}

function makeUnit(id: string, order: KdOrder, isHazmat: boolean): LoadingUnit {
  return {
    id,
    orderId: order.id,
    orderNo: order.orderNo,
    unitCode: `PLT-${id}`,
    unitName: `Pallet ${id}`,
    partSummary: 'Part',
    lengthMm: 1000,
    widthMm: 1000,
    heightMm: 900,
    grossWeightKg: 1000,
    bearingLevel: 'A',
    bearingSource: 'MANUAL',
    allowYaw90: false,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat,
    ...(isHazmat ? { hazmatClass: '9' } : {}),
    isIrregular: false,
    planStatus: 'UNPLANNED',
  };
}

const allowCoLoadRule: OceanDestRule = {
  id: 'rule-policy-wildcard',
  destCountry: '*',
  destCountryName: 'All',
  shippingLine: '*',
  containerCode: '*',
  maxVgmOverrideKg: null,
  maxCogEccentricMm: null,
  allowCoLoad: true,
  allowAboveRack: true,
  ippcWoodNotice: '',
};

function strategy(overrides: Partial<LoadingStrategy>): LoadingStrategy {
  return {
    containerMode: 'MIXED',
    allowedContainerCodes: ['40HQ', '40GP', '20GP'],
    targetMaxLoadPct: 92,
    allowTailDowngrade: true,
    samePartGrouping: 'FLAT',
    allowOrderMerge: false,
    hazmatMixMode: 'CONDITIONAL_DOOR',
    kitCheck: true,
    kitBatchScope: 'ORDER',
    crossPalletSupport: true,
    allowIrregularStack: false,
    ...overrides,
  };
}

describe('3D draft workbench strategy policy feedback (R3-P0-8)', () => {
  beforeEach(() => {
    useSmartPackStore.getState().clearAuthScope();
  });

  const order1 = makeOrder('ord-draft-1', 'ORD-DRAFT-1');
  const order2 = makeOrder('ord-draft-2', 'ORD-DRAFT-2');
  const normalUnit = makeUnit('u-draft-normal', order1, false);
  const hazmatUnit = makeUnit('u-draft-hazmat', order2, true);
  const units = [normalUnit, hazmatUnit];

  const makePlacement = (unit: LoadingUnit, posXMm: number) => ({
    unitId: unit.id,
    unitCode: unit.unitCode,
    unitName: unit.unitName,
    partSummary: unit.partSummary,
    orderId: unit.orderId,
    orderNo: unit.orderNo,
    loadStepNo: 1,
    posXMm,
    posYMm: 676,
    posZMm: 0,
    sizeXMm: 1000,
    sizeYMm: 1000,
    sizeZMm: 900,
    rotated90: false,
    layerNo: 1,
    grossWeightKg: 1000,
    bearingLevel: 'A' as const,
    isHazmat: unit.isHazmat,
    ...(unit.hazmatClass ? { hazmatClass: unit.hazmatClass } : {}),
  });

  const baseChecks = (placements: SolvedContainer['placements'], strategySnapshot: LoadingStrategy) => {
    const evalRes = reevaluateContainersWithOceanRules({
      containers: [
        {
          id: 'ctn-draft-1',
          planId: 'plan-draft-policy',
          orderId: null,
          orderNo: `${order1.orderNo}+${order2.orderNo}`,
          virtualCtnNo: null,
          containerSeq: 1,
          containerCode: '20GP',
          status: 'WAIT_OP',
          hasHazmat: true,
          unitCount: placements.length,
          cargoWeightKg: 2000,
          volumeLoadPct: 6.02,
          usedVolumeM3: 2,
          placements,
          checks: {} as SolvedContainer['checks'],
        },
      ],
      containerSpecs: SEED_CONTAINERS,
      orders: [order1, order2],
      oceanRules: [allowCoLoadRule],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      fallbackDestCountry: 'KH',
      strategySnapshot,
    });
    return evalRes[0].checks;
  };

  const makePlan = (strategySnapshot: LoadingStrategy, placements: SolvedContainer['placements']): LoadingPlanCandidate => ({
    id: 'plan-draft-policy',
    planNo: 'PLAN-DRAFT-POLICY',
    taskNo: 'TASK-DRAFT-POLICY',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'KH',
    orderIds: [order1.id, order2.id],
    orderNos: [order1.orderNo, order2.orderNo],
    candidateIdx: 1,
    strategyCode: 'MIN_TEU',
    strategyLabel: '最少当量',
    isRecommended: true,
    vetoFlag: false,
    planStatus: 'CANDIDATE',
    totalContainers: 1,
    totalTeu: 1,
    weightedLoadPct: 6.02,
    minCtnLoadPct: 6.02,
    totalCargoKg: 2000,
    unplacedCount: 0,
    unplacedUnitIds: [],
    version: 1,
    currentVersionNo: 1,
    strategySnapshot,
    ruleHits: [],
    createdAt: '2026-12-08T00:00:00Z',
    containers: [
      {
        id: 'ctn-draft-1',
        planId: 'plan-draft-policy',
        orderId: null,
        orderNo: `${order1.orderNo}+${order2.orderNo}`,
        virtualCtnNo: null,
        containerSeq: 1,
        containerCode: '20GP',
        status: 'WAIT_OP',
        hasHazmat: true,
        unitCount: placements.length,
        cargoWeightKg: 2000,
        volumeLoadPct: 6.02,
        usedVolumeM3: 2,
        placements,
        checks: baseChecks(placements, strategySnapshot),
      },
    ],
  });

  it('flags mixed hazmat and cross-order containers in store edits and clears under allowed strategy', () => {
    const strictStrategy = strategy({ hazmatMixMode: 'FORBID', allowOrderMerge: false });
    const allowedStrategy = strategy({ hazmatMixMode: 'ALLOW', allowOrderMerge: true });
    const placements = [makePlacement(normalUnit, 1000), makePlacement(hazmatUnit, 4000)];
    const strictPlan = makePlan(strictStrategy, placements);

    useSmartPackStore.setState({
      containers: SEED_CONTAINERS,
      orders: [order1, order2],
      units,
      oceanRules: [allowCoLoadRule],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      plans: [strictPlan],
      activePlanId: strictPlan.id,
      editorDraft: {
        planId: strictPlan.id,
        baseVersion: 1,
        activeContainerId: 'ctn-draft-1',
        containers: strictPlan.containers,
        removedUnits: [],
        selectedUnitId: null,
        dirty: false,
      },
    });

    // Drag move re-evaluates through the plan strategy snapshot: mixed layout shows FAIL feedback.
    useSmartPackStore.getState().updatePlacementInDraft('ctn-draft-1', normalUnit.id, {
      x: 1000,
      y: 676,
      z: 0,
      rotated90: false,
    });
    const strictCtn = useSmartPackStore.getState().editorDraft!.containers[0];
    expect(strictCtn.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('FAIL');
    expect(strictCtn.checks.items.find((i) => i.code === 'CO_LOAD')?.status).toBe('FAIL');
    expect(strictCtn.checks.triState).toBe('FAIL');
    expect(getHardConstraintFailures(strictCtn.checks).map((i) => i.code).sort()).toEqual(['CO_LOAD', 'HAZMAT']);

    // Add unit from another order to a single-order container also surfaces policy FAIL feedback.
    const soloPlan = makePlan(strictStrategy, [makePlacement(normalUnit, 1000)]);
    useSmartPackStore.setState({
      plans: [soloPlan],
      activePlanId: soloPlan.id,
      editorDraft: {
        planId: soloPlan.id,
        baseVersion: 1,
        activeContainerId: 'ctn-draft-1',
        containers: soloPlan.containers,
        removedUnits: [],
        selectedUnitId: null,
        dirty: false,
      },
    });
    useSmartPackStore.getState().addUnitToDraft('ctn-draft-1', hazmatUnit.id);
    const addedCtn = useSmartPackStore.getState().editorDraft!.containers[0];
    expect(getHardConstraintFailures(addedCtn.checks).map((i) => i.code).sort()).toEqual(['CO_LOAD', 'HAZMAT']);

    // Switching the plan strategy snapshot to allow both clears hard-failure feedback.
    const allowedPlan = makePlan(allowedStrategy, placements);
    useSmartPackStore.setState({
      plans: [allowedPlan],
      activePlanId: allowedPlan.id,
      editorDraft: {
        planId: allowedPlan.id,
        baseVersion: 1,
        activeContainerId: 'ctn-draft-1',
        containers: allowedPlan.containers,
        removedUnits: [],
        selectedUnitId: null,
        dirty: false,
      },
    });
    useSmartPackStore.getState().updatePlacementInDraft('ctn-draft-1', normalUnit.id, {
      x: 1000,
      y: 676,
      z: 0,
      rotated90: false,
    });
    const allowedCtn = useSmartPackStore.getState().editorDraft!.containers[0];
    expect(allowedCtn.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');
    expect(getHardConstraintFailures(allowedCtn.checks)).toHaveLength(0);
  });
});
