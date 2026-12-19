import { getLocale, t, type Locale, type MessageKey } from './index';

/**
 * Structural view of a SmartPack container check item. The pure engine layer emits
 * locale-independent Chinese text (its text is part of the freshness signature shared with
 * the server), so English presentation is resolved here from the stable check code and the
 * structured raw values rather than by changing engine output.
 */
export interface SmartPackCheckItemView {
  code: string;
  label: string;
  actualText: string;
  thresholdText: string;
  actualValue?: unknown;
  thresholdValue?: unknown;
}

const CJK_PATTERN = /[\u4e00-\u9fff]/;

const CHECK_LABEL_KEYS: Record<string, MessageKey> = {
  VGM: 'sp.check.VGM',
  PAYLOAD: 'sp.check.PAYLOAD',
  COG_X: 'sp.check.COG_X',
  COG_Y: 'sp.check.COG_Y',
  COG_ECCENTRIC: 'sp.check.COG_ECCENTRIC',
  CO_LOAD: 'sp.check.CO_LOAD',
  END_WEIGHT: 'sp.check.END_WEIGHT',
  FLOOR_LOAD: 'sp.check.FLOOR_LOAD',
  HAZMAT: 'sp.check.HAZMAT',
  LOAD_RATE: 'sp.check.LOAD_RATE',
  TAIL_DIFF: 'sp.check.TAIL_DIFF',
  AXLE: 'sp.check.AXLE',
  STALE_PLAN_INPUTS: 'sp.check.STALE_PLAN_INPUTS',
};

const BEARING_STOP_KEYS: Record<string, MessageKey> = {
  'stop-A': 'sp.workbench.bearingLegendA',
  'stop-B': 'sp.workbench.bearingLegendB',
  'stop-C': 'sp.workbench.bearingLegendC',
  'stop-D': 'sp.workbench.bearingLegendD',
};

const HAZMAT_DOOR_NOTE_ZH = '危险品靠门区隔离，严禁上方压货';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** English label for a container check item; Chinese keeps the raw engine label. */
export function localizeCheckLabel(
  item: SmartPackCheckItemView,
  locale: Locale = getLocale(),
): string {
  if (locale === 'zh') return item.label;
  const key = CHECK_LABEL_KEYS[item.code];
  if (key) return t(key, undefined, locale);
  if (!CJK_PATTERN.test(item.label)) return item.label;
  return t('sp.check.UNKNOWN', undefined, locale);
}

function localizeHazmatActual(value: unknown, locale: Locale): string {
  if (typeof value === 'string') {
    switch (value) {
      case 'NO_HAZMAT':
        return t('sp.check.actual.noHazmat', undefined, locale);
      case 'MIX_FORBIDDEN':
        return t('sp.check.actual.hazmatMixForbidden', undefined, locale);
      case 'CRUSHED':
        return t('sp.check.actual.hazmatCrushed', undefined, locale);
      case 'OUT_OF_DOOR':
        return t('sp.check.actual.hazmatOutOfDoor', undefined, locale);
      case 'OK':
        return t('sp.check.actual.hazmatOk', undefined, locale);
      default:
        break;
    }
  }
  if (Array.isArray(value)) {
    const never = new Set<string>();
    const separate = new Set<string>();
    for (const raw of value) {
      const conflict = asRecord(raw);
      if (!conflict) continue;
      const classesRaw = typeof conflict.classes === 'string' ? conflict.classes : '';
      const pair = classesRaw
        .split('+')
        .filter(Boolean)
        .map((c) => (c === 'UNKNOWN' ? t('sp.check.actual.unmarkedClass', undefined, locale) : c))
        .join('+');
      if (conflict.rule === 'never') {
        if (pair) never.add(pair);
      } else if (conflict.rule === 'separate') {
        if (pair) {
          separate.add(
            t(
              'sp.check.actual.hazmatMatrixPair',
              {
                pair,
                requiredMm:
                  typeof conflict.requiredSeparationMm === 'number'
                    ? conflict.requiredSeparationMm
                    : '-',
                actualMm:
                  typeof conflict.actualSeparationMm === 'number'
                    ? conflict.actualSeparationMm
                    : '-',
              },
              locale,
            ),
          );
        }
      }
    }
    const parts: string[] = [];
    if (never.size > 0) {
      parts.push(
        t('sp.check.actual.hazmatMatrixNever', { pairs: Array.from(never).join(', ') }, locale),
      );
    }
    if (separate.size > 0) {
      parts.push(
        t(
          'sp.check.actual.hazmatMatrixSeparate',
          { items: Array.from(separate).join('; ') },
          locale,
        ),
      );
    }
    if (parts.length > 0) return parts.join('; ');
  }
  return t('sp.check.actual.unavailable', undefined, locale);
}

