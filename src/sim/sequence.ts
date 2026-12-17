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
    .map((u) => ({ u, box: placementBox(plan.placements[u.id], u.spec), layer: 1, weightKg: u.spec.weightKg }));

  // Support-aware construction sequence (parity with SmartPack
  // `sequencePlacementsBySupport`): a unit rests on another when its bottom sits
  // at the supporter's top (within STACK_TOL) and their footprints overlap.
  // Every supporter must be loaded before the units it carries.
  const n = items.length;
  const dependents: number[][] = Array.from({ length: n }, () => []);
  const indegree = new Array<number>(n).fill(0);
  const supportersByIdx = new Map<number, number[]>();
  for (let upper = 0; upper < n; upper++) {
    const it = items[upper];
    if (it.box.min.z < STACK_TOL) continue;
    const supporters: number[] = [];
    for (let lower = 0; lower < n; lower++) {
      if (lower === upper) continue;
      const o = items[lower];
      if (Math.abs(o.box.max.z - it.box.min.z) >= STACK_TOL) continue;
      if (footprintOverlap(o.box, it.box) <= 0) continue;
      supporters.push(lower);
      dependents[lower].push(upper);
      indegree[upper]++;
    }
    if (supporters.length > 0) supportersByIdx.set(upper, supporters);
  }

  // Layer numbers follow the longest supporter chain; compute bottom-up so
  // every supporter's layer is already known.
  const byHeight = items.map((_, idx) => idx).sort(
    (a, b) => items[a].box.min.z - items[b].box.min.z || a - b,
  );
  for (const idx of byHeight) {
    const sups = supportersByIdx.get(idx);
    if (sups && sups.length > 0) {
      items[idx].layer = Math.max(...sups.map((s) => items[s].layer)) + 1;
    }
  }

  // Stable cargo order for items that are ready to load: front-most first,
  // then bottom-up, then left-to-right, then heavier first (same comparator
  // as SmartPack's construction sequence).
  const compareCargoOrder = (a: (typeof items)[number], b: (typeof items)[number]): number =>
    a.box.min.x - b.box.min.x ||
    a.box.min.z - b.box.min.z ||
    a.box.min.y - b.box.min.y ||
    b.weightKg - a.weightKg;

  const ready: number[] = [];
  for (let i = 0; i < n; i++) if (indegree[i] === 0) ready.push(i);
  const ordered: number[] = [];
  const emitted = new Array<boolean>(n).fill(false);
  while (ready.length > 0) {
    let best = 0;
    for (let k = 1; k < ready.length; k++) {
      const cmp = compareCargoOrder(items[ready[k]], items[ready[best]]);
      if (cmp < 0 || (cmp === 0 && ready[k] < ready[best])) best = k;
    }
    const idx = ready.splice(best, 1)[0];
    emitted[idx] = true;
    ordered.push(idx);
    for (const dep of dependents[idx]) {
      indegree[dep]--;
      if (indegree[dep] === 0) ready.push(dep);
    }
  }
  if (ordered.length < n) {
    const rest: number[] = [];
    for (let i = 0; i < n; i++) if (!emitted[i]) rest.push(i);
    rest.sort((a, b) => compareCargoOrder(items[a], items[b]) || a - b);
    ordered.push(...rest);
  }

  return [
    ...fills,
    ...ordered.map((idx) => {
      const { u, box, layer } = items[idx];
      return {
        unitId: u.id,
        name: u.spec.name,
        stopSeq: u.stopSeq,
        box,
        layer,
        position: describePosition(v, box, layer, locale),
      };
    }),
  ];
}
