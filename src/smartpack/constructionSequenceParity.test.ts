import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { loadingSequence } from '../sim/sequence';
import { buildContainerStepsCsv, sequencePlacementsWithSteps } from './engine';
import { sequencedContainerPlacements } from './pages/Workbench3DPage';
import { extractDraftFromPlannerPlan, smartpackToPlannerPlan } from './plannerBridge';
import { DEFAULT_STRATEGY, SEED_CONTAINERS, SEED_LOADING_RULE, SEED_REPACK_CONFIG } from './seedData';
import type {
  BearingLevel,
  ContainerCheckReport,
  LoadingPlanCandidate,
  LoadingUnit,
  Placement3D,
  SolvedContainer,
} from './types';

const ORDER_ID = 'ord-seq';
const ORDER_NO = 'ORD-SEQ';
const PLAN_ID = 'plan-seq';

function makeUnit(id: string, overrides: Partial<LoadingUnit> = {}): LoadingUnit {
  return {
    id,
    orderId: ORDER_ID,
    orderNo: ORDER_NO,
    unitCode: `PLT-${id}`,
    unitName: `Pallet ${id}`,
    partSummary: 'Part',
    lengthMm: 1000,
    widthMm: 1000,
    heightMm: 1000,
    grossWeightKg: 500,
    bearingLevel: 'A',
    bearingSource: 'MANUAL',
    allowYaw90: false,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat: false,
    isIrregular: false,
    planStatus: 'UNPLANNED',
    ...overrides,
  };
}

function makePlacement(unit: LoadingUnit, pos: { x: number; y: number; z: number }): Placement3D {
  return {
    unitId: unit.id,
    unitCode: unit.unitCode,
    unitName: unit.unitName,
    partSummary: unit.partSummary,
    orderId: unit.orderId,
    orderNo: unit.orderNo,
    loadStepNo: 0,
    posXMm: pos.x,
    posYMm: pos.y,
    posZMm: pos.z,
    sizeXMm: unit.lengthMm,
    sizeYMm: unit.widthMm,
    sizeZMm: unit.heightMm,
    rotated90: false,
    layerNo: pos.z < 20 ? 1 : pos.z < 1150 ? 2 : 3,
    grossWeightKg: unit.grossWeightKg,
    bearingLevel: unit.bearingLevel,
    ...(unit.maxLoadOnTopKg !== undefined ? { maxLoadOnTopKg: unit.maxLoadOnTopKg } : {}),
    isHazmat: unit.isHazmat,
  };
}

const EMPTY_CHECKS: ContainerCheckReport = {
  triState: 'PASS',
  cogXMm: 0,
  cogYMm: 0,
  cogZMm: 0,
  cogXOffsetPct: 0,
  cogYOffsetPct: 0,
  segmentSharesPct: [33, 34, 33],
  maxEndSharePct: 34,
  floorPeakKgPerM: 1000,
  dunnageEstKg: 0,
  vgmWeightKg: 0,
  vgmLimitKg: 30000,
  highwayAxleRatioPct: 50,
  maxVoidGapMm: 0,
  braceSuggestions: [],
  items: [],
};

function makeContainer(placements: Placement3D[], id = 'ctn-seq'): SolvedContainer {
  return {
    id,
    planId: PLAN_ID,
    orderId: ORDER_ID,
    orderNo: ORDER_NO,
    virtualCtnNo: null,
    containerSeq: 1,
    containerCode: '20GP',
    status: 'WAIT_OP',
    hasHazmat: false,
    unitCount: placements.length,
    cargoWeightKg: placements.reduce((sum, p) => sum + p.grossWeightKg, 0),
    volumeLoadPct: 50,
    usedVolumeM3: 10,
    placements,
    checks: EMPTY_CHECKS,
  };
}

