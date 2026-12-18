import { afterEach, describe, expect, it } from 'vitest';
import { createEmptyPlan } from '../data/emptyPlan';
import { createTankerSeedPlan, makeSpec } from '../data/seed';
import type { ItemSpec, Plan } from '../domain/types';
import { setLocale } from '../i18n';
import { formatLoadStepPosition } from '../i18n/sequence';
import sequenceSource from './sequence.ts?raw';
import { loadingSequence } from './sequence';

function makePlanWithFloorPallet(presetId = 'container-20'): Plan {
  const plan = createEmptyPlan(presetId);
  const v = plan.vehicles[0];
  plan.lines.push({
    id: 'line-pallet',
    stopId: plan.stops[0].id,
    priority: 'normal',
    quantity: 1,
    spec: makeSpec({ name: 'Test Pallet', dims: { l: 0.5, w: 0.5, h: 0.5 }, weightKg: 100 }),
  });
  plan.placements['line-pallet#0'] = {
    unitId: 'line-pallet#0',
    vehicleId: v.id,
    pos: { x: 0, y: 0, z: 0 },
    orient: 0,
  };
  return plan;
}

describe('pure load sequence and presentation-layer position formatting (R11-P1-3)', () => {
  it('keeps src/sim/sequence.ts free of i18n runtime, React, Zustand and browser storage imports', () => {
    expect(sequenceSource).not.toMatch(/from\s+['"](?:\.\.\/)+i18n(?:\/index)?['"]/);
    expect(sequenceSource).not.toMatch(/from\s+['"](?:react|zustand)['"]/);
    expect(sequenceSource).not.toMatch(/\bwindow\b|\bdocument\b|\blocalStorage\b|\buseLocaleStore\b/);
    expect(sequenceSource).not.toMatch(/toLocaleString/);
  });

  it('returns structured, locale-independent position data from loadingSequence', () => {
    const plan = makePlanWithFloorPallet();
    const v = plan.vehicles[0];
    const steps = loadingSequence(plan, v.id);
    expect(steps).toHaveLength(1);
    expect(steps[0].position).toEqual({ kind: 'box', along: 'front', across: 'left', layer: 1 });

    // Loading the module in the Node test environment must not need i18n/Zustand/browser globals.
    expect(typeof window).toBe('undefined');
  });

  it('formats structured positions identically across locales through the presentation layer', () => {
    setLocale('en');
    expect(formatLoadStepPosition({ kind: 'box', along: 'front', across: 'left', layer: 1 }, 'en')).toBe('front left, floor');
    expect(formatLoadStepPosition({ kind: 'box', along: 'middle', across: 'centre', layer: 2 }, 'en')).toBe('middle centre, layer 2');
    expect(formatLoadStepPosition({ kind: 'fill', where: { kind: 'body' }, fillPct: 59 }, 'en')).toBe('body, 59 % full');
    expect(
      formatLoadStepPosition({ kind: 'fill', where: { kind: 'compartment', label: 'C2' }, fillPct: 96 }, 'en'),
    ).toBe('compartment C2, 96 % full');

    expect(formatLoadStepPosition({ kind: 'box', along: 'front', across: 'left', layer: 1 }, 'zh')).toBe('前部左侧 · 地板');
    expect(formatLoadStepPosition({ kind: 'box', along: 'middle', across: 'centre', layer: 2 }, 'zh')).toBe('中部居中 · 第 2 层');
    expect(formatLoadStepPosition({ kind: 'fill', where: { kind: 'body' }, fillPct: 59 }, 'zh')).toBe('自卸车厢，充装 59 %');
    expect(
      formatLoadStepPosition({ kind: 'fill', where: { kind: 'compartment', label: 'C2' }, fillPct: 96 }, 'zh'),
    ).toBe('C2 舱，充装 96 %');

    // Same structured step resolves to the active locale default when omitted.
    const plan = makePlanWithFloorPallet();
    const active = loadingSequence(plan, plan.vehicles[0].id)[0];
    setLocale('en');
    expect(formatLoadStepPosition(active.position)).toBe('front left, floor');
    setLocale('zh');
    expect(formatLoadStepPosition(active.position)).toBe('前部左侧 · 地板');
  });
});

function makeLayeredFloorPlan(): Plan {
  const plan = createEmptyPlan('container-20');
  const v = plan.vehicles[0];
  const addLine = (id: string, pos: { x: number; y: number; z: number }, spec: ItemSpec) => {
    plan.lines.push({ id, stopId: plan.stops[0].id, priority: 'normal', quantity: 1, spec });
    plan.placements[`${id}#0`] = { unitId: `${id}#0`, vehicleId: v.id, pos, orient: 0 };
  };
  const box = (name: string, dims = { l: 0.5, w: 0.5, h: 0.5 }, weightKg = 100, partial: Partial<ItemSpec> = {}) =>
    makeSpec({ name, dims, weightKg, ...partial });

  // 20 ft container cargo space: 5.9 m (front -> rear) x 2.35 m (left -> right), thirds at ~1.97 m / ~0.78 m.
  addLine('front-left', { x: 0.2, y: 0.2, z: 0 }, box('Front left pallet'));
  addLine('middle-centre', { x: 2.5, y: 0.9, z: 0 }, box('Middle centre pallet'));
  addLine('rear-right', { x: 5.0, y: 1.7, z: 0 }, box('Rear right pallet'));
  addLine(
    'stacked',
    { x: 0.2, y: 0.2, z: 0.5 },
    box('Stacked carton', { l: 0.4, w: 0.4, h: 0.4 }, 50, { stackable: true, maxStackLayers: 3, maxLoadOnTopKg: 100 }),
  );
  return plan;
}

describe('cross-locale loading sequence consistency (R3-P1-7 dynamic verification)', () => {
  afterEach(() => {
    setLocale('en');
  });

  it('produces identical structured box steps across zh and en and localizes only presentation text', () => {
    const plan = makeLayeredFloorPlan();
    const vehicleId = plan.vehicles[0].id;

    setLocale('zh');
    const zh = loadingSequence(plan, vehicleId);
    setLocale('en');
    const en = loadingSequence(plan, vehicleId);

    expect(en).toHaveLength(4);
    expect(en).toEqual(zh);
    expect(JSON.stringify(en)).toBe(JSON.stringify(zh));
    expect(en.map((s) => s.position)).toEqual(
      expect.arrayContaining([
        { kind: 'box', along: 'front', across: 'left', layer: 1 },
        { kind: 'box', along: 'middle', across: 'centre', layer: 1 },
        { kind: 'box', along: 'rear', across: 'right', layer: 1 },
        { kind: 'box', along: 'front', across: 'left', layer: 2 },
      ]),
    );

    const zhText = en.map((s) => formatLoadStepPosition(s.position, 'zh'));
    const enText = en.map((s) => formatLoadStepPosition(s.position, 'en'));
    expect(zhText).not.toEqual(enText);
    for (const text of enText) expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    for (const text of zhText) expect(text).toMatch(/[\u4e00-\u9fff]/);
  });

  it('keeps tanker compartment fill steps identical across zh and en', () => {
    const plan = createTankerSeedPlan();
    const vehicleId = plan.vehicles[0].id;

    setLocale('zh');
    const zh = loadingSequence(plan, vehicleId);
    setLocale('en');
    const en = loadingSequence(plan, vehicleId);

    expect(en.length).toBeGreaterThan(0);
    expect(en.every((s) => s.position.kind === 'fill')).toBe(true);
    expect(en).toEqual(zh);
    expect(JSON.stringify(en)).toBe(JSON.stringify(zh));

    const enText = en.map((s) => formatLoadStepPosition(s.position, 'en'));
    const zhText = en.map((s) => formatLoadStepPosition(s.position, 'zh'));
    expect(enText.every((text) => text.includes('% full'))).toBe(true);
    expect(zhText.every((text) => text.includes('充装'))).toBe(true);
  });
});
