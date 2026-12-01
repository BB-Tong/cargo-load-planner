/**
 * Bulk material predicates shared by the rules engine (checkPlan, validateMove) and the packer:
 * which units are bulk fills, the per-compartment checks (material state vs tank / dump body, max
 * fill, and for liquids food grade, insulation and pressure vessel) and the checks between two
 * fills of one vehicle (one fill per compartment, food contamination, hazmat).
 */
import { compartmentFill, isBulk } from '../domain/geometry';
import { maxFillPct, needsPressureTank } from '../domain/materials';
import { hazmatRule } from '../domain/settings';
import { formatMaterialVolume, formatPercent } from '../domain/units';
import { getLocale, t, type Locale } from '../i18n';
import { tempLabel } from '../i18n/domain';
import type { BulkKind, Compartment, Id, ItemSpec, MaterialState, Placement, PlanSettings, StageResult, UnitSystem, Vehicle } from '../domain/types';
import { toxicFoodPair } from './geometry';

/** Surge band of an unbaffled tank compartment: liquid fills strictly between these fractions slosh when braking. */
export const SURGE_MIN = 0.2;
export const SURGE_MAX = 0.8;

/** A bulk fill in a compartment. `index` = compartment position front to rear (adjacency). */
export interface FillRef {
  id: Id;
  label: string;
  spec: ItemSpec;
  c: Compartment;
  index: number;
}

export const litresOf = (spec: ItemSpec): number => spec.material?.volumeL ?? 0;
export const stateOf = (spec: ItemSpec): MaterialState => spec.material?.state ?? 'liquid';
/** The bulk body a material needs: liquids a tank, solids a dump (tipper) body. */
export const bodyFor = (spec: ItemSpec): BulkKind => (stateOf(spec) === 'solid' ? 'tipper' : 'tank');

/** "7,700 L" for liquids, "9.5 m³" for dry bulk (plan unit system). */
export const formatFillVolume = (spec: ItemSpec, litres: number, sys: UnitSystem, digits?: number): string => formatMaterialVolume(litres, stateOf(spec), sys, digits);

/** Highest legal volume of a material in a compartment or container of `capacityL` brim (struck) litres. */
export function maxFillL(spec: ItemSpec, capacityL: number): number {
  return (capacityL * maxFillPct(spec.material?.materialId ?? '', stateOf(spec))) / 100;
}

export type FillIssue =
  | { type: 'state'; needs: BulkKind }
  | { type: 'overfill'; maxL: number; pct: number }
  | { type: 'food-grade' }
  | { type: 'insulation' }
  | { type: 'pressure'; needs: boolean };

/** Problems of one fill in one compartment, regardless of the other fills. */
export function fillIssues(v: Vehicle, c: Compartment, spec: ItemSpec): FillIssue[] {
  const bulk = v.bulk;
  if (!bulk) return [];
  const needs = bodyFor(spec);
  if (bulk.kind !== needs) return [{ type: 'state', needs }];
  const out: FillIssue[] = [];
  const maxL = maxFillL(spec, c.capacityL);
  if (litresOf(spec) > maxL + 1e-6) out.push({ type: 'overfill', maxL, pct: maxFillPct(spec.material?.materialId ?? '', stateOf(spec)) });
  if (bulk.kind !== 'tank') return out;
  if (spec.isFood && !bulk.foodGrade) out.push({ type: 'food-grade' });
  if (spec.temp !== 'ambient' && !bulk.insulated) out.push({ type: 'insulation' });
  const pressure = needsPressureTank(spec.material?.materialId ?? '');
  if (pressure !== bulk.pressurised) out.push({ type: 'pressure', needs: pressure });
  return out;
}

export type PairIssue =
  | { type: 'same' }
  | { type: 'contamination' }
  | { type: 'never' }
  | { type: 'adjacent' }
  | { type: 'toxic-food'; toxic: 'a' | 'b' };

/** Problem between two fills of one vehicle, or null. */
export function pairIssue(v: Vehicle, s: PlanSettings, a: Pick<FillRef, 'spec' | 'c' | 'index'>, b: Pick<FillRef, 'spec' | 'c' | 'index'>): PairIssue | null {
  if (a.c.id === b.c.id) return { type: 'same' };
  if (v.bulk?.kind === 'tank' && v.bulk.foodGrade && a.spec.isFood !== b.spec.isFood) return { type: 'contamination' };
  if (a.spec.hazmat && b.spec.hazmat) {
    const rule = hazmatRule(s, a.spec.hazmat.hazClass, b.spec.hazmat.hazClass);
    if (rule === 'never') return { type: 'never' };
    if (rule === 'separate' && Math.abs(a.index - b.index) === 1) return { type: 'adjacent' };
  }
  const toxic = toxicFoodPair(a.spec, b.spec);
  return toxic ? { type: 'toxic-food', toxic } : null;
}

