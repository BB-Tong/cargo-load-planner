import { compartmentFill, compartmentOf, expandUnits, footprintOverlap, placementBox, type Box } from '../domain/geometry';
import type { Id, Plan, Vehicle } from '../domain/types';
import { getLocale, t, type Locale } from '../i18n';

export interface LoadStep {
  unitId: Id;
  name: string;
  stopSeq: number;
  box: Box;
  /** 1 = on the floor, 2 = on top of one unit, ... */
  layer: number;
  /** "front left, floor", "compartment C2, 96 % full" or "body, 59 % full" */
  position: string;
  /** Bulk fills: the compartment being filled (box = the material in it). */
  compartmentId?: Id;
}

const STACK_TOL = 0.02;

/** Human-readable position of a box inside a vehicle: "front left, floor", "rear centre, layer 2". */
export function describePosition(v: Vehicle, box: Box, layer: number, locale: Locale = getLocale()): string {
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const alongKey = cx < v.cargo.l / 3 ? 'seq.along.front' : cx < (2 * v.cargo.l) / 3 ? 'seq.along.middle' : 'seq.along.rear';
  const acrossKey = cy < v.cargo.w / 3 ? 'seq.across.left' : cy < (2 * v.cargo.w) / 3 ? 'seq.across.centre' : 'seq.across.right';
  const vert = layer === 1 ? t('seq.floor', undefined, locale) : t('seq.layer', { n: layer }, locale);
  return t('seq.pos', { along: t(alongKey, undefined, locale), across: t(acrossKey, undefined, locale), vert }, locale);
}

/**
 * Physical loading order. Bulk compartments (tank compartments, a tipper's body) fill front to rear;
 * floor cargo follows a forklift working from the rear doors: front-most stacks first, each stack
 * bottom-up (a stacked unit inherits the front edge of the floor unit it rests on).
 */
export function loadingSequence(plan: Plan, vehicleId: Id, locale: Locale = getLocale()): LoadStep[] {
  const v = plan.vehicles.find((x) => x.id === vehicleId);
  if (!v) return [];
  const units = expandUnits(plan).filter((u) => plan.placements[u.id]?.vehicleId === vehicleId);
  const compartments = v.bulk?.compartments ?? [];
  const fills: LoadStep[] = units
    .flatMap((u) => {
      const c = compartmentOf(v, plan.placements[u.id].compartmentId);
      if (!c) return [];
      const fill = compartmentFill(u.spec, c);
      const box: Box = { min: { x: c.fromX, y: 0, z: 0 }, max: { x: c.toX, y: v.cargo.w, z: Math.min(1, fill) * v.cargo.h } };
      const where = v.bulk?.kind === 'tipper' ? t('seq.whereBody', undefined, locale) : t('seq.whereComp', { label: c.label }, locale);
      return [{ unitId: u.id, name: u.spec.name, stopSeq: u.stopSeq, box, layer: 1, position: t('seq.fillPos', { where, pct: Math.round(fill * 100) }, locale), compartmentId: c.id }];
    })
    .sort((a, b) => compartments.findIndex((c) => c.id === a.compartmentId) - compartments.findIndex((c) => c.id === b.compartmentId));
  const filled = new Set(fills.map((f) => f.unitId));
  const items = units
    .filter((u) => !filled.has(u.id))
    .map((u) => ({ u, box: placementBox(plan.placements[u.id], u.spec), rootX: 0, layer: 1 }))
    .sort((a, b) => a.box.min.z - b.box.min.z);
  for (const it of items) {
    if (it.box.min.z < STACK_TOL) {
      it.rootX = it.box.min.x;
      continue;
    }
    const supporters = items.filter((o) => o !== it && Math.abs(o.box.max.z - it.box.min.z) < STACK_TOL && footprintOverlap(o.box, it.box) > 0);
    it.rootX = supporters.length ? Math.min(...supporters.map((s) => s.rootX)) : it.box.min.x;
    it.layer = supporters.length ? Math.max(...supporters.map((s) => s.layer)) + 1 : 1;
  }
  items.sort((a, b) => a.rootX - b.rootX || a.box.min.z - b.box.min.z || a.box.min.y - b.box.min.y);
  return [
    ...fills,
    ...items.map(({ u, box, layer }) => ({
      unitId: u.id,
      name: u.spec.name,
      stopSeq: u.stopSeq,
      box,
      layer,
      position: describePosition(v, box, layer, locale),
    })),
  ];
}
