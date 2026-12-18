import { describe, expect, it } from 'vitest';
import {
  evaluateContainer,
  findHazmatMatrixConflicts,
  getHardConstraintFailures,
  packUnitsIntoSingleContainer,
  qualifyPlanInputsAgainstCurrentMaster,
  repackSingleContainer,
  resolveHazmatMatrixRule,
  solveBatch3Candidates,
  validateUnitMove,
} from './engine';
import type { SmartPackLoadingRule } from './engine';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import type {
  KdOrder,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  Placement3D,
  SolvedContainer,
} from './types';

const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;

const allowPolicy: LoadingStrategy = {
  ...DEFAULT_STRATEGY,
  hazmatMixMode: 'ALLOW',
  allowOrderMerge: true,
};

function makeOrder(id = 'ord-hazmat'): KdOrder {
  return {
    id,
    orderNo: id,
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

function makePlacement(
  unitId: string,
  hazmatClass: string | undefined,
  posXMm: number,
  isHazmat = true,
): Placement3D {
  return {
    unitId,
    unitCode: unitId,
    unitName: `Pallet ${unitId}`,
    partSummary: 'Part',
    orderId: 'ord-hazmat',
    orderNo: 'ord-hazmat',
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
    bearingLevel: 'A',
    isHazmat,
    ...(hazmatClass !== undefined ? { hazmatClass } : {}),
  };
}

function makeUnit(unitId: string, hazmatClass: string | undefined): LoadingUnit {
  return {
    id: unitId,
    orderId: 'ord-hazmat',
    orderNo: 'ord-hazmat',
    unitCode: unitId,
    unitName: `Pallet ${unitId}`,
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
    isHazmat: true,
    ...(hazmatClass !== undefined ? { hazmatClass } : {}),
    isIrregular: false,
    planStatus: 'UNPLANNED',
  };
}

function makeSolvedContainer(placements: Placement3D[], strategy: LoadingStrategy): SolvedContainer {
  const evalRes = evaluateContainer(
    placements,
    c20,
    SEED_LOADING_RULE,
    SEED_REPACK_CONFIG,
    undefined,
    undefined,
    strategy,
  );
  return {
    id: 'ctn-hazmat-1',
    planId: 'plan-hazmat',
    orderId: placements[0]?.orderId ?? null,
    orderNo: placements[0]?.orderNo ?? '',
    virtualCtnNo: null,
    containerSeq: 1,
    containerCode: '20GP',
    status: 'WAIT_OP',
    hasHazmat: evalRes.hasHazmat,
    unitCount: placements.length,
    cargoWeightKg: evalRes.cargoWeightKg,
    volumeLoadPct: evalRes.volumeLoadPct,
    usedVolumeM3: evalRes.usedVolumeM3,
    placements,
    checks: evalRes.checks,
  };
}

describe('hazmatMatrix shared hard validation (R7-P0-7)', () => {
  const seedMatrix = SEED_LOADING_RULE.hazmatMatrix;

  it('resolves the project seed matrix symmetrically and defaults unknown cross-class pairs to never', () => {
    // Project seed matrix never/allow pairs
    expect(resolveHazmatMatrixRule(seedMatrix, '9', '3')).toBe('never');
    expect(resolveHazmatMatrixRule(seedMatrix, '3', '9')).toBe('never');
    expect(resolveHazmatMatrixRule(seedMatrix, '2.1', '9')).toBe('never'); // seed defines only '9' -> '2.1'
    expect(resolveHazmatMatrixRule(seedMatrix, '9', '8')).toBe('separate');
    expect(resolveHazmatMatrixRule(seedMatrix, '8', '9')).toBe('separate');
    expect(resolveHazmatMatrixRule(seedMatrix, '9', '9')).toBe('ok');
    expect(resolveHazmatMatrixRule(seedMatrix, '3', '5.1')).toBe('separate');
    // Distinct classes without an explicit matrix allowance are forbidden by default
    expect(resolveHazmatMatrixRule(seedMatrix, '3', '8')).toBe('never');
    expect(resolveHazmatMatrixRule(seedMatrix, '6.1', '7')).toBe('never');
    // Same class without an explicit entry remains allowed
    expect(resolveHazmatMatrixRule(seedMatrix, '2.1', '2.1')).toBe('ok');
    // Explicit matrix entries override defaults
    const custom: LoadingRuleConfig['hazmatMatrix'] = {
      '9': { '3': 'ok', '8': 'never' },
      '3': { '9': 'ok' },
      '8': { '9': 'never' },
    };
    expect(resolveHazmatMatrixRule(custom, '9', '3')).toBe('ok');
    expect(resolveHazmatMatrixRule(custom, '9', '8')).toBe('never');
  });

  it('detects the seed never pair (9 + 3) while allowing explicit ok/separate combinations', () => {
    const haz9 = makePlacement('u-haz-9', '9', 1000);
    const haz3 = makePlacement('u-haz-3', '3', 4000);
    const haz8 = makePlacement('u-haz-8', '8', 4000);
    const haz9b = makePlacement('u-haz-9b', '9', 4000);

    const neverConflicts = findHazmatMatrixConflicts([haz9, haz3], seedMatrix);
    expect(neverConflicts).toHaveLength(1);
    expect([neverConflicts[0].classA, neverConflicts[0].classB].sort()).toEqual(['3', '9']);

    expect(findHazmatMatrixConflicts([haz9, haz8], seedMatrix)).toHaveLength(0);
    expect(findHazmatMatrixConflicts([haz9, haz9b], seedMatrix)).toHaveLength(0);
    expect(findHazmatMatrixConflicts([haz9, makePlacement('u-normal', undefined, 4000, false)], seedMatrix)).toHaveLength(0);
  });

  it('rejects never pairs and accepts allowed pairs in per-pallet validateUnitMove', () => {
    const haz9 = makePlacement('u-haz-9', '9', 1000);
    const haz3 = makePlacement('u-haz-3', '3', 4000);
    const haz8 = makePlacement('u-haz-8', '8', 4000);
    const haz9b = makePlacement('u-haz-9b', '9', 4000);

    const blocked = validateUnitMove(haz3, [haz9], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true);
    expect(blocked.ok).toBe(false);
    expect(blocked.reasons.join('|')).toContain('危规同柜矩阵禁止');

    const allowedSeparate = validateUnitMove(haz8, [haz9], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true);
    expect(allowedSeparate.ok).toBe(true);

    const allowedSameClass = validateUnitMove(haz9b, [haz9], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true);
    expect(allowedSameClass.ok).toBe(true);

    // Custom matrix can allow a seed-never pair and forbid a seed-allowed pair
    const customRule: LoadingRuleConfig = {
      ...SEED_LOADING_RULE,
      hazmatMatrix: {
        '9': { '3': 'ok', '8': 'never' },
        '3': { '9': 'ok' },
        '8': { '9': 'never' },
      },
    };
    expect(
      validateUnitMove(haz3, [haz9], c20, customRule, SEED_REPACK_CONFIG, true).ok,
    ).toBe(true);
    expect(
      validateUnitMove(haz8, [haz9], c20, customRule, SEED_REPACK_CONFIG, true).ok,
    ).toBe(false);
  });

  it('fails the container-level HAZMAT hard check for never pairs and passes allowed pairs', () => {
    const haz9 = makePlacement('u-haz-9', '9', 1000);
    const haz3 = makePlacement('u-haz-3', '3', 4000);
    const haz8 = makePlacement('u-haz-8', '8', 4000);
    const haz9b = makePlacement('u-haz-9b', '9', 4000);

    const neverEval = evaluateContainer(
      [haz9, haz3],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      allowPolicy,
    );
    const neverHazmat = neverEval.checks.items.find((item) => item.code === 'HAZMAT')!;
    expect(neverHazmat.status).toBe('FAIL');
    expect(neverHazmat.actualText).toContain('危规矩阵禁止同柜');
    expect(getHardConstraintFailures(neverEval.checks).map((i) => i.code)).toEqual(['HAZMAT']);

    for (const allowedPlacements of [
      [haz9, haz8], // separate
      [haz9, haz9b], // ok
    ]) {
      const allowedEval = evaluateContainer(
        allowedPlacements,
        c20,
        SEED_LOADING_RULE,
        SEED_REPACK_CONFIG,
        undefined,
        undefined,
        allowPolicy,
      );
      expect(allowedEval.checks.items.find((item) => item.code === 'HAZMAT')?.status).toBe('PASS');
      expect(getHardConstraintFailures(allowedEval.checks)).toHaveLength(0);
    }
  });

  it('keeps never pairs apart in initial solve, single-container repack and container packing', () => {
    const unit9 = makeUnit('u-haz-9', '9');
    const unit3 = makeUnit('u-haz-3', '3');
    const unit8 = makeUnit('u-haz-8', '8');

    // Initial packing: never pair cannot share one container; allowed separate pair can.
    const blockedPack = packUnitsIntoSingleContainer(
      [unit9, unit3],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      { samePartPriority: true, crossPalletSupport: true },
    );
    expect(blockedPack.placements).toHaveLength(1);
    expect(blockedPack.unplaced.map((u) => u.id)).toHaveLength(1);
    expect(
      blockedPack.placements.every((p) => !(p.hazmatClass === '9') || !blockedPack.unplaced.some((u) => u.hazmatClass === '3')),
    ).toBe(true);

    const allowedPack = packUnitsIntoSingleContainer(
      [unit9, unit8],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      { samePartPriority: true, crossPalletSupport: true },
    );
    expect(allowedPack.placements).toHaveLength(2);
    expect(allowedPack.unplaced).toHaveLength(0);

    // Repack (精调) cannot co-locate a never pair either.
    const repackBlocked = repackSingleContainer(
      [unit9, unit3],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(repackBlocked.placements).toHaveLength(1);
    expect(repackBlocked.unplaced).toHaveLength(1);

    const repackAllowed = repackSingleContainer(
      [unit9, unit8],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(repackAllowed.placements).toHaveLength(2);
    expect(repackAllowed.unplaced).toHaveLength(0);
    expect(repackAllowed.evalResult.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');

    // Batch solver (初算): never pair is segregated into separate containers, allowed pair shares one.
    const order = makeOrder();
    const blockedCandidates = solveBatch3Candidates({
      taskNo: 'TSK-HAZ-001',
      orders: [order],
      units: [unit9, unit3],
      containers: SEED_CONTAINERS,
      strategy: DEFAULT_STRATEGY,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    for (const candidate of blockedCandidates) {
      for (const ctn of candidate.containers) {
        const classes = new Set(ctn.placements.map((p) => p.hazmatClass));
        expect(classes.has('9') && classes.has('3')).toBe(false);
      }
    }
    expect(blockedCandidates[0].containers.length).toBeGreaterThanOrEqual(2);

    const allowedCandidates = solveBatch3Candidates({
      taskNo: 'TSK-HAZ-002',
      orders: [order],
      units: [unit9, unit8],
      containers: SEED_CONTAINERS,
      strategy: DEFAULT_STRATEGY,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    const allowedPlan = allowedCandidates[0];
    expect(allowedPlan.unplacedCount).toBe(0);
    expect(
      allowedPlan.containers.some((ctn) => {
        const classes = new Set(ctn.placements.map((p) => p.hazmatClass));
        return classes.has('9') && classes.has('8');
      }),
    ).toBe(true);
  });

  it('surfaces the matrix conflict as a shared blocker for selection and formal output qualification', () => {
    const haz9 = makePlacement('u-haz-9', '9', 1000);
    const haz3 = makePlacement('u-haz-3', '3', 4000);
    const haz8 = makePlacement('u-haz-8', '8', 4000);

    const neverContainer = makeSolvedContainer([haz9, haz3], allowPolicy);
    const allowedContainer = makeSolvedContainer([haz9, haz8], allowPolicy);

    const context = {
      containerSpecs: SEED_CONTAINERS,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      strategySnapshot: allowPolicy,
    };

    const blocked = qualifyPlanInputsAgainstCurrentMaster({
      containers: [neverContainer],
      context,
    });
    expect(blocked.blockers).toHaveLength(1);
    expect(blocked.blockers[0].failures.map((f) => f.code)).toContain('HAZMAT');
    expect(blocked.blockers[0].failures.find((f) => f.code === 'HAZMAT')?.actualText).toContain(
      '危规矩阵禁止同柜',
    );

    const allowed = qualifyPlanInputsAgainstCurrentMaster({
      containers: [allowedContainer],
      context,
    });
    expect(allowed.stale).toBe(false);
    expect(allowed.blockers).toHaveLength(0);

    // Tightening the current matrix rule makes a stored allowed snapshot stale and fails HAZMAT.
    const tightenedRule: LoadingRuleConfig = {
      ...SEED_LOADING_RULE,
      hazmatMatrix: {
        ...SEED_LOADING_RULE.hazmatMatrix,
        '9': { ...SEED_LOADING_RULE.hazmatMatrix['9'], '8': 'never' },
        '8': { ...SEED_LOADING_RULE.hazmatMatrix['8'], '9': 'never' },
      },
    };
    const tightened = qualifyPlanInputsAgainstCurrentMaster({
      containers: [allowedContainer],
      context: { ...context, loadingRule: tightenedRule },
    });
    expect(tightened.stale).toBe(true);
    expect(tightened.blockers[0].failures.map((f) => f.code).sort()).toEqual([
      'HAZMAT',
      'STALE_PLAN_INPUTS',
    ]);
  });
});

describe('hazmatMatrix separate separation distance (R10-P1-4)', () => {
  // haz9 occupies x 1000..2000, so a 1000 mm-wide peer at >= 3000 keeps the 1000 mm minimum.
  const haz9 = makePlacement('u-haz-9', '9', 1000);
  const haz8Touching = makePlacement('u-haz-8-touch', '8', 2000); // 0 mm gap
  const haz8Below = makePlacement('u-haz-8-999', '8', 2999); // 999 mm gap
  const haz8Exact = makePlacement('u-haz-8-exact', '8', 3000); // 1000 mm gap (boundary)

  it('detects separate pairs below the configured clearance and allows the exact boundary', () => {
    const touching = findHazmatMatrixConflicts(
      [haz9, haz8Touching],
      SEED_LOADING_RULE.hazmatMatrix,
      SEED_LOADING_RULE,
    );
    expect(touching).toHaveLength(1);
    expect(touching[0].rule).toBe('separate');
    expect(touching[0].requiredSeparationMm).toBe(1000);
    expect(touching[0].actualSeparationMm).toBe(0);

    expect(
      findHazmatMatrixConflicts([haz9, haz8Below], SEED_LOADING_RULE.hazmatMatrix, SEED_LOADING_RULE),
    ).toHaveLength(1);
    expect(
      findHazmatMatrixConflicts([haz9, haz8Exact], SEED_LOADING_RULE.hazmatMatrix, SEED_LOADING_RULE),
    ).toHaveLength(0);
  });

  it('rejects touching separate pairs in per-pallet validateUnitMove and accepts the critical distance', () => {
    const blockedTouch = validateUnitMove(
      haz8Touching,
      [haz9],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(blockedTouch.ok).toBe(false);
    expect(blockedTouch.reasons.join('|')).toContain('隔离间距不小于 1000 mm');

    const blockedBelow = validateUnitMove(
      haz8Below,
      [haz9],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(blockedBelow.ok).toBe(false);
    expect(blockedBelow.reasons.join('|')).toContain('实测 999 mm');

    const allowedExact = validateUnitMove(
      haz8Exact,
      [haz9],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(allowedExact.ok).toBe(true);
    expect(
      validateUnitMove(haz8Touching, [haz9], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true).reasons,
    ).toHaveLength(1);
  });

  it('fails the container-level HAZMAT hard check for insufficient separation and passes at the boundary', () => {
    const blockedEval = evaluateContainer(
      [haz9, haz8Below],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      allowPolicy,
    );
    const blockedHazmat = blockedEval.checks.items.find((i) => i.code === 'HAZMAT')!;
    expect(blockedHazmat.status).toBe('FAIL');
    expect(blockedHazmat.actualText).toContain('危规矩阵隔离间距不足');
    expect(blockedHazmat.actualText).toContain('要求 ≥ 1000 mm');
    expect(getHardConstraintFailures(blockedEval.checks).map((i) => i.code)).toContain('HAZMAT');

    const allowedEval = evaluateContainer(
      [haz9, haz8Exact],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      allowPolicy,
    );
    expect(allowedEval.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');
    expect(getHardConstraintFailures(allowedEval.checks)).toHaveLength(0);
  });

  it('blocks selection and formal output qualification for insufficient separation', () => {
    const blockedContainer = makeSolvedContainer([haz9, haz8Below], allowPolicy);
    const allowedContainer = makeSolvedContainer([haz9, haz8Exact], allowPolicy);
    const context = {
      containerSpecs: SEED_CONTAINERS,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      strategySnapshot: allowPolicy,
    };

    const blocked = qualifyPlanInputsAgainstCurrentMaster({ containers: [blockedContainer], context });
    expect(blocked.blockers).toHaveLength(1);
    const hazmatFailure = blocked.blockers[0].failures.find((f) => f.code === 'HAZMAT');
    expect(hazmatFailure?.actualText).toContain('危规矩阵隔离间距不足');

    const allowed = qualifyPlanInputsAgainstCurrentMaster({ containers: [allowedContainer], context });
    expect(allowed.stale).toBe(false);
    expect(allowed.blockers).toHaveLength(0);
  });

  it('lets a rule config override the separation distance in millimetres', () => {
    const overrideRule: SmartPackLoadingRule = { ...SEED_LOADING_RULE, hazmatSeparationMm: 1500 };
    const gap1200 = makePlacement('u-haz-8-1200', '8', 3200); // 1200 mm gap
    const gap1500 = makePlacement('u-haz-8-1500', '8', 3500); // 1500 mm gap

    expect(validateUnitMove(gap1200, [haz9], c20, overrideRule, SEED_REPACK_CONFIG, true).ok).toBe(false);
    expect(validateUnitMove(gap1500, [haz9], c20, overrideRule, SEED_REPACK_CONFIG, true).ok).toBe(true);
    expect(
      evaluateContainer([haz9, gap1200], c20, overrideRule, SEED_REPACK_CONFIG, undefined, undefined, allowPolicy)
        .checks.items.find((i) => i.code === 'HAZMAT')?.status,
    ).toBe('FAIL');
    expect(
      evaluateContainer([haz9, gap1500], c20, overrideRule, SEED_REPACK_CONFIG, undefined, undefined, allowPolicy)
        .checks.items.find((i) => i.code === 'HAZMAT')?.status,
    ).toBe('PASS');
    // Default settings contract (hazmatSeparationM = 1.0 m) keeps the same pair allowed.
    expect(validateUnitMove(gap1200, [haz9], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true).ok).toBe(true);
  });

  it('keeps separate pairs at least the configured clearance when packing and repacking', () => {
    const unit9 = makeUnit('u-haz-9', '9');
    const unit8 = makeUnit('u-haz-8', '8');
    const gapOnX = (placements: Placement3D[]): number => {
      const a = placements.find((p) => p.hazmatClass === '9')!;
      const b = placements.find((p) => p.hazmatClass === '8')!;
      const dx = Math.max(0, b.posXMm - (a.posXMm + a.sizeXMm), a.posXMm - (b.posXMm + b.sizeXMm));
      const dy = Math.max(0, b.posYMm - (a.posYMm + a.sizeYMm), a.posYMm - (b.posYMm + b.sizeYMm));
      const dz = Math.max(0, b.posZMm - (a.posZMm + a.sizeZMm), a.posZMm - (b.posZMm + b.sizeZMm));
      return Math.hypot(dx, dy, dz);
    };

    const packed = packUnitsIntoSingleContainer([unit9, unit8], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, {
      samePartPriority: true,
      crossPalletSupport: true,
    });
    expect(packed.placements).toHaveLength(2);
    expect(gapOnX(packed.placements)).toBeGreaterThanOrEqual(1000);

    const repacked = repackSingleContainer([unit9, unit8], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true);
    expect(repacked.placements).toHaveLength(2);
    expect(gapOnX(repacked.placements)).toBeGreaterThanOrEqual(1000);
    expect(repacked.evalResult.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');
  });
});
