import { describe, expect, it } from 'vitest';
import { loadingSequence } from '../sim/sequence';
import {
  buildContainerStepsCsv,
  evaluateContainer,
  getHardConstraintFailures as getHardConstraintFailuresForTest,
  sequencePlacementsWithSteps,
  type PlanContainerValidationContext,
} from './engine';
import workbenchSource from './pages/Workbench3DPage.tsx?raw';
import {
  buildFormalPrintSession,
  evaluatePlanPrintGate,
  fetchPlanOutputEligibility,
  fetchPlanOutputPrintPackage,
  getPlanHardConstraintBlockers,
  getPlanJobOutputQualification,
  isOperationalSelectedPlan,
  isPlanCurrentlyEligible,
  resolveWorkbenchRecommendedSelection,
  reconcilePrintResponseForCurrentView,
  sequencedContainerPlacements,
  type CurrentPrintViewSnapshot,
  type PlanOutputPrintData,
  type PlanOutputServerEligibility,
  type PrintRequestContext,
} from './pages/Workbench3DPage';
import { resolvePlanPlanningInputs, smartpackToPlannerPlan } from './plannerBridge';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from './seedData';
import type {
  BearingLevel,
  ContainerCheckReport,
  LoadingPlanCandidate,
  LoadingUnit,
  OceanDestRule,
  Placement3D,
  SolvedContainer,
} from './types';

const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;

function makePlacement(
  unitId: string,
  grossWeightKg: number,
  overrides: Partial<Placement3D> = {},
): Placement3D {
  return {
    unitId,
    unitCode: `PLT-${unitId}`,
    unitName: 'Floor Load Test Pallet',
    partSummary: 'Part',
    orderId: 'ord-floor',
    orderNo: 'ORD-FLOOR',
    loadStepNo: 1,
    posXMm: 100,
    posYMm: 0,
    posZMm: 0,
    sizeXMm: 1000,
    sizeYMm: 1000,
    sizeZMm: 900,
    rotated90: false,
    layerNo: 1,
    grossWeightKg,
    bearingLevel: 'A',
    isHazmat: false,
    ...overrides,
  };
}

function makeContainer(
  id: string,
  containerSeq: number,
  checks: ContainerCheckReport,
  status: SolvedContainer['status'] = 'WAIT_OP',
): SolvedContainer {
  return {
    id,
    planId: 'plan-floor',
    orderId: 'ord-floor',
    orderNo: 'ORD-FLOOR',
    virtualCtnNo: null,
    containerSeq,
    containerCode: '20GP',
    status,
    hasHazmat: false,
    unitCount: 1,
    cargoWeightKg: 4800,
    volumeLoadPct: 30,
    usedVolumeM3: 10,
    placements: [makePlacement('u-1', 4800)],
    checks,
  };
}

