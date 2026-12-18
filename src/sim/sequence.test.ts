import { describe, expect, it } from 'vitest';
import { createEmptyPlan } from '../data/emptyPlan';
import { makeSpec } from '../data/seed';
import type { Plan } from '../domain/types';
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