/** English actual-value text for a check item; Chinese keeps the raw engine text. */
export function localizeCheckActualText(
  item: SmartPackCheckItemView,
  locale: Locale = getLocale(),
): string {
  if (locale === 'zh' || !CJK_PATTERN.test(item.actualText)) return item.actualText;
  switch (item.code) {
    case 'CO_LOAD': {
      if (typeof item.actualValue === 'number') {
        return item.actualValue <= 1
          ? t('sp.check.actual.singleOrder', undefined, locale)
          : t('sp.check.actual.mixedOrders', { count: item.actualValue }, locale);
      }
      return t('sp.check.actual.unavailable', undefined, locale);
    }
    case 'HAZMAT':
      return localizeHazmatActual(item.actualValue, locale);
    case 'STALE_PLAN_INPUTS':
      return t('sp.check.actual.stalePlanInputs', undefined, locale);
    default:
      return t('sp.check.actual.unavailable', undefined, locale);
  }
}

/** English threshold text for a check item; Chinese keeps the raw engine text. */
export function localizeCheckThresholdText(
  item: SmartPackCheckItemView,
  locale: Locale = getLocale(),
): string {
  if (locale === 'zh' || !CJK_PATTERN.test(item.thresholdText)) return item.thresholdText;
  const tv = item.thresholdValue;
  switch (item.code) {
    case 'COG_X':
    case 'COG_Y':
    case 'END_WEIGHT': {
      const rec = asRecord(tv);
      if (rec && typeof rec.passPct === 'number' && typeof rec.tolPct === 'number') {
        return t(
          'sp.check.threshold.passTol',
          { passPct: rec.passPct, tolPct: rec.tolPct },
          locale,
        );
      }
      break;
    }
    case 'TAIL_DIFF':
      return t('sp.check.threshold.tailDiff', undefined, locale);
    case 'CO_LOAD': {
      const rec = asRecord(tv);
      const rule = rec && typeof rec.rule === 'string' ? rec.rule : '';
      return t(
        rule === 'STRATEGY_NO_ORDER_MERGE'
          ? 'sp.check.threshold.strategyNoOrderMerge'
          : 'sp.check.threshold.routeNoCoLoad',
        undefined,
        locale,
      );
    }
    case 'HAZMAT':
      return t(
        tv === 'HAZMAT_ISOLATED'
          ? 'sp.check.threshold.hazmatIsolated'
          : 'sp.check.threshold.doorVisibleNoCrush',
        undefined,
        locale,
      );
    case 'AXLE': {
      const rec = asRecord(tv);
      return t(
        rec?.mode === 'HARD' ? 'sp.check.threshold.axleHard' : 'sp.check.threshold.axleWarn',
        undefined,
        locale,
      );
    }
    case 'STALE_PLAN_INPUTS':
      return t('sp.check.threshold.stalePlanInputs', undefined, locale);
    default:
      break;
  }
  return t('sp.check.UNKNOWN', undefined, locale);
}

/** English rendering for engine-emitted brace suggestions; tenant/unknown text passes through. */
export function localizeBraceSuggestion(text: string, locale: Locale = getLocale()): string {
  if (locale === 'zh' || !CJK_PATTERN.test(text)) return text;
  const sideGap = text.match(/^横向存在\s*(\d+(?:\.\d+)?)\s*mm\s*空隙/);
  if (sideGap) return t('sp.check.brace.sideGap', { mm: sideGap[1] }, locale);
  const doorGap = text.match(/^柜门尾端留白\s*(\d+(?:\.\d+)?)\s*mm/);
  if (doorGap) return t('sp.check.brace.doorGap', { mm: doorGap[1] }, locale);
  if (text.startsWith('含危险品：')) return t('sp.check.brace.hazmat', undefined, locale);
  return text;
}

/** English rendering for placement brace notes emitted by the bridge / engine. */
export function localizeBraceNote(
  note: string | undefined,
  locale: Locale = getLocale(),
): string | undefined {
  if (!note || locale === 'zh') return note;
  if (note === HAZMAT_DOOR_NOTE_ZH) return t('sp.print.noteHazmatDoor', undefined, locale);
  return note;
}

/** English bearing-level stop label for the KD workbench legend; other stops pass through. */
export function localizeBearingStopName(
  stopId: string,
  fallback: string,
  locale: Locale = getLocale(),
): string {
  if (locale !== 'en') return fallback;
  const key = BEARING_STOP_KEYS[stopId];
  return key ? t(key, undefined, locale) : fallback;
}