describe('Workbench hard-constraint output gating (R4-P0-3)', () => {
  it('flags FLOOR_LOAD=FAIL containers as plan blockers and ignores passing or voided containers', () => {
    const failingChecks = evaluateContainer(
      [makePlacement('u-heavy', 4800)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    ).checks;
    const passingChecks = evaluateContainer(
      [makePlacement('u-ok', 4000)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    ).checks;

    expect(
      failingChecks.items.find((item) => item.code === 'FLOOR_LOAD')?.status,
    ).toBe('FAIL');
    expect(
      passingChecks.items.find((item) => item.code === 'FLOOR_LOAD')?.status,
    ).toBe('PASS');

    const failed = getPlanHardConstraintBlockers([
      makeContainer('ctn-pass', 1, passingChecks),
      makeContainer('ctn-fail', 2, failingChecks),
    ]);
    expect(failed).toHaveLength(1);
    expect(failed[0].containerId).toBe('ctn-fail');
    expect(failed[0].containerSeq).toBe(2);
    expect(failed[0].failures.map((f) => f.code)).toContain('FLOOR_LOAD');

    expect(
      getPlanHardConstraintBlockers([makeContainer('ctn-pass', 1, passingChecks)]),
    ).toHaveLength(0);

    // Voided containers are not effective operational output and must not block export.
    expect(
      getPlanHardConstraintBlockers([
        makeContainer('ctn-pass', 1, passingChecks),
        makeContainer('ctn-voided', 2, failingChecks, 'VOIDED'),
      ]),
    ).toHaveLength(0);
  });
});


function makeContainerWithPlacements(
  id: string,
  placements: Placement3D[],
  status: SolvedContainer['status'] = 'WAIT_OP',
  containerSeq = 1,
): SolvedContainer {
  const checks = evaluateContainer(
    placements,
    c20,
    SEED_LOADING_RULE,
    SEED_REPACK_CONFIG,
    undefined,
    undefined,
    DEFAULT_STRATEGY,
  ).checks;
  return {
    id,
    planId: 'plan-support',
    orderId: 'ord-floor',
    orderNo: 'ORD-FLOOR',
    virtualCtnNo: null,
    containerSeq,
    containerCode: '20GP',
    status,
    hasHazmat: false,
    unitCount: placements.length,
    cargoWeightKg: placements.reduce((sum, p) => sum + p.grossWeightKg, 0),
    volumeLoadPct: 20,
    usedVolumeM3: 5,
    placements,
    checks,
  };
}

function candidatePlan(
  containers: SolvedContainer[],
  overrides: Partial<LoadingPlanCandidate> = {},
): Pick<LoadingPlanCandidate, 'id' | 'planStatus' | 'containers' | 'unplacedCount' | 'unplacedUnitIds'> {
  return {
    id: 'plan-support',
    planStatus: 'CANDIDATE',
    containers,
    unplacedCount: 0,
    unplacedUnitIds: [],
    ...overrides,
  };
}

describe('job output qualification blocks dangling and unplaced pallets (R5-P0-2)', () => {
  const context = {
    containerSpecs: SEED_CONTAINERS,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    strategySnapshot: DEFAULT_STRATEGY,
  };

  it('flags a pallet left dangling after its support is removed even when container hard checks pass', () => {
    const support = makePlacement('support', 200, {
      unitCode: 'PLT-SUPPORT',
      posXMm: 100,
      posYMm: 0,
      posZMm: 0,
      sizeZMm: 1000,
      bearingLevel: 'A' as BearingLevel,
      maxLoadOnTopKg: 1000,
    });
    const upper = makePlacement('upper', 300, {
      unitCode: 'PLT-UPPER',
      posXMm: 100,
      posYMm: 0,
      posZMm: 1000,
      sizeZMm: 800,
      bearingLevel: 'B' as BearingLevel,
      maxLoadOnTopKg: 0,
    });

    const intact = makeContainerWithPlacements('ctn-intact', [support, upper]);
    expect(getHardConstraintFailuresForTest(intact.checks)).toHaveLength(0);
    expect(getPlanHardConstraintBlockers([intact], context)).toHaveLength(0);

    const dangling = makeContainerWithPlacements('ctn-dangling', [upper]);
    // Container-level evaluateContainer does not flag dangling support.
    expect(getHardConstraintFailuresForTest(dangling.checks)).toHaveLength(0);

    const blockers = getPlanHardConstraintBlockers([dangling], context);
    expect(blockers).toHaveLength(1);
    expect(blockers[0].failures.some((f) => f.code === 'PHYSICAL_VALIDATION')).toBe(true);
    expect(blockers[0].failures.map((f) => f.actualText).join(' ')).toContain('悬空');

    // Context-free structural qualification and the full plan qualification both block.
    expect(
      getPlanHardConstraintBlockers([dangling], undefined, { locale: 'zh' })[0].failures
        .map((f) => f.actualText)
        .join(' '),
    ).toContain('悬空');
    const qualification = getPlanJobOutputQualification({
      plan: candidatePlan([dangling]),
      containers: [dangling],
      context,
    });
    expect(qualification.blocked).toBe(true);
    expect(qualification.blockers).toHaveLength(1);
  });

  it('blocks candidates with unplaced participating pallets but keeps partially voided selected containers operable', () => {
    const pallet = makePlacement('p1', 200, { unitCode: 'PLT-P1' });
    const active = makeContainerWithPlacements('ctn-active', [pallet], 'WAIT_OP', 1);
    const voided = makeContainerWithPlacements(
      'ctn-voided',
      [makePlacement('p2', 200, { unitCode: 'PLT-P2' })],
      'VOIDED',
      2,
    );

    // Candidate with unplaced pallet metadata -> blocked.
    const unplacedCandidate = getPlanJobOutputQualification({
      plan: candidatePlan([active], { unplacedCount: 1, unplacedUnitIds: ['p-missing'] }),
      containers: [active],
      context,
    });
    expect(unplacedCandidate.blocked).toBe(true);
    expect(unplacedCandidate.unplacedUnitIds).toEqual(['p-missing']);

    // Candidate whose only unplaced indicator is the count (no ids) -> blocked.
    expect(
      getPlanJobOutputQualification({
        plan: candidatePlan([active], { unplacedCount: 2, unplacedUnitIds: [] }),
        containers: [active],
        context,
      }).blocked,
    ).toBe(true);

    // Candidate partially voided is not operational: released pallet in the voided container blocks.
    const candidatePartial = getPlanJobOutputQualification({
      plan: candidatePlan([active, voided], { planStatus: 'PARTIAL_VOID' }),
      containers: [active],
      operationalSelected: false,
      context,
    });
    expect(candidatePartial.blocked).toBe(true);
    expect(candidatePartial.unplacedUnitIds).toEqual(['p2']);

    // Selected plan partially voided keeps permission for remaining effective container even though
    // the released pallet id is recorded in unplacedUnitIds.
    const selectedPartialPlan = candidatePlan([active, voided], {
      planStatus: 'PARTIAL_VOID',
      unplacedCount: 1,
      unplacedUnitIds: ['p2'],
      strategySnapshot: {
        ...DEFAULT_STRATEGY,
        operationalSnapshot: {
          schemaVersion: 1,
          containerSpecs: SEED_CONTAINERS,
          loadingRule: SEED_LOADING_RULE,
          repackConfig: SEED_REPACK_CONFIG,
          oceanRules: [],
          orders: [],
        },
      } as unknown as LoadingPlanCandidate['strategySnapshot'],
    });
    expect(isOperationalSelectedPlan(selectedPartialPlan, [{ currentPlanId: 'plan-support' }])).toBe(true);
    const selectedPartial = getPlanJobOutputQualification({
      plan: selectedPartialPlan,
      containers: [active],
      operationalSelected: true,
      context,
    });
    expect(selectedPartial.blocked).toBe(false);
    expect(selectedPartial.unplacedCount).toBe(0);

    // Removing a participating pallet to the dock blocks the draft output.
    const draftContainer = makeContainerWithPlacements('ctn-active', []);
    const draftRemoved = getPlanJobOutputQualification({
      plan: candidatePlan([active]),
      containers: [draftContainer],
      removedUnits: [{ id: 'p1' }],
      context,
    });
    expect(draftRemoved.blocked).toBe(true);
    expect(draftRemoved.unplacedUnitIds).toEqual(['p1']);
  });
});

describe('candidate input freshness and current hard constraints (R6-P0-1)', () => {
  const baseContext = {
    containerSpecs: SEED_CONTAINERS,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    strategySnapshot: DEFAULT_STRATEGY,
  };

  it('blocks a candidate whose lowered container floor-load limit makes current FLOOR_LOAD FAIL', () => {
    // 1,200 kg over a 1,000 mm footprint => 1,200 kg/m running floor load.
    const placement = makePlacement('u-floor', 1200, {
      unitCode: 'PLT-FLOOR',
      posXMm: 100,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 900,
    });
    const container = makeContainerWithPlacements('ctn-floor', [placement]);
    expect(container.checks.items.find((item) => item.code === 'FLOOR_LOAD')?.status).toBe('PASS');

    const loweredSpec = { ...c20, unitLengthLoadKgPerM: 1100 };
    const loweredContext = {
      ...baseContext,
      containerSpecs: SEED_CONTAINERS.map((spec) => (spec.code === c20.code ? loweredSpec : spec)),
    };
    const qualification = getPlanJobOutputQualification({
      plan: candidatePlan([container]),
      containers: [container],
      context: loweredContext,
    });

    expect(qualification.blocked).toBe(true);
    const failures = qualification.blockers[0].failures;
    expect(failures.some((f) => f.code === 'FLOOR_LOAD' && f.status === 'FAIL')).toBe(true);
    expect(failures.some((f) => f.code === 'STALE_PLAN_INPUTS')).toBe(true);

    // The same snapshot still passes when the current limit is unchanged.
    expect(
      getPlanJobOutputQualification({
        plan: candidatePlan([container]),
        containers: [container],
        context: baseContext,
      }).blocked,
    ).toBe(false);
  });

  it('blocks legacy uniform-spread floor snapshots for long pallets under the conservative sliding-window bound (R10-P0-1)', () => {
    // 2,000 mm pallet / 2,000 kg centred at x = 1949 + 1000 = 2,949 mm. The old full-length
    // averaging recorded 2,000 × 1,000 / 2,000 = 1,000 kg/m; the conservative equilibrium
    // bound lets a statically balanced bottom-contact distribution place the full 2,000 kg
    // inside a 1 m window that covers the resultant → 2,000 kg/m.
    const longPallet = makePlacement('u-long-floor', 2000, {
      unitCode: 'PLT-LONG',
      posXMm: 1949,
      posYMm: 676,
      posZMm: 0,
      sizeXMm: 2000,
      sizeYMm: 1000,
      sizeZMm: 900,
    });
    const spec2000 = { ...c20, unitLengthLoadKgPerM: 2000 };
    const currentChecks = evaluateContainer(
      [longPallet],
      spec2000,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      DEFAULT_STRATEGY,
    ).checks;
    expect(currentChecks.floorPeakKgPerM).toBe(2000);
    expect(currentChecks.items.find((item) => item.code === 'FLOOR_LOAD')?.status).toBe('PASS');

    const exactContainer = makeContainerWithPlacements('ctn-long-floor', [longPallet]);
    exactContainer.checks = currentChecks;
    const exactContext = {
      ...baseContext,
      containerSpecs: SEED_CONTAINERS.map((spec) => (spec.code === c20.code ? spec2000 : spec)),
    };
    expect(
      getPlanJobOutputQualification({
        plan: candidatePlan([exactContainer]),
        containers: [exactContainer],
        context: exactContext,
      }).blocked,
    ).toBe(false);

    // Legacy snapshot that stored the optimistic 1,000 kg/m PASS must still be rejected:
    // once the current limit drops below the conservative 2,000 kg/m bound, the shared
    // output qualification re-evaluates and blocks CSV/print eligibility.
    const legacyChecks: ContainerCheckReport = {
      ...currentChecks,
      floorPeakKgPerM: 1000,
      items: currentChecks.items.map((item) =>
        item.code === 'FLOOR_LOAD'
          ? { ...item, actualText: '1,000 kg/m', status: 'PASS' as const }
          : item,
      ),
    };
    const legacyContainer = { ...exactContainer, checks: legacyChecks };
    const spec1500 = { ...c20, unitLengthLoadKgPerM: 1500 };
    const loweredContext = {
      ...baseContext,
      containerSpecs: SEED_CONTAINERS.map((spec) => (spec.code === c20.code ? spec1500 : spec)),
    };
    const blocked = getPlanJobOutputQualification({
      plan: candidatePlan([legacyContainer]),
      containers: [legacyContainer],
      context: loweredContext,
    });
    expect(blocked.blocked).toBe(true);
    const failures = blocked.blockers[0].failures;
    expect(
      failures.some((f) => f.code === 'FLOOR_LOAD' && f.status === 'FAIL' && f.actualText === '2,000 kg/m'),
    ).toBe(true);
    expect(failures.some((f) => f.code === 'STALE_PLAN_INPUTS')).toBe(true);
  });

  it('blocks a candidate when voidBraceWarnMm or route wood-notice rule hints change', () => {
    const placement = makePlacement('u-brace', 100, {
      unitCode: 'PLT-BRACE',
      posXMm: 100,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 5000,
      sizeYMm: 1000,
      sizeZMm: 800,
    });
    const destRule: OceanDestRule = {
      id: 'or-test',
      destCountry: 'TH',
      destCountryName: '泰国',
      shippingLine: 'COSCO',
      containerCode: '*',
      maxVgmOverrideKg: null,
      maxCogEccentricMm: null,
      allowCoLoad: true,
      allowAboveRack: true,
      ippcWoodNotice: '旧版木质包装提示',
    };
    const storedChecks = evaluateContainer(
      [placement],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      destRule,
      undefined,
      DEFAULT_STRATEGY,
    ).checks;
    const container: SolvedContainer = {
      ...makeContainer('ctn-brace', 1, storedChecks),
      placements: [placement],
      unitCount: 1,
      cargoWeightKg: 100,
    };
    const orders = [{ id: placement.orderId, destCountry: 'TH', shippingLine: 'COSCO' }];

    // 1) Route wood packaging notice changed -> dynamic bracing notes differ.
    const noticeQualification = getPlanJobOutputQualification({
      plan: candidatePlan([container]),
      containers: [container],
      context: {
        ...baseContext,
        oceanRules: [{ ...destRule, ippcWoodNotice: '新版木质包装提示' }],
        orders,
        fallbackDestCountry: 'TH',
      },
    });
    expect(noticeQualification.blocked).toBe(true);
    expect(
      noticeQualification.blockers[0].failures.some(
        (f) => f.code === 'STALE_PLAN_INPUTS' && f.actualText.includes('加固与作业提示'),
      ),
    ).toBe(true);

    // 2) voidBraceWarnMm raised above all gaps -> void/door bracing warnings disappear.
    const braceChecks = evaluateContainer(
      [placement],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      DEFAULT_STRATEGY,
    ).checks;
    const braceContainer: SolvedContainer = {
      ...makeContainer('ctn-brace-threshold', 1, braceChecks),
      placements: [placement],
      unitCount: 1,
      cargoWeightKg: 100,
    };
    const braceQualification = getPlanJobOutputQualification({
      plan: candidatePlan([braceContainer]),
      containers: [braceContainer],
      context: {
        ...baseContext,
        loadingRule: { ...SEED_LOADING_RULE, voidBraceWarnMm: 10000 },
      },
    });
    expect(braceQualification.blocked).toBe(true);
    expect(
      braceQualification.blockers[0].failures.some(
        (f) => f.code === 'STALE_PLAN_INPUTS' && f.actualText.includes('加固与作业提示'),
      ),
    ).toBe(true);
  });
});

describe('selected operational plans keep exporting from their frozen snapshot (R6-P0-3)', () => {
  const baseContext = {
    containerSpecs: SEED_CONTAINERS,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    strategySnapshot: DEFAULT_STRATEGY,
  };

  it('still qualifies print and local CSV for a 1,300 mm pallet after the same-code door height drops to 1,200 mm', () => {
    const placement = makePlacement('u-tall', 500, {
      unitCode: 'PLT-TALL-1300',
      posXMm: 2449,
      posYMm: 676,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 1300,
      bearingLevel: 'A' as BearingLevel,
    });
    const container = makeContainerWithPlacements('ctn-tall', [placement]);
    const voidedContainer = makeContainerWithPlacements(
      'ctn-voided-tall',
      [makePlacement('u-voided', 100, { unitCode: 'PLT-VOIDED' })],
      'VOIDED',
      2,
    );
    expect(getHardConstraintFailuresForTest(container.checks)).toHaveLength(0);

    const loweredSpecs = SEED_CONTAINERS.map((spec) =>
      spec.code === c20.code ? { ...spec, doorHeightMm: 1200 } : spec,
    );
    const changedContext = {
      ...baseContext,
      containerSpecs: loweredSpecs,
      loadingRule: { ...SEED_LOADING_RULE, voidBraceWarnMm: 10000 },
    };

    // Unselected candidate is re-evaluated against current master inputs and blocked.
    const candidate = getPlanJobOutputQualification({
      plan: candidatePlan([container]),
      containers: [container],
      context: changedContext,
    });
    expect(candidate.blocked).toBe(true);
    expect(
      candidate.blockers[0].failures.some(
        (f) => f.code === 'PHYSICAL_VALIDATION' && f.actualText.includes('柜门'),
      ),
    ).toBe(true);

    // Selection-time frozen snapshot preserves the original spec/rule inputs.
    const frozenStrategy = {
      ...DEFAULT_STRATEGY,
      operationalSnapshot: {
        schemaVersion: 1,
        containerSpecs: SEED_CONTAINERS,
        loadingRule: SEED_LOADING_RULE,
        repackConfig: SEED_REPACK_CONFIG,
        oceanRules: [],
        orders: [],
      },
    } as unknown as LoadingPlanCandidate['strategySnapshot'];

    const selectedQualification = getPlanJobOutputQualification({
      plan: candidatePlan([container], {
        planStatus: 'SELECTED',
        strategySnapshot: frozenStrategy,
      }),
      containers: [container],
      context: changedContext,
      operationalSelected: true,
    });
    expect(selectedQualification.blocked).toBe(false);
    expect(selectedQualification.blockers).toHaveLength(0);

    // Partially-voided plan that still has operational occupancy keeps the same permission.
    const partialQualification = getPlanJobOutputQualification({
      plan: candidatePlan([container, voidedContainer], {
        planStatus: 'PARTIAL_VOID',
        unplacedCount: 1,
        unplacedUnitIds: ['u-voided'],
        strategySnapshot: frozenStrategy,
      }),
      containers: [container],
      context: changedContext,
      operationalSelected: true,
    });
    expect(partialQualification.blocked).toBe(false);

    // Browser print sequence and local step-card preview still produce the 1,300 mm pallet.
    const printSequence = sequencedContainerPlacements(container.placements);
    expect(printSequence.map((p) => p.unitCode)).toEqual(['PLT-TALL-1300']);
    expect(printSequence[0].loadStepNo).toBe(1);
    expect(printSequence[0].layerNo).toBe(1);
    const localCsv = buildContainerStepsCsv(container, ['ORD-FLOOR'], 'zh');
    expect(localCsv.content).toContain('SmartPack 装柜作业指导书');
    expect(localCsv.content).toContain('PLT-TALL-1300');
  });
});

describe('formal print consumes the server job-output eligibility for the same plan version (R7-P0-1)', () => {
  const baseGate = {
    planId: 'plan-1',
    containerId: 'ctn-1',
    expectedVersion: 3,
    draftDirty: false,
    localBlocked: false,
  };

  it('blocks formal printing without a server verdict and when the server verdict is ineligible', () => {
    // Fail closed: local qualification alone can no longer authorize formal printing.
    const noVerdict = evaluatePlanPrintGate(baseGate);
    expect(noVerdict.allowed).toBe(false);
    expect(noVerdict.requiresServerQualification).toBe(true);
    expect(noVerdict.draftPreview).toBe(false);

    const eligible = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: true,
        planId: 'plan-1',
        containerId: 'ctn-1',
        planVersion: 3,
        versionMatch: true,
        blockers: [],
      },
    });
    expect(eligible.allowed).toBe(true);
    expect(eligible.draftPreview).toBe(false);

    // Pallet weight changed 300 kg -> 1,200 kg over a 1,000 kg/m limit: the server marks the
    // plan version ineligible and the browser print gate blocks with the same server reason.
    const weightChanged = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: false,
        planId: 'plan-1',
        containerId: 'ctn-1',
        planVersion: 3,
        versionMatch: true,
        blockers: [
          {
            statusCode: 409,
            code: 'STALE_PLAN_INPUTS',
            message: '方案输入已过期：托盘 PLT-300 的重量、尺寸或编号等属性已变更，请重新算柜后再导出作业步骤表',
          },
        ],
      },
    });
    expect(weightChanged.allowed).toBe(false);
    expect(weightChanged.reasons).toContain('托盘 PLT-300 的重量、尺寸或编号等属性已变更');

    const ruleChanged = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: false,
        planId: 'plan-1',
        containerId: 'ctn-1',
        planVersion: 3,
        versionMatch: true,
        blockers: [
          {
            statusCode: 409,
            code: 'STALE_PLAN_INPUTS',
            message: '方案输入已过期：第 1 柜适用的航线或装柜规则已变更（FLOOR_LOAD(1200 kg/m，要求 1000 kg/m)）',
          },
        ],
      },
    });
    expect(ruleChanged.allowed).toBe(false);
    expect(ruleChanged.reasons).toContain('FLOOR_LOAD');

    const containerTypeChanged = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: false,
        planId: 'plan-1',
        containerId: 'ctn-1',
        planVersion: 3,
        versionMatch: true,
        blockers: [
          {
            statusCode: 409,
            code: 'STALE_PLAN_INPUTS',
            message: '方案输入已过期：第 1 柜柜型 20GP 已不存在，请重新算柜',
          },
        ],
      },
    });
    expect(containerTypeChanged.allowed).toBe(false);
    expect(containerTypeChanged.reasons).toContain('柜型 20GP 已不存在');
  });

  it('blocks formal printing when the server verdict is for another plan version, plan or container', () => {
    const otherVersion = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: true,
        planId: 'plan-1',
        containerId: 'ctn-1',
        planVersion: 4,
        versionMatch: false,
        blockers: [],
      },
      locale: 'zh',
    });
    expect(otherVersion.allowed).toBe(false);
    expect(otherVersion.reasons).toContain('方案版本已更新');

    const otherPlan = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: true,
        planId: 'plan-2',
        containerId: 'ctn-1',
        planVersion: 3,
        versionMatch: true,
        blockers: [],
      },
    });
    expect(otherPlan.allowed).toBe(false);

    const otherContainer = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: true,
        planId: 'plan-1',
        containerId: 'ctn-2',
        planVersion: 3,
        versionMatch: true,
        blockers: [],
      },
    });
    expect(otherContainer.allowed).toBe(false);
  });

  it('keeps unsaved 3D drafts as an explicitly marked offline preview', () => {
    const gate = evaluatePlanPrintGate({ ...baseGate, draftDirty: true, serverEligibility: null });
    expect(gate.allowed).toBe(true);
    expect(gate.draftPreview).toBe(true);
    expect(gate.requiresServerQualification).toBe(false);

    const locallyBlocked = evaluatePlanPrintGate({
      ...baseGate,
      draftDirty: true,
      localBlocked: true,
      localBlockedReasons: '当前候选方案存在作业资格阻断项',
    });
    expect(locallyBlocked.allowed).toBe(false);
    expect(locallyBlocked.draftPreview).toBe(false);

    // Draft step-card previews keep the explicit draft marker in the exported content.
    const draftCsv = buildContainerStepsCsv(
      makeContainerWithPlacements('ctn-draft', [makePlacement('u-draft', 300)]),
      ['ORD-FLOOR'],
      'zh',
      { draftPreview: true },
    );
    expect(draftCsv.content).toContain('草稿预览');
  });

  it('requests the server qualification endpoint with the plan version', async () => {
    const calls: string[] = [];
    const eligibility = await fetchPlanOutputEligibility({
      planId: 'plan/1',
      containerId: 'ctn 1',
      expectedVersion: 7,
      requester: async <T>(path: string) => {
        calls.push(path);
        return {
          eligibility: {
            eligible: false,
            planId: 'plan/1',
            planVersion: 7,
            versionMatch: true,
            blockers: [{ code: 'STALE_PLAN_INPUTS', message: 'stale' }],
          },
        } as unknown as T;
      },
    });
    expect(calls).toEqual([
      '/plans/plan%2F1/containers/ctn%201/job-output-qualification?version=7',
    ]);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.blockers[0].code).toBe('STALE_PLAN_INPUTS');
  });
});

