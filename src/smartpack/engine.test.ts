import { describe, expect, it } from 'vitest';
import {
  buildContainerStepsCsv,
  computeVolumeWeightedLoadPct,
  evaluateContainer,
  getHardConstraintFailures,
  repackSingleContainer,
  resolveOceanDestRuleForContainer,
  runPrecheck,
  solveBatch3Candidates,
  validateUnitMove,
} from './engine';
import type { ContainerCheckReport, OceanDestRule, Placement3D, SolvedContainer } from './types';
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

  it('computes volume-weighted load pct identically (40HQ 90% + 20GP 30% = 71.81%) and excludes VOIDED', () => {
    const makeCtn = (id: string, containerCode: string, volumeLoadPct: number, status: SolvedContainer['status'] = 'WAIT_OP'): SolvedContainer => ({
      id,
      planId: 'p1',
      orderId: 'o1',
      orderNo: 'O1',
      virtualCtnNo: null,
      containerSeq: 1,
      containerCode,
      status,
      hasHazmat: false,
      unitCount: 1,
      cargoWeightKg: 5000,
      volumeLoadPct,
      usedVolumeM3: 10,
      placements: [],
      checks: {
        triState: 'PASS',
        cogXMm: 0,
        cogYMm: 0,
        cogZMm: 0,
        cogXOffsetPct: 0,
        cogYOffsetPct: 0,
        segmentSharesPct: [33, 34, 33],
        maxEndSharePct: 34,
        floorPeakKgPerM: 1000,
        dunnageEstKg: 31,
        vgmWeightKg: 9000,
        vgmLimitKg: 30000,
        highwayAxleRatioPct: 50,
        maxVoidGapMm: 0,
        braceSuggestions: [],
        items: [],
      },
    });

    const pct = computeVolumeWeightedLoadPct(
      [makeCtn('c1', '40HQ', 90), makeCtn('c2', '20GP', 30)],
      SEED_CONTAINERS,
    );
    expect(pct).toBe(71.81);

    expect(computeVolumeWeightedLoadPct([makeCtn('c1', '20GP', 42.37)], SEED_CONTAINERS)).toBe(42.37);
    expect(
      computeVolumeWeightedLoadPct(
        [makeCtn('c1', '40HQ', 90), makeCtn('c2', '20GP', 30, 'VOIDED')],
        SEED_CONTAINERS,
      ),
    ).toBe(90);
  });

  it('resolves per-container ocean destination rules by specificity and merges co-loaded orders conservatively', () => {
    const rules: OceanDestRule[] = [
      ...SEED_OCEAN_RULES,
      {
        id: 'or-it-20gp-msc',
        destCountry: 'IT',
        destCountryName: '意大利',
        shippingLine: 'MSC',
        containerCode: '20GP',
        maxVgmOverrideKg: 19500,
        maxCogEccentricMm: 400,
        allowCoLoad: false,
        allowAboveRack: false,
        ippcWoodNotice: '意大利20GP限重19.5t',
      },
      {
        id: 'or-th-40hq-wildline',
        destCountry: 'TH',
        destCountryName: '泰国',
        shippingLine: '*',
        containerCode: '40HQ',
        maxVgmOverrideKg: 28800,
        maxCogEccentricMm: 550,
        allowCoLoad: true,
        allowAboveRack: true,
        ippcWoodNotice: '泰国40HQ规则',
      },
    ];
    const orders = [
      { id: 'ord-th', destCountry: 'TH', shippingLine: 'COSCO' },
      { id: 'ord-it', destCountry: 'IT', shippingLine: 'MSC' },
    ];
    const pTh: Pick<Placement3D, 'orderId'> = { orderId: 'ord-th' };
    const pIt: Pick<Placement3D, 'orderId'> = { orderId: 'ord-it' };

    // Container 1 (40HQ, TH/COSCO): exact containerCode 40HQ (score 4+0+1=5) beats wild containerCode '*' + COSCO (0+2+1=3)
    const r40hqTh = resolveOceanDestRuleForContainer({
      containerCode: '40HQ',
      destRules: rules,
      orders,
      placements: [pTh],
    });
    expect(r40hqTh?.id).toBe('or-th-40hq-wildline');

    // Container 2 (20GP, IT/MSC): exact containerCode+shippingLine+destCountry (7) beats wildcard
    const r20gpIt = resolveOceanDestRuleForContainer({
      containerCode: '20GP',
      destRules: rules,
      orders,
      placements: [pIt],
    });
    expect(r20gpIt?.id).toBe('or-it-20gp-msc');
    expect(r20gpIt?.maxVgmOverrideKg).toBe(19500);

    // Co-loaded container carrying both TH and IT orders merges conservatively
    const rMerged = resolveOceanDestRuleForContainer({
      containerCode: '20GP',
      destRules: rules,
      orders,
      placements: [pTh, pIt],
    });
    expect(rMerged?.maxVgmOverrideKg).toBe(19500);
    expect(rMerged?.maxCogEccentricMm).toBe(400);
    expect(rMerged?.allowCoLoad).toBe(false);
    expect(rMerged?.ippcWoodNotice).toContain('IPPC');
    expect(rMerged?.ippcWoodNotice).toContain('意大利20GP限重19.5t');
  });

  it('caps destination VGM override by container structural maxGrossVgmKg and extracts only hard failures', () => {
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const p: Placement3D = {
      unitId: 'u1',
      unitCode: 'PLT-1',
      unitName: 'Test',
      partSummary: 'Part',
      orderId: 'ord-1',
      orderNo: 'O-1',
      loadStepNo: 1,
      posXMm: 2000,
      posYMm: 500,
      posZMm: 0,
      sizeXMm: 1400,
      sizeYMm: 1100,
      sizeZMm: 900,
      rotated90: false,
      layerNo: 1,
      grossWeightKg: 17000,
      bearingLevel: 'A',
      isHazmat: false,
    };

    const higherOverride: OceanDestRule = {
      id: 'r-high',
      destCountry: 'TH',
      destCountryName: '泰国',
      shippingLine: 'COSCO',
      containerCode: '*',
      maxVgmOverrideKg: 29500,
      maxCogEccentricMm: null,
      allowCoLoad: false,
      allowAboveRack: true,
      ippcWoodNotice: '',
    };
    const resHigh = evaluateContainer([p], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, higherOverride);
    expect(resHigh.checks.vgmLimitKg).toBe(24000);

    const lowerOverride: OceanDestRule = { ...higherOverride, id: 'r-low', maxVgmOverrideKg: 18000 };
    const resLow = evaluateContainer([p], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, lowerOverride);
    expect(resLow.checks.vgmLimitKg).toBe(18000);
    expect(getHardConstraintFailures(resLow.checks).map((i) => i.code)).toContain('VGM');

    // Soft check failures (LOAD_RATE, COG_X, COG_Y, END_WEIGHT, TAIL_DIFF) and AXLE under WARN do not appear in hard failures
    const mockChecks: ContainerCheckReport = {
      ...resHigh.checks,
      items: [
        { code: 'VGM', label: 'VGM', actualText: '1', thresholdText: '2', status: 'PASS' },
        { code: 'COG_X', label: 'COG_X', actualText: '1', thresholdText: '2', status: 'FAIL' },
        { code: 'COG_Y', label: 'COG_Y', actualText: '1', thresholdText: '2', status: 'FAIL' },
        { code: 'END_WEIGHT', label: 'END_WEIGHT', actualText: '1', thresholdText: '2', status: 'FAIL' },
        { code: 'FLOOR_LOAD', label: 'FLOOR_LOAD', actualText: '1', thresholdText: '2', status: 'FAIL' },
        { code: 'HAZMAT', label: 'HAZMAT', actualText: '1', thresholdText: '2', status: 'FAIL' },
        { code: 'LOAD_RATE', label: 'LOAD_RATE', actualText: '1', thresholdText: '2', status: 'FAIL' },
        { code: 'TAIL_DIFF', label: 'TAIL_DIFF', actualText: '1', thresholdText: '2', status: 'FAIL' },
        { code: 'AXLE', label: 'AXLE', actualText: '1', thresholdText: '2', status: 'TOLERATE' },
      ],
    };
    expect(getHardConstraintFailures(mockChecks).map((i) => i.code)).toEqual(['FLOOR_LOAD', 'HAZMAT']);

    const axleHardChecks: ContainerCheckReport = {
      ...mockChecks,
      items: [{ code: 'AXLE', label: 'AXLE', actualText: '110%', thresholdText: '≤ 100%', status: 'FAIL' }],
    };
    expect(getHardConstraintFailures(axleHardChecks).map((i) => i.code)).toEqual(['AXLE']);
  });

  it('computes exact continuous 1m running floor load peak and preserves precision before comparison (R2-P0-2)', () => {
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const makePallet = (unitId: string, posXMm: number, sizeXMm: number, grossWeightKg: number): Placement3D => ({
      unitId,
      unitCode: `PLT-${unitId}`,
      unitName: 'Test Pallet',
      partSummary: 'Part',
      orderId: 'ord-1',
      orderNo: 'O-1',
      loadStepNo: 1,
      posXMm,
      posYMm: 0,
      posZMm: 0,
      sizeXMm,
      sizeYMm: 1000,
      sizeZMm: 900,
      rotated90: false,
      layerNo: 1,
      grossWeightKg,
      bearingLevel: 'A',
      isHazmat: false,
    });

    // 20GP regression: 100mm start, 1000mm length, 4800kg -> exact 4800 kg/m > 4500 kg/m
    const offGridOver = evaluateContainer([makePallet('u1', 100, 1000, 4800)], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(offGridOver.checks.floorPeakKgPerM).toBe(4800);
    expect(offGridOver.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(offGridOver.checks).map((i) => i.code)).toContain('FLOOR_LOAD');

    // Sub-kilogram excess must fail before display rounding
    const subKgOver = evaluateContainer([makePallet('u2', 100, 1000, 4500.4)], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(subKgOver.checks.floorPeakKgPerM).toBe(4500.4);
    expect(subKgOver.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(subKgOver.checks).map((i) => i.code)).toContain('FLOOR_LOAD');

    // Exact 4500 kg/m limit must pass
    const exactLimit = evaluateContainer([makePallet('u3', 100, 1000, 4500)], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(exactLimit.checks.floorPeakKgPerM).toBe(4500);
    expect(exactLimit.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('PASS');
    expect(getHardConstraintFailures(exactLimit.checks)).toHaveLength(0);

    // Adjacent short pallets spanning an off-grid 1m window [150, 1150]
    const pairOver = evaluateContainer(
      [makePallet('u4a', 150, 500, 2300), makePallet('u4b', 650, 500, 2300)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(pairOver.checks.floorPeakKgPerM).toBe(4600);
    expect(getHardConstraintFailures(pairOver.checks).map((i) => i.code)).toContain('FLOOR_LOAD');

    const pairExact = evaluateContainer(
      [makePallet('u5a', 150, 500, 2250), makePallet('u5b', 650, 500, 2250)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(pairExact.checks.floorPeakKgPerM).toBe(4500);
    expect(getHardConstraintFailures(pairExact.checks)).toHaveLength(0);
  });

  it('enforces container maxPayloadKg independently of VGM as a hard constraint (R2-P0-2)', () => {
    const c20LowPayload = {
      ...SEED_CONTAINERS.find((c) => c.code === '20GP')!,
      maxPayloadKg: 1000,
    };
    const makePallet = (grossWeightKg: number): Placement3D => ({
      unitId: 'u-payload',
      unitCode: 'PLT-PAY',
      unitName: 'Payload Test',
      partSummary: 'Part',
      orderId: 'ord-1',
      orderNo: 'O-1',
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
    });

    // 1100 kg exceeds maxPayloadKg 1000 kg while VGM (2230 + 31 + 1100 = 3361 kg) is well under 24000 kg
    const overPayload = evaluateContainer([makePallet(1100)], c20LowPayload, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(overPayload.checks.items.find((i) => i.code === 'VGM')?.status).toBe('PASS');
    expect(overPayload.checks.items.find((i) => i.code === 'PAYLOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(overPayload.checks).map((i) => i.code)).toEqual(['PAYLOAD']);

    // Sub-kilogram payload excess must also fail before rounding
    const subKgPayload = evaluateContainer([makePallet(1000.4)], c20LowPayload, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(subKgPayload.checks.items.find((i) => i.code === 'PAYLOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(subKgPayload.checks).map((i) => i.code)).toContain('PAYLOAD');

    // Exact 1000 kg limit must pass
    const exactPayload = evaluateContainer([makePallet(1000)], c20LowPayload, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(exactPayload.checks.items.find((i) => i.code === 'PAYLOAD')?.status).toBe('PASS');
    expect(getHardConstraintFailures(exactPayload.checks)).toHaveLength(0);
  });
});
