import { HAZMAT_CLASS_NAMES } from '../domain/settings';
import { hazmatColor, heatColor, stopColor, TEMP_COLORS } from '../domain/colors';
import type { CargoUnit, ColorMode, Id, Plan, TempClass } from '../domain/types';
import { getLocale, t, type Locale } from '../i18n';
import { hazmatClassName, tempLabel } from '../i18n/domain';
import { localizeBearingStopName } from '../i18n/smartpack';

/** Inputs shared by every unit colour lookup of one render. */
export interface ColorContext {
  mode: ColorMode;
  /** Stop id -> customer colour. */
  stopColors: Map<Id, string>;
  /** Heaviest unit weight (weight heat map scale), kg. */
  maxKg: number;
}

export function colorContext(plan: Plan, units: readonly CargoUnit[], mode: ColorMode): ColorContext {
  const customerColor = new Map(plan.customers.map((c) => [c.id, c.color]));
  const stopColors = new Map(plan.stops.map((s) => [s.id, customerColor.get(s.customerId) ?? stopColor(s.sequence)]));
  let maxKg = 0;
  for (const u of units) maxKg = Math.max(maxKg, u.spec.weightKg);
  return { mode, stopColors, maxKg };
}

export const NEUTRAL_COLOR = hazmatColor(undefined);

/** Display colour of a unit for the active colour mode. */
export function unitColor(unit: CargoUnit, ctx: ColorContext): string {
  switch (ctx.mode) {
    case 'customer':
      return unit.spec.color ?? ctx.stopColors.get(unit.stopId) ?? NEUTRAL_COLOR;
    case 'temperature':
      return TEMP_COLORS[unit.spec.temp];
    case 'hazmat':
      return unit.spec.hazmat ? hazmatColor(unit.spec.hazmat.hazClass) : NEUTRAL_COLOR;
    case 'weight':
      return heatColor(ctx.maxKg > 0 ? unit.spec.weightKg / ctx.maxKg : 0);
    default:
      return ctx.stopColors.get(unit.stopId) ?? NEUTRAL_COLOR;
  }
}

export interface LegendEntry {
  key: string;
  color: string;
  label: string;
}

/** Legend rows for the categorical colour modes (the weight mode uses a gradient instead). */
export function legendEntries(plan: Plan, units: readonly CargoUnit[], ctx: ColorContext, locale: Locale = getLocale()): LegendEntry[] {
  switch (ctx.mode) {
    case 'stop':
      return [...plan.stops]
        .sort((a, b) => a.sequence - b.sequence)
        .map((s) => {
          const name = plan.customers.find((c) => c.id === s.customerId)?.name ?? s.name;
          return {
            key: s.id,
            color: ctx.stopColors.get(s.id) ?? NEUTRAL_COLOR,
            label: `${s.sequence} · ${localizeBearingStopName(s.id, name, locale)}`,
          };
        });
    case 'customer': {
      const rows: LegendEntry[] = plan.customers.map((c) => ({ key: c.id, color: c.color, label: c.name }));
      const custom = new Map<string, string>();
      for (const u of units) if (u.spec.color && !custom.has(u.spec.color)) custom.set(u.spec.color, u.spec.name);
      for (const [color, name] of custom) rows.push({ key: `custom-${color}`, color, label: t('scene.legendCustomColor', { name }, locale) });
      return rows;
    }
    case 'temperature': {
      const present = new Set(units.map((u) => u.spec.temp));
      return (Object.keys(TEMP_COLORS) as TempClass[])
        .filter((k) => present.has(k) || k === 'ambient')
        .map((k) => ({ key: k, color: TEMP_COLORS[k], label: tempLabel(k, locale) }));
    }
    case 'hazmat': {
      const classes = [...new Set(units.flatMap((u) => (u.spec.hazmat ? [u.spec.hazmat.hazClass] : [])))].sort();
      return [
        ...classes.map((c) => {
          const name = HAZMAT_CLASS_NAMES[c] ? hazmatClassName(c, locale) : '';
          return { key: c, color: hazmatColor(c), label: `${t('scene.legendClass', { cls: c }, locale)}${name ? ` · ${name}` : ''}` };
        }),
        { key: 'none', color: NEUTRAL_COLOR, label: t('scene.legendNotHazmat', undefined, locale) },
      ];
    }
    default:
      return [];
  }
}