describe('formal print re-verifies eligibility and print data at trigger time (R8-P0-2)', () => {
  const planId = 'plan-support';
  const containerId = 'ctn-print';
  const version = 4;
  const container = makeContainerWithPlacements(containerId, [makePlacement('u-print', 300)]);
  const eligibleVerdict: PlanOutputServerEligibility = {
    eligible: true,
    planId,
    containerId,
    planVersion: version,
    versionMatch: true,
    blockers: [],
  };
  const printData: PlanOutputPrintData = {
    planId,
    planNo: 'PLAN-SUPPORT-01',
    planVersion: version,
    orderNos: ['ORD-FLOOR'],
    containerId,
    container,
  };
  const request: PrintRequestContext = {
    token: 5,
    planId,
    containerId,
    expectedVersion: version,
  };
  const currentView: CurrentPrintViewSnapshot = {
    planId,
    planVersion: version,
    draftDirty: false,
    containers: [container],
  };

  it('fetches the same-version qualification and print data package for the same container', async () => {
    const calls: string[] = [];
    const pkg = await fetchPlanOutputPrintPackage({
      planId: 'plan/1',
      containerId: 'ctn 1',
      expectedVersion: 7,
      requester: async <T>(path: string) => {
        calls.push(path);
        return {
          eligibility: { ...eligibleVerdict, planId: 'plan/1', containerId: 'ctn 1', planVersion: 7 },
          printData: { ...printData, planId: 'plan/1', containerId: 'ctn 1', planVersion: 7 },
        } as unknown as T;
      },
    });
    expect(calls).toEqual([
      '/plans/plan%2F1/containers/ctn%201/job-output-qualification?version=7',
    ]);
    expect(pkg.eligibility.eligible).toBe(true);
    expect(pkg.printData?.containerId).toBe('ctn 1');
    expect(pkg.printData?.planVersion).toBe(7);
  });

  it('blocks printing when the container is voided after the preview opened', () => {
    // Preview opened with the server-qualified snapshot.
    const preview = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: currentView,
      eligibility: eligibleVerdict,
      printData,
    });
    expect(preview.accepted).toBe(true);
    expect(preview.allowed).toBe(true);
    expect(preview.session?.container.id).toBe(containerId);
    expect(preview.session?.planVersion).toBe(version);

    // Another session voids the container after preview opened: the same-version re-fetch
    // on the print trigger returns an ineligible verdict with no print data.
    const voided = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: currentView,
      eligibility: {
        eligible: false,
        planId,
        containerId,
        planVersion: version,
        versionMatch: false,
        blockers: [
          {
            statusCode: 409,
            code: 'PLAN_VERSION_CONFLICT',
            message: '方案版本已更新，请刷新后再输出正式施工指令',
          },
        ],
      },
      printData: null,
    });
    expect(voided.accepted).toBe(true);
    expect(voided.allowed).toBe(false);
    expect(voided.session).toBeNull();
    expect(voided.reasons).toContain('方案版本已更新');

    // Even if the local view already dropped the voided container, the trigger is rejected.
    const locallyVoided = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: { ...currentView, containers: [{ ...container, status: 'VOIDED' }] },
      eligibility: eligibleVerdict,
      printData,
    });
    expect(locallyVoided.accepted).toBe(false);
    expect(locallyVoided.allowed).toBe(false);
    expect(locallyVoided.session).toBeNull();
  });

  it('blocks printing when a pallet changes after the preview opened', () => {
    const preview = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: currentView,
      eligibility: eligibleVerdict,
      printData,
    });
    expect(preview.allowed).toBe(true);

    // 改托: pallet attributes changed after preview opened. The print trigger re-fetch
    // returns STALE_PLAN_INPUTS with no print payload and the preview must not print.
    const changed = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: currentView,
      eligibility: {
        eligible: false,
        planId,
        containerId,
        planVersion: version,
        versionMatch: true,
        blockers: [
          {
            statusCode: 409,
            code: 'STALE_PLAN_INPUTS',
            message: '方案输入已过期：托盘 PLT-u-print 的重量、尺寸或编号等属性已变更，请重新算柜后再导出作业步骤表',
          },
        ],
      },
      printData: null,
    });
    expect(changed.accepted).toBe(true);
    expect(changed.allowed).toBe(false);
    expect(changed.session).toBeNull();
    expect(changed.reasons).toContain('重量、尺寸或编号等属性已变更');
  });

  it('intercepts late responses that no longer match the current plan, version, draft or container', () => {
    const lateByToken = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 6,
      current: currentView,
      eligibility: eligibleVerdict,
      printData,
    });
    expect(lateByToken.accepted).toBe(false);
    expect(lateByToken.allowed).toBe(false);
    expect(lateByToken.session).toBeNull();

    const otherPlan = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: { ...currentView, planId: 'plan-other' },
      eligibility: eligibleVerdict,
      printData,
    });
    expect(otherPlan.accepted).toBe(false);
    expect(otherPlan.allowed).toBe(false);

    const newerVersion = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: { ...currentView, planVersion: version + 1 },
      eligibility: eligibleVerdict,
      printData,
    });
    expect(newerVersion.accepted).toBe(false);
    expect(newerVersion.allowed).toBe(false);

    const dirtyDraft = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: { ...currentView, draftDirty: true },
      eligibility: eligibleVerdict,
      printData,
    });
    expect(dirtyDraft.accepted).toBe(false);
    expect(dirtyDraft.allowed).toBe(false);

    const missingContainer = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: { ...currentView, containers: [] },
      eligibility: eligibleVerdict,
      printData,
    });
    expect(missingContainer.accepted).toBe(false);
    expect(missingContainer.allowed).toBe(false);
  });

  it('requires matching print data and rejects absent or foreign print payloads', () => {
    const missing = buildFormalPrintSession({
      planId,
      containerId,
      expectedVersion: version,
      eligibility: eligibleVerdict,
      printData: null,
      locale: 'zh',
    });
    expect(missing.allowed).toBe(false);
    expect(missing.reasons).toContain('打印数据');

    const otherContainer = buildFormalPrintSession({
      planId,
      containerId,
      expectedVersion: version,
      eligibility: eligibleVerdict,
      printData: { ...printData, containerId: 'ctn-other' },
      locale: 'zh',
    });
    expect(otherContainer.allowed).toBe(false);
    expect(otherContainer.reasons).toContain('不匹配');

    const otherVersion = buildFormalPrintSession({
      planId,
      containerId,
      expectedVersion: version,
      eligibility: eligibleVerdict,
      printData: { ...printData, planVersion: version - 1 },
    });
    expect(otherVersion.allowed).toBe(false);

    const containerFromOtherPlan = buildFormalPrintSession({
      planId,
      containerId,
      expectedVersion: version,
      eligibility: eligibleVerdict,
      printData: { ...printData, container: { ...container, planId: 'plan-other' } },
    });
    expect(containerFromOtherPlan.allowed).toBe(false);
  });

  it('returns English print-gate, qualification and late-response errors for locale en (R11-P1-4)', () => {
    const cjkPattern = /[\u4e00-\u9fff]/;
    const baseGate = {
      planId,
      containerId,
      expectedVersion: version,
      draftDirty: false,
      localBlocked: false,
    };

    const noVerdict = evaluatePlanPrintGate({ ...baseGate, locale: 'en' });
    expect(noVerdict.allowed).toBe(false);
    expect(noVerdict.reasons).toContain('No server job-output eligibility verdict');
    expect(noVerdict.reasons).not.toMatch(cjkPattern);

    const versionChanged = evaluatePlanPrintGate({
      ...baseGate,
      serverEligibility: {
        eligible: true,
        planId: 'plan-1',
        containerId: 'ctn-1',
        planVersion: 4,
        versionMatch: false,
        blockers: [],
      },
      locale: 'en',
    });
    expect(versionChanged.allowed).toBe(false);
    expect(versionChanged.reasons).toContain('Plan version has changed');
    expect(versionChanged.reasons).not.toMatch(cjkPattern);

    const missing = buildFormalPrintSession({
      planId,
      containerId,
      expectedVersion: version,
      eligibility: eligibleVerdict,
      printData: null,
      locale: 'en',
    });
    expect(missing.allowed).toBe(false);
    expect(missing.reasons).toContain('no print data');
    expect(missing.reasons).not.toMatch(cjkPattern);

    const mismatch = buildFormalPrintSession({
      planId,
      containerId,
      expectedVersion: version,
      eligibility: eligibleVerdict,
      printData: { ...printData, containerId: 'ctn-other' },
      locale: 'en',
    });
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.reasons).toContain('does not match');
    expect(mismatch.reasons).not.toMatch(cjkPattern);

    const late = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 99,
      current: currentView,
      eligibility: eligibleVerdict,
      printData,
      locale: 'en',
    });
    expect(late.accepted).toBe(false);
    expect(late.reasons).toContain('stale');
    expect(late.reasons).not.toMatch(cjkPattern);

    const changedView = reconcilePrintResponseForCurrentView({
      request,
      latestToken: 5,
      current: { ...currentView, planId: 'plan-other' },
      eligibility: eligibleVerdict,
      printData,
      locale: 'en',
    });
    expect(changedView.accepted).toBe(false);
    expect(changedView.reasons).toContain('late print eligibility response');
    expect(changedView.reasons).not.toMatch(cjkPattern);

    const dangling = makeContainerWithPlacements('ctn-hanging-en', [
      makePlacement('u-hanging-en', 200, { posZMm: 1000, bearingLevel: 'B' }),
    ]);
    const englishBlockers = getPlanHardConstraintBlockers([dangling], undefined, {
      locale: 'en',
    });
    expect(englishBlockers).toHaveLength(1);
    expect(englishBlockers[0].failures[0].actualText).toContain(
      'hanging with no valid lower-layer support',
    );
    expect(englishBlockers[0].failures[0].actualText).not.toMatch(cjkPattern);
    expect(englishBlockers[0].failures[0].label).toBe('Per-pallet physical validation');
  });
});

