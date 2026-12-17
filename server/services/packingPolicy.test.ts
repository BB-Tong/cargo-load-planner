import { describe, expect, it } from 'vitest';
import {
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { KdOrder, LoadingStrategy, LoadingUnit, OceanDestRule } from '../../src/smartpack/types';
import { AppHttpError } from '../middleware/auth';
import { revalidateDraftContainers } from './packingWorker';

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
  id: 'or-kh-allow',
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

function baseStrategy(overrides: Partial<LoadingStrategy>): LoadingStrategy {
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

describe('server draft revalidation container policy (R3-P0-8)', () => {
  const order1 = makeOrder('ord-policy-1', 'ORD-POLICY-1');
  const order2 = makeOrder('ord-policy-2', 'ORD-POLICY-2');
  const normalUnit = makeUnit('u-normal', order1, false);
  const hazmatUnit = makeUnit('u-hazmat', order2, true);
  const units = [normalUnit, hazmatUnit];

  // Physically valid layout: general cargo at front, hazmat at door zone, no overlap, light payload.
  const mixedDraft = [
    {
      id: 'ctn-policy-1',
      containerCode: '20GP',
      placements: [
        { unitId: normalUnit.id, posXMm: 1000, posYMm: 676, posZMm: 0 },
        { unitId: hazmatUnit.id, posXMm: 4000, posYMm: 676, posZMm: 0 },
      ],
    },
  ];

  const runRevalidate = (strategySnapshot: LoadingStrategy) =>
    revalidateDraftContainers({
      draftContainers: mixedDraft,
      planUnitIds: units.map((u) => u.id),
      units,
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot,
      oceanRules: [allowCoLoadRule],
      orders: [order1, order2],
      fallbackDestCountry: 'KH',
    });

  it('rejects hazmat mixing and cross-order co-loading under FORBID / allowOrderMerge=false', () => {
    const strict = baseStrategy({ hazmatMixMode: 'FORBID', allowOrderMerge: false });
    let caught: unknown;
    try {
      runRevalidate(strict);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppHttpError);
    const httpError = caught as AppHttpError;
    expect(httpError.statusCode).toBe(422);
    expect(httpError.code).toBe('HARD_CONSTRAINT_FAILED');
    const failures = (httpError.details as { failures: Array<{ code: string }> }).failures;
    expect(failures.map((f) => f.code).sort()).toEqual(['CO_LOAD', 'HAZMAT']);
  });

  it('accepts the same layout under allowed strategy switches', () => {
    const allowed = baseStrategy({ hazmatMixMode: 'ALLOW', allowOrderMerge: true });
    const result = runRevalidate(allowed);
    const ctn = result.containers[0];
    expect(ctn.checks.items.find((i) => i.code === 'HAZMAT')?.status).toBe('PASS');
    expect(ctn.checks.items.find((i) => i.code === 'CO_LOAD')?.status ?? 'PASS').toBe('PASS');
    expect(result.metrics.unplacedCount).toBe(0);
  });
});
