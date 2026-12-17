import { describe, expect, it } from 'vitest';
import { evaluateContainer } from './engine';
import { getPlanHardConstraintBlockers } from './pages/Workbench3DPage';
import { SEED_CONTAINERS, SEED_LOADING_RULE, SEED_REPACK_CONFIG } from './seedData';
import type { ContainerCheckReport, Placement3D, SolvedContainer } from './types';

const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;

function makePlacement(unitId: string, grossWeightKg: number): Placement3D {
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