function makeUnitsFromPlacements(placements: Placement3D[]): LoadingUnit[] {
  return placements.map((p) => ({
    id: p.unitId,
    orderId: p.orderId,
    orderNo: p.orderNo,
    unitCode: p.unitCode,
    unitName: p.unitName,
    partSummary: p.partSummary,
    lengthMm: p.rotated90 ? p.sizeYMm : p.sizeXMm,
    widthMm: p.rotated90 ? p.sizeXMm : p.sizeYMm,
    heightMm: p.sizeZMm,
    grossWeightKg: p.grossWeightKg,
    bearingLevel: p.bearingLevel,
    bearingSource: 'MANUAL' as const,
    ...(p.maxLoadOnTopKg !== undefined ? { maxLoadOnTopKg: p.maxLoadOnTopKg } : {}),
    allowYaw90: true,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat: p.isHazmat,
    isIrregular: false,
    planStatus: 'PLANNED' as const,
  }));
}

function makeFullPlan(
  container: SolvedContainer,
  overrides: Partial<LoadingPlanCandidate> = {},
): LoadingPlanCandidate {
  return {
    id: 'plan-support',
    planNo: 'PLAN-R7P03-01',
    taskNo: 'TASK-R7P03',
    orderIds: ['ord-floor'],
    orderNos: ['ORD-FLOOR'],
    candidateIdx: 1,
    strategyCode: 'MIN_TEU',
    strategyLabel: '均衡',
    isRecommended: true,
    vetoFlag: false,
    planStatus: 'CANDIDATE',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'KH',
    totalContainers: 1,
    totalTeu: 1,
    weightedLoadPct: 50,
    minCtnLoadPct: 50,
    totalCargoKg: 4590,
    unplacedCount: 0,
    unplacedUnitIds: [],
    containers: [container],
    ruleHits: [],
    strategySnapshot: DEFAULT_STRATEGY,
    createdAt: '2026-12-17T10:00:00.000Z',
    ...overrides,
  };
}

