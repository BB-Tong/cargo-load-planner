import { describe, expect, it } from 'vitest';
import { reevaluateContainersWithOceanRules } from '../../src/smartpack/engine';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { KdOrder, LoadingUnit, OceanDestRule, SolvedContainer } from '../../src/smartpack/types';
import { revalidateDraftContainers } from './packingWorker';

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

describe('end-to-end browser vs server ocean rule parity (R2-P1-3)', () => {
  const oceanRules: OceanDestRule[] = [
    {
      id: 'rule-sa',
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

  it('matches server revalidateDraftContainers VGM limits and triState across multi-country, multi-carrier and container-type changes', () => {
    // These single 5 m pallets carry 12–18 t for VGM/triState parity; isolate that scenario
    // from the conservative 1 m floor-load window bound (R10-P0-1).
    const parityContainerSpecs = SEED_CONTAINERS.map((spec) => ({
      ...spec,
      unitLengthLoadKgPerM: 1_000_000,
    }));
    const saOrder = makeOrder('ord-sa', 'ORD-SA', 'SA', '*');
    const itCoscoOrder = makeOrder('ord-it-c', 'ORD-IT-C', 'IT', 'COSCO');
    const itMskOrder = makeOrder('ord-it-m', 'ORD-IT-M', 'IT', 'MSK');
    const orders = [saOrder, itCoscoOrder, itMskOrder];

    const uSa = makeUnit('u-sa', saOrder, 18000);
    const uItCosco = makeUnit('u-it-c', itCoscoOrder, 12000);
    const uItMsk = makeUnit('u-it-m', itMskOrder, 16000);
    const allUnits = [uSa, uItCosco, uItMsk];

    const makeCtn = (id: string, seq: number, code: string, u: LoadingUnit, posXMm: number): SolvedContainer => ({
      id,
      planId: 'plan-srv-parity',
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

    const editedContainers: SolvedContainer[] = [
      makeCtn('ctn-1', 1, '40HQ', uSa, 3516),
      makeCtn('ctn-2', 2, '20GP', uItCosco, 449),
      makeCtn('ctn-3', 3, '20GP', uItMsk, 449), // switched from 40HQ -> 20GP
    ];

    const browserEval = reevaluateContainersWithOceanRules({
      containers: editedContainers,
      containerSpecs: parityContainerSpecs,
      orders,
      oceanRules,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      fallbackDestCountry: 'SA',
    });

    const serverReval = revalidateDraftContainers({
      draftContainers: editedContainers.map((c) => ({
        id: c.id,
        containerCode: c.containerCode,
        status: c.status,
        orderId: c.orderId,
        orderNo: c.orderNo,
        virtualCtnNo: c.virtualCtnNo,
        placements: c.placements.map((p) => ({
          unitId: p.unitId,
          posXMm: p.posXMm,
          posYMm: p.posYMm,
          posZMm: p.posZMm,
          rotated90: p.rotated90,
          pinned: p.pinned,
        })),
      })),
      existingContainers: editedContainers,
      planId: 'plan-srv-parity',
      planUnitIds: allUnits.map((u) => u.id),
      units: allUnits,
      containerSpecs: parityContainerSpecs,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
      oceanRules,
      orders,
      fallbackDestCountry: 'SA',
    });

    expect(browserEval.map((c) => c.checks.vgmLimitKg)).toEqual(
      serverReval.containers.map((c) => c.checks.vgmLimitKg),
    );
    expect(browserEval.map((c) => c.checks.triState)).toEqual(
      serverReval.containers.map((c) => c.checks.triState),
    );
    expect(serverReval.containers.map((c) => c.checks.vgmLimitKg)).toEqual([28000, 14500, 24000]);
  });
});
