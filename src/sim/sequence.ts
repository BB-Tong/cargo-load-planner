import { compartmentFill, compartmentOf, expandUnits, placementBox, type Box } from '../domain/geometry';
import type { Id, Plan, Vehicle } from '../domain/types';
import { orderSupportSequence } from '../smartpack/engine';

export type LoadStepAlong = 'front' | 'middle' | 'rear';
export type LoadStepAcross = 'left' | 'centre' | 'right';

/**
 * Locale-independent position description of a load step (R11-P1-3). Pure computation
 * returns stable structured data; the presentation layer (`src/i18n/sequence.ts`)
 * translates it into localized display text.
 */
export type LoadStepPosition =
  | {
      kind: 'box';
      along: LoadStepAlong;
      across: LoadStepAcross;
      layer: number;
    }
  | {
      kind: 'fill';
      where: { kind: 'body' } | { kind: 'compartment'; label: string };
      fillPct: number;
    };

export interface LoadStep {
  unitId: Id;
  name: string;
  stopSeq: number;
  box: Box;
  /** 1 = on the floor, 2 = on top of one unit, ... */
  layer: number;
  /** Structured position inside the vehicle; translate at the presentation layer. */
  position: LoadStepPosition;
  /** Bulk fills: the compartment being filled (box = the material in it). */
  compartmentId?: Id;
}

/**
 * Explicit construction order already computed by the shared SmartPack
 * sequencing (server CSV / local CSV / print preview), keyed by native Plan
 * and vehicle so 3D replay consumes that exact order instead of re-deriving it.
 */
interface SharedConstructionOrder {
  unitIds: Id[];
  /** R7-P0-3: frozen layer numbers computed from the same SmartPack placements. */
  layers?: Map<Id, number>;
}

const sharedOrdersByPlan = new WeakMap<Plan, Map<Id, SharedConstructionOrder>>();

export function registerSharedConstructionOrder(
  plan: Plan,
  vehicleId: Id,
  orderedUnitIds: Id[],
  layersByUnitId?: Record<Id, number> | Map<Id, number>,
): void {
  let byVehicle = sharedOrdersByPlan.get(plan);
  if (!byVehicle) {
    byVehicle = new Map<Id, SharedConstructionOrder>();
    sharedOrdersByPlan.set(plan, byVehicle);
  }
  let layers: Map<Id, number> | undefined;
  if (layersByUnitId) {
    layers = layersByUnitId instanceof Map ? layersByUnitId : new Map(Object.entries(layersByUnitId));
  }
  byVehicle.set(vehicleId, { unitIds: orderedUnitIds, layers });
}

/** Structured position of a box inside a vehicle (along × across × layer), locale-independent. */
export function describePosition(v: Vehicle, box: Box, layer: number): LoadStepPosition {
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const along: LoadStepAlong = cx < v.cargo.l / 3 ? 'front' : cx < (2 * v.cargo.l) / 3 ? 'middle' : 'rear';
  const across: LoadStepAcross = cy < v.cargo.w / 3 ? 'left' : cy < (2 * v.cargo.w) / 3 ? 'centre' : 'right';
  return { kind: 'box', along, across, layer };
}

/**
 * Physical loading order. Bulk compartments (tank compartments, a tipper's body) fill front to rear;
 * floor cargo follows a forklift working from the rear doors: front-most stacks first, each stack
 * bottom-up (a stacked unit inherits the front edge of the floor unit it rests on).
 */
export function loadingSequence(plan: Plan, vehicleId: Id): LoadStep[] {
  const v = plan.vehicles.find((x) => x.id === vehicleId);
  if (!v) return [];
  const units = expandUnits(plan).filter((u) => plan.placements[u.id]?.vehicleId === vehicleId);
  const compartments = v.bulk?.compartments ?? [];
  const fills: LoadStep[] = units
    .flatMap<LoadStep>((u) => {
      const c = compartmentOf(v, plan.placements[u.id].compartmentId);
      if (!c) return [];
      const fill = compartmentFill(u.spec, c);
      const box: Box = { min: { x: c.fromX, y: 0, z: 0 }, max: { x: c.toX, y: v.cargo.w, z: Math.min(1, fill) * v.cargo.h } };
      const where: { kind: 'body' } | { kind: 'compartment'; label: string } =
        v.bulk?.kind === 'tipper' ? { kind: 'body' } : { kind: 'compartment', label: c.label };
      return [
        {
          unitId: u.id,
          name: u.spec.name,
          stopSeq: u.stopSeq,
          box,
          layer: 1,
          position: { kind: 'fill', where, fillPct: Math.round(fill * 100) },
          compartmentId: c.id,
        },
      ];
    })
    .sort((a, b) => compartments.findIndex((c) => c.id === a.compartmentId) - compartments.findIndex((c) => c.id === b.compartmentId));
  const filled = new Set(fills.map((f) => f.unitId));
  const items = units
    .filter((u) => !filled.has(u.id))
    .map((u) => ({ u, box: placementBox(plan.placements[u.id], u.spec), layer: 1, weightKg: u.spec.weightKg }));

  // Support-aware construction sequence (R5-P0-1): reuse the shared SmartPack
  // ordering helper so native 3D replay agrees with SmartPack validation,
  // server CSV, local CSV and print at the exact 20 mm contact tolerance and
  // 100 mm² minimum overlap area boundaries. Boxes are converted back to
  // integer millimetres so boundary comparisons match the mm domain exactly.
  const nodes = items.map((it) => ({
    id: it.u.id,
    minXMm: Math.round(it.box.min.x * 1000),
    maxXMm: Math.round(it.box.max.x * 1000),
    minYMm: Math.round(it.box.min.y * 1000),
    maxYMm: Math.round(it.box.max.y * 1000),
    minZMm: Math.round(it.box.min.z * 1000),
    maxZMm: Math.round(it.box.max.z * 1000),
    weightKg: it.weightKg,
  }));
  const { order, layers } = orderSupportSequence(nodes);

  // Layer numbers come from the same shared support graph as the step order
  // (1 + longest supporter chain depth), so 3D replay matches the server CSV,
  // local CSV and print preview for tall base pallets and multi-tier stacks.
  // R7-P0-3: when the SmartPack bridge registered frozen layers computed from
  // the frozen placement sizes, those authoritative layers win so a differing
  // store pallet/container input can never change the replay layers.
  const registered = sharedOrdersByPlan.get(plan)?.get(vehicleId);
  for (let idx = 0; idx < items.length; idx++) {
    const frozenLayer = registered?.layers?.get(items[idx].u.id);
    items[idx].layer = frozenLayer ?? layers[idx];
  }

  let finalOrder = order;
  if (registered && registered.unitIds.length > 0) {
    const indexById = new Map(items.map((it, idx) => [it.u.id, idx]));
    const picked: number[] = [];
    const seen = new Set<number>();
    for (const unitId of registered.unitIds) {
      const idx = indexById.get(unitId);
      if (idx === undefined || seen.has(idx)) continue;
      seen.add(idx);
      picked.push(idx);
    }
    for (const idx of order) {
      if (!seen.has(idx)) {
        seen.add(idx);
        picked.push(idx);
      }
    }
    finalOrder = picked;
  }

  return [
    ...fills,
    ...finalOrder.map((idx) => {
      const { u, box, layer } = items[idx];
      return {
        unitId: u.id,
        name: u.spec.name,
        stopSeq: u.stopSeq,
        box,
        layer,
        position: describePosition(v, box, layer),
      };
    }),
  ];
}