describe('legacy selected snapshots and frozen viewport/replay inputs (R7-P0-3)', () => {
  const baseContext = {
    containerSpecs: SEED_CONTAINERS,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    strategySnapshot: DEFAULT_STRATEGY,
  };
  const loweredSpecs = SEED_CONTAINERS.map((spec) =>
    spec.code === c20.code ? { ...spec, doorHeightMm: 1200 } : spec,
  );

  it('blocks legacy selected records without operationalSnapshot instead of falling back to current master data', () => {
    const tall = makePlacement('u-legacy-tall', 300, {
      unitCode: 'PLT-LEGACY-TALL',
      posXMm: 2449,
      posYMm: 676,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 1300,
      bearingLevel: 'A' as BearingLevel,
      maxLoadOnTopKg: 2000,
    });
    const container = makeContainerWithPlacements('ctn-legacy', [tall]);

    const legacyPlan = candidatePlan([container], { planStatus: 'SELECTED' });
    const legacy = getPlanJobOutputQualification({
      plan: legacyPlan,
      containers: [container],
      context: { ...baseContext, containerSpecs: loweredSpecs },
      operationalSelected: true,
    });
    expect(legacy.blocked).toBe(true);
    expect(legacy.blockers[0].failures[0].code).toBe('SELECTION_SNAPSHOT_MISSING');

    const frozenStrategy = {
      ...DEFAULT_STRATEGY,
      operationalSnapshot: {
        schemaVersion: 1,
        containerSpecs: SEED_CONTAINERS,
        loadingRule: SEED_LOADING_RULE,
        repackConfig: SEED_REPACK_CONFIG,
        oceanRules: [],
        orders: [],
        units: makeUnitsFromPlacements([tall]),
      },
    } as unknown as LoadingPlanCandidate['strategySnapshot'];
    const frozenPlan = candidatePlan([container], {
      planStatus: 'SELECTED',
      strategySnapshot: frozenStrategy,
    });
    const frozen = getPlanJobOutputQualification({
      plan: frozenPlan,
      containers: [container],
      context: { ...baseContext, containerSpecs: loweredSpecs },
      operationalSelected: true,
    });
    expect(frozen.blocked).toBe(false);
    expect(frozen.blockers).toHaveLength(0);
  });

  it('keeps print and native 3D replay layers on the same frozen specs and pallet sizes for selected plans', () => {
    const basePlacement = makePlacement('u-base', 3500, {
      unitCode: 'PLT-BASE-TALL',
      posXMm: 0,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 1300,
      bearingLevel: 'A',
      maxLoadOnTopKg: 2200,
    });
    const upperPlacement = makePlacement('u-upper', 1090, {
      unitCode: 'PLT-UPPER',
      posXMm: 0,
      posYMm: 0,
      posZMm: 1300,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 800,
      bearingLevel: 'B',
      maxLoadOnTopKg: 0,
    });
    const container = makeContainerWithPlacements('ctn-frozen', [upperPlacement, basePlacement]);
    const frozenUnits = makeUnitsFromPlacements([basePlacement, upperPlacement]);
    const frozenSpecs = SEED_CONTAINERS;
    const frozenStrategy = {
      ...DEFAULT_STRATEGY,
      operationalSnapshot: {
        schemaVersion: 1,
        containerSpecs: frozenSpecs,
        loadingRule: SEED_LOADING_RULE,
        repackConfig: SEED_REPACK_CONFIG,
        oceanRules: [],
        orders: [],
        units: frozenUnits,
      },
    } as unknown as LoadingPlanCandidate['strategySnapshot'];

    const printSequence = sequencePlacementsWithSteps(container.placements);
    expect(printSequence.map((p) => p.unitId)).toEqual(['u-base', 'u-upper']);
    expect(printSequence.map((p) => p.layerNo)).toEqual([1, 2]);

    // Current store inputs diverge: shorter base pallet and lowered container door.
    const shortStoreUnits = frozenUnits.map((u) =>
      u.id === 'u-base' ? { ...u, lengthMm: 1000, widthMm: 1000, heightMm: 700 } : u,
    );
    const selectedPlan = makeFullPlan(container, {
      planStatus: 'SELECTED',
      strategySnapshot: frozenStrategy,
    });
    const plannerPlan = smartpackToPlannerPlan({
      plan: selectedPlan,
      containers: [container],
      containerSpecs: loweredSpecs,
      allUnits: shortStoreUnits,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    });
    // Frozen snapshot container spec wins over the lowered current master spec.
    expect(plannerPlan.vehicles[0].cargo.h).toBeCloseTo(
      SEED_CONTAINERS.find((s) => s.code === '20GP')!.innerHeightMm / 1000,
      3,
    );
    expect(plannerPlan.lines.find((l) => l.id === 'u-base')!.spec.dims.h).toBeCloseTo(1.3, 3);
    const steps = loadingSequence(plannerPlan, container.id);
    expect(steps.map((s) => s.unitId)).toEqual(['u-base#0', 'u-upper#0']);
    expect(steps.map((s) => s.layer)).toEqual([1, 2]);

    // Legacy selected record without snapshot: replay uses placement-derived frozen sizes.
    const legacyPlan = makeFullPlan(container, { planStatus: 'SELECTED' });
    const legacyResolved = resolvePlanPlanningInputs({
      plan: legacyPlan,
      containers: [container],
      containerSpecs: loweredSpecs,
      allUnits: shortStoreUnits,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    });
    expect(legacyResolved.frozen).toBe(true);
    expect(legacyResolved.operationalSnapshot).toBeNull();
    expect(legacyResolved.allUnits.find((u) => u.id === 'u-base')?.heightMm).toBe(1300);
    expect(
      legacyResolved.containerSpecs.find((s) => s.code === '20GP')!.doorHeightMm,
    ).toBeGreaterThanOrEqual(1300);
    const legacyPlanner = smartpackToPlannerPlan({
      plan: legacyPlan,
      containers: [container],
      containerSpecs: loweredSpecs,
      allUnits: shortStoreUnits,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    });
    const legacySteps = loadingSequence(legacyPlanner, container.id);
    expect(legacySteps.map((s) => s.unitId)).toEqual(['u-base#0', 'u-upper#0']);
    expect(legacySteps.map((s) => s.layer)).toEqual([1, 2]);

    // Candidate plans keep live store inputs.
    const candidatePlan = makeFullPlan(container, { planStatus: 'CANDIDATE' });
    const candidatePlanner = smartpackToPlannerPlan({
      plan: candidatePlan,
      containers: [container],
      containerSpecs: SEED_CONTAINERS,
      allUnits: shortStoreUnits,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    });
    expect(candidatePlanner.lines.find((l) => l.id === 'u-base')!.spec.dims.h).toBeCloseTo(0.7, 3);
  });
});