function makePlan(container: SolvedContainer): LoadingPlanCandidate {
  return {
    id: PLAN_ID,
    planNo: 'PLAN-SEQ-01',
    taskNo: 'TASK-SEQ',
    orderIds: [ORDER_ID],
    orderNos: [ORDER_NO],
    candidateIdx: 1,
    strategyCode: 'MIN_TEU',
    strategyLabel: '最少柜数',
    isRecommended: true,
    vetoFlag: false,
    planStatus: 'CANDIDATE',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'SA',
    totalContainers: 1,
    totalTeu: 1,
    weightedLoadPct: 50,
    minCtnLoadPct: 50,
    totalCargoKg: 1500,
    unplacedCount: 0,
    unplacedUnitIds: [],
    containers: [container],
    ruleHits: [],
    strategySnapshot: DEFAULT_STRATEGY,
    createdAt: '2026-12-17T00:00:00Z',
    version: 1,
    currentVersionNo: 1,
  };
}

function csvPlacementRows(content: string): string[][] {
  const parsed = Papa.parse<string[]>(content.replace(/^﻿/, ''), { skipEmptyLines: false });
  return parsed.data.slice(4).filter((row) => /^\d+$/.test(row[0] ?? ''));
}

interface Scenario {
  name: string;
  units: LoadingUnit[];
  placements: Placement3D[];
  expectedUnitIds: string[];
  expectedLayers: number[];
}

function cantileverScenario(): Scenario {
  const lower = makeUnit('lower', { bearingLevel: 'A', maxLoadOnTopKg: 1000 });
  const upper = makeUnit('upper', { bearingLevel: 'B', maxLoadOnTopKg: 0, grossWeightKg: 600 });
  return {
    name: 'single-pallet cantilever',
    units: [lower, upper],
    // Upper overhangs toward the door (X=1800) and sits on lower deeper in the bay (X=2000).
    placements: [
      makePlacement(upper, { x: 1800, y: 0, z: 1000 }),
      makePlacement(lower, { x: 2000, y: 0, z: 0 }),
    ],
    expectedUnitIds: ['lower', 'upper'],
    expectedLayers: [1, 2],
  };
}

function doubleSupportScenario(): Scenario {
  const supportA = makeUnit('support-a', { bearingLevel: 'A', maxLoadOnTopKg: 1000 });
  const supportB = makeUnit('support-b', { bearingLevel: 'A', maxLoadOnTopKg: 1000 });
  const upper = makeUnit('upper', {
    bearingLevel: 'B' as BearingLevel,
    grossWeightKg: 600,
    maxLoadOnTopKg: 0,
    lengthMm: 2200,
    heightMm: 800,
  });
  // Support A (X 0..1000) and B (X 1200..2200) both carry upper (X 200..2400, 81.8% supported).
  return {
    name: 'double-pallet support',
    units: [upper, supportB, supportA],
    placements: [
      makePlacement(upper, { x: 200, y: 0, z: 1000 }),
      makePlacement(supportB, { x: 1200, y: 0, z: 0 }),
      makePlacement(supportA, { x: 0, y: 0, z: 0 }),
    ],
    expectedUnitIds: ['support-a', 'support-b', 'upper'],
    expectedLayers: [1, 1, 2],
  };
}

function gap20Scenario(): Scenario {
  const lower = makeUnit('gap-lower', { bearingLevel: 'A', maxLoadOnTopKg: 1000 });
  const upper = makeUnit('gap-upper', {
    bearingLevel: 'B',
    grossWeightKg: 600,
    maxLoadOnTopKg: 0,
  });
  return {
    name: 'exactly 20 mm support contact boundary',
    units: [lower, upper],
    // Upper sits exactly 20 mm above the supporter's top (inclusive contact tolerance).
    placements: [
      makePlacement(upper, { x: 1800, y: 0, z: 1020 }),
      makePlacement(lower, { x: 2000, y: 0, z: 0 }),
    ],
    expectedUnitIds: ['gap-lower', 'gap-upper'],
    expectedLayers: [1, 2],
  };
}

