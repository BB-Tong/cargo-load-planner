import { Box3, Matrix4, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { createSeedPlan, makeSpec } from '../data/seed';
import { BUILT_IN_TEMPLATES } from '../data/templates';
import { allowedOrientations, boxesOverlap, ORIENTATION_AXES, orientedSize, placementBox } from '../domain/geometry';
import { createVehicle } from '../domain/presets';
import type { ItemSpec, Orientation, Plan } from '../domain/types';
import {
  boxToThree,
  CARGO_TO_THREE_MATRIX,
  setThree,
  spanCentreToThree,
  THREE_TO_CARGO_MATRIX,
  threeToCargo,
  toThree,
  vecToThree,
  writeThree,
} from './coords';
import coordsSource from './coords.ts?raw';
import dragControllerSource from './DragController.tsx?raw';
import dropControllerSource from './DropController.tsx?raw';
import orientationSource from './goods/orientation.ts?raw';
import lightingSource from './Lighting.tsx?raw';
import viewportSource from './Viewport.tsx?raw';
import {
  currentDragFrame,
  dragStoreCommit,
  publishDragFrame,
  publishDragPreview,
  sameDiscreteDrag,
  subscribeDragFrame,
  type DragPreviewFrame,
} from './DragController';
import { createDropPreviewController, sameDiscreteDropPreview, type DropPreview } from './DropController';
import { dragCandidate, dragContext } from './dragMath';
import { goodsArchetype } from './goods/archetype';
import { MAX_PARTS } from './goods/builder';
import { buildGoodsModel, disposeGoodsModel, liquidFraction } from './goods/model';
import { goodsInstanceMatrix, orientationRotation } from './goods/orientation';
import { axleLoadText } from './sceneFormat';
import type { StoreState } from '../state/store';
import { useStore, type DragState } from '../state/store';
import { dropInProgress, dropInsActive, DROP_MS, markNextPlacement, trackDropIns } from './dropIn';
import { useSceneUi } from './sceneUi';
import { forkliftRoute, returnRoute } from './Simulation';
import { rackStock } from './SiteProps';
import { dockLayout } from './staging';
import { chordWidth, compartmentAtX, liquidLevel, tankBarrel } from './tankMath';
import { unitParts } from './unitParts';
import { heapShape, heapVolume, MAX_TIP, tipPoint, tipTimeline } from './tipperMath';
import { cabOverClass, vehicleLayout } from './vehicleLayout';

const MM = 0.001;

function expectBoxWithin(inner: Box3, outer: Box3, tol = MM) {
  expect(inner.min.x).toBeGreaterThanOrEqual(outer.min.x - tol);
  expect(inner.min.y).toBeGreaterThanOrEqual(outer.min.y - tol);
  expect(inner.min.z).toBeGreaterThanOrEqual(outer.min.z - tol);
  expect(inner.max.x).toBeLessThanOrEqual(outer.max.x + tol);
  expect(inner.max.y).toBeLessThanOrEqual(outer.max.y + tol);
  expect(inner.max.z).toBeLessThanOrEqual(outer.max.z + tol);
}

/** Placement box of a unit in three.js coordinates. */
function threeBox(spec: ItemSpec, orient: Orientation, pos: { x: number; y: number; z: number }): Box3 {
  const b = placementBox({ pos, orient }, spec);
  return new Box3().setFromPoints([vecToThree(b.min), vecToThree(b.max)]);
}

describe('goods generator', () => {
  const specs: ItemSpec[] = [...BUILT_IN_TEMPLATES.map((t) => t.spec), ...createSeedPlan().lines.map((l) => l.spec)];

  it.each(specs.map((s) => [s.name, s] as const))('%s fits its L×W×H box in every allowed orientation', (_name, spec) => {
    const model = buildGoodsModel(spec);
    expect(model.parts).toBeLessThanOrEqual(MAX_PARTS);
    const local = new Box3();
    for (const g of [model.solid, model.tags, model.film]) {
      if (!g) continue;
      g.computeBoundingBox();
      local.union(g.boundingBox!);
    }
    const { l, w, h } = spec.dims;
    expectBoxWithin(local, new Box3(new Vector3(0, 0, -w), new Vector3(l, h, 0)));
    const pos = { x: 2.5, y: 0.4, z: 0.3 };
    for (const orient of allowedOrientations(spec)) {
      const placed = local.clone().applyMatrix4(goodsInstanceMatrix(orient, spec.dims, pos, new Matrix4()));
      expectBoxWithin(placed, threeBox(spec, orient, pos));
    }
    disposeGoodsModel(model);
  });

  it('picks archetypes from packaging, shape and keywords', () => {
    const byName = new Map(specs.map((s) => [s.name, s]));
    const pick = (name: string) => goodsArchetype(byName.get(name)!);
    expect(pick('Apparel cartons')).toBe('pallet-cartons');
    expect(pick('Frozen fish')).toBe('frozen-cartons');
    expect(pick('Chilled dairy')).toBe('dairy-crates');
    expect(pick('Fresh produce')).toBe('produce-crates');
    expect(pick('Beverages, half pallet')).toBe('beverages');
    expect(pick('Industrial paint')).toBe('pails');
    expect(pick('Pool chlorine (calcium hypochlorite)')).toBe('pails');
    expect(pick('Lithium-ion batteries')).toBe('batteries');
    expect(pick('Flat-screen TVs 65"')).toBe('tv-boxes');
    expect(pick('Press die set, crated')).toBe('wooden-crate');
    expect(pick('Gearbox housing, crated')).toBe('wooden-crate');
    expect(pick('Glass display panels, crated')).toBe('glass-crate');
    expect(pick('CNC spindle unit on skid')).toBe('machine');
    expect(pick('Steel profiles 4 m')).toBe('steel-bundle');
    expect(pick('Lubricating oil drum 200 L')).toBe('drum');
    expect(pick('Paper roll')).toBe('paper-roll');
    expect(pick('Cable reel')).toBe('cable-reel');
    expect(pick('Drinking water IBC 1,000 L')).toBe('ibc');
    expect(pick('Gasoline jerrycan 20 L')).toBe('jerrycan');
    expect(pick('Diesel drum 200 L')).toBe('drum');
    expect(pick('Bricks on industrial pallet')).toBe('bricks');
    expect(pick('Flat-pack furniture cartons')).toBe('furniture');
    expect(goodsArchetype(makeSpec({ name: 'Spare parts', packaging: 'carton', dims: { l: 0.6, w: 0.4, h: 0.4 }, weightKg: 12 }))).toBe('carton');
    expect(goodsArchetype(makeSpec({ name: 'Thing', dims: { l: 1, w: 1, h: 1 }, weightKg: 100 }))).toBe('custom');
  });
});

describe('goods orientation matrices', () => {
  const dims = { l: 1.2, w: 0.8, h: 0.5 };
  it.each(ORIENTATION_AXES.map((_, i) => i as Orientation))('orientation %i is a proper rotation filling the placement box', (orient) => {
    expect(orientationRotation(orient).determinant()).toBeCloseTo(1, 9);
    const pos = { x: 1, y: 2, z: 0.25 };
    const m = goodsInstanceMatrix(orient, dims, pos, new Matrix4());
    expect(m.determinant()).toBeCloseTo(1, 9);
    const local = new Box3(new Vector3(0, 0, -dims.w), new Vector3(dims.l, dims.h, 0));
    const placed = local.clone().applyMatrix4(m);
    const s = orientedSize(dims, orient);
    const expected = new Box3().setFromPoints([vecToThree(pos), vecToThree({ x: pos.x + s.x, y: pos.y + s.y, z: pos.z + s.z })]);
    expect(placed.min.distanceTo(expected.min)).toBeLessThan(1e-9);
    expect(placed.max.distanceTo(expected.max)).toBeLessThan(1e-9);
  });
});

describe('coords', () => {
  it('maps cargo x/y/z to three X / Y-up / -Z and back', () => {
    expect(toThree(1, 2, 3)).toEqual([1, 3, -2]);
    const v = vecToThree({ x: 4, y: 0.5, z: 1.2 }, new Vector3());
    expect(v.toArray()).toEqual([4, 1.2, -0.5]);
    expect(threeToCargo(v)).toEqual({ x: 4, y: 0.5, z: 1.2 });
  });

  it('builds a cargo-span centre through the single coords boundary (matches the legacy hand mapping)', () => {
    const min = { x: -2, y: -3 };
    const max = { x: 8, y: 5 };
    const centre = spanCentreToThree(min, max);
    const cx = (min.x + max.x) / 2;
    const cy = (min.y + max.y) / 2;
    expect(centre).toEqual([cx, 0, -cy]);
    expect(threeToCargo(new Vector3(...centre))).toEqual({ x: cx, y: cy, z: 0 });
    expect(spanCentreToThree(min, max, 1.5)).toEqual([cx, 1.5, -cy]);
  });
});

describe('coords Matrix4 boundary, DropController and goods orientation conversions (P3-5)', () => {
  const points: Array<[number, number, number]> = [
    [0, 0, 0],
    [1.2, 0.5, 0.3],
    [-2, 3.5, 1.2],
    [5.8, 2.3, 0],
  ];

  it('maps cargo points through CARGO_TO_THREE_MATRIX identically to toThree / vecToThree and back', () => {
    const roundTrip = new Matrix4().multiplyMatrices(THREE_TO_CARGO_MATRIX, CARGO_TO_THREE_MATRIX);
    const identity = new Matrix4();
    for (let i = 0; i < 16; i++) expect(roundTrip.elements[i]).toBeCloseTo(identity.elements[i], 12);
    expect(CARGO_TO_THREE_MATRIX.determinant()).toBeCloseTo(1, 12);

    for (const [x, y, z] of points) {
      const mapped = new Vector3(x, y, z).applyMatrix4(CARGO_TO_THREE_MATRIX);
      const expected = vecToThree({ x, y, z });
      expect(mapped.x).toBeCloseTo(expected.x, 12);
      expect(mapped.y).toBeCloseTo(expected.y, 12);
      expect(mapped.z).toBeCloseTo(expected.z, 12);
      expect(mapped.z).toBeCloseTo(toThree(x, y, z)[2], 12);

      const back = mapped.applyMatrix4(THREE_TO_CARGO_MATRIX);
      expect(back.x).toBeCloseTo(x, 12);
      expect(back.y).toBeCloseTo(y, 12);
      expect(back.z).toBeCloseTo(z, 12);
      expect(threeToCargo(new Vector3(...toThree(x, y, z)))).toEqual({ x, y, z });
    }

    // Orientation 0 is the cargo-frame identity, so the coords matrices cancel out.
    expect(orientationRotation(0).elements).toEqual(new Matrix4().elements);
  });

  it('keeps DropController body / label / hull mappings identical to the legacy hand-written -y flip', () => {
    const boxes = [
      { min: { x: 0, y: 0, z: 0 }, max: { x: 1.2, y: 0.8, z: 1 } },
      { min: { x: -2, y: 1.5, z: 0.25 }, max: { x: 3.4, y: 2.7, z: 2 } },
    ];
    for (const box of boxes) {
      const bx = (box.min.x + box.max.x) / 2;
      const by = (box.min.y + box.max.y) / 2;

      // applyFrame: setThree(body.position, bx, by, frame.box.min.z) === legacy (bx, min.z, -by)
      const body = setThree(new Vector3(), bx, by, box.min.z);
      expect(body.toArray()).toEqual([bx, box.min.z, -by]);
      expect(body.toArray()).toEqual(toThree(bx, by, box.min.z));

      // labelPositionOf: toThree(bx, by, frame.box.max.z + 0.15) === legacy [bx, max.z + 0.15, -by]
      expect(toThree(bx, by, box.max.z + 0.15)).toEqual([bx, box.max.z + 0.15, -by]);

      // hullPosition: toThree(cx, cy, (box.min.z + box.max.z) / 2) === legacy [cx, avg z, -cy]
      const hull = toThree(bx, by, (box.min.z + box.max.z) / 2);
      expect(hull).toEqual([bx, (box.min.z + box.max.z) / 2, -by]);
      expect(threeToCargo(new Vector3(...hull))).toEqual({ x: bx, y: by, z: (box.min.z + box.max.z) / 2 });
    }
  });

  it('routes DropController and goods orientation conversions through coords.ts only', () => {
    expect(dropControllerSource).toContain('setThree(body.position, bx, by, frame.box.min.z)');
    expect(dropControllerSource).toContain('return toThree(bx, by, frame.box.max.z + 0.15)');
    expect(dropControllerSource).toContain('toThree(cx, cy, (box.min.z + box.max.z) / 2)');
    expect(dropControllerSource).not.toMatch(/\.position\.set\([^;\n]*-[A-Za-z]/);
    expect(dropControllerSource).not.toMatch(/,\s*-\s*(?:by|cy)\b/);

    expect(orientationSource).not.toMatch(/new Matrix4\(\)\.set\(\s*1,\s*0,\s*0,\s*0,\s*0,\s*0,\s*1/);
    expect(orientationSource).not.toMatch(/elements\[14\]\s*=\s*-/);
    expect(orientationSource).toContain('CARGO_TO_THREE_MATRIX');
    expect(orientationSource).toContain('THREE_TO_CARGO_MATRIX');
    expect(orientationSource).toContain('toThree(tx, ty, tz)');
    expect(orientationSource).toContain("from '../coords'");

    expect(coordsSource).toContain('export const CARGO_TO_THREE_MATRIX');
    expect(coordsSource).toContain('export const THREE_TO_CARGO_MATRIX');
  });
});

describe('scene lighting coordinate equivalence (R11-P1-2 / R3-P1-7 dynamic verification)', () => {
  it('round-trips cargo points, boxes and flat buffers through the coords.ts Y-up boundary', () => {
    const points: Array<[number, number, number]> = [
      [0, 0, 0],
      [1.2, 0.5, 0.3],
      [-2, 3.5, 1.2],
      [5.8, 2.3, 0],
    ];
    const v = new Vector3();
    const buffer = new Float32Array(3);
    for (const [x, y, z] of points) {
      expect(toThree(x, y, z)).toEqual([x, z, -y]);
      setThree(v, x, y, z);
      expect(v.toArray()).toEqual([x, z, -y]);
      writeThree(buffer, 0, x, y, z);
      expect(buffer[0]).toBeCloseTo(x, 6);
      expect(buffer[1]).toBeCloseTo(z, 6);
      expect(buffer[2]).toBeCloseTo(-y, 6);
      expect(threeToCargo(new Vector3(...toThree(x, y, z)))).toEqual({ x, y, z });
    }
    const box = { min: { x: 1, y: 2, z: 0.5 }, max: { x: 2.5, y: 3, z: 1.75 } };
    const centre = new Vector3();
    const size = new Vector3();
    boxToThree(box, centre, size);
    expect(centre.toArray()).toEqual([1.75, 1.125, -2.5]);
    expect(size.toArray()).toEqual([1.5, 1.25, 1]);
    expect(spanCentreToThree({ x: box.min.x, y: box.min.y }, { x: box.max.x, y: box.max.y }, 0.5)).toEqual([1.75, 0.5, -2.5]);
  });

  it.each(['us-reefer-53', 'eu-rigid-18', 'id-dump-tronton'])(
    'derives the lighting centre from cargo extents through spanCentreToThree (%s)',
    (presetId) => {
      const vehicle = createVehicle(presetId);
      const layout = vehicleLayout(vehicle);
      const dock = dockLayout(vehicle, [
        { id: 'lane-unit', stopId: 'stop-1', stopSeq: 1, size: { x: 1.2, y: 0.8, z: 1.5 } },
      ]);
      const e = layout.extents;
      const minX = e.minX;
      const maxX = Math.max(e.maxX, dock.floor.maxX);
      const minY = Math.min(e.minY, dock.floor.minY);
      const maxY = Math.max(e.maxY, dock.floor.maxY);

      const centre = spanCentreToThree({ x: minX, y: minY }, { x: maxX, y: maxY });
      // Equivalent to the legacy hand-written mapping [(minX+maxX)/2, 0, -(minY+maxY)/2].
      expect(centre[0]).toBeCloseTo((minX + maxX) / 2, 9);
      expect(centre[1]).toBe(0);
      expect(centre[2]).toBeCloseTo(-(minY + maxY) / 2, 9);
      expect(centre).toEqual(toThree((minX + maxX) / 2, (minY + maxY) / 2, 0));

      // Round-trip back to cargo space: the shadow target sits on the cargo floor under the span centre.
      const cargoCentre = threeToCargo(new Vector3(...centre));
      expect(cargoCentre.x).toBeCloseTo((minX + maxX) / 2, 9);
      expect(cargoCentre.y).toBeCloseTo((minY + maxY) / 2, 9);
      expect(cargoCentre.z).toBe(0);
      expect(new Vector3(...centre).distanceTo(new Vector3(...toThree(cargoCentre.x, cargoCentre.y, 0)))).toBeLessThan(1e-9);

      // Lighting.tsx consumes the centre directly as three.js coordinates: the sun offset (SUN_DISTANCE = 40)
      // maps back to +40 m above the cargo floor at the same cargo x / y span centre.
      const sunPosition = new Vector3(centre[0] - 40 * 0.42, centre[1] + 40, centre[2] + 40 * 0.5);
      const sunCargo = threeToCargo(sunPosition);
      expect(sunCargo.x).toBeCloseTo(cargoCentre.x - 16.8, 9);
      expect(sunCargo.y).toBeCloseTo(cargoCentre.y - 20, 9);
      expect(sunCargo.z).toBeCloseTo(40, 9);
    },
  );

  it('keeps the lighting and drag-ghost coordinate paths on the coords.ts boundary', () => {
    expect(viewportSource).toContain('spanCentreToThree({ x: minX, y: minY }, { x: maxX, y: maxY })');
    expect(viewportSource).toMatch(/<Lighting centre=\{sun\.centre\} radius=\{sun\.radius\}/);
    expect(viewportSource).not.toMatch(/-\s*\(min[XY]\s*\+\s*max[XY]\)/);
    expect(lightingSource).toContain('const SUN_DISTANCE = 40;');
    expect(lightingSource).toContain('target.position.set(cx, cy, cz)');
    expect(lightingSource).toContain('l.position.set(cx - SUN_DISTANCE * 0.42, cy + SUN_DISTANCE, cz + SUN_DISTANCE * 0.5)');
    expect(dragControllerSource).toContain('setThree(body.position, cx, cy, box.min.z)');
    expect(dragControllerSource).not.toMatch(/\.position\.set\([^;\n]*-[A-Za-z]/);
  });
});

describe('continuous drag frame write path (R3-P1-7 dynamic verification)', () => {
  it('gates the per-frame update path on transient publishing and guarded discrete commits', () => {
    expect(dragControllerSource).toContain(
      'const commit = publishDragPreview(frame, store.ui.drag);',
    );
    expect(dragControllerSource).toContain('if (commit) store.setDrag(commit);');
    expect(dragControllerSource).toContain(
      'if (!readOnlyRef.current && session.current?.dirty) update();',
    );
  });
});

function emptyPlan(): Plan {
  const plan = createSeedPlan();
  return { ...plan, placements: {} };
}

describe('dragCandidate', () => {
  const plan = createSeedPlan();
  const v = plan.vehicles[0];
  const size = { x: 1.2, y: 0.8, z: 1.0 };

  it('snaps to the grid and clamps into the cargo space', () => {
    const ctx = dragContext(emptyPlan(), v.id, 'x#0')!;
    const pos = dragCandidate(ctx, { x: 5.023 + 0.6, y: 0.912 + 0.4 }, size);
    expect(pos.x).toBeCloseTo(5.0, 6);
    expect(pos.y).toBeCloseTo(0.9, 6);
    expect(pos.z).toBe(0);
    const clamped = dragCandidate(ctx, { x: 100, y: -5 }, size);
    expect(clamped.x).toBeCloseTo(v.cargo.l - size.x, 6);
    expect(clamped.y).toBe(0);
  });

  it('snaps to neighbour edges within 8 cm', () => {
    const base = emptyPlan();
    const spec = makeSpec({ name: 'Crate', dims: { l: 1.2, w: 0.8, h: 1 }, weightKg: 100, stackable: true, maxLoadOnTopKg: 1000, maxStackLayers: 3 });
    const p: Plan = { ...base, lines: [{ id: 'L', spec, quantity: 2, stopId: base.stops[0].id, priority: 'normal' }], placements: { 'L#0': { unitId: 'L#0', vehicleId: v.id, pos: { x: 2, y: 0, z: 0 }, orient: 0 } } };
    const ctx = dragContext(p, v.id, 'L#1')!;
    // Raw min x = 3.26 lies 6 cm behind the neighbour's rear face (3.2): snaps flush against it.
    const pos = dragCandidate(ctx, { x: 3.26 + 0.6, y: 0.4 }, size);
    expect(pos.x).toBeCloseTo(3.2, 6);
  });

  it('stacks onto the highest unit under the footprint', () => {
    const base = emptyPlan();
    const spec = makeSpec({ name: 'Crate', dims: { l: 1.2, w: 0.8, h: 1 }, weightKg: 100, stackable: true, maxLoadOnTopKg: 1000, maxStackLayers: 3 });
    const p: Plan = { ...base, lines: [{ id: 'L', spec, quantity: 2, stopId: base.stops[0].id, priority: 'normal' }], placements: { 'L#0': { unitId: 'L#0', vehicleId: v.id, pos: { x: 2, y: 0, z: 0 }, orient: 0 } } };
    const ctx = dragContext(p, v.id, 'L#1')!;
    const pos = dragCandidate(ctx, { x: 2.6, y: 0.4 }, size);
    expect(pos).toEqual({ x: 2, y: 0, z: 1 });
  });
});

describe('unitParts', () => {
  it('splits palletised units into a pallet base and inset goods', () => {
    const spec = makeSpec({ name: 'Pallet', dims: { l: 1.2, w: 0.8, h: 1.6 }, weightKg: 300, palletHeight: 0.144 });
    const parts = unitParts(spec, 0, placementBox({ pos: { x: 0, y: 0, z: 0 }, orient: 0 }, spec));
    expect(parts.map((p) => p.kind)).toEqual(['pallet', 'box']);
    expect(parts[0].box.max.z).toBeCloseTo(0.144);
    expect(parts[1].box.min.z).toBeCloseTo(0.144);
    expect(parts[1].box.min.x).toBeGreaterThan(0);
  });

  it('runs lying cylinders along the item length', () => {
    const spec = makeSpec({ name: 'Roll', shape: 'cylinder-lying', dims: { l: 2, w: 0.6, h: 0.6 }, weightKg: 300, rotation: 'any', keepUpright: false });
    expect(unitParts(spec, 0, placementBox({ pos: { x: 0, y: 0, z: 0 }, orient: 0 }, spec))[0].axis).toBe(0);
    expect(unitParts(spec, 1, placementBox({ pos: { x: 0, y: 0, z: 0 }, orient: 1 }, spec))[0].axis).toBe(1);
  });
});

describe('vehicleLayout', () => {
  it('places semi-trailer tractor axles through the coupling', () => {
    const v = createVehicle('us-reefer-53');
    const layout = vehicleLayout(v);
    if (v.statics.type !== 'artic') throw new Error('expected artic');
    const s = v.statics;
    expect(layout.groupX[0]).toBeCloseTo(s.kingpinX - s.fifthWheelX);
    expect(layout.groupX[1]).toBeCloseTo(s.kingpinX - (s.fifthWheelX - s.drive.x));
    expect(layout.groupX[2]).toBeCloseTo(s.trailerAxle.x);
    const trailerAxles = layout.axles.filter((a) => a.groupIndex === 2).map((a) => a.x);
    expect(trailerAxles[0]).toBeCloseTo(s.trailerAxle.x - s.trailerAxle.spread / 2);
    expect(trailerAxles[1]).toBeCloseTo(s.trailerAxle.x + s.trailerAxle.spread / 2);
    expect(layout.cab.toX).toBeLessThan(0);
  });
});

describe('dockLayout', () => {
  it('gives every unit a slot in its stop lane behind the dock face, lanes ordered by stop', () => {
    const plan = createSeedPlan();
    const v = plan.vehicles[0];
    const units = Object.values(plan.placements).map((p) => {
      const line = plan.lines.find((l) => p.unitId.startsWith(`${l.id}#`))!;
      const stop = plan.stops.find((s) => s.id === line.stopId)!;
      const b = placementBox(p, line.spec);
      return { id: p.unitId, stopId: stop.id, stopSeq: stop.sequence, size: { x: b.max.x - b.min.x, y: b.max.y - b.min.y, z: b.max.z - b.min.z } };
    });
    const dock = dockLayout(v, units);
    expect(dock.slots.size).toBe(units.length);
    expect(dock.lanes.map((l) => l.stopSeq)).toEqual([1, 2, 3, 4, 5]);
    for (const slot of dock.slots.values()) expect(slot.min.x).toBeGreaterThan(dock.wallX);
    for (let i = 1; i < dock.lanes.length; i++) expect(dock.lanes[i].minY).toBeGreaterThan(dock.lanes[i - 1].maxY);
  });
});

describe('axleLoadText', () => {
  it('formats load / limit in the plan unit system', () => {
    expect(axleLoadText(15_400, 15_422, 'metric')).toBe('15.4 / 15.4 t');
    expect(axleLoadText(15_400, 15_422.2, 'imperial')).toBe('33,951 / 34,000 lb');
  });
});

describe('tank liquid level', () => {
  it('maps fill fractions of an elliptical section to levels', () => {
    expect(liquidLevel(0, 1.8)).toBe(0);
    expect(liquidLevel(1, 1.8)).toBe(1.8);
    expect(liquidLevel(0.5, 1.8)).toBeCloseTo(0.9, 9);
    let prev = 0;
    for (let i = 1; i <= 100; i++) {
      const level = liquidLevel(i / 100, 2.4);
      expect(level).toBeGreaterThan(prev);
      prev = level;
    }
    // A quarter of the area sits well below a quarter of the height (narrow bottom).
    expect(liquidLevel(0.25, 2)).toBeGreaterThan(0.5);
    expect(chordWidth(1.2, 2.4, 2.4)).toBeCloseTo(2.4, 9);
    expect(chordWidth(0, 2.4, 2.4)).toBeCloseTo(0, 9);
  });

  it('finds compartments along the barrel and fits pressure-vessel heads inside the cargo length', () => {
    const v = createVehicle('tanker-semi-32k');
    const cs = v.bulk!.compartments;
    expect(compartmentAtX(v, 0.1)?.id).toBe(cs[0].id);
    expect(compartmentAtX(v, cs[2].fromX + 0.01)?.id).toBe(cs[2].id);
    expect(compartmentAtX(v, 99)?.id).toBe(cs[cs.length - 1].id);
    expect(tankBarrel(v)).toMatchObject({ x0: 0, x1: v.cargo.l });
    const lpg = createVehicle('tanker-lpg-44k');
    const b = tankBarrel(lpg);
    expect(b.head).toBeCloseTo(lpg.cargo.h / 2, 9);
    expect(b.x1 + b.head).toBeCloseTo(lpg.cargo.l, 9);
  });

  it('packaged liquids: IBC level and drum keys follow the contents', () => {
    const ibc = makeSpec({ name: 'IBC tote', packaging: 'ibc', dims: { l: 1.2, w: 1, h: 1.15 }, weightKg: 900, material: { materialId: 'water', name: 'Water', state: 'liquid', densityKgPerL: 1, volumeL: 525 } });
    expect(liquidFraction(ibc)).toBeCloseTo(0.5, 9);
    expect(goodsArchetype(makeSpec({ name: 'Fuel can', packaging: 'jerrycan', dims: { l: 0.36, w: 0.17, h: 0.47 }, weightKg: 18 }))).toBe('jerrycan');
    const model = buildGoodsModel(ibc);
    expect(model.film).not.toBeNull();
    disposeGoodsModel(model);
  });
});

describe('tipper geometry', () => {
  it('heap shape conserves volume, grows monotonically and rises over the sides when overfilled', () => {
    const [l, w, h] = [5.8, 2.3, 1.2];
    expect(heapShape(0, l, w, h)).toMatchObject({ level: 0, mound: 0 });
    let prev = -1;
    for (let i = 1; i <= 12; i++) {
      const f = i / 10;
      const s = heapShape(f, l, w, h);
      expect(s.level).toBeGreaterThanOrEqual(0);
      expect(heapVolume(s, l, w)).toBeCloseTo(f * l * w * h, 6);
      expect(s.level + s.mound).toBeGreaterThan(prev);
      prev = s.level + s.mound;
    }
    expect(heapShape(1.2, l, w, h).level).toBeGreaterThan(h);
  });

  it('tips about the rear hinge: front rises, hinge stays, distances are preserved', () => {
    const angle = Math.PI / 4;
    const hinge = { x: 5.8, z: -0.16 };
    expect(tipPoint(angle, hinge.x, hinge.z, hinge.x, hinge.z)).toEqual(hinge);
    const front = tipPoint(angle, hinge.x, hinge.z, 0, -0.16);
    expect(front.z).toBeCloseTo(-0.16 + 5.8 * Math.sin(angle), 9);
    expect(front.x).toBeCloseTo(5.8 - 5.8 * Math.cos(angle), 9);
    const top = tipPoint(angle, hinge.x, hinge.z, hinge.x, 1.0);
    expect(top.x).toBeGreaterThan(hinge.x);
    const p = tipPoint(0.3, hinge.x, hinge.z, 2, 0.8);
    expect(Math.hypot(p.x - hinge.x, p.z - hinge.z)).toBeCloseTo(Math.hypot(2 - hinge.x, 0.8 - hinge.z), 9);
  });

  it('unload timeline rises to 45°, empties the body and lowers again', () => {
    expect(tipTimeline(0)).toEqual({ angle: 0, out: 0 });
    expect(tipTimeline(0.5).angle).toBeCloseTo(MAX_TIP, 9);
    expect(tipTimeline(0.8).out).toBe(1);
    expect(tipTimeline(1).angle).toBeCloseTo(0, 9);
  });

  it('sizes Indonesian cab-overs by class and keeps the front axle under the cab', () => {
    for (const id of ['id-pickup', 'id-cde-box', 'id-fuso-box', 'id-tronton-wingbox', 'id-dump-tronton']) {
      const v = createVehicle(id);
      const layout = vehicleLayout(v);
      expect(cabOverClass(v)).not.toBeNull();
      expect(layout.cab.fromX).toBeLessThan(layout.groupX[0]);
      expect(layout.cab.toX).toBeGreaterThan(layout.groupX[0]);
    }
    expect(cabOverClass(createVehicle('id-pickup'))).toBe('pickup');
    expect(cabOverClass(createVehicle('id-dump-tronton'))).toBe('heavy');
    expect(cabOverClass(createVehicle('eu-rigid-18'))).toBeNull();
  });
});

describe('drop-in animation tracking', () => {
  const state = (plan: Plan, extra: { past?: Plan[]; future?: Plan[]; mode?: 'idle' | 'load'; diff?: boolean } = {}) =>
    ({ plan, past: extra.past ?? [], future: extra.future ?? [], ui: { animation: { mode: extra.mode ?? 'idle' }, optimise: extra.diff ? { diff: {} } : {} } }) as unknown as StoreState;
  const base = createSeedPlan();
  const unitId = Object.keys(base.placements)[0];
  const without: Plan = { ...base, placements: Object.fromEntries(Object.entries(base.placements).filter(([id]) => id !== unitId)) };

  it('drops in units placed at the cursor and queues other new placements for the forklift', () => {
    markNextPlacement('drop');
    trackDropIns(state(without), state(base, { past: [without] }), 1000);
    expect(dropInProgress(unitId, 1000, DROP_MS)).toBe(0);
    expect(dropInProgress(unitId, 1000 + DROP_MS, DROP_MS)).toBe(1);
    expect(dropInsActive(5000)).toBe(false);
    expect(useSceneUi.getState().deliveries).toEqual([]);

    trackDropIns(state(without), state(base, { past: [without] }), 2000);
    expect(useSceneUi.getState().deliveries).toEqual([unitId]);
    expect(dropInsActive(2001)).toBe(false);
    useSceneUi.getState().clearDeliveries();

    markNextPlacement('none');
    trackDropIns(state(without), state(base, { past: [without] }), 3000);
    expect(useSceneUi.getState().deliveries).toEqual([]);
    expect(dropInsActive(3001)).toBe(false);
  });

  it('ignores undo / redo jumps, plan switches, simulations and optimiser accepts', () => {
    trackDropIns(state(without, { future: [base] }), state(base, { past: [without] }), 1000);
    trackDropIns(state(without, { past: [base] }), state(base, { future: [without] }), 1000);
    trackDropIns(state({ ...without, id: 'other' }), state(base), 1000);
    trackDropIns(state(without), state(base, { mode: 'load' }), 1000);
    trackDropIns(state(without, { diff: true }), state(base), 1000);
    expect(dropInsActive(1001)).toBe(false);
    expect(useSceneUi.getState().deliveries).toEqual([]);
  });
});

describe('warehouse staging and forklift', () => {
  const plan = createSeedPlan();
  const v = plan.vehicles[0];
  const unit = (id: string, stopSeq: number) => ({ id, stopId: `stop-${stopSeq}`, stopSeq, size: { x: 1.2, y: 0.8, z: 1.5 } });

  it('gives N waiting units non-overlapping slots in their stop lanes behind the dock face, beside the racking', () => {
    const waiting = [unit('a', 1), unit('b', 1), unit('c', 2), unit('d', 2), unit('e', 2)];
    const dock = dockLayout(v, waiting);
    expect(dock.lanes.map((l) => l.stopSeq)).toEqual([1, 2]);
    const boxes = waiting.map((u) => dock.slots.get(u.id)!);
    boxes.forEach((b, i) => {
      expect(b.min.x).toBeGreaterThan(dock.wallX);
      const lane = dock.lanes.find((l) => l.stopSeq === waiting[i].stopSeq)!;
      expect(b.min.y).toBeGreaterThanOrEqual(lane.minY - 1e-9);
      expect(b.max.y).toBeLessThanOrEqual(lane.maxY + 1e-9);
      for (let j = 0; j < i; j++) expect(boxesOverlap(b, boxes[j], 0.001)).toBe(false);
    });
    expect(dock.rack.fromY).toBeGreaterThan(Math.max(...dock.lanes.map((l) => l.maxY)));
    expect(dock.floor.maxY).toBeGreaterThan(dock.rack.toY);
    const stock = rackStock(dock.rack);
    expect(stock.length).toBeGreaterThan(10);
    for (const s of stock) expect(s.pos.x).toBeGreaterThanOrEqual(dock.rack.fromX);
  });

  it('routes the forklift from its spot to the lane slot, back to the aisle, through the door to the target', () => {
    const dock = dockLayout(v, [unit('a', 1)]);
    const slot = dock.slots.get('a')!;
    const target = { min: { x: 10, y: 0.5, z: 0 }, max: { x: 11.2, y: 1.3, z: 1.5 } };
    const route = forkliftRoute(dock.home, slot, target, dock.wallX);
    expect(route.approach[0]).toEqual(dock.home);
    const pickup = route.approach[route.approach.length - 1];
    expect(pickup.x).toBeCloseTo(slot.min.x - 0.03, 9);
    expect(pickup.y).toBeCloseTo((slot.min.y + slot.max.y) / 2, 9);
    expect(route.carry[0]).toEqual(pickup);
    const drop = route.carry[route.carry.length - 1];
    expect(drop).toEqual({ x: target.max.x + 0.03, y: 0.9 });
    // Through the dock door: the last leg runs straight along x at the target's y.
    expect(route.carry[route.carry.length - 2].y).toBeCloseTo(0.9, 9);
    expect(route.carry[route.carry.length - 2].x).toBeGreaterThan(dock.wallX);
  });

  it('drives the forklift straight out of the truck before heading to its parking spot', () => {
    const dock = dockLayout(v, [unit('a', 1)]);
    const inside = { x: 9, y: 1.2 };
    const back = returnRoute(inside, dock.home, dock.wallX);
    expect(back[0]).toEqual(inside);
    expect(back[1]).toEqual({ x: dock.wallX + 1.3, y: 1.2 });
    expect(back[back.length - 1]).toEqual(dock.home);
    expect(returnRoute(dock.home, dock.home, dock.wallX)).toHaveLength(2);
  });
});

describe('transient drag and drop previews stay out of Zustand (R11-P1-1)', () => {
  const spec = makeSpec({ name: 'Crate', dims: { l: 1.2, w: 0.8, h: 1 }, weightKg: 100 });
  const unitId = 'L#0';
  const basePlacement = { unitId, vehicleId: 'veh-1', pos: { x: 0, y: 0, z: 0 }, orient: 0 as Orientation };
  const dragFrame = (x: number, extra: Partial<DragPreviewFrame> = {}): DragPreviewFrame => ({
    unitId,
    ghost: { ...basePlacement, pos: { x, y: 0, z: 0 } },
    valid: true,
    reasons: [],
    origin: { ...basePlacement },
    ...extra,
  });

  afterEach(() => {
    publishDragFrame(null);
    useStore.getState().setDrag(null);
  });

  it('commits only discrete drag state (start, orientation, validity) and skips position-only frames', () => {
    useStore.getState().setDrag(null);
    let notifications = 0;
    const unsubscribe = useStore.subscribe((state, prev) => {
      if (state.ui.drag !== prev.ui.drag) notifications++;
    });
    try {
      let committed: DragState | null = null;
      // 180 pointer frames moving the ghost 1 cm per frame: the transient position never reaches Zustand.
      for (let i = 0; i < 180; i++) {
        const commit = publishDragPreview(dragFrame(i * 0.01), committed);
        if (commit) {
          committed = commit;
          useStore.getState().setDrag(commit);
        }
      }
      expect(committed).not.toBeNull();
      expect(notifications).toBe(1);

      // Rotation is discrete: one more commit with the new orientation.
      const rotated = dragFrame(1.8, { ghost: { ...basePlacement, pos: { x: 1.8, y: 0, z: 0 }, orient: 1 } });
      const rotatedCommit = publishDragPreview(rotated, committed);
      expect(rotatedCommit?.ghost.orient).toBe(1);
      if (rotatedCommit) {
        committed = rotatedCommit;
        useStore.getState().setDrag(rotatedCommit);
      }
      expect(notifications).toBe(2);

      // A validity / reason flip is discrete; subsequent movement in the same state stays transient.
      const blocked = dragFrame(2.1, { valid: false, reasons: ['Area occupied'] });
      const blockedCommit = publishDragPreview(blocked, committed);
      expect(blockedCommit).toMatchObject({ valid: false, reasons: ['Area occupied'] });
      if (blockedCommit) {
        committed = blockedCommit;
        useStore.getState().setDrag(blockedCommit);
      }
      expect(notifications).toBe(3);
      for (let i = 0; i < 60; i++) {
        const commit = publishDragPreview(dragFrame(2.1 + i * 0.01, { valid: false, reasons: ['Area occupied'] }), committed);
        expect(commit).toBeNull();
      }
      expect(notifications).toBe(3);
    } finally {
      unsubscribe();
    }
  });

  it('delivers transient frames to render subscribers without writing the store', () => {
    useStore.getState().setDrag(null);
    const before = useStore.getState().ui.drag;
    const frames: Array<DragPreviewFrame | null> = [];
    const unsubscribe = subscribeDragFrame((frame) => frames.push(frame));
    try {
      for (let i = 0; i < 60; i++) publishDragFrame(dragFrame(i * 0.02));
      expect(frames).toHaveLength(60);
      expect(currentDragFrame()?.ghost.pos.x).toBeCloseTo(1.18, 6);
      expect(useStore.getState().ui.drag).toBe(before);
    } finally {
      unsubscribe();
      publishDragFrame(null);
    }
  });

  it('bounds Zustand writes to discrete transitions across 600 continuous drag frames (R3-P1-7)', () => {
    useStore.getState().setDrag(null);
    let notifications = 0;
    const unsubscribe = useStore.subscribe((state, prev) => {
      if (state.ui.drag !== prev.ui.drag) notifications++;
    });
    let transientFrames = 0;
    const unsubscribeFrames = subscribeDragFrame(() => transientFrames++);
    try {
      let committed: DragState | null = null;
      for (let i = 0; i < 600; i++) {
        const commit = publishDragPreview(dragFrame(i * 0.005), committed);
        if (commit) {
          committed = commit;
          useStore.getState().setDrag(commit);
        }
      }
      expect(notifications).toBe(1);
      expect(transientFrames).toBe(600);
      expect(committed).not.toBeNull();
      // The store snapshot stays at the drag-start position while the transient frame moves.
      expect(useStore.getState().ui.drag?.ghost.pos.x).toBe(0);
      expect(currentDragFrame()?.ghost.pos.x).toBeCloseTo(599 * 0.005, 9);

      // A validity / reason flip is discrete: exactly one more store write, then 119 transient frames.
      const blocked = publishDragPreview(
        dragFrame(2.995, { valid: false, reasons: ['Blocked'] }),
        committed,
      );
      expect(blocked).toMatchObject({ valid: false, reasons: ['Blocked'] });
      if (blocked) {
        committed = blocked;
        useStore.getState().setDrag(blocked);
      }
      const blockedRef = useStore.getState().ui.drag;
      for (let i = 1; i < 120; i++) {
        const commit = publishDragPreview(dragFrame(2.995 + i * 0.005, { valid: false, reasons: ['Blocked'] }), committed);
        expect(commit).toBeNull();
      }
      expect(useStore.getState().ui.drag).toBe(blockedRef);
      expect(notifications).toBe(2);
      expect(transientFrames).toBe(720);

      // Rotating is discrete; subsequent position-only frames in the rotated state add no writes.
      const rotated = publishDragPreview(
        dragFrame(3.6, { ghost: { ...basePlacement, pos: { x: 3.6, y: 0, z: 0 }, orient: 1 } }),
        committed,
      );
      expect(rotated?.ghost.orient).toBe(1);
      if (rotated) {
        committed = rotated;
        useStore.getState().setDrag(rotated);
      }
      for (let i = 0; i < 60; i++) {
        const commit = publishDragPreview(
          dragFrame(3.6 + i * 0.005, { ghost: { ...basePlacement, pos: { x: 3.6 + i * 0.005, y: 0, z: 0 }, orient: 1 } }),
          committed,
        );
        expect(commit).toBeNull();
      }
      expect(notifications).toBe(3);
      expect(transientFrames).toBe(781);
    } finally {
      unsubscribeFrames();
      unsubscribe();
    }
  });

  it('treats ghost position as transient when comparing drag snapshots', () => {
    const base: DragState = { unitId, ghost: basePlacement, valid: true, reasons: [], origin: basePlacement };
    const moved: DragState = { ...base, ghost: { ...basePlacement, pos: { x: 3, y: 1, z: 0 } } };
    expect(sameDiscreteDrag(base, moved)).toBe(true);
    expect(dragStoreCommit(base, moved)).toBeNull();
    expect(sameDiscreteDrag(base, { ...base, ghost: { ...basePlacement, orient: 1 } })).toBe(false);
    expect(sameDiscreteDrag(base, { ...base, valid: false, reasons: ['Blocked'] })).toBe(false);
    expect(sameDiscreteDrag(base, { ...base, origin: null })).toBe(false);
  });

  it('keeps drop-preview positions in render frames and notifies React only on discrete changes', () => {
    const controller = createDropPreviewController();
    const preview = (x: number, extra: Partial<DropPreview> = {}): DropPreview => ({
      spec,
      candidate: { unitId: 'L#1', vehicleId: 'veh-1', pos: { x, y: 0, z: 0 }, orient: 0 },
      box: { min: { x, y: 0, z: 0 }, max: { x: x + 1.2, y: 0.8, z: 1 } },
      ok: true,
      reason: '',
      ...extra,
    });
    let frameEvents = 0;
    let discreteEvents = 0;
    controller.subscribeFrame(() => frameEvents++);
    controller.subscribeDiscrete(() => discreteEvents++);

    for (let i = 0; i < 100; i++) controller.publish(preview(i * 0.02));
    expect(frameEvents).toBe(100);
    expect(discreteEvents).toBe(1);
    expect(controller.current?.candidate.pos.x).toBeCloseTo(1.98, 6);

    controller.publish(preview(2, { ok: false, reason: 'Blocked' }));
    expect(discreteEvents).toBe(2);
    controller.publish(preview(2.5, { ok: false, reason: 'Blocked' }));
    expect(frameEvents).toBe(102);
    expect(discreteEvents).toBe(2);
    controller.publish(null);
    expect(discreteEvents).toBe(3);
    // Position-only previews are equal for React's structural snapshot.
    expect(sameDiscreteDropPreview(preview(1), preview(1.4))).toBe(true);
    expect(sameDiscreteDropPreview(preview(1), preview(1, { ok: false, reason: 'Blocked' }))).toBe(false);
  });
});