describe('workbench current-qualification recommendation selection (R11-P1-5)', () => {
  const placement = makePlacement('u-current-ok', 200);
  const context = {
    containerSpecs: SEED_CONTAINERS,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    strategySnapshot: DEFAULT_STRATEGY,
  };

  it('switches the batch default and recommendation badge together when the persisted recommended plan is ineligible', () => {
    const staleRecommended = makeFullPlan(
      makeContainerWithPlacements('ctn-r11-stale', [placement]),
      {
        id: 'plan-r11-stale-rec',
        isRecommended: true,
        unplacedCount: 1,
        unplacedUnitIds: ['u-r11-unplaced'],
      },
    );
    const eligibleFallback = makeFullPlan(
      makeContainerWithPlacements('ctn-r11-fallback', [placement]),
      { id: 'plan-r11-fallback', isRecommended: false },
    );
    const plans = [staleRecommended, eligibleFallback];
    const isEligible = (plan: LoadingPlanCandidate) =>
      isPlanCurrentlyEligible({
        plan,
        currentPlan: staleRecommended,
        currentContainers: staleRecommended.containers,
        context,
        units: makeUnitsFromPlacements([placement]),
      });

    expect(isEligible(staleRecommended)).toBe(false);
    expect(isEligible(eligibleFallback)).toBe(true);

    const selection = resolveWorkbenchRecommendedSelection(plans, isEligible);
    expect(selection.recommendedPlan?.id).toBe('plan-r11-fallback');
    expect(selection.defaultPlan?.id).toBe(selection.recommendedPlan?.id);
    // The stale persisted flag on the blocked plan no longer drives the badge.
    expect(plans.filter((p) => p.id === selection.recommendedPlan?.id)).toHaveLength(1);
    expect(selection.recommendedPlan?.isRecommended).toBe(false);
  });

  it('reports no recommended plan and keeps the structural fallback when every plan is ineligible', () => {
    const first = makeFullPlan(makeContainerWithPlacements('ctn-r11-a', [placement]), {
      id: 'plan-r11-a',
      isRecommended: true,
      unplacedCount: 1,
      unplacedUnitIds: ['u-r11-missing-a'],
    });
    const second = makeFullPlan(makeContainerWithPlacements('ctn-r11-b', [placement]), {
      id: 'plan-r11-b',
      isRecommended: false,
      unplacedCount: 1,
      unplacedUnitIds: ['u-r11-missing-b'],
    });
    const plans = [first, second];
    const selection = resolveWorkbenchRecommendedSelection(plans, () => false);

    expect(selection.recommendedPlan).toBeUndefined();
    expect(selection.defaultPlan?.id).toBe('plan-r11-a');
  });
});