/** "Diesel (solar) 7,900 L", "Sand (dry) 17.0 m³" */
export function fillName(f: Pick<FillRef, 'label' | 'spec'>, sys: UnitSystem): string {
  return `${f.label} ${formatFillVolume(f.spec, litresOf(f.spec), sys)}`;
}

/** "max 7,760 L (97 % of 8,000 L)" for tanks, "max 16.0 m³ (level with the sides)" for dump bodies. */
function maxText(issue: { maxL: number; pct: number }, spec: ItemSpec, c: Compartment, sys: UnitSystem, locale: Locale): string {
  const max = formatFillVolume(spec, issue.maxL, sys);
  return stateOf(spec) === 'solid'
    ? t('bulkRule.maxSolid', { max }, locale)
    : t('bulkRule.maxLiquid', { max, pct: formatPercent(issue.pct / 100), cap: formatFillVolume(spec, c.capacityL, sys) }, locale);
}

const where = (spec: ItemSpec, c: Compartment, locale: Locale): string =>
  stateOf(spec) === 'solid' ? t('bulkRule.theDumpBody', undefined, locale) : c.label;

/** Message for a single-fill issue, naming the fill. */
export function fillIssueMessage(issue: FillIssue, f: Pick<FillRef, 'label' | 'spec' | 'c'>, v: Vehicle, sys: UnitSystem, locale: Locale = getLocale()): string {
  switch (issue.type) {
    case 'state':
      return t(issue.needs === 'tipper' ? 'bulkRule.msg.stateTipper' : 'bulkRule.msg.stateTank', { label: f.label }, locale);
    case 'overfill':
      return t('bulkRule.msg.overfill', { name: fillName(f, sys), where: where(f.spec, f.c, locale), max: maxText(issue, f.spec, f.c, sys, locale) }, locale);
    case 'food-grade':
      return t('bulkRule.msg.foodGrade', { label: f.label, vehicle: v.name }, locale);
    case 'insulation': {
      const temp = tempLabel(f.spec.temp, locale);
      return t('bulkRule.msg.insulation', { label: f.label, temp: locale === 'en' ? temp.toLowerCase() : temp }, locale);
    }
    case 'pressure':
      return t(issue.needs ? 'bulkRule.msg.pressureYes' : 'bulkRule.msg.pressureNo', { label: f.label }, locale);
  }
}

/** Message for a single-fill issue, phrased for the fill being moved (validateMove reasons). */
export function fillIssueReason(issue: FillIssue, spec: ItemSpec, c: Compartment, sys: UnitSystem, locale: Locale = getLocale()): string {
  switch (issue.type) {
    case 'state':
      return t(issue.needs === 'tipper' ? 'bulkRule.rsn.stateTipper' : 'bulkRule.rsn.stateTank', undefined, locale);
    case 'overfill':
      return t(
        'bulkRule.rsn.overfill',
        { vol: formatFillVolume(spec, litresOf(spec), sys), where: where(spec, c, locale), max: maxText(issue, spec, c, sys, locale) },
        locale,
      );
    case 'food-grade':
      return t('bulkRule.rsn.foodGrade', undefined, locale);
    case 'insulation':
      return t('bulkRule.rsn.insulation', undefined, locale);
    case 'pressure':
      return t(issue.needs ? 'bulkRule.rsn.pressureYes' : 'bulkRule.rsn.pressureNo', undefined, locale);
  }
}

/** Message for a pair issue, naming both fills. */
export function pairIssueMessage(issue: PairIssue, a: FillRef, b: FillRef, locale: Locale = getLocale()): string {
  switch (issue.type) {
    case 'same':
      return t('bulkRule.pairMsg.same', { a: a.label, b: b.label, comp: a.c.label }, locale);
    case 'contamination': {
      const [food, other] = a.spec.isFood ? [a, b] : [b, a];
      return t('bulkRule.pairMsg.contamination', { food: food.label, other: other.label }, locale);
    }
    case 'never':
      return t(
        'bulkRule.pairMsg.never',
        { a: a.label, b: b.label, c1: a.spec.hazmat?.hazClass ?? '', c2: b.spec.hazmat?.hazClass ?? '' },
        locale,
      );
    case 'adjacent':
      return t(
        'bulkRule.pairMsg.adjacent',
        { a: a.label, ca: a.c.label, b: b.label, cb: b.c.label, c1: a.spec.hazmat?.hazClass ?? '', c2: b.spec.hazmat?.hazClass ?? '' },
        locale,
      );
    case 'toxic-food': {
      const [toxic, food] = issue.toxic === 'a' ? [a, b] : [b, a];
      return t('bulkRule.pairMsg.toxicFood', { toxic: toxic.label, cls: toxic.spec.hazmat?.hazClass ?? '', food: food.label }, locale);
    }
  }
}

