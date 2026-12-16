import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { BearingLevel, KdOrder, LoadingUnit } from '../../src/smartpack/types';
import { AppHttpError } from '../middleware/auth';
import { revalidateDraftContainers } from './packingWorker';

const order: KdOrder = {
  id: 'ord-load',
  orderNo: 'ORD-LOAD',
  orderBatchNo: 'OB-LOAD',
  prodBatchNo: 'PB-LOAD',
  shipBatchNo: 'SB-LOAD',
  brandCode: 'GAC_AION',
  kdMode: 'SKD',
  destCountry: 'SA',
  destCountryName: '沙特阿拉伯',
  shippingLine: 'COSCO',
  vehicleModel: 'AION Y',
  setQty: 10,
  etdDate: '2026-12-30',
  planStatus: 'CANDIDATE',
  version: 1,
};

function makeUnit(
  id: string,
  bearingLevel: BearingLevel,
  grossWeightKg: number,
  maxLoadOnTopKg?: number,
): LoadingUnit {
  return {
    id,
    orderId: order.id,
    orderNo: order.orderNo,
    unitCode: `PLT-${id}`,
    unitName: `Pallet ${id}`,
    partSummary: 'Part',
    lengthMm: 1000,
    widthMm: 1000,
    heightMm: 1000,
    grossWeightKg,
    bearingLevel,
    bearingSource: 'MANUAL',
    ...(maxLoadOnTopKg !== undefined ? { maxLoadOnTopKg } : {}),
    allowYaw90: false,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat: false,
    isIrregular: false,
    planStatus: 'UNPLANNED',
  };
}

const draft = (units: LoadingUnit[]) => [
  {
    id: 'ctn-load-1',
    containerCode: '20GP',
    placements: [
      { unitId: units[0].id, posXMm: 0, posYMm: 0, posZMm: 0 },
      { unitId: units[1].id, posXMm: 0, posYMm: 0, posZMm: 1000 },
    ],
  },
];

describe('server draft revalidation pallet load-on-top (R3-P0-5a)', () => {
  it('rejects saving or selecting an overloaded / 0 kg pallet layout and preserves limits on acceptance', () => {
    const zeroLower = makeUnit('low0', 'A', 300, 0);
    const upper = makeUnit('up', 'B', 600, 100);
    expect(() =>
      revalidateDraftContainers({
        draftContainers: draft([zeroLower, upper]),
        planUnitIds: [zeroLower.id, upper.id],
        units: [zeroLower, upper],
        containerSpecs: SEED_CONTAINERS,
        rule: SEED_LOADING_RULE,
        repack: SEED_REPACK_CONFIG,
        strategySnapshot: DEFAULT_STRATEGY,
      }),
    ).toThrowError(AppHttpError);
    try {
      revalidateDraftContainers({
        draftContainers: draft([zeroLower, upper]),
        planUnitIds: [zeroLower.id, upper.id],
        units: [zeroLower, upper],
        containerSpecs: SEED_CONTAINERS,
        rule: SEED_LOADING_RULE,
        repack: SEED_REPACK_CONFIG,
        strategySnapshot: DEFAULT_STRATEGY,
      });
      throw new Error('expected rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(AppHttpError);
      const httpError = error as AppHttpError;
      expect(httpError.code).toBe('PHYSICAL_VALIDATION_FAILED');
      expect(httpError.message).toContain('PLT-low0');
      expect(httpError.message).toContain('上压载荷');
    }

    const criticalLower = makeUnit('lowc', 'A', 300, 600);
    const result = revalidateDraftContainers({
      draftContainers: draft([criticalLower, upper]),
      planUnitIds: [criticalLower.id, upper.id],
      units: [criticalLower, upper],
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
    });
    const placements = result.containers[0].placements;
    expect(placements.find((p) => p.unitId === 'lowc')?.maxLoadOnTopKg).toBe(600);
    expect(placements.find((p) => p.unitId === 'up')?.maxLoadOnTopKg).toBe(100);
  });
});