function overlapBoundaryScenario(overlapMm: number): Scenario {
  const supportA = makeUnit('support-a', { bearingLevel: 'A', maxLoadOnTopKg: 1000 });
  const supportB = makeUnit('support-b', { bearingLevel: 'A', maxLoadOnTopKg: 1000 });
  const upper = makeUnit('upper', {
    bearingLevel: 'B',
    grossWeightKg: 600,
    maxLoadOnTopKg: 0,
  });
  // Support A carries 80 % of upper (X 0..1000 vs upper X 200..1200);
  // support B overlaps upper in X by 1 mm and in Y by overlapMm (=> area = overlapMm mm²).
  return {
    name: overlapMm > 100 ? 'minimum valid overlap area boundary (>100 mm²)' : 'overlap area exactly at 100 mm² boundary',
    units: [upper, supportB, supportA],
    placements: [
      makePlacement(upper, { x: 200, y: 0, z: 1000 }),
      makePlacement(supportB, { x: 1199, y: 1000 - overlapMm, z: 0 }),
      makePlacement(supportA, { x: 0, y: 0, z: 0 }),
    ],
    expectedUnitIds:
      overlapMm > 100
        ? ['support-a', 'support-b', 'upper']
        : ['support-a', 'upper', 'support-b'],
    expectedLayers:
      overlapMm > 100 ? [1, 1, 2] : [1, 2, 1],
  };
}

function tallBasePalletScenario(): Scenario {
  // R6-P0-2: a 1,300 mm tall floor pallet supports an upper pallet at Z=1300.
  // The old 20/1150 mm height bands reported layer 3; support-chain depth is 2.
  const lower = makeUnit('tall-lower', {
    heightMm: 1300,
    bearingLevel: 'A',
    maxLoadOnTopKg: 2000,
    grossWeightKg: 300,
  });
  const upper = makeUnit('tall-upper', {
    heightMm: 800,
    bearingLevel: 'B',
    maxLoadOnTopKg: 0,
    grossWeightKg: 500,
  });
  return {
    name: 'tall (1,300 mm) base pallet supporting one upper pallet',
    units: [lower, upper],
    placements: [
      makePlacement(upper, { x: 0, y: 0, z: 1300 }),
      makePlacement(lower, { x: 0, y: 0, z: 0 }),
    ],
    expectedUnitIds: ['tall-lower', 'tall-upper'],
    expectedLayers: [1, 2],
  };
}

function lowMultiTierScenario(): Scenario {
  // R6-P0-2: three 400 mm tall pallets stacked at Z=0/400/800 -> layers 1/2/3.
  // The old 20/1150 mm height bands collapsed the third tier into layer 2.
  const base = makeUnit('tier-base', {
    heightMm: 400,
    bearingLevel: 'A',
    maxLoadOnTopKg: 2000,
    grossWeightKg: 300,
  });
  const mid = makeUnit('tier-mid', {
    heightMm: 400,
    bearingLevel: 'B',
    maxLoadOnTopKg: 2000,
    grossWeightKg: 300,
  });
  const top = makeUnit('tier-top', {
    heightMm: 400,
    bearingLevel: 'C',
    maxLoadOnTopKg: 0,
    grossWeightKg: 300,
  });
  return {
    name: 'low pallets stacked in three tiers',
    units: [base, mid, top],
    placements: [
      makePlacement(top, { x: 0, y: 0, z: 800 }),
      makePlacement(mid, { x: 0, y: 0, z: 400 }),
      makePlacement(base, { x: 0, y: 0, z: 0 }),
    ],
    expectedUnitIds: ['tier-base', 'tier-mid', 'tier-top'],
    expectedLayers: [1, 2, 3],
  };
}

const SCENARIOS = [
  cantileverScenario(),
  doubleSupportScenario(),
  gap20Scenario(),
  overlapBoundaryScenario(101),
  overlapBoundaryScenario(100),
  tallBasePalletScenario(),
  lowMultiTierScenario(),
];

function csvLayerNumbers(rows: string[][]): number[] {
  return rows.map((row) => {
    const match = /(\d+)/.exec(row[11] ?? '');
    return match ? Number(match[1]) : Number.NaN;
  });
}