/** Message for a pair issue, phrased for `a` (validateMove reasons). */
export function pairIssueReason(issue: PairIssue, a: FillRef, b: FillRef, locale: Locale = getLocale()): string {
  switch (issue.type) {
    case 'same':
      return t('bulkRule.pairRsn.same', { comp: a.c.label, other: b.label }, locale);
    case 'contamination':
      return t('bulkRule.pairRsn.contamination', { other: b.label }, locale);
    case 'never':
      return t('bulkRule.pairRsn.never', { other: b.label, c1: a.spec.hazmat?.hazClass ?? '', c2: b.spec.hazmat?.hazClass ?? '' }, locale);
    case 'adjacent':
      return t(
        'bulkRule.pairRsn.adjacent',
        { other: b.label, comp: b.c.label, c1: a.spec.hazmat?.hazClass ?? '', c2: b.spec.hazmat?.hazClass ?? '' },
        locale,
      );
    case 'toxic-food':
      return t(issue.toxic === 'a' ? 'bulkRule.pairRsn.toxicFoodFood' : 'bulkRule.pairRsn.toxicFoodToxic', { other: b.label }, locale);
  }
}

/** Liquid in an unbaffled tank compartment filled inside the surge band (dry bulk never surges). */
export function surges(v: Vehicle, c: Compartment, spec: ItemSpec): boolean {
  if (v.bulk?.kind !== 'tank' || v.bulk.baffled || stateOf(spec) !== 'liquid') return false;
  const f = compartmentFill(spec, c);
  return f > SURGE_MIN + 1e-9 && f < SURGE_MAX - 1e-9;
}

/** The fills of a placement map that sit in valid compartments of `v` (compartment order). */
export function fillsOf(
  v: Vehicle,
  placements: Readonly<Record<Id, { vehicleId: Id; compartmentId?: Id }>>,
  units: ReadonlyMap<Id, { spec: ItemSpec }>,
  labels: ReadonlyMap<Id, string>,
): FillRef[] {
  const comps = v.bulk?.compartments ?? [];
  const out: FillRef[] = [];
  for (const [id, p] of Object.entries(placements)) {
    if (p.vehicleId !== v.id) continue;
    const u = units.get(id);
    if (!u || !isBulk(u.spec)) continue;
    const index = comps.findIndex((c) => c.id === p.compartmentId);
    if (index >= 0) out.push({ id, label: labels.get(id) ?? u.spec.name, spec: u.spec, c: comps[index], index });
  }
  return out.sort((a, b) => a.index - b.index || (a.id < b.id ? -1 : 1));
}

/**
 * Placements after putting a fill into a compartment, with the store's swap semantics: a fill
 * already there moves to the mover's old compartment on the same vehicle, else it is unloaded.
 */
export function withCompartment(placements: Readonly<Record<Id, Placement>>, unitId: Id, v: Vehicle, c: Compartment): Record<Id, Placement> {
  const next: Record<Id, Placement> = { ...placements };
  const prev = placements[unitId];
  const occupant = Object.values(placements).find((p) => p.unitId !== unitId && p.vehicleId === v.id && p.compartmentId === c.id);
  if (occupant) {
    const back = prev?.vehicleId === v.id ? v.bulk?.compartments.find((x) => x.id === prev.compartmentId) : undefined;
    if (back) next[occupant.unitId] = { ...occupant, compartmentId: back.id, pos: { x: back.fromX, y: 0, z: 0 } };
    else delete next[occupant.unitId];
  }
  next[unitId] = { unitId, vehicleId: v.id, compartmentId: c.id, pos: { x: c.fromX, y: 0, z: 0 }, orient: 0, ...(prev?.pinned ? { pinned: true } : {}) };
  return next;
}

/** Axle overload and minimum-share shortfall plus gross overload over all stages, kg (same tolerances as the statuses). */
export function stageExcessKg(v: Vehicle, stages: readonly StageResult[]): number {
  let kg = 0;
  for (const st of stages) {
    for (const a of st.axle.axles) kg += Math.max(0, a.kg - a.maxKg - 0.5) + Math.max(0, a.minKg - a.kg - 0.5);
    kg += Math.max(0, st.axle.grossKg - v.grossLimitKg - 0.5);
  }
  return kg;
}

/** Highest axle utilisation (kg / limit) over all stages. */
export function worstUtilisation(stages: readonly StageResult[]): number {
  let worst = 0;
  for (const st of stages) for (const a of st.axle.axles) worst = Math.max(worst, a.kg / a.maxKg);
  return worst;
}
