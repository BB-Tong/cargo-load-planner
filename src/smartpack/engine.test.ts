import Papa from 'papaparse';
import { describe, expect, it, vi } from 'vitest';
import { setLocale } from '../i18n';
import {
  buildContainerStepsCsv,
  computeFloorLoadPlacements,
  computePeakRunningFloorLoadKgPerM,
  computeVolumeWeightedLoadPct,
  containerChecksFreshnessSignature,
  escapeCsvCell,
  evaluateContainer,
  findDisallowedOrientationPlacements,
  getHardConstraintFailures,
  packUnitsIntoSingleContainer,
  qualifyFrozenContainerHardConstraints,
  qualifyPlanInputsAgainstCurrentMaster,
  reevaluateContainersWithOceanRules,
  repackSingleContainer,
  resolveOceanDestRuleForContainer,
  runPrecheck,
  sequencePlacementsBySupport,
  sequencePlacementsWithSteps,
  solveBatch3Candidates,
  validateUnitMove,
  type RawCheckItem,
} from './engine';
import engineSource from './engine.ts?raw';
import type { ContainerCheckReport, KdOrder, LoadingUnit, OceanDestRule, Placement3D, SolvedContainer } from './types';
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

  it('transfers upper/overhanging pallet weight through the support graph before computing floor load peaks (R7-P0-6)', () => {
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const makePallet = (
      unitId: string,
      posXMm: number,
      sizeXMm: number,
      grossWeightKg: number,
      posZMm = 0,
    ): Placement3D => ({
      unitId,
      unitCode: `PLT-${unitId}`,
      unitName: 'Test Pallet',
      partSummary: 'Part',
      orderId: 'ord-1',
      orderNo: 'O-1',
      loadStepNo: 1,
      posXMm,
      posYMm: 0,
      posZMm,
      sizeXMm,
      sizeYMm: 1000,
      sizeZMm: 900,
      rotated90: false,
      layerNo: posZMm > 0 ? 2 : 1,
      grossWeightKg,
      bearingLevel: 'A',
      isHazmat: false,
    });

    // Single support overhang: 3,500 kg bottom pallet (1m span) alone carries a 1,090 kg
    // overhanging upper pallet (1,100 mm long, 1,000 mm overlapping the bottom).
    // Naive per-item spreading gave 3,500 + 1,090 × (1000/1100) = 4,490.91 kg/m (PASS);
    // transferring the full upper weight onto the floor pallet gives 4,590 kg/m > 4,500 (FAIL).
    const overhang = evaluateContainer(
      [makePallet('bottom', 1000, 1000, 3500, 0), makePallet('top', 1000, 1100, 1090, 900)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(overhang.checks.floorPeakKgPerM).toBe(4590);
    expect(overhang.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(overhang.checks).map((f) => f.code)).toContain('FLOOR_LOAD');

    // Multi-support straddle: upper 1,000 kg rests on two floor pallets
    // (A: 0–500 mm, B: 500–1,000 mm, upper: 250–750 mm). Its centre of gravity is
    // on the shared contact seam, so the conservative force/moment equilibrium
    // upper bound allows either supporter to take the full 1,000 kg.
    const makeStraddle = (baseWeightKg: number): Placement3D[] => [
      makePallet('baseA', 0, 500, baseWeightKg, 0),
      makePallet('baseB', 500, 500, baseWeightKg, 0),
      makePallet('upper', 250, 500, 1000, 900),
    ];
    // A and B each carry up to 1,250 + 1,000 = 2,250 kg over 500 mm; the 1 m window
    // [0, 1000] spans both pallets → 2,250 + 2,250 = 4,500 kg/m (exact critical limit) PASS.
    const straddlePass = evaluateContainer(
      makeStraddle(1250),
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(straddlePass.checks.floorPeakKgPerM).toBe(4500);
    expect(straddlePass.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('PASS');

    // Same geometry with 1,500 kg base pallets → (1,500 + 1,000) × 2 = 5,000 kg/m > 4,500 FAIL.
    const straddleFail = evaluateContainer(
      makeStraddle(1500),
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(straddleFail.checks.floorPeakKgPerM).toBe(5000);
    expect(straddleFail.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(straddleFail.checks).map((f) => f.code)).toContain('FLOOR_LOAD');
  });

  it('re-evaluates frozen operational snapshot hard constraints with the current floor-load algorithm (R8-P0-4)', () => {
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const makePallet = (
      unitId: string,
      posXMm: number,
      sizeXMm: number,
      grossWeightKg: number,
      posZMm: number,
      bearingLevel: 'A' | 'B',
    ): Placement3D => ({
      unitId,
      unitCode: `PLT-${unitId}`,
      unitName: `Pallet ${unitId}`,
      partSummary: 'Part',
      orderId: 'ord-1',
      orderNo: 'O-1',
      loadStepNo: posZMm > 0 ? 2 : 1,
      posXMm,
      posYMm: 676,
      posZMm,
      sizeXMm,
      sizeYMm: 1000,
      sizeZMm: 900,
      rotated90: false,
      layerNo: posZMm > 0 ? 2 : 1,
      grossWeightKg,
      bearingLevel,
      ...(bearingLevel === 'A' ? { maxLoadOnTopKg: 5000 } : {}),
      isHazmat: false,
    });

    // Same overhang pair as the R7-P0-6 case, positioned at the container center so all
    // other container-level hard constraints stay PASS.
    const placements = [
      makePallet('bottom', 2449, 1000, 3500, 0, 'A'),
      makePallet('top', 2449, 1100, 1090, 900, 'B'),
    ];
    for (const placement of placements) {
      expect(
        validateUnitMove(placement, placements, c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true).ok,
      ).toBe(true);
    }

    const currentEval = evaluateContainer(placements, c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(currentEval.checks.floorPeakKgPerM).toBe(4590);
    expect(getHardConstraintFailures(currentEval.checks).map((f) => f.code)).toEqual(['FLOOR_LOAD']);

    // Simulate an older-algorithm stored snapshot that recorded 4,490.91 kg/m PASS.
    const legacyChecks: ContainerCheckReport = {
      ...currentEval.checks,
      floorPeakKgPerM: 4490.91,
      items: currentEval.checks.items.map((item) =>
        item.code === 'FLOOR_LOAD'
          ? { ...item, actualText: '4,490.91 kg/m', status: 'PASS' as const }
          : item,
      ),
    };
    expect(getHardConstraintFailures(legacyChecks)).toHaveLength(0);

    const legacyContainer: SolvedContainer = {
      id: 'ctn-legacy-overload',
      planId: 'plan-legacy',
      orderId: 'ord-1',
      orderNo: 'O-1',
      virtualCtnNo: null,
      containerSeq: 1,
      containerCode: c20.code,
      status: 'WAIT_OP',
      hasHazmat: false,
      unitCount: placements.length,
      cargoWeightKg: currentEval.cargoWeightKg,
      volumeLoadPct: currentEval.volumeLoadPct,
      usedVolumeM3: currentEval.usedVolumeM3,
      placements,
      checks: legacyChecks,
    };
    const context = {
      containerSpecs: [c20],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    };

    const blockers = qualifyFrozenContainerHardConstraints({
      containers: [legacyContainer],
      context,
    });
    expect(blockers).toHaveLength(1);
    expect(blockers[0].containerId).toBe('ctn-legacy-overload');
    expect(blockers[0].failures.map((f) => f.code)).toEqual(['FLOOR_LOAD']);

    // Voided containers are excluded from operational snapshot re-evaluation.
    const voided: SolvedContainer = { ...legacyContainer, id: 'ctn-voided', status: 'VOIDED' };
    expect(
      qualifyFrozenContainerHardConstraints({ containers: [voided], context }),
    ).toHaveLength(0);
  });

  it('compares highway axle ratio at raw precision and keeps display rounding separate (R3-P0-4)', () => {
    const c40 = SEED_CONTAINERS.find((c) => c.code === '40GP')!;
    // Isolate the 2 m × ~4,266 kg axle fixture from the conservative floor-load bound
    // (each pallet's full weight can be concentrated inside a 1 m window).
    const c40FloorRelaxed = { ...c40, unitLengthLoadKgPerM: 1_000_000 };
    const rowXs = [3416, 5516, 7616];
    const makeAxleLayout = (weightKg: number): Placement3D[] => {
      const placements: Placement3D[] = [];
      let idx = 1;
      for (const rowX of rowXs) {
        for (const rowY of [66, 1186]) {
          placements.push({
            unitId: `u-axle-${idx}`,
            unitCode: `PLT-AXLE-${idx}`,
            unitName: 'Axle Test Pallet',
            partSummary: 'Part',
            orderId: 'ord-axle',
            orderNo: 'ORD-AXLE',
            loadStepNo: idx,
            posXMm: rowX,
            posYMm: rowY,
            posZMm: 0,
            sizeXMm: 2000,
            sizeYMm: 1100,
            sizeZMm: 1050,
            rotated90: false,
            layerNo: 1,
            grossWeightKg: weightKg,
            bearingLevel: 'A',
            isHazmat: false,
          });
          idx++;
        }
      }
      return placements;
    };

    // Six 2000x1100mm pallets in three rows -> COG X = 6516mm, rear share = 0.5391422872340426
    // Exact raw 100% boundary: tolerated (not a hard failure) under HARD while display rounds to 100%
    const boundary100 = evaluateContainer(
      makeAxleLayout(4266.035246093702),
      c40FloorRelaxed,
      { ...SEED_LOADING_RULE, highwayAxleMode: 'HARD' },
      SEED_REPACK_CONFIG,
    );
    const boundaryItem = boundary100.checks.items.find((i) => i.code === 'AXLE')!;
    expect(boundaryItem.status).toBe('TOLERATE');
    expect(boundaryItem.actualText).toBe('100%');
    expect(getHardConstraintFailures(boundary100.checks)).toHaveLength(0);

    // Raw 100.02% still displays as rounded 100% but must fail HARD before display rounding
    const overHard = evaluateContainer(
      makeAxleLayout(4267.148124853552),
      c40FloorRelaxed,
      { ...SEED_LOADING_RULE, highwayAxleMode: 'HARD' },
      SEED_REPACK_CONFIG,
    );
    const overHardItem = overHard.checks.items.find((i) => i.code === 'AXLE')!;
    expect(overHardItem.status).toBe('FAIL');
    expect(overHardItem.actualText).toBe('100%');
    expect(getHardConstraintFailures(overHard.checks).map((i) => i.code)).toEqual(['AXLE']);

    // WARN control: the same raw 100.02% layout stays TOLERATE and is not a hard failure
    const overWarn = evaluateContainer(
      makeAxleLayout(4267.148124853552),
      c40FloorRelaxed,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    const overWarnItem = overWarn.checks.items.find((i) => i.code === 'AXLE')!;
    expect(overWarnItem.status).toBe('TOLERATE');
    expect(getHardConstraintFailures(overWarn.checks)).toHaveLength(0);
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

  it('enforces per-container allowCoLoad and maxCogEccentricMm in solver and evaluateContainer (R2-P0-3)', () => {
    const seed = createInitialSeedState();
    const ordTh = seed.orders.find((o) => o.id === 'ord-aion-001')!;
    const ordIt = seed.orders.find((o) => o.id === 'ord-aion-002')!;
    const thUnit = { ...seed.units.find((u) => u.orderId === ordTh.id)!, isHazmat: false, hazmatClass: undefined };
    const itUnit = { ...seed.units.find((u) => u.orderId === ordIt.id)!, isHazmat: false, hazmatClass: undefined };

    // 1. Solver must keep non-co-load orders in separate containers even when allowOrderMerge=true
    const plansNoCoLoad = solveBatch3Candidates({
      taskNo: 'TSK-COLOAD-NO',
      orders: [ordTh, ordIt],
      units: [thUnit, itUnit],
      containers: SEED_CONTAINERS,
      strategy: { ...DEFAULT_STRATEGY, allowOrderMerge: true },
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    for (const plan of plansNoCoLoad) {
      expect(plan.containers.length).toBeGreaterThanOrEqual(2);
      for (const ctn of plan.containers) {
        expect(new Set(ctn.placements.map((p) => p.orderId)).size).toBe(1);
        expect(getHardConstraintFailures(ctn.checks)).toHaveLength(0);
      }
    }

    // 2. When route allowCoLoad=true (KH), solver can merge orders into one container
    const khOrd1 = { ...ordTh, id: 'ord-kh-1', orderNo: 'KD-KH-1', destCountry: 'KH', shippingLine: 'COSCO' };
    const khOrd2 = { ...ordIt, id: 'ord-kh-2', orderNo: 'KD-KH-2', destCountry: 'KH', shippingLine: 'MSC' };
    const khPlans = solveBatch3Candidates({
      taskNo: 'TSK-COLOAD-YES',
      orders: [khOrd1, khOrd2],
      units: [
        { ...thUnit, id: 'u-kh-1', orderId: khOrd1.id, orderNo: khOrd1.orderNo },
        { ...itUnit, id: 'u-kh-2', orderId: khOrd2.id, orderNo: khOrd2.orderNo },
      ],
      containers: SEED_CONTAINERS,
      strategy: { ...DEFAULT_STRATEGY, allowOrderMerge: true },
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    expect(khPlans[0].containers).toHaveLength(1);
    expect(new Set(khPlans[0].containers[0].placements.map((p) => p.orderId)).size).toBe(2);
    expect(getHardConstraintFailures(khPlans[0].containers[0].checks)).toHaveLength(0);

    // 3. Direct evaluateContainer check for allowCoLoad and maxCogEccentricMm millimeter thresholds
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!; // center X = 2949, Y = 1176
    const makePlacement = (unitId: string, orderId: string, posXMm: number, posYMm: number): Placement3D => ({
      unitId,
      unitCode: unitId,
      unitName: 'Test Unit',
      partSummary: 'Part',
      orderId,
      orderNo: orderId,
      loadStepNo: 1,
      posXMm,
      posYMm,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 900,
      rotated90: false,
      layerNo: 1,
      grossWeightKg: 1200,
      bearingLevel: 'A',
      isHazmat: false,
    });

    const ruleNoCoLoad: OceanDestRule = {
      id: 'or-strict',
      destCountry: 'IT',
      destCountryName: '意大利',
      shippingLine: 'MSC',
      containerCode: '20GP',
      maxVgmOverrideKg: null,
      maxCogEccentricMm: 500,
      allowCoLoad: false,
      allowAboveRack: true,
      ippcWoodNotice: '',
    };

    const coLoadFail = evaluateContainer(
      [makePlacement('u1', 'ord-1', 1800, 676), makePlacement('u2', 'ord-2', 3098, 676)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      ruleNoCoLoad,
    );
    expect(coLoadFail.checks.items.find((i) => i.code === 'CO_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(coLoadFail.checks).map((i) => i.code)).toContain('CO_LOAD');

    // Exact 500 mm COG eccentricity (center at 2949 + 500 = 3449 -> posX = 2949, posY = 676 -> centerY = 1176) passes
    const exactEccentric = evaluateContainer(
      [makePlacement('u-ex', 'ord-1', 2949, 676)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      ruleNoCoLoad,
    );
    expect(exactEccentric.checks.items.find((i) => i.code === 'COG_ECCENTRIC')?.status).toBe('PASS');
    expect(getHardConstraintFailures(exactEccentric.checks)).toHaveLength(0);

    // 501 mm COG eccentricity (posX = 2950) fails
    const overEccentric = evaluateContainer(
      [makePlacement('u-ov', 'ord-1', 2950, 676)],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      ruleNoCoLoad,
    );
    expect(overEccentric.checks.items.find((i) => i.code === 'COG_ECCENTRIC')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(overEccentric.checks).map((i) => i.code)).toEqual(['COG_ECCENTRIC']);

    // Different shipping lines on same destination resolve different maxCogEccentricMm per container
    const lineRules: OceanDestRule[] = [
      { ...ruleNoCoLoad, id: 'or-it-msc', shippingLine: 'MSC', maxCogEccentricMm: 400 },
      { ...ruleNoCoLoad, id: 'or-it-cosco', shippingLine: 'COSCO', maxCogEccentricMm: 600 },
    ];
    const mscRule = resolveOceanDestRuleForContainer({
      containerCode: '20GP',
      destRules: lineRules,
      orders: [{ id: 'ord-msc', destCountry: 'IT', shippingLine: 'MSC' }],
      placements: [{ orderId: 'ord-msc' }],
    });
    const coscoRule = resolveOceanDestRuleForContainer({
      containerCode: '20GP',
      destRules: lineRules,
      orders: [{ id: 'ord-cosco', destCountry: 'IT', shippingLine: 'COSCO' }],
      placements: [{ orderId: 'ord-cosco' }],
    });
    // 450 mm eccentricity fails MSC (400 mm) but passes COSCO (600 mm)
    expect(
      getHardConstraintFailures(
        evaluateContainer([makePlacement('u-m', 'ord-msc', 2899, 676)], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, mscRule).checks,
      ).map((i) => i.code),
    ).toEqual(['COG_ECCENTRIC']);
    expect(
      getHardConstraintFailures(
        evaluateContainer([makePlacement('u-c', 'ord-cosco', 2899, 676)], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, coscoRule).checks,
      ),
    ).toHaveLength(0);
  });

  it('escapes commas/quotes/newlines, neutralizes formula triggers, and supports zh/en Papa.parse round-trip (R2-P1-6)', () => {
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('+1+1')).toBe("'+1+1");
    expect(escapeCsvCell('-2+3')).toBe("'-2+3");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell(' =HYPERLINK("http://x")')).toBe('"\' =HYPERLINK(""http://x"")"');
    expect(escapeCsvCell(1250)).toBe('1250');

    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const specialPlacement: Placement3D = {
      unitId: 'u-csv-1',
      unitCode: '=PLT-001',
      unitName: 'Brake "Assy", Front\nLine 2',
      partSummary: '+PART-A, @BOX-2\nQty 10',
      orderId: 'ord-csv',
      orderNo: 'ORD, "MAIN"\n1',
      posXMm: 100,
      posYMm: 250,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 800,
      sizeZMm: 900,
      rotated90: false,
      bearingLevel: 'C',
      grossWeightKg: 420.5,
      isHazmat: false,
      layerNo: 1,
      loadStepNo: 1,
      braceNote: '=HYPERLINK("http://bad"), strap "L1"\ncheck',
    };
    const evalRes = evaluateContainer(
      [specialPlacement],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      SEED_OCEAN_RULES[0],
    );
    const container: SolvedContainer = {
      id: 'ctn-csv-1',
      planId: 'plan-csv-1',
      orderId: 'ord-csv',
      orderNo: 'ORD-CSV-1',
      virtualCtnNo: 'VCTN-CSV-01',
      containerSeq: 1,
      containerCode: '20GP',
      status: 'WAIT_OP',
      unitCount: 1,
      placements: [specialPlacement],
      ...evalRes,
    };

    for (const locale of ['zh', 'en'] as const) {
      const exported = buildContainerStepsCsv(container, ['ORD, "MAIN"\n1'], locale);
      const parsed = Papa.parse<string[]>(exported.content.replace(/^\ufeff/, ''), {
        skipEmptyLines: false,
      });
      expect(parsed.errors).toEqual([]);

      const headerIdx = 3;
      const rowIdx = 4;
      expect(parsed.data[headerIdx]).toHaveLength(16);
      expect(parsed.data[rowIdx]).toHaveLength(16);

      if (locale === 'en') {
        expect(exported.filename).toContain('SmartPack_Loading_Steps_');
        expect(parsed.data[0][0]).toBe('SmartPack Container Loading Guide');
        expect(parsed.data[headerIdx][3]).toBe('Cargo Name');
      } else {
        expect(exported.filename).toContain('SmartPack_装柜步骤_');
        expect(parsed.data[0][0]).toBe('SmartPack 装柜作业指导书');
        expect(parsed.data[headerIdx][3]).toBe('货物名称');
      }

      const row = parsed.data[rowIdx];
      expect(row[0]).toBe('1');
      expect(row[2]).toBe("'=PLT-001");
      expect(row[3]).toBe('Brake "Assy", Front\nLine 2');
      expect(row[4]).toBe("'+PART-A, @BOX-2\nQty 10");
      expect(row[5]).toBe('ORD, "MAIN"\n1');
      expect(Number(row[6])).toBe(100);
      expect(Number(row[7])).toBe(250);
      expect(Number(row[8])).toBe(0);
      expect(Number(row[12])).toBe(420.5);
      expect(row[15]).toBe('\'=HYPERLINK("http://bad"), strap "L1"\ncheck');
    }
  });

  it('sorts samePartPriority Chinese unitNames deterministically by codepoint regardless of OS locale', () => {
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const makeUnit = (id: string, unitName: string, posHintIndex: number): LoadingUnit => ({
      id,
      orderId: 'ord-locale',
      orderNo: 'ORD-LOCALE',
      unitCode: `PLT-${posHintIndex}`,
      unitName,
      partSummary: unitName,
      lengthMm: 1000,
      widthMm: 1000,
      heightMm: 1000,
      grossWeightKg: 500,
      bearingLevel: 'D',
      bearingSource: 'MANUAL',
      allowYaw90: false,
      allowSideLying: false,
      maxLoadOnTopKg: 0,
      loadPriority: 50,
      isHazmat: false,
      isIrregular: false,
      planStatus: 'UNPLANNED',
    });

    // Codepoint order: '四' (U+56DB) < '弹' (U+5F39), whereas zh-CN pinyin puts '弹' (d) before '四' (s)
    const unitDoor = makeUnit('u-door', '四门钣金件周转木箱', 1);
    const unitBat = makeUnit('u-bat', '弹匣电池模组箱 (9类危)', 2);
    const res = packUnitsIntoSingleContainer([unitBat, unitDoor], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, {
      samePartPriority: true,
      crossPalletSupport: false,
    });
    expect(res.placements.map((p) => p.unitId)).toEqual(['u-door', 'u-bat']);
  });
});

describe('pallet load-on-top support validation (R3-P0-5a)', () => {
  const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;

  const placement = (overrides: Partial<Placement3D> & Pick<Placement3D, 'unitId'>): Placement3D => ({
    unitCode: overrides.unitId.toUpperCase(),
    unitName: `Pallet ${overrides.unitId}`,
    partSummary: 'Part',
    orderId: 'ord-load',
    orderNo: 'ORD-LOAD',
    loadStepNo: 0,
    posXMm: 0,
    posYMm: 0,
    posZMm: 0,
    sizeXMm: 1000,
    sizeYMm: 1000,
    sizeZMm: 1000,
    rotated90: false,
    layerNo: 1,
    grossWeightKg: 500,
    bearingLevel: 'A',
    isHazmat: false,
    ...overrides,
  });

  it('rejects any load on a 0 kg pallet and enforces the exact critical boundary', () => {
    const lowerZero = placement({ unitId: 'low0', maxLoadOnTopKg: 0, grossWeightKg: 400 });
    const upper = placement({
      unitId: 'up',
      posZMm: 1000,
      bearingLevel: 'B',
      grossWeightKg: 600,
    });
    const zeroRes = validateUnitMove(upper, [lowerZero, upper], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, false);
    expect(zeroRes.ok).toBe(false);
    expect(zeroRes.reasons.some((r) => r.includes('LOW0') && r.includes('0kg'))).toBe(true);

    const lowerCritical = placement({ unitId: 'lowc', maxLoadOnTopKg: 600, grossWeightKg: 400 });
    const atLimit = validateUnitMove(
      { ...upper, grossWeightKg: 600 },
      [lowerCritical, { ...upper, grossWeightKg: 600 }],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      false,
    );
    expect(atLimit.ok).toBe(true);

    const overLimit = validateUnitMove(
      { ...upper, grossWeightKg: 601 },
      [lowerCritical, { ...upper, grossWeightKg: 601 }],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      false,
    );
    expect(overLimit.ok).toBe(false);
    expect(overLimit.reasons.some((r) => r.includes('LOWC') && r.includes('601.0kg') && r.includes('600kg'))).toBe(true);
  });

  it('uses conservative force/moment equilibrium upper bounds across multiple supporters', () => {
    const left = placement({
      unitId: 'sup-left',
      posYMm: 0,
      sizeYMm: 500,
      bearingLevel: 'A',
      maxLoadOnTopKg: 250,
    });
    const right = placement({
      unitId: 'sup-right',
      posYMm: 500,
      sizeYMm: 500,
      bearingLevel: 'A',
      maxLoadOnTopKg: 250,
    });
    const upper = placement({
      unitId: 'up-multi',
      posZMm: 1000,
      sizeYMm: 1000,
      bearingLevel: 'B',
      grossWeightKg: 600,
    });
    // The upper CoG sits on the shared contact seam, so the worst feasible reaction
    // on either supporter is the full 600 kg; both 250 kg limits are exceeded.
    const rejected = validateUnitMove(
      upper,
      [left, right, upper],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.reasons.filter((r) => r.includes('上压载荷'))).toHaveLength(2);

    // Exact critical limits (600 kg each) accept the balanced/indeterminate seam.
    const accepted = validateUnitMove(
      upper,
      [{ ...left, maxLoadOnTopKg: 600 }, { ...right, maxLoadOnTopKg: 600 }, upper],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(accepted.ok).toBe(true);

    // 599 kg on either side is already below the worst feasible upper bound.
    const rejectedCritical = validateUnitMove(
      upper,
      [{ ...left, maxLoadOnTopKg: 599 }, { ...right, maxLoadOnTopKg: 600 }, upper],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
    );
    expect(rejectedCritical.ok).toBe(false);
    expect(rejectedCritical.reasons.some((r) => r.includes('SUP-LEFT') && r.includes('600.0kg'))).toBe(true);
  });

  it('bounds asymmetric cross-pallet reactions from force and moment equilibrium (R9-P0-2)', () => {
    const repack50 = { ...SEED_REPACK_CONFIG, minSupportRatioPct: 50, maxCenterOffsetPct: 50 };
    // Upper spans 0–2,000 mm (CoG x = 1,000 mm) over contacts [0,1,000] and [1,800,2,000].
    // Worst feasible reactions for a 900 kg upper:
    //   left:  q = 1 (resultant at x = 1,000 inner edge)          → 900 kg
    //   right: q = (1,000 − 0) / (1,800 − 0) = 5/9 (x = 1,800)    → 500 kg
    // The old area-share model gave 750 kg / 150 kg (5:1) and under-estimated the right support.
    const makeAsymmetric = (leftLimitKg: number, rightLimitKg: number): Placement3D[] => {
      const left = placement({
        unitId: 'asym-left',
        posXMm: 0,
        posYMm: 0,
        sizeXMm: 1000,
        sizeYMm: 1000,
        bearingLevel: 'A',
        maxLoadOnTopKg: leftLimitKg,
      });
      const right = placement({
        unitId: 'asym-right',
        posXMm: 1800,
        posYMm: 0,
        sizeXMm: 200,
        sizeYMm: 1000,
        bearingLevel: 'A',
        maxLoadOnTopKg: rightLimitKg,
      });
      const upper = placement({
        unitId: 'asym-upper',
        posXMm: 0,
        posYMm: 0,
        posZMm: 1000,
        sizeXMm: 2000,
        sizeYMm: 1000,
        bearingLevel: 'B',
        grossWeightKg: 900,
      });
      return [left, right, upper];
    };
    const check = (leftLimitKg: number, rightLimitKg: number) => {
      const arrangement = makeAsymmetric(leftLimitKg, rightLimitKg);
      const upper = arrangement[2];
      return validateUnitMove(upper, arrangement, c20, SEED_LOADING_RULE, repack50, true);
    };

    // Exact critical load: left 900 kg and right 5/9 × 900 = 500 kg both pass.
    expect(check(900, 500).ok).toBe(true);
    // Right support needs 500 kg even though its contact area share is only 1/6 (150 kg).
    const rightRejected = check(900, 499);
    expect(rightRejected.ok).toBe(false);
    expect(
      rightRejected.reasons.some((r) => r.includes('ASYM-RIGHT') && r.includes('500.0kg') && r.includes('499kg')),
    ).toBe(true);
    const leftRejected = check(899, 500);
    expect(leftRejected.ok).toBe(false);
    expect(
      leftRejected.reasons.some((r) => r.includes('ASYM-LEFT') && r.includes('900.0kg') && r.includes('899kg')),
    ).toBe(true);
    // Contact area ratio would have accepted 150 kg on the right; the equilibrium bound rejects it.
    expect(check(900, 150).ok).toBe(false);
  });

  it('propagates equilibrium upper bounds through multiple support layers (R9-P0-2)', () => {
    const repack50 = { ...SEED_REPACK_CONFIG, minSupportRatioPct: 50, maxCenterOffsetPct: 50 };
    // middle 600 kg spans 0–2,000 mm and carries top 300 kg on contact 0–1,000 mm.
    // Combined load 900 kg has resultant x ∈ [(600×1,000 + 300×0)/900, (600×1,000 + 300×1,000)/900]
    // = [666.7, 1,000] mm. Against floor contacts [0,1,000] and [1,800,2,000]:
    //   left  = 900 kg (bounds overlap left contact)
    //   right = 900 × min(1, (1,000 − 0)/(1,800 − 0)) = 500 kg
    const makeLayered = (leftLimitKg: number, rightLimitKg: number): Placement3D[] => {
      const left = placement({
        unitId: 'layer-left',
        posXMm: 0,
        posYMm: 0,
        sizeXMm: 1000,
        sizeYMm: 1000,
        sizeZMm: 700,
        bearingLevel: 'A',
        maxLoadOnTopKg: leftLimitKg,
        grossWeightKg: 100,
      });
      const right = placement({
        unitId: 'layer-right',
        posXMm: 1800,
        posYMm: 0,
        sizeXMm: 200,
        sizeYMm: 1000,
        sizeZMm: 700,
        bearingLevel: 'A',
        maxLoadOnTopKg: rightLimitKg,
        grossWeightKg: 100,
      });
      const middle = placement({
        unitId: 'layer-middle',
        posXMm: 0,
        posYMm: 0,
        posZMm: 700,
        sizeXMm: 2000,
        sizeYMm: 1000,
        sizeZMm: 700,
        bearingLevel: 'B',
        maxLoadOnTopKg: 900,
        grossWeightKg: 600,
      });
      const top = placement({
        unitId: 'layer-top',
        posXMm: 0,
        posYMm: 0,
        posZMm: 1400,
        sizeXMm: 1000,
        sizeYMm: 1000,
        sizeZMm: 700,
        bearingLevel: 'C',
        maxLoadOnTopKg: 500,
        grossWeightKg: 300,
      });
      return [left, right, middle, top];
    };

    const passing = makeLayered(900, 500);
    for (const p of passing) {
      expect(
        validateUnitMove(p, passing, c20, SEED_LOADING_RULE, repack50, true).ok,
        `unexpected failure for ${p.unitId}`,
      ).toBe(true);
    }

    const leftRejected = makeLayered(899, 500);
    const leftRes = validateUnitMove(
      leftRejected[3],
      leftRejected,
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(leftRes.ok).toBe(false);
    expect(
      leftRes.reasons.some((r) => r.includes('LAYER-LEFT') && r.includes('900.0kg') && r.includes('899kg')),
    ).toBe(true);

    const rightRejected = makeLayered(900, 499);
    const rightRes = validateUnitMove(
      rightRejected[3],
      rightRejected,
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(rightRes.ok).toBe(false);
    expect(
      rightRes.reasons.some((r) => r.includes('LAYER-RIGHT') && r.includes('500.0kg') && r.includes('499kg')),
    ).toBe(true);

    // Floor transfer keeps the same conservative bounds: left gets 100 + 900 = 1,000 kg,
    // right gets 100 + 500 = 600 kg.
    const floorProfile = computeFloorLoadPlacements(passing);
    expect(floorProfile.find((p) => p.posXMm === 0)?.grossWeightKg).toBeCloseTo(1000, 6);
    expect(floorProfile.find((p) => p.posXMm === 1800)?.grossWeightKg).toBeCloseTo(600, 6);
  });

  it('uses the conservative equilibrium sliding-window floor bound for long pallets and eccentric upper loads (R10-P0-1)', () => {
    // 20GP inner length 5,898 mm / inner width 2,352 mm → a centered footprint is x = posX + L/2 = 2,949.
    const makeFloorPallet = (
      unitId: string,
      posXMm: number,
      sizeXMm: number,
      grossWeightKg: number,
      extra: Partial<Placement3D> = {},
    ): Placement3D =>
      placement({
        unitId,
        posXMm,
        posYMm: 676,
        posZMm: 0,
        sizeXMm,
        sizeYMm: 1000,
        sizeZMm: 900,
        grossWeightKg,
        bearingLevel: 'A',
        maxLoadOnTopKg: 5000,
        ...extra,
      });

    // 1) Concentrated bottom support: a 2,000 mm / 2,000 kg floor pallet has its combined
    // resultant at x = 2,949. A 1 m window can cover that point, so any statically balanced
    // bottom contact distribution may concentrate all 2,000 kg in that window. The old
    // full-length averaging gave 2,000 × 1,000 / 2,000 = 1,000 kg/m (PASS); the conservative
    // bound is 2,000 kg/m.
    const longPallet = makeFloorPallet('long-floor', 1949, 2000, 2000);
    const longProfile = computeFloorLoadPlacements([longPallet]);
    expect(longProfile).toHaveLength(1);
    expect(longProfile[0].grossWeightKg).toBe(2000);
    expect(longProfile[0].resultantMinXMm).toBeCloseTo(2949, 6);
    expect(longProfile[0].resultantMaxXMm).toBeCloseTo(2949, 6);
    expect(longProfile[0].unverified).toBe(false);
    expect(computePeakRunningFloorLoadKgPerM(longProfile, c20.innerLengthMm)).toBeCloseTo(2000, 6);

    // Critical threshold: exact 2,000 kg/m passes; any lower limit fails on the raw value.
    const spec2000 = { ...c20, unitLengthLoadKgPerM: 2000 };
    const longPass = evaluateContainer([longPallet], spec2000, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(longPass.checks.floorPeakKgPerM).toBe(2000);
    expect(longPass.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('PASS');
    expect(getHardConstraintFailures(longPass.checks)).toHaveLength(0);

    const specUnder = { ...c20, unitLengthLoadKgPerM: 1999.99 };
    const longFail = evaluateContainer([longPallet], specUnder, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    expect(longFail.checks.floorPeakKgPerM).toBe(2000);
    expect(longFail.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(longFail.checks).map((i) => i.code)).toContain('FLOOR_LOAD');

    // 2) Long pallet with eccentric upper load: bottom 4,000 mm / 4,000 kg centred at
    // x = 2,949, upper 1,000 mm / 1,000 kg resting on the right end [3,949, 4,949].
    // Combined load = 5,000 kg; resultant bounds:
    //   min = (4,000 × 2,949 + 1,000 × 3,949) / 5,000 = 3,149 mm
    //   max = (4,000 × 2,949 + 1,000 × 4,949) / 5,000 = 3,349 mm
    // A 1 m window intersects [3,149, 3,349], so the conservative peak is the full 5,000 kg
    // (the old full-length averaging would dilute it to 5,000 / 4 m ≈ 1,250 kg/m).
    const longBottom = makeFloorPallet('ecc-bottom', 949, 4000, 4000);
    const upperAtEnd = placement({
      unitId: 'ecc-upper',
      unitCode: 'ECC-UPPER',
      posXMm: 3949,
      posYMm: 676,
      posZMm: 900,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 900,
      grossWeightKg: 1000,
      bearingLevel: 'B',
    });
    const eccentricProfile = computeFloorLoadPlacements([longBottom, upperAtEnd]);
    expect(eccentricProfile).toHaveLength(1);
    expect(eccentricProfile[0].grossWeightKg).toBeCloseTo(5000, 6);
    expect(eccentricProfile[0].resultantMinXMm).toBeCloseTo(3149, 6);
    expect(eccentricProfile[0].resultantMaxXMm).toBeCloseTo(3349, 6);
    expect(computePeakRunningFloorLoadKgPerM(eccentricProfile, c20.innerLengthMm)).toBeCloseTo(5000, 6);

    const eccExact = evaluateContainer(
      [longBottom, upperAtEnd],
      { ...c20, unitLengthLoadKgPerM: 5000 },
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(eccExact.checks.floorPeakKgPerM).toBe(5000);
    expect(eccExact.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('PASS');
    expect(eccExact.checks.items.find((i) => i.code === 'COG_X')?.status).toBe('TOLERATE');

    const eccOver = evaluateContainer(
      [longBottom, upperAtEnd],
      { ...c20, unitLengthLoadKgPerM: 4999.99 },
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(eccOver.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(eccOver.checks).map((i) => i.code)).toContain('FLOOR_LOAD');

    // 3) Lever balance between adjacent long pallets (hand calculation):
    // A: [1,000, 3,000] / 1,000 kg (resultant 2,000)
    // B: [3,020, 5,020] / 1,000 kg (resultant 4,020)
    // Window [2,020, 3,020] (start = B.x0 − 1,000):
    //   A resultant (2,000) is left of u = 2,020; in-window share maxes at the window's left
    //     edge against the leftmost support x0 = 1,000 → f = (2,000 − 1,000) / (2,020 − 1,000)
    //     = 1,000 / 1,020 ≈ 0.980392 → 980.39 kg;
    //   B overlaps the window only at its left boundary 3,020 with resultant 4,020 right of
    //     v = 3,020; share balances against the rightmost support x1 = 5,020 →
    //     f = (5,020 − 4,020) / (5,020 − 3,020) = 1,000 / 2,000 = 0.5 → 500 kg.
    // Total peak = 980.392… + 500 = 1,480.392… kg/m (old full-length averaging gave 500 kg/m).
    const leverA = makeFloorPallet('lever-a', 1000, 2000, 1000);
    const leverB = makeFloorPallet('lever-b', 3020, 2000, 1000);
    const leverPeak = computePeakRunningFloorLoadKgPerM(
      computeFloorLoadPlacements([leverA, leverB]),
      c20.innerLengthMm,
    );
    const leverExactLimit = (1000 * 1000) / 1020 + 500;
    expect(leverPeak).toBeCloseTo(leverExactLimit, 6);
    expect(leverPeak).toBeGreaterThan(1000);

    const leverPass = evaluateContainer(
      [leverA, leverB],
      { ...c20, unitLengthLoadKgPerM: leverExactLimit },
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(leverPass.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('PASS');
    const leverFail = evaluateContainer(
      [leverA, leverB],
      { ...c20, unitLengthLoadKgPerM: leverExactLimit - 0.01 },
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
    );
    expect(leverFail.checks.items.find((i) => i.code === 'FLOOR_LOAD')?.status).toBe('FAIL');
  });

  it('rejects upper pallet CoG projection outside the effective contact convex hull on both sides of the 50% boundary', () => {
    const repack50 = { ...SEED_REPACK_CONFIG, minSupportRatioPct: 50, maxCenterOffsetPct: 50 };

    // Cross-pallet: two bottom pallets supply 196,000 + 300,000 = 496,000 mm² of
    // contact under a 1,000 × 1,000 mm upper pallet → 49.6% (passes 50% - 0.5pp).
    // Contact union spans x ∈ [3000, 3496] mm, y ∈ [0, 1000] mm; hull right edge = 3,496 mm.
    const leftBottom = placement({
      unitId: 'hull-left',
      posXMm: 3000,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 196,
      sizeYMm: 1000,
      sizeZMm: 1000,
      bearingLevel: 'A',
      maxLoadOnTopKg: 2000,
    });
    const rightBottom = placement({
      unitId: 'hull-right',
      posXMm: 3196,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 300,
      sizeYMm: 1000,
      sizeZMm: 1000,
      bearingLevel: 'A',
      maxLoadOnTopKg: 2000,
    });
    const upperAt = (posXMm: number): Placement3D =>
      placement({
        unitId: 'hull-upper',
        posXMm,
        posYMm: 0,
        posZMm: 1000,
        sizeXMm: 1000,
        sizeYMm: 1000,
        sizeZMm: 1000,
        bearingLevel: 'B',
        grossWeightKg: 500,
      });

    // CoG x = 3,500 mm beyond the 3,496 mm hull edge → unstable despite 49.6% contact.
    const upperOutside = upperAt(3000);
    const outside = validateUnitMove(
      upperOutside,
      [leftBottom, rightBottom, upperOutside],
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(outside.ok).toBe(false);
    expect(outside.reasons).toContain('上托重心投影未落在有效接触支撑凸包内');
    expect(outside.reasons.some((r) => r.includes('支承率'))).toBe(false);

    // CoG x = 3,496 mm exactly on the hull edge (boundary inclusive) → accepted.
    const upperBoundary = upperAt(2996);
    const boundary = validateUnitMove(
      upperBoundary,
      [leftBottom, rightBottom, upperBoundary],
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(boundary.ok).toBe(true);

    // CoG x = 3,495 mm just inside the hull → accepted.
    const upperInside = upperAt(2995);
    const inside = validateUnitMove(
      upperInside,
      [leftBottom, rightBottom, upperInside],
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(inside.ok).toBe(true);

    // Single support uses the same hull rule: contact x ∈ [0, 1000] mm, hull edge = 1,000 mm.
    const singleSupport = placement({
      unitId: 'hull-single',
      posXMm: 0,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 1000,
      bearingLevel: 'A',
      maxLoadOnTopKg: 2000,
    });
    const singleAt = (posXMm: number): Placement3D =>
      placement({
        unitId: 'hull-single-upper',
        posXMm,
        posYMm: 0,
        posZMm: 1000,
        sizeXMm: 1000,
        sizeYMm: 1000,
        sizeZMm: 1000,
        bearingLevel: 'B',
        grossWeightKg: 500,
      });

    // CoG x = 1,005 mm > 1,000 mm; contact 495,000 mm² = 49.5% and offset 50.5% both pass.
    const singleOutsideUpper = singleAt(505);
    const singleOutside = validateUnitMove(
      singleOutsideUpper,
      [singleSupport, singleOutsideUpper],
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(singleOutside.ok).toBe(false);
    expect(singleOutside.reasons).toContain('上托重心投影未落在有效接触支撑凸包内');
    expect(singleOutside.reasons.some((r) => r.includes('支承率') || r.includes('支承对中度偏移'))).toBe(false);

    // CoG x = 1,000 mm on the hull edge → accepted.
    const singleBoundaryUpper = singleAt(500);
    const singleBoundary = validateUnitMove(
      singleBoundaryUpper,
      [singleSupport, singleBoundaryUpper],
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(singleBoundary.ok).toBe(true);

    // CoG x = 999 mm just inside hull → accepted.
    const singleInsideUpper = singleAt(499);
    const singleInside = validateUnitMove(
      singleInsideUpper,
      [singleSupport, singleInsideUpper],
      c20,
      SEED_LOADING_RULE,
      repack50,
      true,
    );
    expect(singleInside.ok).toBe(true);
  });

  it('accumulates transitive load through stacked layers', () => {
    const bottom = placement({
      unitId: 'bottom',
      sizeZMm: 700,
      bearingLevel: 'A',
      maxLoadOnTopKg: 500,
      grossWeightKg: 400,
    });
    const middle = placement({
      unitId: 'middle',
      posZMm: 700,
      sizeZMm: 700,
      bearingLevel: 'B',
      maxLoadOnTopKg: 2000,
      grossWeightKg: 400,
    });
    const top = placement({
      unitId: 'top',
      posZMm: 1400,
      sizeZMm: 700,
      bearingLevel: 'C',
      maxLoadOnTopKg: 100,
      grossWeightKg: 200,
    });
    const res = validateUnitMove(top, [bottom, middle, top], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, false);
    expect(res.ok).toBe(false);
    expect(res.reasons.some((r) => r.includes('BOTTOM') && r.includes('600.0kg') && r.includes('500kg'))).toBe(true);

    const pass = validateUnitMove(
      top,
      [{ ...bottom, maxLoadOnTopKg: 600 }, middle, top],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      false,
    );
    expect(pass.ok).toBe(true);
  });

  it('preserves maxLoadOnTopKg through initial solve, repack and single-container packing', () => {
    const seed = createInitialSeedState();
    const order = seed.orders.find((o) => o.id === 'ord-aion-001')!;
    const orderUnits = seed.units.filter((u) => u.orderId === order.id);
    const plans = solveBatch3Candidates({
      taskNo: 'TSK-LOAD-TOP',
      orders: [order],
      units: orderUnits,
      containers: SEED_CONTAINERS,
      strategy: DEFAULT_STRATEGY,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    const unitById = new Map(orderUnits.map((u) => [u.id, u]));
    const solvedPlacements = plans.flatMap((p) => p.containers.flatMap((c) => c.placements));
    expect(solvedPlacements.length).toBeGreaterThan(0);
    for (const p of solvedPlacements) {
      expect(p.maxLoadOnTopKg).toBe(unitById.get(p.unitId)?.maxLoadOnTopKg);
    }

    const makeUnit = (id: string, bearingLevel: 'B' | 'C', maxLoadOnTopKg: number): LoadingUnit => ({
      id,
      orderId: order.id,
      orderNo: order.orderNo,
      unitCode: `PLT-${id}`,
      unitName: id,
      partSummary: id,
      lengthMm: 1000,
      widthMm: 1000,
      heightMm: 1000,
      grossWeightKg: 300,
      bearingLevel,
      bearingSource: 'MANUAL',
      maxLoadOnTopKg,
      allowYaw90: false,
      allowSideLying: false,
      loadPriority: 1,
      isHazmat: false,
      isIrregular: false,
      planStatus: 'UNPLANNED',
    });
    const base = makeUnit('base', 'B', 0);
    const upper = makeUnit('upper', 'C', 100);
    const packed = packUnitsIntoSingleContainer([base, upper], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, {
      samePartPriority: false,
      crossPalletSupport: false,
    });
    expect(packed.unplaced).toHaveLength(0);
    expect(packed.placements.map((p) => p.posZMm)).toEqual([0, 0]);
    expect(packed.placements.find((p) => p.unitId === 'base')?.maxLoadOnTopKg).toBe(0);
    expect(packed.placements.find((p) => p.unitId === 'upper')?.maxLoadOnTopKg).toBe(100);

    const repacked = repackSingleContainer([base, upper], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG, false);
    expect(repacked.placements.map((p) => p.posZMm)).toEqual([0, 0]);
    expect(repacked.placements.find((p) => p.unitId === 'base')?.maxLoadOnTopKg).toBe(0);
    expect(repacked.placements.find((p) => p.unitId === 'upper')?.maxLoadOnTopKg).toBe(100);
  });
});

describe('support-aware construction sequencing (R3-P0-5b)', () => {
  const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;

  const placement = (overrides: Partial<Placement3D> & Pick<Placement3D, 'unitId'>): Placement3D => ({
    unitCode: overrides.unitId.toUpperCase(),
    unitName: `Pallet ${overrides.unitId}`,
    partSummary: 'Part',
    orderId: 'ord-seq',
    orderNo: 'ORD-SEQ',
    loadStepNo: 0,
    posXMm: 0,
    posYMm: 0,
    posZMm: 0,
    sizeXMm: 1000,
    sizeYMm: 1000,
    sizeZMm: 1000,
    rotated90: false,
    layerNo: 1,
    grossWeightKg: 500,
    bearingLevel: 'A',
    isHazmat: false,
    ...overrides,
  });

  const attachSteps = (ordered: Placement3D[]): Placement3D[] =>
    ordered.map((p, idx) => ({ ...p, loadStepNo: idx + 1 }));

  it('orders the supporter before an overhanging upper pallet while independent pallets keep cargo order', () => {
    // Lower pallet sits deeper in the bay (X=2000); upper overhangs 20% toward the door (X=1800)
    const lower = placement({ unitId: 'lower', posXMm: 2000, bearingLevel: 'A', maxLoadOnTopKg: 1000 });
    const upper = placement({
      unitId: 'upper',
      posXMm: 1800,
      posZMm: 1000,
      bearingLevel: 'B',
      grossWeightKg: 600,
    });
    const independent = placement({ unitId: 'independent', posXMm: 100, bearingLevel: 'A' });

    // Input order is scrambled and X-sorting alone would place `upper` first.
    const ordered = sequencePlacementsBySupport([upper, independent, lower]);
    expect(ordered.map((p) => p.unitId)).toEqual(['independent', 'lower', 'upper']);

    // Ready pallets keep cargo order; the upper pallet waits for its supporter even with smaller X.
    expect(sequencePlacementsBySupport([upper, lower]).map((p) => p.unitId)).toEqual(['lower', 'upper']);

    // Multi-layer chain and multi-supporter case: every supporter precedes its dependent.
    const base = placement({ unitId: 'base', posXMm: 3000, bearingLevel: 'A', maxLoadOnTopKg: 2000 });
    const mid = placement({
      unitId: 'mid',
      posXMm: 2300,
      posZMm: 1000,
      bearingLevel: 'B',
      maxLoadOnTopKg: 1000,
    });
    const top = placement({ unitId: 'top', posXMm: 1600, posZMm: 2000, bearingLevel: 'C', grossWeightKg: 100 });
    const chained = sequencePlacementsBySupport([top, mid, base]);
    expect(chained.map((p) => p.unitId)).toEqual(['base', 'mid', 'top']);
  });

  it('sequences initial solve/repack output with supporters before dependents and sequential step numbers', () => {
    const c20Spec = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const makeUnit = (id: string, bearingLevel: 'A' | 'B' | 'C'): LoadingUnit => ({
      id,
      orderId: 'ord-seq',
      orderNo: 'ORD-SEQ',
      unitCode: `PLT-${id}`,
      unitName: id,
      partSummary: id,
      lengthMm: 1000,
      widthMm: 1000,
      heightMm: 900,
      grossWeightKg: 400,
      bearingLevel,
      bearingSource: 'MANUAL',
      allowYaw90: false,
      allowSideLying: false,
      loadPriority: 1,
      isHazmat: false,
      isIrregular: false,
      planStatus: 'UNPLANNED',
    });
    const units = [makeUnit('u-a', 'A'), makeUnit('u-b', 'B'), makeUnit('u-c', 'C')];
    const packed = packUnitsIntoSingleContainer(units, c20Spec, SEED_LOADING_RULE, SEED_REPACK_CONFIG, {
      samePartPriority: false,
      crossPalletSupport: true,
    });
    expect(packed.placements.length).toBe(units.length);
    expect(packed.placements.map((p) => p.loadStepNo)).toEqual(packed.placements.map((_, i) => i + 1));

    const stepOf = new Map(packed.placements.map((p, i) => [p.unitId, i]));
    for (const [idx, p] of packed.placements.entries()) {
      if (p.posZMm <= 15) continue;
      for (const [supIdx, sup] of packed.placements.entries()) {
        if (sup.unitId === p.unitId) continue;
        if (Math.abs(sup.posZMm + sup.sizeZMm - p.posZMm) > 20) continue;
        const ox = Math.min(p.posXMm + p.sizeXMm, sup.posXMm + sup.sizeXMm) - Math.max(p.posXMm, sup.posXMm);
        const oy = Math.min(p.posYMm + p.sizeYMm, sup.posYMm + sup.sizeYMm) - Math.max(p.posYMm, sup.posYMm);
        if (ox > 0 && oy > 0 && ox * oy > 100) {
          expect(supIdx).toBeLessThan(idx);
        }
      }
    }
    expect(stepOf.size).toBe(units.length);

    const repacked = repackSingleContainer(units, c20Spec, SEED_LOADING_RULE, SEED_REPACK_CONFIG, true);
    expect(repacked.placements.map((p) => p.loadStepNo)).toEqual(repacked.placements.map((_, i) => i + 1));
  });

  it('keeps step CSV rows in the same support-aware order as the sequenced placements', () => {
    const lower = placement({ unitId: 'lower', unitCode: 'PLT-LOWER', posXMm: 2000, bearingLevel: 'A' });
    const upper = placement({
      unitId: 'upper',
      unitCode: 'PLT-UPPER',
      posXMm: 1800,
      posZMm: 1000,
      bearingLevel: 'B',
      grossWeightKg: 600,
    });
    const sequenced = attachSteps(sequencePlacementsBySupport([upper, lower]));
    const evalRes = evaluateContainer(sequenced, c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    const container: SolvedContainer = {
      id: 'ctn-seq-1',
      planId: 'plan-seq-1',
      orderId: 'ord-seq',
      orderNo: 'ORD-SEQ',
      virtualCtnNo: 'VCTN-SEQ-01',
      containerSeq: 1,
      containerCode: '20GP',
      status: 'WAIT_OP',
      unitCount: sequenced.length,
      placements: sequenced,
      ...evalRes,
    };

    const csv = buildContainerStepsCsv(container, ['ORD-SEQ']);
    const parsed = Papa.parse<string[]>(csv.content.replace(/^﻿/, ''), { skipEmptyLines: false });
    expect(parsed.errors).toEqual([]);
    // Row 0-1 header info, row 2 blank, row 3 column headers, rows 4+ placements
    expect(parsed.data.slice(4, 6).map((row) => row[2])).toEqual(['PLT-LOWER', 'PLT-UPPER']);
    expect(parsed.data.slice(4, 6).map((row) => row[0])).toEqual(['1', '2']);

    // CSV also orders rows by loadStepNo even if the persisted placements array is out of order.
    const scrambled: SolvedContainer = { ...container, placements: [sequenced[1], sequenced[0]] };
    const scrambledCsv = buildContainerStepsCsv(scrambled, ['ORD-SEQ']);
    const scrambledParsed = Papa.parse<string[]>(scrambledCsv.content.replace(/^﻿/, ''), {
      skipEmptyLines: false,
    });
    expect(scrambledParsed.data.slice(4, 6).map((row) => row[2])).toEqual(['PLT-LOWER', 'PLT-UPPER']);
  });

  it('enforces strategy snapshot hazmat isolation and no-order-merge policies across evaluation, move checks and repack (R3-P0-8)', () => {
    const seedOrder = (id: string): KdOrder => ({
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
    });
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const allowCoLoadRule: OceanDestRule = {
      id: 'or-allow-coload',
      destCountry: 'KH',
      destCountryName: '柬埔寨',
      shippingLine: '*',
      containerCode: '*',
      maxVgmOverrideKg: null,
      maxCogEccentricMm: null,
      allowCoLoad: true,
      allowAboveRack: true,
      ippcWoodNotice: '',
    };
    const makePlacement = (
      unitId: string,
      orderId: string,
      posXMm: number,
      isHazmat: boolean,
    ): Placement3D => ({
      unitId,
      unitCode: unitId,
      unitName: unitId,
      partSummary: 'Part',
      orderId,
      orderNo: orderId,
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
      ...(isHazmat ? { hazmatClass: '9' } : {}),
    });
    const normalOrder1 = makePlacement('u-normal', 'ord-1', 1000, false);
    const hazmatOrder1 = makePlacement('u-haz-same', 'ord-1', 4000, true);
    const hazmatOrder2 = makePlacement('u-haz-other', 'ord-2', 4000, true);
    const normalOrder2 = makePlacement('u-normal-other', 'ord-2', 4000, false);
    const strictPolicy = { hazmatMixMode: 'FORBID' as const, allowOrderMerge: false };
    const allowedPolicy = { hazmatMixMode: 'ALLOW' as const, allowOrderMerge: true };

    // 1. Physically compliant mixed layout (hazmat at door zone) fails both policy switches
    const mixedLayout = [normalOrder1, hazmatOrder2];
    const blocked = evaluateContainer(
      mixedLayout,
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      allowCoLoadRule,
      undefined,
      strictPolicy,
    );
    expect(blocked.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('FAIL');
    expect(blocked.checks.items.find((i) => i.code === 'CO_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(blocked.checks).map((i) => i.code).sort()).toEqual(['CO_LOAD', 'HAZMAT']);
    expect(blocked.checks.triState).toBe('FAIL');

    // 2. Same layout under allowed strategy passes with no hard failures
    const allowed = evaluateContainer(
      mixedLayout,
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      allowCoLoadRule,
      undefined,
      allowedPolicy,
    );
    expect(allowed.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');
    expect(allowed.checks.items.find((i) => i.code === 'CO_LOAD')?.status ?? 'PASS').toBe('PASS');
    expect(getHardConstraintFailures(allowed.checks)).toHaveLength(0);

    // 3. Hazmat isolation switch fails even within the same order
    const sameOrderMixed = evaluateContainer(
      [normalOrder1, hazmatOrder1],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      allowCoLoadRule,
      undefined,
      { hazmatMixMode: 'FORBID', allowOrderMerge: true },
    );
    expect(sameOrderMixed.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(sameOrderMixed.checks).map((i) => i.code)).toEqual(['HAZMAT']);

    // 4. Order-merge switch fails even for general cargo from different orders
    const orderMixed = evaluateContainer(
      [normalOrder1, normalOrder2],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      allowCoLoadRule,
      undefined,
      { hazmatMixMode: 'ALLOW', allowOrderMerge: false },
    );
    expect(orderMixed.checks.items.find((i) => i.code === 'CO_LOAD')?.status).toBe('FAIL');
    expect(getHardConstraintFailures(orderMixed.checks).map((i) => i.code)).toEqual(['CO_LOAD']);

    // 5. 3D editor move/rotate validation blocks moves that break the strategy snapshot
    const blockedMove = validateUnitMove(
      hazmatOrder2,
      [normalOrder1],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
      strictPolicy,
    );
    expect(blockedMove.ok).toBe(false);
    expect(blockedMove.reasons.join('|')).toContain('禁止危险品与普货混装');
    expect(blockedMove.reasons.join('|')).toContain('禁止跨订单拼柜');
    const allowedMove = validateUnitMove(
      hazmatOrder2,
      [normalOrder1],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
      allowedPolicy,
    );
    expect(allowedMove.ok).toBe(true);

    // 6. Single-container repack evaluation carries the same strategy policy
    const toUnit = (p: Placement3D): LoadingUnit => ({
      id: p.unitId,
      orderId: p.orderId,
      orderNo: p.orderNo,
      unitCode: p.unitCode,
      unitName: p.unitName,
      partSummary: p.partSummary,
      lengthMm: 1000,
      widthMm: 1000,
      heightMm: 900,
      grossWeightKg: 1000,
      bearingLevel: 'A',
      bearingSource: 'MANUAL',
      allowYaw90: false,
      allowSideLying: false,
      loadPriority: 1,
      isHazmat: p.isHazmat,
      ...(p.hazmatClass ? { hazmatClass: p.hazmatClass } : {}),
      isIrregular: false,
      planStatus: 'UNPLANNED',
    });
    const repackUnits = [toUnit(normalOrder1), toUnit(hazmatOrder2)];
    const repackBlocked = repackSingleContainer(
      repackUnits,
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
      allowCoLoadRule,
      strictPolicy,
    );
    expect(getHardConstraintFailures(repackBlocked.evalResult.checks).map((i) => i.code).sort()).toEqual([
      'CO_LOAD',
      'HAZMAT',
    ]);
    const repackAllowed = repackSingleContainer(
      repackUnits,
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      true,
      allowCoLoadRule,
      allowedPolicy,
    );
    expect(getHardConstraintFailures(repackAllowed.evalResult.checks)).toHaveLength(0);

    // 7. Client viewport re-evaluation uses the same plan strategy snapshot
    const viewportContainers: SolvedContainer[] = [
      {
        id: 'ctn-policy-1',
        planId: 'plan-policy',
        orderId: null,
        orderNo: 'ord-1+ord-2',
        virtualCtnNo: null,
        containerSeq: 1,
        containerCode: '20GP',
        status: 'WAIT_OP',
        hasHazmat: true,
        unitCount: 2,
        cargoWeightKg: 2000,
        volumeLoadPct: 6.02,
        usedVolumeM3: 2,
        placements: mixedLayout,
        checks: blocked.checks,
      },
    ];
    const viewportBlocked = reevaluateContainersWithOceanRules({
      containers: viewportContainers,
      containerSpecs: SEED_CONTAINERS,
      orders: [
        { id: 'ord-1', destCountry: 'KH', shippingLine: 'COSCO' },
        { id: 'ord-2', destCountry: 'KH', shippingLine: 'COSCO' },
      ],
      oceanRules: [allowCoLoadRule],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      strategySnapshot: strictPolicy,
    });
    expect(getHardConstraintFailures(viewportBlocked[0].checks).map((i) => i.code).sort()).toEqual([
      'CO_LOAD',
      'HAZMAT',
    ]);
    const viewportAllowed = reevaluateContainersWithOceanRules({
      containers: viewportContainers,
      containerSpecs: SEED_CONTAINERS,
      orders: [
        { id: 'ord-1', destCountry: 'KH', shippingLine: 'COSCO' },
        { id: 'ord-2', destCountry: 'KH', shippingLine: 'COSCO' },
      ],
      oceanRules: [allowCoLoadRule],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      strategySnapshot: allowedPolicy,
    });
    expect(getHardConstraintFailures(viewportAllowed[0].checks)).toHaveLength(0);

    // 8. Solver with FORBID + no-merge never emits policy-violating containers
    const orderA = seedOrder('ord-pol-a');
    const orderB = seedOrder('ord-pol-b');
    const unitA = { ...repackUnits[0], id: 'u-solve-a', orderId: orderA.id, orderNo: orderA.orderNo };
    const unitB = { ...repackUnits[1], id: 'u-solve-b', orderId: orderB.id, orderNo: orderB.orderNo };
    const solved = solveBatch3Candidates({
      taskNo: 'TSK-POLICY',
      orders: [orderA, orderB],
      units: [unitA, unitB],
      containers: SEED_CONTAINERS,
      strategy: { ...DEFAULT_STRATEGY, hazmatMixMode: 'FORBID', allowOrderMerge: false },
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: [allowCoLoadRule],
    });
    for (const plan of solved) {
      for (const ctn of plan.containers) {
        const codes = getHardConstraintFailures(ctn.checks).map((i) => i.code);
        expect(codes).not.toContain('HAZMAT');
        expect(codes).not.toContain('CO_LOAD');
      }
    }
  });

  it('excludes FLOOR_LOAD hard-fail candidates from recommendation and reports no feasible plan (R4-P0-3)', () => {
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const makeOrder = (id: string): KdOrder => ({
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
    });
    const makeUnit = (
      id: string,
      order: KdOrder,
      overrides: Partial<LoadingUnit> = {},
    ): LoadingUnit => ({
      id,
      orderId: order.id,
      orderNo: order.orderNo,
      unitCode: `PLT-${id}`,
      unitName: id,
      partSummary: id,
      lengthMm: 1000,
      widthMm: 1000,
      heightMm: 1000,
      grossWeightKg: 500,
      bearingLevel: 'A',
      bearingSource: 'MANUAL',
      allowYaw90: false,
      allowSideLying: false,
      maxLoadOnTopKg: 0,
      loadPriority: 1,
      isHazmat: false,
      isIrregular: false,
      planStatus: 'UNPLANNED',
      ...overrides,
    });

    // All three candidates place every pallet (unplacedCount = 0) but breach the 20GP
    // floor load limit (4800 kg/m > 4500 kg/m): none may be recommended, diagnostics remain.
    const orderAllFail = makeOrder('ord-floor-all-fail');
    const heavyUnit = makeUnit('u-heavy', orderAllFail, { grossWeightKg: 4800 });
    const allFailPlans = solveBatch3Candidates({
      taskNo: 'TSK-FLOOR-ALL-FAIL',
      orders: [orderAllFail],
      units: [heavyUnit],
      containers: [c20],
      strategy: DEFAULT_STRATEGY,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    expect(allFailPlans).toHaveLength(3);
    for (const plan of allFailPlans) {
      expect(plan.unplacedCount).toBe(0);
      expect(plan.containers.length).toBeGreaterThan(0);
      expect(
        plan.containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks).map((i) => i.code)),
      ).toContain('FLOOR_LOAD');
      expect(plan.isRecommended).toBe(false);
      expect(
        plan.ruleHits.some(
          (h) => h.stepNo === 10 && h.action.includes('硬约束失败，不参与推荐'),
        ),
      ).toBe(true);
      expect(
        plan.ruleHits.some(
          (h) => h.stepNo === 10 && h.action.includes('无可行方案') && h.action.includes('FLOOR_LOAD'),
        ),
      ).toBe(true);
    }

    // Mixed outcome: MIN_TEU picks its preferred 40GP whose lowered floor limit fails, while the
    // two 40HQ candidates stay feasible; only a feasible candidate may be recommended.
    const c40 = SEED_CONTAINERS.find((c) => c.code === '40HQ')!;
    const lowFloor40 = { ...SEED_CONTAINERS.find((c) => c.code === '40GP')!, unitLengthLoadKgPerM: 1500 };
    const orderMixed = makeOrder('ord-floor-mixed');
    const unitsMixed = [
      makeUnit('u-mix-1', orderMixed, { grossWeightKg: 1600 }),
      makeUnit('u-mix-2', orderMixed, { grossWeightKg: 1600 }),
    ];
    const mixedPlans = solveBatch3Candidates({
      taskNo: 'TSK-FLOOR-MIXED',
      orders: [orderMixed],
      units: unitsMixed,
      containers: [c40, lowFloor40],
      strategy: { ...DEFAULT_STRATEGY, allowTailDowngrade: false },
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });
    expect(mixedPlans).toHaveLength(3);
    for (const plan of mixedPlans) expect(plan.unplacedCount).toBe(0);
    const minTeuPlan = mixedPlans.find((p) => p.strategyCode === 'MIN_TEU')!;
    expect(minTeuPlan.containers.every((ctn) => ctn.containerCode === '40GP')).toBe(true);
    expect(
      minTeuPlan.containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks).map((i) => i.code)),
    ).toContain('FLOOR_LOAD');
    expect(minTeuPlan.isRecommended).toBe(false);
    expect(
      minTeuPlan.ruleHits.some(
        (h) => h.stepNo === 10 && h.action.includes('硬约束失败，不参与推荐'),
      ),
    ).toBe(true);
    expect(minTeuPlan.ruleHits.some((h) => h.action.includes('无可行方案'))).toBe(false);

    const recommended = mixedPlans.filter((p) => p.isRecommended);
    expect(recommended).toHaveLength(1);
    expect(recommended[0].strategyCode).not.toBe('MIN_TEU');
    expect(
      recommended[0].containers.flatMap((ctn) =>
        getHardConstraintFailures(ctn.checks).map((i) => i.code),
      ),
    ).toHaveLength(0);
    expect(recommended[0].ruleHits.some((h) => h.stepNo === 10 && h.result === 'OK')).toBe(true);
  });
});

describe('strategy container mode and tail downgrade (F6 D-2/D-3)', () => {
  const makeOrder = (id: string): KdOrder => ({
    id,
    orderNo: id,
    orderBatchNo: `OB-${id}`,
    prodBatchNo: `PB-${id}`,
    shipBatchNo: `SB-${id}`,
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'TH',
    destCountryName: '泰国',
    shippingLine: '东南亚线',
    vehicleModel: 'AION Y Plus',
    setQty: 12,
    etdDate: '2026-12-30',
    planStatus: 'UNPLANNED',
    version: 1,
  });

  const makeUnit = (order: KdOrder, index: number, grossWeightKg: number): LoadingUnit => ({
    id: `u-${index}`,
    orderId: order.id,
    orderNo: order.orderNo,
    unitCode: `PLT-${index}`,
    unitName: `Pallet ${index}`,
    partSummary: `Part ${index}`,
    lengthMm: 1150 + (index % 3) * 50,
    widthMm: 1000,
    heightMm: 950,
    grossWeightKg,
    bearingLevel: index % 2 === 0 ? 'B' : 'C',
    bearingSource: 'MANUAL',
    allowYaw90: true,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat: false,
    isIrregular: false,
    planStatus: 'UNPLANNED',
    version: 1,
  });

  const solve = (
    order: KdOrder,
    units: LoadingUnit[],
    strategy: typeof DEFAULT_STRATEGY,
    taskNo: string,
  ) =>
    solveBatch3Candidates({
      taskNo,
      orders: [order],
      units,
      containers: SEED_CONTAINERS,
      strategy,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      destRules: SEED_OCEAN_RULES,
    });

  // 12 dense pallets (~700-820 kg each) matching the F6-CSV-001 acceptance input.
  const denseUnits = (order: KdOrder) =>
    Array.from({ length: 12 }, (_, i) => makeUnit(order, i + 1, 700 + ((i + 1) % 4) * 40));

  it('SINGLE containerMode restricts every candidate to 40HQ and never tail-downgrades', () => {
    const order = makeOrder('ord-single-40hq');
    const plans = solve(order, denseUnits(order), { ...DEFAULT_STRATEGY, containerMode: 'SINGLE' }, 'TSK-SINGLE');

    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      expect(plan.unplacedCount).toBe(0);
      expect(plan.containers.length).toBeGreaterThan(0);
      expect(plan.containers.every((ctn) => ctn.containerCode === '40HQ')).toBe(true);
      expect(plan.containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks))).toHaveLength(0);
      expect(plan.ruleHits.some((h) => h.ruleName === '尾柜降柜型')).toBe(false);
    }
    expect(plans.filter((p) => p.isRecommended)).toHaveLength(1);
  });

  it('allowTailDowngrade=false stops every candidate (including MIN_TEU) from downgrading its container type', () => {
    const order = makeOrder('ord-tail-toggle');
    // 14 x 2000 kg exceeds a 40HQ payload, so the 14th pallet is a genuine tail container.
    const units = Array.from({ length: 14 }, (_, i) => makeUnit(order, i + 1, 2000));

    const tailAllowed = solve(order, units, DEFAULT_STRATEGY, 'TSK-TAIL-ON');
    expect(tailAllowed).toHaveLength(3);
    for (const plan of tailAllowed) {
      expect(plan.containers.at(-1)?.containerCode).toBe('20GP');
    }
    // MIN_TEU previously hard-coded tailDowngrade: true and ignored the strategy switch.
    const minTeuAllowed = tailAllowed.find((p) => p.strategyCode === 'MIN_TEU')!;
    expect(minTeuAllowed.containers.some((ctn) => ctn.containerCode === '20GP')).toBe(true);

    const tailLocked = solve(
      order,
      units,
      { ...DEFAULT_STRATEGY, allowTailDowngrade: false },
      'TSK-TAIL-OFF',
    );
    for (const plan of tailLocked) {
      const codes = plan.containers.map((ctn) => ctn.containerCode);
      expect(new Set(codes).size).toBe(1);
      expect(codes).not.toContain('20GP');
      expect(codes.every((code) => code === (plan.strategyCode === 'MIN_TEU' ? '40GP' : '40HQ'))).toBe(true);
      expect(plan.ruleHits.some((h) => h.ruleName === '尾柜降柜型')).toBe(false);
    }
  });

  it('default MIXED strategy with tail downgrade yields a feasible recommended candidate for the dense 12-pallet order', () => {
    const order = makeOrder('ord-dense-default');
    const plans = solve(order, denseUnits(order), DEFAULT_STRATEGY, 'TSK-DENSE-DEFAULT');

    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      expect(plan.unplacedCount).toBe(0);
      expect(plan.containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks))).toHaveLength(0);
      // An infeasible 20GP trial (FLOOR_LOAD) must fall back to the main container type.
      expect(plan.containers.some((ctn) => ctn.containerCode === '20GP')).toBe(false);
      expect(plan.containers.every((ctn) => ctn.checks.floorPeakKgPerM <= 4500)).toBe(true);
    }
    const recommended = plans.filter((p) => p.isRecommended);
    expect(recommended).toHaveLength(1);
    expect(
      recommended[0].containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks)),
    ).toHaveLength(0);
    expect(recommended[0].ruleHits.some((h) => h.action.includes('无可行方案'))).toBe(false);
  });

  it('leaves every candidate unrecommended when the default strategy cannot satisfy hard constraints', () => {
    const order = makeOrder('ord-dense-infeasible');
    // A single 4800 kg pallet exceeds the 4500 kg/m floor limit on any container footprint.
    const heavyUnit: LoadingUnit = { ...makeUnit(order, 1, 4800), lengthMm: 1000, widthMm: 1000, heightMm: 1000 };
    const plans = solve(order, [heavyUnit], DEFAULT_STRATEGY, 'TSK-DEFAULT-ALL-FAIL');

    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      expect(plan.isRecommended).toBe(false);
      expect(
        plan.containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks).map((i) => i.code)),
      ).toContain('FLOOR_LOAD');
      expect(plan.ruleHits.some((h) => h.action.includes('无可行方案'))).toBe(true);
    }
  });
});

describe('draft-preview CSV labelling (R6-P0-1)', () => {
  it('marks offline draft step CSVs as draft previews in both languages', () => {
    const c20 = SEED_CONTAINERS.find((container) => container.code === '20GP')!;
    const placement: Placement3D = {
      unitId: 'u-draft-csv',
      unitCode: 'PLT-DRAFT',
      unitName: 'Draft Pallet',
      partSummary: 'Part',
      orderId: 'ord-draft',
      orderNo: 'ORD-DRAFT',
      loadStepNo: 1,
      posXMm: 100,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 1000,
      sizeYMm: 1000,
      sizeZMm: 800,
      rotated90: false,
      layerNo: 1,
      grossWeightKg: 300,
      bearingLevel: 'A',
      isHazmat: false,
    };
    const evalRes = evaluateContainer([placement], c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
    const container: SolvedContainer = {
      id: 'ctn-draft-csv',
      planId: 'plan-draft',
      orderId: 'ord-draft',
      orderNo: 'ORD-DRAFT',
      virtualCtnNo: null,
      containerSeq: 1,
      containerCode: '20GP',
      status: 'WAIT_OP',
      unitCount: 1,
      placements: [placement],
      ...evalRes,
    };

    const zhDraft = buildContainerStepsCsv(container, ['ORD-DRAFT'], 'zh', { draftPreview: true });
    expect(zhDraft.filename).toContain('草稿预览');
    expect(zhDraft.content).toContain('草稿预览');
    expect(zhDraft.content).toContain('不作为现场正式施工指令');
    const enDraft = buildContainerStepsCsv(container, ['ORD-DRAFT'], 'en', { draftPreview: true });
    expect(enDraft.filename).toContain('Draft_Preview');
    expect(enDraft.content).toContain('DRAFT PREVIEW');
    expect(enDraft.content).toContain('not a formal construction instruction');

    const formal = buildContainerStepsCsv(container, ['ORD-DRAFT'], 'zh');
    expect(formal.filename).not.toContain('草稿预览');
    expect(formal.content).not.toContain('草稿预览');
  });
});

describe('stored orientation freshness (R8-P0-6)', () => {
  it('flags rotated90 placements once allowYaw90 is revoked for square and non-square pallets', () => {
    const makeContainer = (id: string, unitId: string, rotated90: boolean, status: 'WAIT_OP' | 'VOIDED' = 'WAIT_OP') => ({
      id,
      containerSeq: 1,
      status,
      placements: [{ unitId, unitCode: `PLT-${unitId}`, rotated90 }],
    });
    const squareUnit = { id: 'u-square', unitCode: 'PLT-SQ', allowYaw90: false };
    const rectUnit = { id: 'u-rect', unitCode: 'PLT-RECT', allowYaw90: false };

    // Both square (lengthMm === widthMm) and non-square pallets are caught explicitly
    // from stored rotated90 even though square dimensions are identical either way.
    expect(
      findDisallowedOrientationPlacements(
        [makeContainer('ctn-sq', 'u-square', true), makeContainer('ctn-rect', 'u-rect', true)],
        [squareUnit, rectUnit],
      ),
    ).toEqual([
      { containerId: 'ctn-sq', containerSeq: 1, unitId: 'u-square', unitCode: 'PLT-SQ' },
      { containerId: 'ctn-rect', containerSeq: 1, unitId: 'u-rect', unitCode: 'PLT-RECT' },
    ]);

    // Allowed yaw, unrotated layout and voided containers stay clean.
    expect(
      findDisallowedOrientationPlacements(
        [makeContainer('ctn-sq', 'u-square', true), makeContainer('ctn-rect', 'u-rect', true)],
        [
          { ...squareUnit, allowYaw90: true },
          { ...rectUnit, allowYaw90: true },
        ],
      ),
    ).toEqual([]);
    expect(
      findDisallowedOrientationPlacements([makeContainer('ctn-sq', 'u-square', false)], [squareUnit]),
    ).toEqual([]);
    expect(
      findDisallowedOrientationPlacements(
        [makeContainer('ctn-sq-void', 'u-square', true, 'VOIDED')],
        [squareUnit],
      ),
    ).toEqual([]);
  });

  it('emits Yaw 90 deg only from stored rotated90 placements in the CSV builder', () => {
    const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
    const makePlacement = (rotated90: boolean): Placement3D => ({
      unitId: 'u-orient',
      unitCode: 'PLT-ORIENT',
      unitName: 'Orientation Pallet',
      partSummary: 'Part',
      orderId: 'ord-orient',
      orderNo: 'ORD-ORIENT',
      loadStepNo: 1,
      posXMm: 100,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: rotated90 ? 1000 : 1200,
      sizeYMm: rotated90 ? 1200 : 1000,
      sizeZMm: 900,
      rotated90,
      layerNo: 1,
      grossWeightKg: 300,
      bearingLevel: 'A',
      isHazmat: false,
    });
    const build = (rotated90: boolean) => {
      const placements = [makePlacement(rotated90)];
      const evalRes = evaluateContainer(placements, c20, SEED_LOADING_RULE, SEED_REPACK_CONFIG);
      const container: SolvedContainer = {
        id: 'ctn-orient',
        planId: 'plan-orient',
        orderId: 'ord-orient',
        orderNo: 'ORD-ORIENT',
        virtualCtnNo: null,
        containerSeq: 1,
        containerCode: '20GP',
        status: 'WAIT_OP',
        unitCount: 1,
        placements,
        ...evalRes,
      };
      return buildContainerStepsCsv(container, ['ORD-ORIENT'], 'en');
    };
    expect(build(true).content).toContain('Upright + Yaw 90 deg');
    expect(build(false).content).not.toContain('Yaw 90 deg');
    expect(build(false).content).toContain('Upright Default');
  });
});

describe('locale-independent check text and freshness signatures (R11-P1-3)', () => {
  const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
  const floorPlacement = (grossWeightKg = 1200): Placement3D => ({
    unitId: 'u-locale',
    unitCode: 'PLT-LOCALE',
    unitName: 'Locale Test Pallet',
    partSummary: 'Part',
    orderId: 'ord-locale',
    orderNo: 'ORD-LOCALE',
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
  const containerWith = (checks: ContainerCheckReport): SolvedContainer => ({
    id: 'ctn-locale',
    planId: 'plan-locale',
    orderId: 'ord-locale',
    orderNo: 'ORD-LOCALE',
    virtualCtnNo: null,
    containerSeq: 1,
    containerCode: '20GP',
    status: 'WAIT_OP',
    hasHazmat: false,
    unitCount: 1,
    cargoWeightKg: 1200,
    volumeLoadPct: 10,
    usedVolumeM3: 0.9,
    placements: [floorPlacement()],
    checks,
  });

  it('formats check text and qualifies snapshots without calling host-locale toLocaleString', () => {
    const evaluation = evaluateContainer(
      [floorPlacement()],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      DEFAULT_STRATEGY,
    );
    const floorItem = evaluation.checks.items.find((item) => item.code === 'FLOOR_LOAD')!;
    expect(floorItem.actualText).toBe('1,200 kg/m');
    expect(floorItem.thresholdText).toBe('≤ 4,500 kg/m');
    const baseline = containerChecksFreshnessSignature(evaluation.checks);

    const spy = vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(() => {
      throw new Error('toLocaleString must not be used by the pure computation layer');
    });
    try {
      const reEvaluated = evaluateContainer(
        [floorPlacement()],
        c20,
        SEED_LOADING_RULE,
        SEED_REPACK_CONFIG,
        undefined,
        undefined,
        DEFAULT_STRATEGY,
      );
      expect(reEvaluated.checks.items.find((i) => i.code === 'FLOOR_LOAD')!.actualText).toBe('1,200 kg/m');
      expect(containerChecksFreshnessSignature(reEvaluated.checks)).toBe(baseline);
      const qualification = qualifyPlanInputsAgainstCurrentMaster({
        containers: [containerWith(evaluation.checks)],
        context: {
          containerSpecs: SEED_CONTAINERS,
          loadingRule: SEED_LOADING_RULE,
          repackConfig: SEED_REPACK_CONFIG,
          strategySnapshot: DEFAULT_STRATEGY,
        },
      });
      expect(qualification.stale).toBe(false);
      expect(qualification.blockers).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('keys freshness signatures on raw values and stable codes rather than display text or locale', () => {
    const evaluation = evaluateContainer(
      [floorPlacement()],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      DEFAULT_STRATEGY,
    );
    const baseline = containerChecksFreshnessSignature(evaluation.checks);

    setLocale('zh');
    expect(containerChecksFreshnessSignature(evaluation.checks)).toBe(baseline);
    setLocale('en');
    expect(containerChecksFreshnessSignature(evaluation.checks)).toBe(baseline);

    // Localized display text/label changes alone do not alter the raw comparison signature.
    const localizedText: ContainerCheckReport = {
      ...evaluation.checks,
      items: evaluation.checks.items.map((item) =>
        item.code === 'FLOOR_LOAD' ? { ...item, label: 'Floor load', actualText: '1.200 kg/m' } : item,
      ),
    };
    expect(containerChecksFreshnessSignature(localizedText)).toBe(baseline);

    // Raw actual or threshold changes still change the signature.
    const rawChanged: ContainerCheckReport = {
      ...evaluation.checks,
      items: evaluation.checks.items.map((item) =>
        item.code === 'FLOOR_LOAD' ? { ...(item as RawCheckItem), actualValue: 1300 } : item,
      ),
    };
    expect(containerChecksFreshnessSignature(rawChanged)).not.toBe(baseline);
    const thresholdChanged: ContainerCheckReport = {
      ...evaluation.checks,
      items: evaluation.checks.items.map((item) =>
        item.code === 'FLOOR_LOAD' ? { ...(item as RawCheckItem), thresholdValue: 1100 } : item,
      ),
    };
    expect(containerChecksFreshnessSignature(thresholdChanged)).not.toBe(baseline);

    // Lowering the master limit marks the stored snapshot stale under both locales.
    const tightenedSpecs = SEED_CONTAINERS.map((spec) =>
      spec.code === '20GP' ? { ...spec, unitLengthLoadKgPerM: 1100 } : spec,
    );
    const stored = containerWith(evaluation.checks);
    for (const locale of ['zh', 'en'] as const) {
      setLocale(locale);
      const qualification = qualifyPlanInputsAgainstCurrentMaster({
        containers: [stored],
        context: {
          containerSpecs: tightenedSpecs,
          loadingRule: SEED_LOADING_RULE,
          repackConfig: SEED_REPACK_CONFIG,
          strategySnapshot: DEFAULT_STRATEGY,
        },
      });
      expect(qualification.stale).toBe(true);
      expect(qualification.blockers[0].failures.some((f) => f.code === 'STALE_PLAN_INPUTS')).toBe(true);
    }
    setLocale('en');
  });
});

describe('cross-locale engine output consistency (R3-P1-7 dynamic verification)', () => {
  const c20 = SEED_CONTAINERS.find((c) => c.code === '20GP')!;
  const localePlacement = (grossWeightKg = 1200): Placement3D => ({
    unitId: 'u-locale-engine',
    unitCode: 'PLT-LOCALE-ENGINE',
    unitName: 'Locale Engine Pallet',
    partSummary: 'Part',
    orderId: 'ord-locale-engine',
    orderNo: 'ORD-LOCALE-ENGINE',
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

  it('produces identical precheck, solver, checks, sequence and qualification output under zh and en', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'));
    try {
      const compute = (locale: 'zh' | 'en') => {
        setLocale(locale);
        const seed = createInitialSeedState();
        const order = seed.orders.find((o) => o.id === 'ord-aion-001');
        if (!order) throw new Error('seed order missing');
        const orderUnits = seed.units.filter((u) => u.orderId === order.id);
        const orderItems = seed.items.filter((i) => i.orderId === order.id);
        const precheck = runPrecheck([order], orderItems, orderUnits, SEED_CONTAINERS, DEFAULT_STRATEGY);
        const plans = solveBatch3Candidates({
          taskNo: 'TSK-LOCALE-001',
          orders: [order],
          units: orderUnits,
          containers: SEED_CONTAINERS,
          strategy: DEFAULT_STRATEGY,
          rule: SEED_LOADING_RULE,
          repack: SEED_REPACK_CONFIG,
          destRules: SEED_OCEAN_RULES,
        });
        const first = plans[0];
        const container = first.containers[0];
        const spec = SEED_CONTAINERS.find((c) => c.code === container.containerCode) ?? SEED_CONTAINERS[0];
        const evaluation = evaluateContainer(
          container.placements,
          spec,
          SEED_LOADING_RULE,
          SEED_REPACK_CONFIG,
          undefined,
          undefined,
          first.strategySnapshot,
        );
        const qualification = qualifyPlanInputsAgainstCurrentMaster({
          containers: first.containers,
          context: {
            containerSpecs: SEED_CONTAINERS,
            loadingRule: SEED_LOADING_RULE,
            repackConfig: SEED_REPACK_CONFIG,
            strategySnapshot: first.strategySnapshot,
            oceanRules: SEED_OCEAN_RULES,
            orders: seed.orders.map((o) => ({
              id: o.id,
              destCountry: o.destCountry,
              shippingLine: o.shippingLine,
            })),
            fallbackDestCountry: order.destCountry,
            weightedLoadPct: first.weightedLoadPct,
          },
        });
        return {
          precheck,
          plans,
          evaluation,
          qualification,
          steps: sequencePlacementsWithSteps(container.placements),
          signature: containerChecksFreshnessSignature(evaluation.checks),
          csvEn: buildContainerStepsCsv(container, first.orderNos, 'en'),
          csvZh: buildContainerStepsCsv(container, first.orderNos, 'zh'),
        };
      };

      const zh = compute('zh');
      const en = compute('en');

      expect(zh.plans.length).toBeGreaterThan(0);
      expect(zh.evaluation.checks.items.length).toBeGreaterThan(0);
      expect(zh.steps.length).toBeGreaterThan(0);
      expect(en).toEqual(zh);
      expect(JSON.stringify(en)).toBe(JSON.stringify(zh));
      expect(en.signature).toBe(zh.signature);
    } finally {
      vi.useRealTimers();
      setLocale('en');
    }
  });

  it('keeps check text, freshness signatures and qualification stable across app and host locales', () => {
    const evaluation = evaluateContainer(
      [localePlacement()],
      c20,
      SEED_LOADING_RULE,
      SEED_REPACK_CONFIG,
      undefined,
      undefined,
      DEFAULT_STRATEGY,
    );
    const baseline = containerChecksFreshnessSignature(evaluation.checks);
    const baselineFloor = evaluation.checks.items.find((item) => item.code === 'FLOOR_LOAD');
    expect(baselineFloor?.actualText).toBe('1,200 kg/m');
    expect(baselineFloor?.thresholdText).toBe('≤ 4,500 kg/m');

    for (const locale of ['zh', 'en'] as const) {
      setLocale(locale);
      const again = evaluateContainer(
        [localePlacement()],
        c20,
        SEED_LOADING_RULE,
        SEED_REPACK_CONFIG,
        undefined,
        undefined,
        DEFAULT_STRATEGY,
      );
      expect(again.checks).toEqual(evaluation.checks);
      expect(containerChecksFreshnessSignature(again.checks)).toBe(baseline);
    }

    // Simulate a host runtime with a different collation order: key ordering must not change the signature.
    const original = String.prototype.localeCompare;
    String.prototype.localeCompare = function (this: string, that: string) {
      return original.call(that, this);
    } as typeof String.prototype.localeCompare;
    try {
      expect(containerChecksFreshnessSignature(evaluation.checks)).toBe(baseline);
      const current = evaluateContainer(
        [localePlacement()],
        c20,
        SEED_LOADING_RULE,
        SEED_REPACK_CONFIG,
        undefined,
        undefined,
        DEFAULT_STRATEGY,
      );
      expect(containerChecksFreshnessSignature(current.checks)).toBe(baseline);
    } finally {
      String.prototype.localeCompare = original;
      setLocale('en');
    }
  });

  it('keeps the pure engine free of i18n runtime, host-locale formatting and host-collation sorting', () => {
    const engineCode = engineSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(engineCode).not.toMatch(/from\s+['"](?:\.\.\/)+i18n(?:\/index)?['"]/);
    expect(engineCode).not.toContain('toLocaleString(');
    expect(engineCode).not.toContain('localeCompare(');
    expect(engineCode).not.toMatch(/\b(?:window|document|localStorage)\b/);
  });
});
