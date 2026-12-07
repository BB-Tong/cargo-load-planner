import { describe, expect, it } from 'vitest';
import {
  buildContainerStepsCsv,
  evaluateContainer,
  repackSingleContainer,
  runPrecheck,
  solveBatch3Candidates,
  validateUnitMove,
} from './engine';
import {
  createInitialSeedState,
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';

describe('smartpack pure engine (Node environment)', () => {
  it('runs precheck, 3-candidate solver, evaluation, move validation, repack and pure CSV builder', () => {
    const seed = createInitialSeedState();
    const readyOrder = seed.orders.find((o) => o.id === 'ord-aion-001');
    expect(readyOrder).toBeDefined();
    if (!readyOrder) return;

    const orderUnits = seed.units.filter((u) => u.orderId === readyOrder.id);
    const orderItems = seed.items.filter((i) => i.orderId === readyOrder.id);

    const precheck = runPrecheck([readyOrder], orderItems, orderUnits, SEED_CONTAINERS, DEFAULT_STRATEGY);
    expect(precheck.ok).toBe(true);
    expect(precheck.issues.filter((i) => i.severity === 'ERROR')).toHaveLength(0);

    const plans = solveBatch3Candidates({
      taskNo: 'TSK-TEST-001',
      orders: [readyOrder],
      units: orderUnits,
      containers: SEED_CONTAINERS,
      strategy: DEFAULT_STRATEGY,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    expect(plans.length).toBeGreaterThanOrEqual(1);
    const firstPlan = plans[0];
    expect(firstPlan.containers.length).toBeGreaterThan(0);

    const ctn = firstPlan.containers[0];
    const spec = SEED_CONTAINERS.find((c) => c.code === ctn.containerCode) ?? SEED_CONTAINERS[0];
    const evalRes = evaluateContainer(ctn.placements, spec, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(evalRes.cargoWeightKg).toBeCloseTo(ctn.cargoWeightKg, 1);

    if (ctn.placements.length > 0) {
      const p0 = ctn.placements[0];
      const moveChk = validateUnitMove(
        p0,
        ctn.placements,
        spec,
        SEED_LOADING_RULE,
        SEED_REPACK_CONFIG,
        firstPlan.strategySnapshot.crossPalletSupport,
      );
      expect(moveChk.ok).toBe(true);
    }

    const repackRes = repackSingleContainer(
      orderUnits.slice(0, 3),
      spec,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(repackRes.placements.length).toBeGreaterThan(0);

    const csv = buildContainerStepsCsv(ctn, firstPlan.orderNos);
    expect(csv.filename).toContain(ctn.containerCode);
    expect(csv.filename.endsWith('.csv')).toBe(true);
    expect(csv.content.startsWith('\ufeff')).toBe(true);
    expect(csv.content).toContain('SmartPack 装柜作业指导书');
  });
});