describe('recommendation eligibility switching regression (R3-P1-7 / P1-5 dynamic verification)', () => {
  const context: PlanContainerValidationContext = {
    containerSpecs: SEED_CONTAINERS,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    strategySnapshot: DEFAULT_STRATEGY,
  };
  const light = makePlacement('u-rec-light', 1200);
  const lightUnits = makeUnitsFromPlacements([light]);

  it('moves the effective recommendation and batch default away and back as current draft eligibility changes', () => {
    const planA = makeFullPlan(makeContainerWithPlacements('ctn-rec-a', [light]), {
      id: 'plan-rec-a',
      isRecommended: true,
    });
    const planB = makeFullPlan(makeContainerWithPlacements('ctn-rec-b', [light]), {
      id: 'plan-rec-b',
      isRecommended: false,
    });
    const plans = [planA, planB];
    const currentPlan = planA;

    const selectionFor = (currentContainers: SolvedContainer[]) => {
      const isEligible = (plan: LoadingPlanCandidate) =>
        isPlanCurrentlyEligible({
          plan,
          currentPlan,
          currentContainers,
          context,
          units: lightUnits,
        });
      return { isEligible, ...resolveWorkbenchRecommendedSelection(plans, isEligible) };
    };

    // Baseline: the persisted recommended plan A is still eligible, so it keeps badge + default.
    const initial = selectionFor(planA.containers);
    expect(initial.isEligible(planA)).toBe(true);
    expect(initial.isEligible(planB)).toBe(true);
    expect(initial.recommendedPlan?.id).toBe('plan-rec-a');
    expect(initial.defaultPlan?.id).toBe('plan-rec-a');

    // Drafting a FLOOR_LOAD failure into the current plan A disqualifies only A; badge + default move to B.
    const failingDraft = makeContainerWithPlacements('ctn-rec-a-draft', [
      makePlacement('u-rec-heavy', 4800),
    ]);
    expect(failingDraft.checks.items.find((item) => item.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
    const broken = selectionFor([failingDraft]);
    expect(broken.isEligible(planA)).toBe(false);
    expect(broken.isEligible(planB)).toBe(true);
    expect(broken.recommendedPlan?.id).toBe('plan-rec-b');
    expect(broken.recommendedPlan?.isRecommended).toBe(false);
    expect(broken.defaultPlan?.id).toBe('plan-rec-b');

    // Undoing the bad draft restores A as the effective recommendation and default.
    const restored = selectionFor(planA.containers);
    expect(restored.recommendedPlan?.id).toBe('plan-rec-a');
    expect(restored.defaultPlan?.id).toBe('plan-rec-a');
  });

  it('switches the effective recommendation when a master-data limit flips plan eligibility', () => {
    const tightSpec = { ...c20, unitLengthLoadKgPerM: 1100 };
    const tightContext: PlanContainerValidationContext = {
      ...context,
      containerSpecs: SEED_CONTAINERS.map((spec) => (spec.code === c20.code ? tightSpec : spec)),
    };
    const planA = makeFullPlan(
      makeContainerWithPlacements('ctn-rec-limit-a', [makePlacement('u-rec-1200', 1200)]),
      { id: 'plan-rec-limit-a', isRecommended: true },
    );
    // Plan B's stored snapshot already matches the lowered limit (re-solved after the master change).
    const containerB = makeContainerWithPlacements('ctn-rec-limit-b', [makePlacement('u-rec-800', 800)]);
    containerB.checks = evaluateContainer(
      containerB.placements,
      tightSpec,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      DEFAULT_STRATEGY,
    ).checks;
    const planB = makeFullPlan(containerB, { id: 'plan-rec-limit-b', isRecommended: false });
    const plans = [planA, planB];
    const currentPlan = planA;
    const units = makeUnitsFromPlacements([
      makePlacement('u-rec-1200', 1200),
      makePlacement('u-rec-800', 800),
    ]);

    const selectionFor = (ctx: PlanContainerValidationContext) => {
      const isEligible = (plan: LoadingPlanCandidate) =>
        isPlanCurrentlyEligible({
          plan,
          currentPlan,
          currentContainers: planA.containers,
          context: ctx,
          units,
        });
      return { isEligible, ...resolveWorkbenchRecommendedSelection(plans, isEligible) };
    };

    // With the old master limit, A passes and B's snapshot is stale relative to the restored limit.
    const before = selectionFor(context);
    expect(before.isEligible(planA)).toBe(true);
    expect(before.isEligible(planB)).toBe(false);
    expect(before.recommendedPlan?.id).toBe('plan-rec-limit-a');

    // Lowering the container floor-load limit disqualifies A and promotes B in both the badge and default.
    const after = selectionFor(tightContext);
    expect(after.isEligible(planA)).toBe(false);
    expect(after.isEligible(planB)).toBe(true);
    expect(after.recommendedPlan?.id).toBe('plan-rec-limit-b');
    expect(after.defaultPlan?.id).toBe('plan-rec-limit-b');

    // Restoring the master limit flips the recommendation back to the persisted recommended plan.
    const reverted = selectionFor(context);
    expect(reverted.recommendedPlan?.id).toBe('plan-rec-limit-a');
    expect(reverted.defaultPlan?.id).toBe('plan-rec-limit-a');
  });

  it('keeps the eligibility verdict locale-independent while localized blocker copy follows the locale', () => {
    const heavyPlan = makeFullPlan(
      makeContainerWithPlacements('ctn-rec-locale', [makePlacement('u-rec-heavy-locale', 4800)]),
      { id: 'plan-rec-locale', isRecommended: true },
    );
    const cleanPlan = makeFullPlan(makeContainerWithPlacements('ctn-rec-clean', [light]), {
      id: 'plan-rec-clean',
      isRecommended: false,
    });

    const results = (['zh', 'en'] as const).map((locale) => {
      const isEligible = (plan: LoadingPlanCandidate) =>
        isPlanCurrentlyEligible({
          plan,
          currentPlan: heavyPlan,
          currentContainers: heavyPlan.containers,
          context,
          units: lightUnits,
          locale,
        });
      const selection = resolveWorkbenchRecommendedSelection([heavyPlan, cleanPlan], isEligible);
      const qualification = getPlanJobOutputQualification({
        plan: heavyPlan,
        containers: heavyPlan.containers,
        context,
        operationalSelected: false,
        locale,
      });
      return {
        eligibility: [isEligible(heavyPlan), isEligible(cleanPlan)],
        recommendedId: selection.recommendedPlan?.id,
        defaultId: selection.defaultPlan?.id,
        blocked: qualification.blocked,
        failureCodes: qualification.blockers.flatMap((b) => b.failures.map((f) => f.code)),
      };
    });

    for (const result of results) {
      expect(result.eligibility).toEqual([false, true]);
      expect(result.recommendedId).toBe('plan-rec-clean');
      expect(result.defaultId).toBe('plan-rec-clean');
      expect(result.blocked).toBe(true);
      expect(result.failureCodes).toContain('FLOOR_LOAD');
    }
    expect(results[0].failureCodes).toEqual(results[1].failureCodes);

    // Localized copy does follow the caller's locale for translated blockers (legacy selected snapshot).
    const legacySelected = makeFullPlan(makeContainerWithPlacements('ctn-rec-legacy', [light]), {
      id: 'plan-rec-legacy',
      planStatus: 'SELECTED',
      isRecommended: false,
    });
    const localeLabels: Record<'zh' | 'en', string> = { zh: '', en: '' };
    for (const locale of ['zh', 'en'] as const) {
      const blocked = getPlanJobOutputQualification({
        plan: legacySelected,
        containers: legacySelected.containers,
        context,
        operationalSelected: true,
        locale,
      });
      expect(blocked.blocked).toBe(true);
      expect(blocked.blockers[0].failures[0].code).toBe('SELECTION_SNAPSHOT_MISSING');
      localeLabels[locale] = blocked.blockers[0].failures[0].label;
    }
    expect(localeLabels.zh).toBe('选定快照校验');
    expect(localeLabels.en).toBe('Selection snapshot validation');
  });

  it('uses persisted isRecommended only as a tie-breaker among currently eligible plans', () => {
    const eligible = [
      makeFullPlan(makeContainerWithPlacements('ctn-rec-t1', [light]), { id: 'plan-rec-t1', isRecommended: false }),
      makeFullPlan(makeContainerWithPlacements('ctn-rec-t2', [light]), { id: 'plan-rec-t2', isRecommended: true }),
    ];
    const chosen = resolveWorkbenchRecommendedSelection(eligible, () => true);
    expect(chosen.recommendedPlan?.id).toBe('plan-rec-t2');
    expect(chosen.defaultPlan?.id).toBe('plan-rec-t2');

    const noneFlagged = eligible.map((p) => ({ ...p, isRecommended: false }));
    const first = resolveWorkbenchRecommendedSelection(noneFlagged, () => true);
    expect(first.recommendedPlan?.id).toBe('plan-rec-t1');
    expect(first.defaultPlan?.id).toBe('plan-rec-t1');

    // An ineligible persisted recommendation loses even when it appears earlier in the list.
    const flaggedIneligible = eligible.map((p) => ({ ...p, isRecommended: p.id === 'plan-rec-t1' }));
    const fallback = resolveWorkbenchRecommendedSelection(flaggedIneligible, (p) => p.id !== 'plan-rec-t1');
    expect(fallback.recommendedPlan?.id).toBe('plan-rec-t2');
    expect(fallback.defaultPlan?.id).toBe('plan-rec-t2');

    expect(resolveWorkbenchRecommendedSelection([], () => true)).toEqual({
      recommendedPlan: undefined,
      defaultPlan: undefined,
    });
  });

  it('wires the current-qualification recommendation into both badges, the batch default and the no-feasible banner', () => {
    expect(workbenchSource).toContain('const effectiveRecommendedPlan = displaySelection.recommendedPlan;');
    expect(workbenchSource).toContain('const selection = resolveWorkbenchRecommendedSelection(groupPlans, isPlanEligible);');
    expect(workbenchSource).toContain('const hasRecommendedCandidate = Boolean(effectiveRecommendedPlan);');
    expect(workbenchSource).toMatch(/if \(grp\?\.defaultPlan\) setActivePlan\(grp\.defaultPlan\.id\);/);
    expect(workbenchSource).toMatch(/effectiveRecommendedPlan\?\.id === p\.id && <Award/);
    expect(workbenchSource).toMatch(/effectiveRecommendedPlan\?\.id === p\.id && <span[^>]*>\{t\('sp\.workbench\.badgeSystemRecommended'\)\}/);
    // Persisted isRecommended flags must not drive the badge or the batch selection directly.
    expect(workbenchSource).not.toMatch(/\bp\.isRecommended\s*&&/);
    expect(workbenchSource).not.toMatch(/\.find\(\(p\)\s*=>\s*p\.isRecommended\)/);
  });
});
