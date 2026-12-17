import { describe, expect, it } from 'vitest';
import { buildContainerStepsCsv, sequencePlacementsWithSteps } from '../../src/smartpack/engine';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_REPACK_CONFIG,
} from '../../src/smartpack/seedData';
import type { BearingLevel, KdOrder, LoadingUnit } from '../../src/smartpack/types';
import { revalidateDraftContainers } from './packingWorker';

const order: KdOrder = {
  id: 'ord-seq',
  orderNo: 'ORD-SEQ',
  orderBatchNo: 'OB-SEQ',
  prodBatchNo: 'PB-SEQ',
  shipBatchNo: 'SB-SEQ',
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
  overrides: Partial<LoadingUnit> = {},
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
    ...overrides,
  };
}

function csvRows(content: string): string[][] {
  return content
    .replace(/^﻿/, '')
    .split('\n')
    .slice(4)
    .filter((line) => /^\d+,/.test(line))
    .map((line) => line.split(','));
}

function csvLayers(rows: string[][]): number[] {
  return rows.map((cols) => {
    const match = /(\d+)/.exec(cols[11] ?? '');
    return match ? Number(match[1]) : Number.NaN;
  });
}

describe('server draft revalidation support-aware construction order (R3-P0-5b)', () => {
  it('returns the supporter first for an overhanging layout even when client order and X sort favor the upper pallet', () => {
    const lower = makeUnit('lower', 'A', 400, 1000);
    const upper = makeUnit('upper', 'B', 600, 100);
    const result = revalidateDraftContainers({
      draftContainers: [
        {
          id: 'ctn-seq-1',
          containerCode: '20GP',
          // Client sends the upper pallet first; lower is deeper in the bay (X=2000 vs upper X=1800).
          placements: [
            { unitId: upper.id, posXMm: 1800, posYMm: 0, posZMm: 1000 },
            { unitId: lower.id, posXMm: 2000, posYMm: 0, posZMm: 0 },
          ],
        },
      ],
      planUnitIds: [lower.id, upper.id],
      units: [lower, upper],
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
    });

    const placements = result.containers[0].placements;
    expect(placements.map((p) => p.unitId)).toEqual(['lower', 'upper']);
    expect(placements.map((p) => p.loadStepNo)).toEqual([1, 2]);

    const csv = buildContainerStepsCsv(result.containers[0], [order.orderNo]);
    const rows = csv.content
      .replace(/^﻿/, '')
      .split('\n')
      .slice(4)
      .filter((line) => /^\d+,/.test(line));
    expect(rows.map((line) => line.split(',')[2])).toEqual(['PLT-lower', 'PLT-upper']);
    expect(rows.map((line) => line.split(',')[0])).toEqual(['1', '2']);
  });

  it('orders supporters before dependents at the exact 20 mm contact and 100 mm² overlap boundaries across server revalidation and CSV (R5-P0-1)', () => {
    const lower = makeUnit('gap-lower', 'A', 400, 1000);
    const upper = makeUnit('gap-upper', 'B', 600, 100);
    const gap20 = revalidateDraftContainers({
      draftContainers: [
        {
          id: 'ctn-seq-gap20',
          containerCode: '20GP',
          placements: [
            { unitId: upper.id, posXMm: 1800, posYMm: 0, posZMm: 1020 },
            { unitId: lower.id, posXMm: 2000, posYMm: 0, posZMm: 0 },
          ],
        },
      ],
      planUnitIds: [lower.id, upper.id],
      units: [lower, upper],
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
    });
    expect(gap20.containers[0].placements.map((p) => p.unitId)).toEqual(['gap-lower', 'gap-upper']);
    expect(
      buildContainerStepsCsv(gap20.containers[0], [order.orderNo])
        .content.replace(/^﻿/, '')
        .split('\n')
        .slice(4)
        .filter((line) => /^\d+,/.test(line))
        .map((line) => line.split(',')[2]),
    ).toEqual(['PLT-gap-lower', 'PLT-gap-upper']);

    const makeOverlapDraft = (overlapMm: number) => {
      const supportA = makeUnit('support-a', 'A', 400, 1000);
      const supportB = makeUnit('support-b', 'A', 400, 1000);
      const upperBoundary = makeUnit('upper', 'B', 600, 100);
      const result = revalidateDraftContainers({
        draftContainers: [
          {
            id: `ctn-seq-overlap-${overlapMm}`,
            containerCode: '20GP',
            placements: [
              { unitId: upperBoundary.id, posXMm: 200, posYMm: 0, posZMm: 1000 },
              { unitId: supportB.id, posXMm: 1199, posYMm: 1000 - overlapMm, posZMm: 0 },
              { unitId: supportA.id, posXMm: 0, posYMm: 0, posZMm: 0 },
            ],
          },
        ],
        planUnitIds: [supportA.id, supportB.id, upperBoundary.id],
        units: [supportA, supportB, upperBoundary],
        containerSpecs: SEED_CONTAINERS,
        rule: SEED_LOADING_RULE,
        repack: SEED_REPACK_CONFIG,
        strategySnapshot: DEFAULT_STRATEGY,
      });
      return result.containers[0].placements.map((p) => p.unitId);
    };

    // 101 mm² overlap (> 100 mm²) counts as support, so support B must load before upper.
    expect(makeOverlapDraft(101)).toEqual(['support-a', 'support-b', 'upper']);
    // Exactly 100 mm² is not a valid support; B stays independent and cargo order puts upper first.
    expect(makeOverlapDraft(100)).toEqual(['support-a', 'upper', 'support-b']);
  });

  it('keeps independent pallets in cargo order and places dependent pallets right after their supporters', () => {
    const independent = makeUnit('indep', 'A', 300, 1000);
    const lower = makeUnit('lower2', 'A', 400, 1000);
    const upper = makeUnit('upper2', 'B', 600, 100);
    const result = revalidateDraftContainers({
      draftContainers: [
        {
          id: 'ctn-seq-2',
          containerCode: '20GP',
          placements: [
            { unitId: upper.id, posXMm: 1800, posYMm: 0, posZMm: 1000 },
            { unitId: lower.id, posXMm: 2000, posYMm: 0, posZMm: 0 },
            { unitId: independent.id, posXMm: 100, posYMm: 0, posZMm: 0 },
          ],
        },
      ],
      planUnitIds: [independent.id, lower.id, upper.id],
      units: [independent, lower, upper],
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
    });

    const placements = result.containers[0].placements;
    expect(placements.map((p) => p.unitId)).toEqual(['indep', 'lower2', 'upper2']);
    expect(placements.map((p) => p.loadStepNo)).toEqual([1, 2, 3]);
  });

  it('returns both supporters before an upper pallet resting across two floor pallets in server drafts and CSV (R4-P0-2)', () => {
    const supportA = makeUnit('support-a', 'A', 400, 1000);
    const supportB = makeUnit('support-b', 'A', 400, 1000);
    const upper: LoadingUnit = {
      ...makeUnit('upper2', 'B', 600, 100),
      lengthMm: 2200,
      heightMm: 800,
    };

    const result = revalidateDraftContainers({
      draftContainers: [
        {
          id: 'ctn-seq-3',
          containerCode: '20GP',
          // Client sends upper first; support B sits deeper than upper's door edge.
          placements: [
            { unitId: upper.id, posXMm: 200, posYMm: 0, posZMm: 1000 },
            { unitId: supportB.id, posXMm: 1200, posYMm: 0, posZMm: 0 },
            { unitId: supportA.id, posXMm: 0, posYMm: 0, posZMm: 0 },
          ],
        },
      ],
      planUnitIds: [supportA.id, supportB.id, upper.id],
      units: [supportA, supportB, upper],
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
    });

    const placements = result.containers[0].placements;
    expect(placements.map((p) => p.unitId)).toEqual(['support-a', 'support-b', 'upper2']);
    expect(placements.map((p) => p.loadStepNo)).toEqual([1, 2, 3]);

    const csv = buildContainerStepsCsv(result.containers[0], [order.orderNo]);
    const rows = csv.content
      .replace(/^﻿/, '')
      .split('\n')
      .slice(4)
      .filter((line) => /^\d+,/.test(line));
    expect(rows.map((line) => line.split(',')[2])).toEqual([
      'PLT-support-a',
      'PLT-support-b',
      'PLT-upper2',
    ]);
    expect(rows.map((line) => line.split(',')[0])).toEqual(['1', '2', '3']);
  });

  it('uses support-chain depth instead of bottom-height bands for a 1,300 mm tall base pallet across server revalidation, CSV and print sequence (R6-P0-2)', () => {
    const lower = makeUnit('tall-lower', 'A', 300, 2000, { heightMm: 1300 });
    const upper = makeUnit('tall-upper', 'B', 500, 0, { heightMm: 800 });
    const result = revalidateDraftContainers({
      draftContainers: [
        {
          id: 'ctn-tall-base',
          containerCode: '20GP',
          placements: [
            { unitId: upper.id, posXMm: 0, posYMm: 0, posZMm: 1300 },
            { unitId: lower.id, posXMm: 0, posYMm: 0, posZMm: 0 },
          ],
        },
      ],
      planUnitIds: [lower.id, upper.id],
      units: [lower, upper],
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
    });

    const placements = result.containers[0].placements;
    expect(placements.map((p) => p.unitId)).toEqual(['tall-lower', 'tall-upper']);
    expect(placements.map((p) => p.loadStepNo)).toEqual([1, 2]);
    expect(placements.map((p) => p.layerNo)).toEqual([1, 2]);
    expect(sequencePlacementsWithSteps(placements).map((p) => p.layerNo)).toEqual([1, 2]);

    const rows = csvRows(buildContainerStepsCsv(result.containers[0], [order.orderNo]).content);
    expect(rows.map((cols) => cols[2])).toEqual(['PLT-tall-lower', 'PLT-tall-upper']);
    expect(csvLayers(rows)).toEqual([1, 2]);
  });

  it('numbers a three-tier stack of 400 mm pallets as layers 1/2/3 across server revalidation, CSV and print sequence (R6-P0-2)', () => {
    const base = makeUnit('tier-base', 'A', 300, 2000, { heightMm: 400 });
    const mid = makeUnit('tier-mid', 'B', 300, 2000, { heightMm: 400 });
    const top = makeUnit('tier-top', 'C', 300, 0, { heightMm: 400 });
    const result = revalidateDraftContainers({
      draftContainers: [
        {
          id: 'ctn-low-tiers',
          containerCode: '20GP',
          placements: [
            { unitId: top.id, posXMm: 0, posYMm: 0, posZMm: 800 },
            { unitId: mid.id, posXMm: 0, posYMm: 0, posZMm: 400 },
            { unitId: base.id, posXMm: 0, posYMm: 0, posZMm: 0 },
          ],
        },
      ],
      planUnitIds: [base.id, mid.id, top.id],
      units: [base, mid, top],
      containerSpecs: SEED_CONTAINERS,
      rule: SEED_LOADING_RULE,
      repack: SEED_REPACK_CONFIG,
      strategySnapshot: DEFAULT_STRATEGY,
    });

    const placements = result.containers[0].placements;
    expect(placements.map((p) => p.unitId)).toEqual(['tier-base', 'tier-mid', 'tier-top']);
    expect(placements.map((p) => p.layerNo)).toEqual([1, 2, 3]);
    expect(sequencePlacementsWithSteps(placements).map((p) => p.layerNo)).toEqual([1, 2, 3]);

    const rows = csvRows(buildContainerStepsCsv(result.containers[0], [order.orderNo]).content);
    expect(rows.map((cols) => cols[2])).toEqual(['PLT-tier-base', 'PLT-tier-mid', 'PLT-tier-top']);
    expect(csvLayers(rows)).toEqual([1, 2, 3]);
  });
});
