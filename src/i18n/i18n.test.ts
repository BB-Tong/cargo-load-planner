import { afterEach, describe, expect, it } from 'vitest';
import { createEmptyPlan } from '../data/emptyPlan';
import { makeSpec } from '../data/seed';
import { materialDef } from '../domain/materials';
import { optimise } from '../packing';
import { evaluatePlan } from '../state/evaluate';
import { getLocale, LOCALE_STORAGE_KEY, setLocale, t } from './index';
import { en, type MessageKey } from './en';
import { zh } from './zh';

const extractParams = (s: string): string[] => {
  const set = new Set<string>();
  for (const m of s.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) set.add(m[1]);
  return [...set].sort();
};

/** Inflection-only placeholders used in English strings that Chinese phrases omit by grammar. */
const EN_GRAMMAR_PARAMS = new Set(['plural', 's', 'is', 'pron']);

afterEach(() => {
  setLocale('en');
  if (typeof window !== 'undefined') window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

describe('i18n dictionaries and runtime', () => {
  it('keeps identical key sets and matching parameter placeholders across en and zh', () => {
    const enKeys = Object.keys(en).sort() as MessageKey[];
    const zhKeys = Object.keys(zh).sort() as MessageKey[];
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const zhParams = extractParams(zh[key]);
      const enParams = extractParams(en[key]);
      for (const p of zhParams) {
        expect(enParams, `${key}: zh references {${p}} which is absent in en`).toContain(p);
      }
      for (const p of enParams) {
        if (EN_GRAMMAR_PARAMS.has(p)) continue;
        expect(zhParams, `${key}: en parameter {${p}} missing in zh`).toContain(p);
      }
    }
  });

  it('interpolates parameters and preserves unknown or missing tokens', () => {
    expect(t('topbar.stopsCount', { count: 1 }, 'en')).toBe('1 stop');
    expect(t('topbar.stopsCountPlural', { count: 3 }, 'en')).toBe('3 stops');
    expect(t('topbar.stopsCount', { count: 3 }, 'zh')).toBe('3 站');
    expect(t('topbar.stopsCountPlural', undefined, 'en')).toBe('{count} stops');
  });

  it('persists locale switches via setLocale/getLocale and localStorage when available', () => {
    const mockStorage = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => mockStorage.get(k) ?? null,
          setItem: (k: string, v: string) => {
            mockStorage.set(k, v);
          },
          removeItem: (k: string) => {
            mockStorage.delete(k);
          },
        },
      },
    });
    try {
      expect(getLocale()).toBe('en');
      setLocale('zh');
      expect(getLocale()).toBe('zh');
      expect(mockStorage.get(LOCALE_STORAGE_KEY)).toBe('zh');
      setLocale('en');
      expect(getLocale()).toBe('en');
      expect(mockStorage.get(LOCALE_STORAGE_KEY)).toBe('en');
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    }
  });

  it('evaluates plan violations per locale without polluting the cached English evaluation', () => {
    const plan = createEmptyPlan('eu-rigid-18');
    const v = plan.vehicles[0];
    plan.lines.push({
      id: 'line-over',
      stopId: plan.stops[0].id,
      priority: 'normal',
      quantity: 1,
      spec: makeSpec({
        name: 'Test Pallet',
        dims: { l: 1.2, w: 0.8, h: 1.2 },
        weightKg: v.payloadKg + 2000,
      }),
    });
    plan.placements['line-over#0'] = {
      unitId: 'line-over#0',
      vehicleId: v.id,
      pos: { x: 0, y: 0, z: 0 },
      orient: 0,
    };

    const enFirst = evaluatePlan(plan, 'en');
    const zhEval = evaluatePlan(plan, 'zh');
    const enSecond = evaluatePlan(plan, 'en');

    expect(enFirst.violations.some((viol) => viol.message.includes('Payload exceeded'))).toBe(true);
    expect(zhEval.violations.some((viol) => viol.message.includes('超出额定载重'))).toBe(true);
    expect(enSecond.violations.some((viol) => viol.message.includes('Payload exceeded'))).toBe(true);
    expect(enSecond.violations.some((viol) => viol.message.includes('超出额定载重'))).toBe(false);
  });

  it('localises floor and bulk unplaced reasons from the packing optimiser', () => {
    const diesel = materialDef('diesel')!;
    const plan = createEmptyPlan('eu-rigid-18');
    const v = plan.vehicles[0];
    plan.lines.push(
      {
        id: 'huge-box',
        stopId: plan.stops[0].id,
        priority: 'normal',
        quantity: 1,
        spec: makeSpec({ name: 'Oversized crate', dims: { l: v.cargo.l + 1, w: 1, h: 1 }, weightKg: 500 }),
      },
      {
        id: 'diesel-fill',
        stopId: plan.stops[0].id,
        priority: 'normal',
        quantity: 1,
        spec: makeSpec({
          name: 'Diesel',
          packaging: 'bulk',
          rotation: 'none',
          dims: { l: 1, w: 1, h: 1 },
          weightKg: 1000 * diesel.densityKgPerL,
          material: { materialId: diesel.id, name: diesel.name, state: 'liquid', densityKgPerL: diesel.densityKgPerL, volumeL: 1000 },
        }),
      },
    );

    const resZh = optimise({
      plan,
      vehicleIds: [v.id],
      keepExisting: false,
      seed: 1,
      timeBudgetMs: 200,
      locale: 'zh',
    });

    const reasonsZh = Object.fromEntries(resZh.unplaced.map((u) => [u.unitId, u.reason]));
    expect(reasonsZh['huge-box#0']).toBe(t('pack.largerThanCargo', undefined, 'zh'));
    expect(reasonsZh['diesel-fill#0']).toBe(t('pack.needsTanker', undefined, 'zh'));
  });
});