describe('cross-entry construction sequence parity (R4-P0-2)', () => {
  for (const scenario of SCENARIOS) {
    it(`${scenario.name}: local CSV, print preview and draft bridge keep supporters before dependents`, () => {
      // Shared engine sequence + local CSV builder used by browser draft export.
      const sequenced = sequencePlacementsWithSteps(scenario.placements);
      expect(sequenced.map((p) => p.unitId)).toEqual(scenario.expectedUnitIds);
      expect(sequenced.map((p) => p.loadStepNo)).toEqual(scenario.expectedUnitIds.map((_, idx) => idx + 1));
      expect(sequenced.map((p) => p.layerNo)).toEqual(scenario.expectedLayers);

      const localCsv = buildContainerStepsCsv(makeContainer(scenario.placements), [ORDER_NO]);
      const localRows = csvPlacementRows(localCsv.content);
      expect(localRows.map((row) => row[2])).toEqual(
        scenario.expectedUnitIds.map((id) => `PLT-${id}`),
      );
      expect(localRows.map((row) => row[0])).toEqual(
        scenario.expectedUnitIds.map((_, idx) => String(idx + 1)),
      );
      expect(csvLayerNumbers(localRows)).toEqual(scenario.expectedLayers);

      // Print preview / step list ordering helper used by Workbench3DPage.
      const printPlacements = sequencedContainerPlacements(scenario.placements);
      expect(printPlacements.map((p) => p.unitId)).toEqual(scenario.expectedUnitIds);
      expect(printPlacements.map((p) => p.loadStepNo)).toEqual(
        scenario.expectedUnitIds.map((_, idx) => idx + 1),
      );
      expect(printPlacements.map((p) => p.layerNo)).toEqual(scenario.expectedLayers);

      // Draft bridge round-trip: smartpack -> planner -> extract draft must not re-sort by raw X.
      const container = makeContainer(scenario.placements);
      const plannerPlan = smartpackToPlannerPlan({
        plan: makePlan(container),
        containers: [container],
        containerSpecs: SEED_CONTAINERS,
        allUnits: scenario.units,
        loadingRule: SEED_LOADING_RULE,
        repackConfig: SEED_REPACK_CONFIG,
      });
      const extracted = extractDraftFromPlannerPlan({
        plannerPlan,
        prevContainers: [container],
        containerSpecs: SEED_CONTAINERS,
        allUnits: scenario.units,
        loadingRule: SEED_LOADING_RULE,
        repackConfig: SEED_REPACK_CONFIG,
        strategySnapshot: DEFAULT_STRATEGY,
      });
      const bridgePlacements = extracted.containers[0].placements;
      expect(bridgePlacements.map((p) => p.unitId)).toEqual(scenario.expectedUnitIds);
      expect(bridgePlacements.map((p) => p.loadStepNo)).toEqual(
        scenario.expectedUnitIds.map((_, idx) => idx + 1),
      );
      expect(bridgePlacements.map((p) => p.layerNo)).toEqual(scenario.expectedLayers);
      const bridgeCsv = buildContainerStepsCsv(extracted.containers[0], [ORDER_NO]);
      expect(csvPlacementRows(bridgeCsv.content).map((row) => row[2])).toEqual(
        scenario.expectedUnitIds.map((id) => `PLT-${id}`),
      );
      expect(csvLayerNumbers(csvPlacementRows(bridgeCsv.content))).toEqual(scenario.expectedLayers);

      // Native 3D replay uses the same planner plan but its own support-aware sequence.
      const steps = loadingSequence(plannerPlan, container.id);
      expect(steps.map((step) => step.unitId)).toEqual(
        scenario.expectedUnitIds.map((id) => `${id}#0`),
      );
      expect(steps.map((step) => step.layer)).toEqual(scenario.expectedLayers);
      expect(
        steps.every(
          (step) =>
            step.position.kind === 'box' &&
            ['front', 'middle', 'rear'].includes(step.position.along) &&
            ['left', 'centre', 'right'].includes(step.position.across),
        ),
      ).toBe(true);
    });
  }
});
