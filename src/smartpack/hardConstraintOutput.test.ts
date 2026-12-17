import { describe, expect, it } from 'vitest';
import {
  buildContainerStepsCsv,
  evaluateContainer,
  getHardConstraintFailures as getHardConstraintFailuresForTest,
} from './engine';
import {
  evaluatePlanPrintGate,
  fetchPlanOutputEligibility,
  getPlanHardConstraintBlockers,
  getPlanJobOutputQualification,
  isOperationalSelectedPlan,
  sequencedContainerPlacements,
} from './pages/Workbench3DPage';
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
    expect(getPlanHardConstraintBlockers([dangling])[0].failures.map((f) => f.actualText).join(' ')).toContain('悬空');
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
