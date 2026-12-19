import { defaultSettings } from '../domain/settings';
import { getEffectiveOperationalContainers } from './operationalContainers';
import type {
  BearingLevel,
  ContainerCheckReport,
  ContainerTypeSpec,
  KdOrder,
  KdOrderItem,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  OceanDestRule,
  Placement3D,
  PrecheckIssue,
  RepackConfig,
  RuleTraceEvent,
  SolvedContainer,
  StrategyCode,
  TriStateStatus,
} from './types';

const BEARING_RANK: Record<BearingLevel, number> = { A: 1, B: 2, C: 3, D: 4 };

const WEIGHT_CMP_EPSILON = 1e-9;

/**
 * Locale-independent number formatting for check text and freshness signatures (R11-P1-3).
 * Uses a fixed en-US grouping/decimal pattern and never consults the host locale, so the
 * browser and the Node server produce identical text and signatures for the same inputs.
 */
const CHECK_NUMBER_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });

function formatCheckNumber(value: number): string {
  return Number.isFinite(value) ? CHECK_NUMBER_FORMAT.format(value) : String(value);
}

/** Locale-independent raw value carried by a check item for freshness comparison (R11-P1-3). */
export type CheckRawValue =
  | number
  | string
  | boolean
  | null
  | CheckRawValue[]
  | { [key: string]: CheckRawValue };

/** Check item plus the raw values / stable codes used by the freshness signature. */
export interface RawCheckItem {
  code: string;
  label: string;
  actualText: string;
  thresholdText: string;
  status: TriStateStatus;
  actualValue?: CheckRawValue;
  thresholdValue?: CheckRawValue;
}

/** Extract container-level policy switches carried by a plan strategy snapshot. */
export type StrategyPolicySnapshot = Pick<LoadingStrategy, 'hazmatMixMode' | 'allowOrderMerge'>;

export interface ContainerPolicyEvaluation {
  orderCount: number;
  mixedHazmat: boolean;
  mixedOrders: boolean;
  hazmatMixForbidden: boolean;
  orderMergeForbidden: boolean;
}

/**
 * Shared strategy-snapshot policy judgement for a single container.
 * `hazmatMixMode=FORBID` forbids mixing hazmat with general cargo in one container;
 * `allowOrderMerge=false` forbids combining placements from more than one order.
 */
export function evaluateContainerPolicy(
  placements: Array<Pick<Placement3D, 'orderId' | 'isHazmat'>>,
  strategyPolicy?: StrategyPolicySnapshot | null,
): ContainerPolicyEvaluation {
  const hasHazmat = placements.some((p) => p.isHazmat);
  const hasGeneral = placements.some((p) => !p.isHazmat);
  const orderCount = new Set(placements.map((p) => p.orderId)).size;
  const mixedHazmat = hasHazmat && hasGeneral;
  const mixedOrders = orderCount > 1;
  return {
    orderCount,
    mixedHazmat,
    mixedOrders,
    hazmatMixForbidden: strategyPolicy?.hazmatMixMode === 'FORBID' && mixedHazmat,
    orderMergeForbidden: strategyPolicy?.allowOrderMerge === false && mixedOrders,
  };
}

/** Extract container-level policy switches carried by a plan strategy snapshot. */
export function resolveStrategyPolicy(
  strategy?: StrategyPolicySnapshot | null,
): StrategyPolicySnapshot | null {
  if (!strategy) return null;
  return { hazmatMixMode: strategy.hazmatMixMode, allowOrderMerge: strategy.allowOrderMerge };
}

export type HazmatMatrixRule = LoadingRuleConfig['hazmatMatrix'][string][string];

/** Optional rule-config override for the hazmat `separate` minimum box-to-box distance (mm). */
export interface HazmatSeparationRuleOptions {
  hazmatSeparationMm?: number;
}

/** Catalog rule accepted by shared hard validation, with an optional hazmat separation override. */
export type SmartPackLoadingRule = LoadingRuleConfig & HazmatSeparationRuleOptions;

/** Numerical slack for distance comparisons against the hazmat separation limit, millimetres. */
const HAZMAT_SEPARATION_EPS_MM = 1e-6;

/**
 * Resolve the hazmat `separate` minimum distance in millimetres. Reuses the
 * `src/domain/settings.ts` `hazmatSeparationM` contract (metres) converted to mm,
 * while letting a rule config override it in millimetres.
 */
export function resolveHazmatSeparationMm(
  rule?: HazmatSeparationRuleOptions | LoadingRuleConfig | null,
): number {
  const override = rule && 'hazmatSeparationMm' in rule ? rule.hazmatSeparationMm : undefined;
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override;
  return defaultSettings().hazmatSeparationM * 1000;
}

/** Shortest box-to-box distance between two placements in millimetres (mirrors `rules/geometry.boxDistance`). */
function placementBoxDistanceMm(
  a: Pick<Placement3D, 'posXMm' | 'posYMm' | 'posZMm' | 'sizeXMm' | 'sizeYMm' | 'sizeZMm'>,
  b: Pick<Placement3D, 'posXMm' | 'posYMm' | 'posZMm' | 'sizeXMm' | 'sizeYMm' | 'sizeZMm'>,
): number {
  const dx = Math.max(0, b.posXMm - (a.posXMm + a.sizeXMm), a.posXMm - (b.posXMm + b.sizeXMm));
  const dy = Math.max(0, b.posYMm - (a.posYMm + a.sizeYMm), a.posYMm - (b.posYMm + b.sizeYMm));
  const dz = Math.max(0, b.posZMm - (a.posZMm + a.sizeZMm), a.posZMm - (b.posZMm + b.sizeZMm));
  return Math.hypot(dx, dy, dz);
}

/** A pair of hazmat placements in one container that the matrix forbids or separates. */
export interface HazmatMatrixConflict {
  unitIdA: string;
  unitCodeA: string;
  classA: string;
  unitIdB: string;
  unitCodeB: string;
  classB: string;
  /** `never` = may not share a container; `separate` = must keep the resolved separation distance. */
  rule: 'never' | 'separate';
  /** Required box-to-box distance in mm (`separate` pairs only). */
  requiredSeparationMm?: number;
  /** Actual shortest box-to-box distance in mm (`separate` pairs only). */
  actualSeparationMm?: number;
}

type HazmatPlacementLike = Pick<
  Placement3D,
  | 'unitId'
  | 'unitCode'
  | 'isHazmat'
  | 'hazmatClass'
  | 'posXMm'
  | 'posYMm'
  | 'posZMm'
  | 'sizeXMm'
  | 'sizeYMm'
  | 'sizeZMm'
>;

/**
 * Resolve the symmetric hazmat co-loading rule for two classes.
 * Explicit matrix entries win in either direction (`ok` / `separate` allow sharing a
 * container, `never` forbids it). Missing entries follow the SmartPack rule that distinct
 * hazmat classes are forbidden in one container by default, while an unconfigured
 * same-class pair defaults to `ok`.
 */
export function resolveHazmatMatrixRule(
  matrix: LoadingRuleConfig['hazmatMatrix'] | null | undefined,
  classA: string | undefined,
  classB: string | undefined,
): HazmatMatrixRule {
  const a = (classA ?? '').trim();
  const b = (classB ?? '').trim();
  const explicit = matrix?.[a]?.[b] ?? matrix?.[b]?.[a];
  if (explicit === 'ok' || explicit === 'separate' || explicit === 'never') return explicit;
  return a === b ? 'ok' : 'never';
}

/**
 * Shared hard-validation judgement for `hazmatMatrix`: list every unordered pair of
 * hazmat placements in the same container whose matrix rule is `never`, or `separate`
 * with a box-to-box distance below the configured separation minimum (mm).
 * Consumed by both `validateUnitMove` (per-pallet / drag / draft revalidation) and
 * `evaluateContainer` (container-level HAZMAT check / selection / job output).
 */
export function findHazmatMatrixConflicts(
  placements: HazmatPlacementLike[],
  matrix: LoadingRuleConfig['hazmatMatrix'] | null | undefined,
  separationRule?: HazmatSeparationRuleOptions | LoadingRuleConfig | null,
): HazmatMatrixConflict[] {
  const hazmat = Array.from(
    new Map(
      placements.filter((p) => p.isHazmat).map((p) => [p.unitId, p]),
    ).values(),
  );
  const separationMm = resolveHazmatSeparationMm(separationRule);
  const conflicts: HazmatMatrixConflict[] = [];
  for (let i = 0; i < hazmat.length; i++) {
    for (let j = i + 1; j < hazmat.length; j++) {
      const a = hazmat[i];
      const b = hazmat[j];
      const rule = resolveHazmatMatrixRule(matrix, a.hazmatClass, b.hazmatClass);
      const classA = (a.hazmatClass ?? '').trim();
      const classB = (b.hazmatClass ?? '').trim();
      if (rule === 'never') {
        conflicts.push({
          unitIdA: a.unitId,
          unitCodeA: a.unitCode,
          classA,
          unitIdB: b.unitId,
          unitCodeB: b.unitCode,
          classB,
          rule: 'never',
        });
      } else if (rule === 'separate') {
        const actualDistanceMm = placementBoxDistanceMm(a, b);
        if (actualDistanceMm < separationMm - HAZMAT_SEPARATION_EPS_MM) {
          conflicts.push({
            unitIdA: a.unitId,
            unitCodeA: a.unitCode,
            classA,
            unitIdB: b.unitId,
            unitCodeB: b.unitCode,
            classB,
            rule: 'separate',
            requiredSeparationMm: separationMm,
            actualSeparationMm: actualDistanceMm,
          });
        }
      }
    }
  }
  return conflicts;
}

export const HARD_CONTAINER_CHECK_CODES = new Set([
  'VGM',
  'PAYLOAD',
  'FLOOR_LOAD',
  'COG_ECCENTRIC',
  'CO_LOAD',
  'HAZMAT',
  'AXLE',
]);

/** Synthetic blocker code for candidates whose stored snapshot no longer matches current inputs. */
export const STALE_PLAN_INPUTS_CODE = 'STALE_PLAN_INPUTS';

export interface DisallowedOrientationPlacement {
  containerId: string;
  containerSeq: number;
  unitId: string;
  unitCode: string;
}

/**
 * R8-P0-6: explicitly compare each effective placement's stored `rotated90` orientation
 * against the current pallet row's `allowYaw90`. Deriving dimensions with the current
 * yaw flag alone misses square pallets (lengthMm === widthMm), which would otherwise keep
 * exporting "Yaw 90 deg" formal instructions after yaw rotation is revoked.
 */
export function findDisallowedOrientationPlacements(
  containers: Array<
    Pick<SolvedContainer, 'id' | 'containerSeq' | 'status'> & {
      placements: Array<Pick<Placement3D, 'unitId' | 'unitCode' | 'rotated90'>>;
    }
  >,
  units: Array<Pick<LoadingUnit, 'id' | 'unitCode' | 'allowYaw90'>>,
): DisallowedOrientationPlacement[] {
  const unitById = new Map(units.map((unit) => [unit.id, unit]));
  const mismatches: DisallowedOrientationPlacement[] = [];
  for (const container of getEffectiveOperationalContainers(containers)) {
    for (const placement of container.placements) {
      if (!placement.rotated90) continue;
      const unit = unitById.get(placement.unitId);
      if (unit && !unit.allowYaw90) {
        mismatches.push({
          containerId: container.id,
          containerSeq: container.containerSeq,
          unitId: unit.id,
          unitCode: unit.unitCode,
        });
      }
    }
  }
  return mismatches;
}

/**
 * Context used to re-evaluate a plan container against the current master data
 * (R6-P0-1). Shared by the browser print / local step-card qualification and the
 * server-side candidate freshness guard so both consume the same evaluation inputs.
 */
export interface PlanContainerValidationContext {
  containerSpecs: ContainerTypeSpec[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  strategySnapshot?: LoadingStrategy | null;
  oceanRules?: OceanDestRule[];
  orders?: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  fallbackDestCountry?: string;
  weightedLoadPct?: number;
}

function canonicalSignatureJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalSignatureJson).join(',')}]`;
  // Code-unit order is locale-independent; localeCompare without an explicit collator
  // follows the host default locale and could reorder keys between browser and server.
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalSignatureJson(v)}`).join(',')}}`;
}

// TAIL_DIFF depends on the cross-container average and is evaluated without it by the
// offline 3D draft editor, so it is not part of the rule-input freshness signature.
const FRESHNESS_IGNORED_CHECK_CODES = new Set(['TAIL_DIFF']);

/** Raw comparison value of an item, with legacy stored text as the fallback (R11-P1-3). */
function rawActualOf(item: ContainerCheckReport['items'][number]): CheckRawValue {
  const raw = item as RawCheckItem;
  return raw.actualValue !== undefined ? raw.actualValue : item.actualText;
}

function rawThresholdOf(item: ContainerCheckReport['items'][number]): CheckRawValue {
  const raw = item as RawCheckItem;
  return raw.thresholdValue !== undefined ? raw.thresholdValue : item.thresholdText;
}

/**
 * Canonical signature of the construction-output-relevant fields of a container check
 * report: rule codes/statuses, raw numeric values and stable identifiers (never localized
 * display strings) and the dynamic bracing & handling notes derived from `voidBraceWarnMm`
 * and route wood-notice inputs (R11-P1-3).
 */
export function containerChecksFreshnessSignature(
  checks: ContainerCheckReport | undefined,
): string {
  if (!checks) return canonicalSignatureJson(null);
  const items = Array.isArray(checks.items) ? checks.items : [];
  const braceSuggestions = Array.isArray(checks.braceSuggestions) ? checks.braceSuggestions : [];
  return canonicalSignatureJson({
    vgmLimitKg: checks.vgmLimitKg ?? null,
    maxVoidGapMm: checks.maxVoidGapMm ?? null,
    floorPeakKgPerM: checks.floorPeakKgPerM ?? null,
    vgmWeightKg: checks.vgmWeightKg ?? null,
    cogXOffsetPct: checks.cogXOffsetPct ?? null,
    cogYOffsetPct: checks.cogYOffsetPct ?? null,
    maxEndSharePct: checks.maxEndSharePct ?? null,
    highwayAxleRatioPct: checks.highwayAxleRatioPct ?? null,
    braceSuggestions,
    items: items
      .filter((item) => !FRESHNESS_IGNORED_CHECK_CODES.has(item.code))
      .map((item) => ({
        code: item.code,
        status: item.status,
        actual: rawActualOf(item),
        threshold: rawThresholdOf(item),
      })),
  });
}

export type CurrentContainerEvaluation =
  | { specFound: false }
  | { specFound: true; checks: ContainerCheckReport; destRule?: OceanDestRule };

/**
 * Re-evaluate a container against the current master inputs (container spec, loading
 * rule, repack config, ocean dest rule and strategy snapshot). Pure and Node-safe.
 */
export function evaluateContainerChecksWithCurrentInputs(
  container: Pick<SolvedContainer, 'containerCode' | 'placements' | 'orderId'>,
  context: PlanContainerValidationContext,
): CurrentContainerEvaluation {
  const spec = context.containerSpecs.find((s) => s.code === container.containerCode);
  if (!spec) return { specFound: false };
  const destRule = context.oceanRules
    ? resolveOceanDestRuleForContainer({
        containerCode: container.containerCode,
        destRules: context.oceanRules,
        orders: context.orders ?? [],
        placements: container.placements,
        fallbackOrderId: container.orderId,
        fallbackDestCountry: context.fallbackDestCountry,
      })
    : undefined;
  const evalRes = evaluateContainer(
    container.placements,
    spec,
    context.loadingRule,
    context.repackConfig,
    destRule,
    context.weightedLoadPct,
    context.strategySnapshot ?? null,
  );
  return { specFound: true, checks: evalRes.checks, destRule };
}

export interface PlanInputBlocker {
  containerId: string;
  containerSeq: number;
  containerCode: string;
  failures: ContainerCheckReport['items'];
  missingContainerSpec: boolean;
}

export interface PlanInputQualification {
  stale: boolean;
  blockers: PlanInputBlocker[];
}

function describeStaleDifference(
  stored: ContainerCheckReport | undefined,
  current: ContainerCheckReport,
): string {
  if (!stored) return '当前输入与方案快照不一致：缺少历史体检快照';
  const differences: string[] = [];
  if ((stored.vgmLimitKg ?? null) !== (current.vgmLimitKg ?? null)) differences.push('VGM');
  if ((stored.maxVoidGapMm ?? null) !== (current.maxVoidGapMm ?? null)) differences.push('最大空隙');
  const storedByCode = new Map(stored.items.map((item) => [item.code, item]));
  for (const item of current.items) {
    if (FRESHNESS_IGNORED_CHECK_CODES.has(item.code)) continue;
    const prior = storedByCode.get(item.code);
    if (
      !prior ||
      prior.status !== item.status ||
      canonicalSignatureJson(rawActualOf(prior)) !== canonicalSignatureJson(rawActualOf(item)) ||
      canonicalSignatureJson(rawThresholdOf(prior)) !== canonicalSignatureJson(rawThresholdOf(item))
    ) {
      differences.push(item.code);
    }
  }
  if (
    canonicalSignatureJson(stored.braceSuggestions ?? []) !==
    canonicalSignatureJson(current.braceSuggestions ?? [])
  ) {
    differences.push('加固与作业提示');
  }
  return `当前输入与方案快照不一致：${differences.length > 0 ? differences.join('、') : '规则输入'}`;
}

/**
 * Single source of truth for candidate input-version / current hard-constraint
 * qualification (R6-P0-1). Re-evaluates every effective container against current
 * inputs, flags a stored snapshot mismatch (rule notes, thresholds, statuses) and
 * surfaces current hard-constraint failures (e.g. FLOOR_LOAD after a lower spec limit).
 * Selected operational plans are expected to skip this guard and use their snapshot.
 */
export function qualifyPlanInputsAgainstCurrentMaster(params: {
  containers: SolvedContainer[];
  context: PlanContainerValidationContext;
}): PlanInputQualification {
  const { context } = params;
  const blockers: PlanInputBlocker[] = [];
  for (const container of getEffectiveOperationalContainers(params.containers)) {
    const evaluation = evaluateContainerChecksWithCurrentInputs(container, context);
    if (!evaluation.specFound) {
      blockers.push({
        containerId: container.id,
        containerSeq: container.containerSeq,
        containerCode: container.containerCode,
        missingContainerSpec: true,
        failures: [
          {
            code: STALE_PLAN_INPUTS_CODE,
            label: '柜型输入已过期',
            actualText: `柜型 ${container.containerCode} 已不存在`,
            thresholdText: '当前主数据柜型存在',
            status: 'FAIL',
          },
        ],
      });
      continue;
    }
    const currentChecks = evaluation.checks;
    const storedSignature = containerChecksFreshnessSignature(container.checks);
    const currentSignature = containerChecksFreshnessSignature(currentChecks);
    const stale = storedSignature !== currentSignature;
    const failures: ContainerCheckReport['items'] = [];
    if (stale) {
      failures.push({
        code: STALE_PLAN_INPUTS_CODE,
        label: '方案输入已过期',
        actualText: describeStaleDifference(container.checks, currentChecks),
        thresholdText: '与当前规则输入一致',
        status: 'FAIL',
      });
    }
    failures.push(...getHardConstraintFailures(currentChecks));
    if (failures.length > 0) {
      blockers.push({
        containerId: container.id,
        containerSeq: container.containerSeq,
        containerCode: container.containerCode,
        missingContainerSpec: false,
        failures,
      });
    }
  }
  return { stale: blockers.some((b) => b.missingContainerSpec || b.failures.some((f) => f.code === STALE_PLAN_INPUTS_CODE)), blockers };
}

/**
 * R8-P0-4: Re-evaluate container-level hard constraints for a selected / partially-voided
 * operational plan using the *current* evaluation algorithm (e.g. support-transferred floor
 * load) over the plan's frozen specs, rules and layout. The stored check report may have
 * been produced by an older algorithm revision, so check-text drift is deliberately not
 * compared here; only hard-constraint failures from the current algorithm block output.
 */
export function qualifyFrozenContainerHardConstraints(params: {
  containers: SolvedContainer[];
  context: PlanContainerValidationContext;
}): PlanInputBlocker[] {
  const blockers: PlanInputBlocker[] = [];
  for (const container of getEffectiveOperationalContainers(params.containers)) {
    const evaluation = evaluateContainerChecksWithCurrentInputs(container, params.context);
    if (!evaluation.specFound) {
      blockers.push({
        containerId: container.id,
        containerSeq: container.containerSeq,
        containerCode: container.containerCode,
        missingContainerSpec: true,
        failures: [
          {
            code: STALE_PLAN_INPUTS_CODE,
            label: '冻结柜型规格缺失',
            actualText: `冻结快照中缺少柜型 ${container.containerCode}`,
            thresholdText: '冻结快照包含柜型规格',
            status: 'FAIL',
          },
        ],
      });
      continue;
    }
    const failures = getHardConstraintFailures(evaluation.checks);
    if (failures.length > 0) {
      blockers.push({
        containerId: container.id,
        containerSeq: container.containerSeq,
        containerCode: container.containerCode,
        missingContainerSpec: false,
        failures,
      });
    }
  }
  return blockers;
}

/**
 * Floor-contact load profile entry for one floor pallet.
 *
 * `grossWeightKg` is the conservative upper bound of the pallet's own weight plus
 * all upper-layer load transferred through the support graph. `resultantMinXMm` /
 * `resultantMaxXMm` bound where that combined load's resultant can act along X.
 * The pallet's bottom contact distribution with the container floor is unknown, so
 * the sliding-window check must consider any statically balanced distribution over
 * the pallet footprint rather than spreading the load uniformly over its length.
 */
export interface FloorLoadPlacement {
  unitId: string;
  posXMm: number;
  sizeXMm: number;
  grossWeightKg: number;
  resultantMinXMm: number;
  resultantMaxXMm: number;
  /** Static equilibrium on the floor contact (resultant inside footprint) cannot be certified. */
  unverified: boolean;
}

/**
 * Maximum conservative share of a floor pallet's combined load that can fall inside
 * the 1 m sliding window `[winStart, winStart + windowMm]` under any statically
 * balanced bottom contact distribution over the pallet footprint.
 *
 * For a non-negative floor reaction distribution over `[x0, x1]` whose resultant
 * balances the load resultant at some point `c` in `[bMin, bMax]`:
 *   - if the window intersects `[bMin, bMax]`, all load may act at that point → full weight;
 *   - if the resultant interval lies left of the window, the maximum in-window share is
 *     obtained by placing that share at the window's left edge `u` and the remainder at
 *     the leftmost footprint support `x0`: `(bMax - x0) / (u - x0)`;
 *   - if the resultant interval lies right of the window, the symmetric lever balance
 *     against the rightmost support `x1` gives `(x1 - bMin) / (x1 - v)`.
 * No part of the pallet is diluted merely because the pallet is longer than the window.
 */
function conservativeWindowFloorShare(
  p: FloorLoadPlacement,
  winStart: number,
  winEnd: number,
): number {
  const x0 = p.posXMm;
  const x1 = p.posXMm + p.sizeXMm;
  const u = Math.max(winStart, x0);
  const v = Math.min(winEnd, x1);
  if (v < u - SUPPORT_EQ_EPS) return 0;
  if (p.unverified) return 1;
  const bMin = p.resultantMinXMm;
  const bMax = p.resultantMaxXMm;
  if (bMin <= v + SUPPORT_EQ_EPS && bMax >= u - SUPPORT_EQ_EPS) return 1;
  if (bMax < u) {
    const denom = u - x0;
    if (denom <= SUPPORT_EQ_EPS) return 1;
    return Math.max(0, Math.min(1, (bMax - x0) / denom));
  }
  const denom = x1 - v;
  if (denom <= SUPPORT_EQ_EPS) return 1;
  return Math.max(0, Math.min(1, (x1 - bMin) / denom));
}

/**
 * Compute conservative peak running floor load (kg/m) over any continuous 1 m window
 * along container X.
 *
 * Each floor pallet's contribution is the maximum load share any statically balanced
 * bottom contact distribution can place inside the window (see
 * `conservativeWindowFloorShare`). Between the breakpoints listed below each pallet's
 * share is constant, zero, or a monotone convex lever-balance function of the window
 * start (decreasing for a resultant left of the window, increasing for one on the
 * right); the summed profile is therefore convex on every interval, so its exact
 * maximum occurs at container bounds, pallet endpoints, resultant interval bounds, or
 * those points shifted by one window length.
 */
export function computePeakRunningFloorLoadKgPerM(
  placements: FloorLoadPlacement[],
  containerInnerLengthMm: number,
  windowMm = 1000,
): number {
  if (placements.length === 0) return 0;
  const maxStart = Math.max(0, containerInnerLengthMm - windowMm);
  const clampStart = (v: number) => Math.max(0, Math.min(maxStart, v));

  const candidateStarts = new Set<number>([0, maxStart]);
  for (const p of placements) {
    const start = p.posXMm;
    const end = p.posXMm + p.sizeXMm;
    const bMin = p.resultantMinXMm;
    const bMax = p.resultantMaxXMm;
    for (const candidate of [
      start,
      end,
      start - windowMm,
      end - windowMm,
      bMin,
      bMax,
      bMin - windowMm,
      bMax - windowMm,
    ]) {
      candidateStarts.add(clampStart(candidate));
    }
  }

  let peak = 0;
  for (const x of candidateStarts) {
    let w = 0;
    const winEnd = x + windowMm;
    for (const p of placements) {
      if (p.grossWeightKg <= 0) continue;
      w += p.grossWeightKg * conservativeWindowFloorShare(p, x, winEnd);
    }
    if (w > peak) peak = w;
  }
  return peak;
}

/**
 * Build the floor-contact load profile used by the sliding-window floor check.
 * Upper (and overhanging) placements transfer their weight through the shared
 * support graph onto the floor pallets that actually carry them using the same
 * conservative force/moment-equilibrium reaction bounds as the load-on-top check
 * (`computePlacementSupportLoads`). The combined load's resultant interval is kept
 * with the floor pallet so the sliding-window check can bound any statically
 * balanced bottom contact distribution (no unsupported uniform-spreading assumption).
 */
export function computeFloorLoadPlacements(
  placements: Placement3D[],
): FloorLoadPlacement[] {
  if (placements.length === 0) return [];
  const unique = Array.from(new Map(placements.map((p) => [p.unitId, p])).values());
  const supportLoads = computePlacementSupportLoads(unique);
  return unique
    .filter((p) => p.posZMm <= SUPPORT_FLOOR_TOL_MM)
    .map((p) => {
      const totalWeightKg = p.grossWeightKg + (supportLoads.loadOnTopKg.get(p.unitId) ?? 0);
      const bounds = supportLoads.resultantBoundsMm.get(p.unitId);
      const center = p.posXMm + p.sizeXMm / 2;
      const resultantMinXMm = bounds ? bounds.minX : center;
      const resultantMaxXMm = bounds ? bounds.maxX : center;
      const x0 = p.posXMm;
      const x1 = p.posXMm + p.sizeXMm;
      const unverified =
        supportLoads.infeasible.has(p.unitId) ||
        resultantMinXMm < x0 - SUPPORT_EQ_EPS ||
        resultantMaxXMm > x1 + SUPPORT_EQ_EPS;
      return {
        unitId: p.unitId,
        posXMm: p.posXMm,
        sizeXMm: p.sizeXMm,
        grossWeightKg: totalWeightKg,
        resultantMinXMm,
        resultantMaxXMm,
        unverified,
      };
    });
}

/** Extract container-level hard constraint failures that must block persistence/selection. */
export function getHardConstraintFailures(
  checks: ContainerCheckReport,
): ContainerCheckReport['items'] {
  return checks.items.filter(
    (item) => HARD_CONTAINER_CHECK_CODES.has(item.code) && item.status === 'FAIL',
  );
}

/** Volume-weighted average container utilization across active (non-VOIDED) containers. */
export function computeVolumeWeightedLoadPct(
  containers: Array<Pick<SolvedContainer, 'containerCode' | 'volumeLoadPct' | 'status'>>,
  containerSpecs: Array<Pick<ContainerTypeSpec, 'code' | 'volumeM3'>>,
): number {
  let weightedSum = 0;
  let totalCtnVol = 0;
  for (const c of containers) {
    if (c.status === 'VOIDED') continue;
    const spec = containerSpecs.find((s) => s.code === c.containerCode);
    if (!spec || spec.volumeM3 <= 0) continue;
    weightedSum += c.volumeLoadPct * spec.volumeM3;
    totalCtnVol += spec.volumeM3;
  }
  return totalCtnVol > 0 ? Number((weightedSum / totalCtnVol).toFixed(2)) : 0;
}

/** Resolve the strictest applicable OceanDestRule for a specific container and its cargo orders. */
export function resolveOceanDestRuleForContainer(params: {
  containerCode: string;
  destRules: OceanDestRule[];
  orders?: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  placements?: Array<Pick<Placement3D, 'orderId'>>;
  fallbackOrderId?: string | null;
  fallbackDestCountry?: string;
  fallbackShippingLine?: string;
}): OceanDestRule | undefined {
  const {
    containerCode,
    destRules,
    orders = [],
    placements = [],
    fallbackOrderId,
    fallbackDestCountry,
    fallbackShippingLine,
  } = params;

  const orderMap = new Map(orders.map((o) => [o.id, o]));
  const relevantOrders: Array<Pick<KdOrder, 'destCountry' | 'shippingLine'>> = [];
  const seenOrderIds = new Set<string>();

  for (const p of placements) {
    if (seenOrderIds.has(p.orderId)) continue;
    const ord = orderMap.get(p.orderId);
    if (ord) {
      seenOrderIds.add(p.orderId);
      relevantOrders.push(ord);
    }
  }

  if (relevantOrders.length === 0 && fallbackOrderId) {
    const ord = orderMap.get(fallbackOrderId);
    if (ord) relevantOrders.push(ord);
  }

  if (relevantOrders.length === 0 && orders.length > 0) {
    relevantOrders.push(...orders);
  }

  const pairs: Array<{ destCountry: string; shippingLine: string }> = [];
  const seenPairs = new Set<string>();
  for (const ord of relevantOrders) {
    const key = `${ord.destCountry}::${ord.shippingLine}`;
    if (!seenPairs.has(key)) {
      seenPairs.add(key);
      pairs.push({ destCountry: ord.destCountry, shippingLine: ord.shippingLine });
    }
  }

  if (pairs.length === 0 && fallbackDestCountry) {
    pairs.push({ destCountry: fallbackDestCountry, shippingLine: fallbackShippingLine ?? '*' });
  }

  const matchedById = new Map<string, OceanDestRule>();
  for (const pair of pairs) {
    let bestRule: OceanDestRule | undefined;
    let bestScore = -1;
    for (const r of destRules) {
      const matchDest = r.destCountry === pair.destCountry || r.destCountry === '*';
      const matchLine = r.shippingLine === pair.shippingLine || r.shippingLine === '*';
      const matchCtn = r.containerCode === containerCode || r.containerCode === '*';
      if (!matchDest || !matchLine || !matchCtn) continue;

      const score =
        (r.containerCode === containerCode ? 4 : 0) +
        (r.shippingLine === pair.shippingLine ? 2 : 0) +
        (r.destCountry === pair.destCountry ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestRule = r;
      }
    }
    if (bestRule) {
      matchedById.set(bestRule.id, bestRule);
    }
  }

  const matched = Array.from(matchedById.values());
  if (matched.length === 0) return undefined;
  if (matched.length === 1) return matched[0];

  const vgms = matched
    .map((r) => r.maxVgmOverrideKg)
    .filter((v): v is number => v !== null && v !== undefined);
  const cogs = matched
    .map((r) => r.maxCogEccentricMm)
    .filter((v): v is number => v !== null && v !== undefined);
  const notices = Array.from(
    new Set(matched.map((r) => r.ippcWoodNotice.trim()).filter(Boolean)),
  );

  return {
    id: matched.map((r) => r.id).join('+'),
    destCountry: matched.map((r) => r.destCountry).join('+'),
    destCountryName: matched.map((r) => r.destCountryName).join(' / '),
    shippingLine: matched.map((r) => r.shippingLine).join('+'),
    containerCode,
    maxVgmOverrideKg: vgms.length > 0 ? Math.min(...vgms) : null,
    maxCogEccentricMm: cogs.length > 0 ? Math.min(...cogs) : null,
    allowCoLoad: matched.every((r) => r.allowCoLoad),
    allowAboveRack: matched.every((r) => r.allowAboveRack),
    ippcWoodNotice: notices.join('；'),
  };
}

/** Re-evaluate every container in a draft using per-container ocean rule resolution identical to server checks. */
export function reevaluateContainersWithOceanRules(params: {
  containers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  orders: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  oceanRules: OceanDestRule[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  fallbackDestCountry?: string;
  strategySnapshot?: StrategyPolicySnapshot | null;
}): SolvedContainer[] {
  const {
    containers,
    containerSpecs,
    orders,
    oceanRules,
    loadingRule,
    repackConfig,
    fallbackDestCountry,
    strategySnapshot,
  } = params;

  return containers.map((c) => {
    const spec = containerSpecs.find((cs) => cs.code === c.containerCode) ?? containerSpecs[0];
    if (!spec) return c;
    const destRule = resolveOceanDestRuleForContainer({
      containerCode: c.containerCode,
      destRules: oceanRules,
      orders,
      placements: c.placements,
      fallbackOrderId: c.orderId,
      fallbackDestCountry,
    });
    const evalRes = evaluateContainer(
      c.placements,
      spec,
      loadingRule,
      repackConfig,
      destRule,
      undefined,
      strategySnapshot,
    );
    return {
      ...c,
      unitCount: c.placements.length,
      ...evalRes,
    };
  });
}

/** Can `upper` rest on `lower` according to bearing level matrix? */
export function canStackBearing(upper: BearingLevel, lower: BearingLevel): boolean {
  if (upper === 'A') return false; // A must sit on floor
  if (lower === 'D') return false; // D must be top layer
  if (lower === 'A') return upper === 'B' || upper === 'C' || upper === 'D';
  if (lower === 'B') return upper === 'C' || upper === 'D';
  if (lower === 'C') return upper === 'C' || upper === 'D';
  return false;
}

/** Step 1: Data & Kit Pre-check */
export function runPrecheck(
  orders: KdOrder[],
  items: KdOrderItem[],
  units: LoadingUnit[],
  containers: ContainerTypeSpec[],
  strategy: LoadingStrategy,
): { ok: boolean; issues: PrecheckIssue[] } {
  const issues: PrecheckIssue[] = [];
  const selectedOrderIds = new Set(orders.map((o) => o.id));
  const orderMap = new Map(orders.map((o) => [o.id, o]));

  if (strategy.kitCheck) {
    const orderItems = items.filter((it) => selectedOrderIds.has(it.orderId));
    for (const it of orderItems) {
      if (!it.withRackFlag && (!it.palletNo || it.packedQty < it.reqQty)) {
        issues.push({
          unitOrItemCode: `${it.partNo} (行 ${it.lineNo})`,
          orderNo: orderMap.get(it.orderId)?.orderNo ?? '',
          reason: `未完成打托齐套（需 ${it.reqQty}，已打托 ${it.packedQty}，缺失托盘号）`,
          severity: 'ERROR',
        });
      }
    }
  }

  const seenCodes = new Set<string>();
  const targetContainers =
    strategy.allowedContainerCodes.length > 0
      ? containers.filter((c) => strategy.allowedContainerCodes.includes(c.code))
      : containers;

  for (const u of units) {
    if (seenCodes.has(u.unitCode)) {
      issues.push({
        unitOrItemCode: u.unitCode,
        orderNo: u.orderNo,
        reason: '托盘号重复，请检查打托数据',
        severity: 'ERROR',
      });
    }
    seenCodes.add(u.unitCode);

    if (u.lengthMm <= 0 || u.widthMm <= 0 || u.heightMm <= 0 || u.grossWeightKg <= 0) {
      issues.push({
        unitOrItemCode: u.unitCode,
        orderNo: u.orderNo,
        reason: '托盘长宽高或毛重必须大于 0',
        severity: 'ERROR',
      });
    }

    const fitsAnyDoor = targetContainers.some((c) => {
      const fitsDirect = u.widthMm <= c.doorWidthMm && u.heightMm <= c.doorHeightMm && u.lengthMm <= c.innerLengthMm;
      const fitsYaw =
        u.allowYaw90 && u.lengthMm <= c.doorWidthMm && u.heightMm <= c.doorHeightMm && u.widthMm <= c.innerLengthMm;
      return fitsDirect || fitsYaw;
    });

    if (!fitsAnyDoor) {
      issues.push({
        unitOrItemCode: u.unitCode,
        orderNo: u.orderNo,
        reason: `外廓 ${u.lengthMm}×${u.widthMm}×${u.heightMm}mm 无法通过所选柜型门框`,
        severity: 'ERROR',
      });
    }
  }

  return { ok: issues.filter((i) => i.severity === 'ERROR').length === 0, issues };
}

function overlapAreaMm2(
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number },
): number {
  const ox = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const oy = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  return ox * oy;
}

interface SupportPoint {
  x: number;
  y: number;
}

/** Cross-product tolerance (mm²) for boundary-inclusive support-hull containment. */
const SUPPORT_HULL_CROSS_EPS = 1e-6;

/** Andrew monotone chain convex hull, returned counter-clockwise. */
function computeConvexHull(points: SupportPoint[]): SupportPoint[] {
  const sorted = [...points]
    .sort((a, b) => a.x - b.x || a.y - b.y)
    .filter((p, i, arr) => i === 0 || p.x !== arr[i - 1].x || p.y !== arr[i - 1].y);
  if (sorted.length <= 2) return sorted;
  const cross = (o: SupportPoint, a: SupportPoint, b: SupportPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: SupportPoint[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: SupportPoint[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Boundary-inclusive point-in-convex-hull test (hull from `computeConvexHull`). */
function convexHullContainsPoint(hull: SupportPoint[], point: SupportPoint): boolean {
  if (hull.length === 0) return false;
  if (hull.length === 1) return Math.hypot(point.x - hull[0].x, point.y - hull[0].y) <= SUPPORT_HULL_CROSS_EPS;
  if (hull.length === 2) {
    const [a, b] = hull;
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    if (Math.abs(cross) > SUPPORT_HULL_CROSS_EPS) return false;
    const dot = (point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y);
    const lenSq = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    return dot >= -SUPPORT_HULL_CROSS_EPS && dot <= lenSq + SUPPORT_HULL_CROSS_EPS;
  }
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    if (cross < -SUPPORT_HULL_CROSS_EPS) return false;
  }
  return true;
}

/**
 * Shared support-contact boundaries (mm / mm²). Validation, support-load
 * computation and construction sequencing all use the same limits so every
 * entry point agrees on what counts as a supporting pallet.
 */
export const SUPPORT_FLOOR_TOL_MM = 15;
export const SUPPORT_CONTACT_TOL_MM = 20;
export const SUPPORT_MIN_OVERLAP_MM2 = 100;

export interface SupportOrderNode {
  id: string;
  minXMm: number;
  maxXMm: number;
  minYMm: number;
  maxYMm: number;
  minZMm: number;
  maxZMm: number;
  weightKg: number;
}

/**
 * Shared support-aware construction order and layer heights. A node above the
 * floor tolerance depends on every node whose top is within the contact
 * tolerance (inclusive) and whose footprint overlaps by more than the minimum
 * area. Supporting nodes always precede the nodes they carry; ready nodes keep
 * cargo order. Each node's `layer` is 1 + the longest supporter chain depth in
 * the same graph, so step order and layer numbers can never diverge.
 */
export function orderSupportSequence(nodes: SupportOrderNode[]): {
  order: number[];
  supporters: number[][];
  layers: number[];
} {
  const n = nodes.length;
  const supporters: number[][] = Array.from({ length: n }, () => []);
  const layers = new Array<number>(n).fill(1);
  if (n <= 1) return { order: nodes.map((_, idx) => idx), supporters, layers };

  const dependents: number[][] = Array.from({ length: n }, () => []);
  const indegree = new Array<number>(n).fill(0);
  for (let upper = 0; upper < n; upper++) {
    const p = nodes[upper];
    if (p.minZMm <= SUPPORT_FLOOR_TOL_MM) continue;
    for (let lower = 0; lower < n; lower++) {
      if (lower === upper) continue;
      const o = nodes[lower];
      if (o.id === p.id) continue;
      if (Math.abs(o.maxZMm - p.minZMm) > SUPPORT_CONTACT_TOL_MM) continue;
      const area = overlapAreaMm2(
        { minX: p.minXMm, maxX: p.maxXMm, minY: p.minYMm, maxY: p.maxYMm },
        { minX: o.minXMm, maxX: o.maxXMm, minY: o.minYMm, maxY: o.maxYMm },
      );
      if (area <= SUPPORT_MIN_OVERLAP_MM2) continue;
      supporters[upper].push(lower);
      dependents[lower].push(upper);
      indegree[upper]++;
    }
  }

  const compareCargoOrder = (a: SupportOrderNode, b: SupportOrderNode): number =>
    a.minXMm - b.minXMm ||
    a.minZMm - b.minZMm ||
    a.minYMm - b.minYMm ||
    b.weightKg - a.weightKg;

  const ready: number[] = [];
  for (let i = 0; i < n; i++) if (indegree[i] === 0) ready.push(i);
  const order: number[] = [];
  const emitted = new Array<boolean>(n).fill(false);
  while (ready.length > 0) {
    let best = 0;
    for (let k = 1; k < ready.length; k++) {
      const cmp = compareCargoOrder(nodes[ready[k]], nodes[ready[best]]);
      if (cmp < 0 || (cmp === 0 && ready[k] < ready[best])) best = k;
    }
    const idx = ready.splice(best, 1)[0];
    emitted[idx] = true;
    order.push(idx);
    for (const dep of dependents[idx]) {
      indegree[dep]--;
      if (indegree[dep] === 0) ready.push(dep);
    }
  }
  if (order.length < n) {
    const rest: number[] = [];
    for (let i = 0; i < n; i++) if (!emitted[i]) rest.push(i);
    rest.sort((a, b) => compareCargoOrder(nodes[a], nodes[b]) || a - b);
    order.push(...rest);
  }

  // Longest supporter chain depth from the same support graph; iterate to a
  // fixed point so layer numbers do not depend on processing order.
  for (let iteration = 0; iteration < n; iteration++) {
    let changed = false;
    for (let idx = 0; idx < n; idx++) {
      let nextLayer = 1;
      for (const sup of supporters[idx]) {
        if (layers[sup] + 1 > nextLayer) nextLayer = layers[sup] + 1;
      }
      if (nextLayer > layers[idx]) {
        layers[idx] = nextLayer;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { order, supporters, layers };
}

/** Load above a pallet's rating tolerated before it counts as overloaded, kg. */
const LOAD_ON_TOP_EPS_KG = 0.5;

/** Fallback load-on-top rating when a unit omits maxLoadOnTopKg (mirrors plannerBridge). */
export function defaultMaxLoadOnTopKg(bearingLevel: BearingLevel): number {
  return bearingLevel === 'A' ? 2200 : bearingLevel === 'B' ? 1500 : bearingLevel === 'C' ? 900 : 0;
}

export function effectiveMaxLoadOnTopKg(p: Pick<Placement3D, 'bearingLevel' | 'maxLoadOnTopKg'>): number {
  return p.maxLoadOnTopKg ?? defaultMaxLoadOnTopKg(p.bearingLevel);
}

interface SupportContactRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface SupportLoadAnalysis {
  /**
   * Conservative upper bound (kg) of the total load resting on each placement from
   * placements above it through the shared support graph.
   */
  loadOnTopKg: Map<string, number>;
  /**
   * Conservative X application interval (mm) of each placement's combined load
   * (own weight at its footprint centre plus upper contact-rectangle bounds).
   * Used as the unknown floor-contact distribution's resultant bounds.
   */
  resultantBoundsMm: Map<string, SupportContactRect>;
  /** Placements whose static support reaction cannot be certified (force/moment). */
  infeasible: Map<string, string>;
}

const SUPPORT_EQ_EPS = 1e-6;
const SUPPORT_FRACTION_EPS = 1e-9;
const SUPPORT_COEF_EPS = 1e-12;

function placementContactRect(upper: Placement3D, lower: Placement3D): SupportContactRect | null {
  const minX = Math.max(upper.posXMm, lower.posXMm);
  const maxX = Math.min(upper.posXMm + upper.sizeXMm, lower.posXMm + lower.sizeXMm);
  const minY = Math.max(upper.posYMm, lower.posYMm);
  const maxY = Math.min(upper.posYMm + upper.sizeYMm, lower.posYMm + lower.sizeYMm);
  const area = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
  if (area <= SUPPORT_MIN_OVERLAP_MM2) return null;
  return { minX, maxX, minY, maxY };
}

function contactRectsOverlap(a: SupportContactRect, b: SupportContactRect, eps = SUPPORT_EQ_EPS): boolean {
  return (
    Math.min(a.maxX, b.maxX) >= Math.max(a.minX, b.minX) - eps &&
    Math.min(a.maxY, b.maxY) >= Math.max(a.minY, b.minY) - eps
  );
}

/** Separating-axis test between a convex hull and an axis-aligned rectangle, boundary inclusive. */
function convexHullIntersectsRect(hull: SupportPoint[], rect: SupportContactRect): boolean {
  if (hull.length === 0) return false;
  const rectCorners: SupportPoint[] = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
  const axes: SupportPoint[] = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];
  if (hull.length > 1) {
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % hull.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (Math.abs(dx) + Math.abs(dy) > SUPPORT_COEF_EPS) axes.push({ x: -dy, y: dx });
    }
  }
  for (const axis of axes) {
    let hullMin = Infinity;
    let hullMax = -Infinity;
    for (const h of hull) {
      const proj = h.x * axis.x + h.y * axis.y;
      if (proj < hullMin) hullMin = proj;
      if (proj > hullMax) hullMax = proj;
    }
    let rectMin = Infinity;
    let rectMax = -Infinity;
    for (const c of rectCorners) {
      const proj = c.x * axis.x + c.y * axis.y;
      if (proj < rectMin) rectMin = proj;
      if (proj > rectMax) rectMax = proj;
    }
    if (hullMax < rectMin - SUPPORT_EQ_EPS || rectMax < hullMin - SUPPORT_EQ_EPS) return false;
  }
  return true;
}

/**
 * Conservative upper bound on the fraction of a resultant load whose application
 * point can lie anywhere in `bounds` that a target support can receive, given the
 * other supports also belong to the same contact plane.
 *
 * Equilibrium for the load distribution on the contact rectangles is modelled as:
 *   G = q * x_target + (1 - q) * x_other,  x_target ∈ target, x_other ∈ conv(other).
 * The target's maximum feasible share q is bounded by the axis-aligned bounding
 * box of q * target + (1 - q) * conv(other). For two supports the Minkowski sum of
 * axis-aligned rectangles equals that bounding box exactly; for three or more
 * supports the bounding box is a conservative relaxation (never under-estimates q).
 */
function conservativeSupportFraction(
  target: SupportContactRect,
  others: SupportContactRect[],
  bounds: SupportContactRect,
): number {
  if (contactRectsOverlap(target, bounds)) return 1;
  if (others.length === 0) return 1;

  let otherMinX = Infinity;
  let otherMaxX = -Infinity;
  let otherMinY = Infinity;
  let otherMaxY = -Infinity;
  for (const rect of others) {
    if (rect.minX < otherMinX) otherMinX = rect.minX;
    if (rect.maxX > otherMaxX) otherMaxX = rect.maxX;
    if (rect.minY < otherMinY) otherMinY = rect.minY;
    if (rect.maxY > otherMaxY) otherMaxY = rect.maxY;
  }

  let lo = 0;
  let hi = 1;
  let feasible = true;
  const applyLe = (coef: number, constant: number, rhs: number): void => {
    const delta = rhs - constant;
    if (coef > SUPPORT_COEF_EPS) {
      hi = Math.min(hi, delta / coef);
    } else if (coef < -SUPPORT_COEF_EPS) {
      lo = Math.max(lo, delta / coef);
    } else if (constant > rhs + SUPPORT_EQ_EPS) {
      feasible = false;
    }
  };
  const applyGe = (coef: number, constant: number, rhs: number): void => {
    const delta = rhs - constant;
    if (coef > SUPPORT_COEF_EPS) {
      lo = Math.max(lo, delta / coef);
    } else if (coef < -SUPPORT_COEF_EPS) {
      hi = Math.min(hi, delta / coef);
    } else if (constant < rhs - SUPPORT_EQ_EPS) {
      feasible = false;
    }
  };

  // Bounding-box overlap between bounds and q*target + (1-q)*other:
  // minX <= bounds.maxX, maxX >= bounds.minX, minY <= bounds.maxY, maxY >= bounds.minY.
  applyLe(target.minX - otherMinX, otherMinX, bounds.maxX + SUPPORT_FRACTION_EPS);
  applyGe(target.maxX - otherMaxX, otherMaxX, bounds.minX - SUPPORT_FRACTION_EPS);
  applyLe(target.minY - otherMinY, otherMinY, bounds.maxY + SUPPORT_FRACTION_EPS);
  applyGe(target.maxY - otherMaxY, otherMaxY, bounds.minY - SUPPORT_FRACTION_EPS);

  if (!feasible || lo > hi + 1e-9) return 1;
  return Math.max(0, Math.min(1, hi));
}

/**
 * Conservative support-reaction model for pallet load-on-top and floor transfer.
 *
 * Each placement is treated as a rigid body carrying its own weight at its
 * footprint centre plus the conservative upper-bound reactions delivered by the
 * placements above it. The resultant application region `bounds` of that combined
 * load is derived from the own centre of gravity and the upper contact rectangles.
 * The reaction at each direct supporter is bounded by a static force and moment
 * equilibrium model over the full contact rectangles (never by raw contact-area
 * proportions), and then propagated transitively down the support graph. If no
 * non-negative equilibrium exists for a placement, the layout is reported as
 * infeasible and every direct support receives the full conservative upper bound.
 */
function computePlacementSupportLoads(placements: Placement3D[]): SupportLoadAnalysis {
  const unique = Array.from(new Map(placements.map((p) => [p.unitId, p])).values());
  const n = unique.length;
  const outEdges: Array<Array<{ lowerIdx: number; contact: SupportContactRect }>> = Array.from(
    { length: n },
    () => [],
  );
  const indegree = new Array<number>(n).fill(0);

  for (let upperIdx = 0; upperIdx < n; upperIdx++) {
    const upper = unique[upperIdx];
    if (upper.posZMm <= SUPPORT_FLOOR_TOL_MM) continue;
    for (let lowerIdx = 0; lowerIdx < n; lowerIdx++) {
      if (lowerIdx === upperIdx) continue;
      const lower = unique[lowerIdx];
      if (Math.abs(lower.posZMm + lower.sizeZMm - upper.posZMm) > SUPPORT_CONTACT_TOL_MM) continue;
      const contact = placementContactRect(upper, lower);
      if (!contact) continue;
      outEdges[upperIdx].push({ lowerIdx, contact });
      indegree[lowerIdx]++;
    }
  }

  const incoming: Array<Array<{ contact: SupportContactRect; loadKg: number }>> = Array.from(
    { length: n },
    () => [],
  );
  const loadOnTopKg = new Map<string, number>();
  const resultantBoundsMm = new Map<string, SupportContactRect>();
  const infeasible = new Map<string, string>();

  const queue: number[] = [];
  for (let i = 0; i < n; i++) if (indegree[i] === 0) queue.push(i);
  const processed = new Array<boolean>(n).fill(false);

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const idx = queue[cursor];
    processed[idx] = true;
    const p = unique[idx];
    const incomingTotal = incoming[idx].reduce((sum, entry) => sum + entry.loadKg, 0);
    loadOnTopKg.set(p.unitId, incomingTotal);
    const ownWeight = Math.max(0, p.grossWeightKg);
    const totalLoadKg = ownWeight + incomingTotal;
    const outs = outEdges[idx];

    const cogX = p.posXMm + p.sizeXMm / 2;
    const cogY = p.posYMm + p.sizeYMm / 2;
    let bounds: SupportContactRect;
    if (totalLoadKg > 0) {
      let minXSum = ownWeight * cogX;
      let maxXSum = ownWeight * cogX;
      let minYSum = ownWeight * cogY;
      let maxYSum = ownWeight * cogY;
      for (const entry of incoming[idx]) {
        minXSum += entry.loadKg * entry.contact.minX;
        maxXSum += entry.loadKg * entry.contact.maxX;
        minYSum += entry.loadKg * entry.contact.minY;
        maxYSum += entry.loadKg * entry.contact.maxY;
      }
      bounds = {
        minX: minXSum / totalLoadKg,
        maxX: maxXSum / totalLoadKg,
        minY: minYSum / totalLoadKg,
        maxY: maxYSum / totalLoadKg,
      };
    } else {
      bounds = { minX: cogX, maxX: cogX, minY: cogY, maxY: cogY };
    }
    resultantBoundsMm.set(p.unitId, bounds);

    if (p.posZMm > SUPPORT_FLOOR_TOL_MM) {
      if (outs.length === 0) {
        if (totalLoadKg > 0) {
          infeasible.set(p.unitId, `托盘 ${p.unitCode} 无有效下层支撑，无法确定支撑反力`);
        }
      } else if (totalLoadKg > 0) {
        const contactCorners: SupportPoint[] = [];
        for (const edge of outs) {
          const r = edge.contact;
          contactCorners.push(
            { x: r.minX, y: r.minY },
            { x: r.maxX, y: r.minY },
            { x: r.maxX, y: r.maxY },
            { x: r.minX, y: r.maxY },
          );
        }
        const equilibriumFeasible = convexHullIntersectsRect(computeConvexHull(contactCorners), bounds);
        if (!equilibriumFeasible) {
          infeasible.set(p.unitId, `托盘 ${p.unitCode} 支撑反力无法满足静态力与力矩平衡`);
        }

        for (const edge of outs) {
          const otherContacts = outs.filter((o) => o !== edge).map((o) => o.contact);
          const fraction = equilibriumFeasible
            ? conservativeSupportFraction(edge.contact, otherContacts, bounds)
            : 1;
          if (fraction > 0) {
            incoming[edge.lowerIdx].push({
              contact: edge.contact,
              loadKg: totalLoadKg * fraction,
            });
          }
        }
      }
    }

    for (const edge of outs) {
      indegree[edge.lowerIdx]--;
      if (indegree[edge.lowerIdx] === 0) queue.push(edge.lowerIdx);
    }
  }

  for (let i = 0; i < n; i++) {
    if (!processed[i]) {
      const p = unique[i];
      infeasible.set(p.unitId, `托盘 ${p.unitCode} 支撑关系存在循环，无法确定支撑反力`);
    }
  }

  return { loadOnTopKg, resultantBoundsMm, infeasible };
}

function placementSupportNodes(placements: Placement3D[]): SupportOrderNode[] {
  return placements.map((p) => ({
    id: p.unitId,
    minXMm: p.posXMm,
    maxXMm: p.posXMm + p.sizeXMm,
    minYMm: p.posYMm,
    maxYMm: p.posYMm + p.sizeYMm,
    minZMm: p.posZMm,
    maxZMm: p.posZMm + p.sizeZMm,
    weightKg: p.grossWeightKg,
  }));
}

/**
 * Order placements for physical loading (construction sequence).
 * Every supporting placement precedes each placement it supports (same support
 * semantics as `validateUnitMove` / `computePlacementSupportLoads`, including
 * the 20 mm contact tolerance and 100 mm² minimum overlap area). Among
 * placements ready to load, keep the existing cargo order so independent
 * pallets retain their original sequence.
 */
export function sequencePlacementsBySupport(placements: Placement3D[]): Placement3D[] {
  return orderSupportSequence(placementSupportNodes(placements)).order.map((idx) => placements[idx]);
}

/**
 * Sequence placements by support dependency and number them sequentially.
 * Both `loadStepNo` and `layerNo` come from the same shared support graph so
 * server CSV, local CSV, print preview, draft bridge and 3D replay agree.
 */
export function sequencePlacementsWithSteps(placements: Placement3D[]): Placement3D[] {
  const { order, layers } = orderSupportSequence(placementSupportNodes(placements));
  return order.map((idx, stepIdx) => ({
    ...placements[idx],
    loadStepNo: stepIdx + 1,
    layerNo: layers[idx],
  }));
}

/** Real-time hard constraint validation for 3D drag / manual editing */
export function validateUnitMove(
  candidate: Placement3D,
  others: Placement3D[],
  container: ContainerTypeSpec,
  rule: SmartPackLoadingRule,
  repack: RepackConfig,
  crossPalletSupport: boolean,
  strategyPolicy?: StrategyPolicySnapshot | null,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const effLen = container.innerLengthMm - container.cornerCastingMm;
  const effH = container.innerHeightMm;

  if (
    candidate.posXMm < 0 ||
    candidate.posYMm < 0 ||
    candidate.posZMm < 0 ||
    candidate.posXMm + candidate.sizeXMm > effLen + 5 ||
    candidate.posYMm + candidate.sizeYMm > container.innerWidthMm + 5 ||
    candidate.posZMm + candidate.sizeZMm > effH + 5
  ) {
    reasons.push('超出集装箱内净包络或触及角件不可用区');
  }

  if (candidate.sizeYMm > container.doorWidthMm || candidate.sizeZMm > container.doorHeightMm) {
    reasons.push(`当前姿态截面(${candidate.sizeYMm}×${candidate.sizeZMm}mm)无法通过柜门`);
  }

  for (const o of others) {
    if (o.unitId === candidate.unitId) continue;
    const ox = Math.min(candidate.posXMm + candidate.sizeXMm, o.posXMm + o.sizeXMm) - Math.max(candidate.posXMm, o.posXMm);
    const oy = Math.min(candidate.posYMm + candidate.sizeYMm, o.posYMm + o.sizeYMm) - Math.max(candidate.posYMm, o.posYMm);
    const oz = Math.min(candidate.posZMm + candidate.sizeZMm, o.posZMm + o.sizeZMm) - Math.max(candidate.posZMm, o.posZMm);
    if (ox > 10 && oy > 10 && oz > 10) {
      reasons.push(`与托盘 ${o.unitCode} (${o.unitName}) 发生空间干涉重叠`);
      break;
    }
  }

  const policyPlacements = others
    .filter((o) => o.unitId !== candidate.unitId)
    .concat(candidate);
  const policyEval = evaluateContainerPolicy(policyPlacements, strategyPolicy);
  if (policyEval.hazmatMixForbidden) {
    reasons.push('方案策略禁止危险品与普货混装');
  }
  if (policyEval.orderMergeForbidden) {
    reasons.push('方案策略禁止跨订单拼柜');
  }
  const hazmatMatrixConflicts = findHazmatMatrixConflicts(policyPlacements, rule.hazmatMatrix, rule).filter(
    (c) => c.unitIdA === candidate.unitId || c.unitIdB === candidate.unitId,
  );
  for (const conflict of hazmatMatrixConflicts) {
    const otherCode = conflict.unitIdA === candidate.unitId ? conflict.unitCodeB : conflict.unitCodeA;
    if (conflict.rule === 'never') {
      reasons.push(
        `危规同柜矩阵禁止危险品类别 ${conflict.classA || '未标注'} 与 ${conflict.classB || '未标注'}（${otherCode}）同柜混装`,
      );
    } else {
      reasons.push(
        `危规同柜矩阵要求危险品类别 ${conflict.classA || '未标注'} 与 ${conflict.classB || '未标注'}（${otherCode}）隔离间距不小于 ${conflict.requiredSeparationMm} mm，实测 ${Math.round(conflict.actualSeparationMm ?? 0)} mm`,
      );
    }
  }

  if (candidate.posZMm > SUPPORT_FLOOR_TOL_MM) {
    if (candidate.bearingLevel === 'A') {
      reasons.push('承重等级 A（只能放底），严禁叠放在其他货物上方');
    }
    const supporters = others.filter(
      (o) => o.unitId !== candidate.unitId && Math.abs(o.posZMm + o.sizeZMm - candidate.posZMm) <= SUPPORT_CONTACT_TOL_MM,
    );
    const areaSelf = candidate.sizeXMm * candidate.sizeYMm;
    let supportedArea = 0;
    const validSupporters: Placement3D[] = [];
    const contactRects: Array<{ minX: number; maxX: number; minY: number; maxY: number }> = [];
    for (const sup of supporters) {
      const contactRect = {
        minX: Math.max(candidate.posXMm, sup.posXMm),
        maxX: Math.min(candidate.posXMm + candidate.sizeXMm, sup.posXMm + sup.sizeXMm),
        minY: Math.max(candidate.posYMm, sup.posYMm),
        maxY: Math.min(candidate.posYMm + candidate.sizeYMm, sup.posYMm + sup.sizeYMm),
      };
      const ov = overlapAreaMm2(
        { minX: candidate.posXMm, maxX: candidate.posXMm + candidate.sizeXMm, minY: candidate.posYMm, maxY: candidate.posYMm + candidate.sizeYMm },
        { minX: sup.posXMm, maxX: sup.posXMm + sup.sizeXMm, minY: sup.posYMm, maxY: sup.posYMm + sup.sizeYMm },
      );
      if (ov > SUPPORT_MIN_OVERLAP_MM2) {
        supportedArea += ov;
        validSupporters.push(sup);
        contactRects.push(contactRect);
      }
    }

    if (validSupporters.length === 0) {
      reasons.push('悬空无有效下层支撑物');
    } else {
      if (!crossPalletSupport && validSupporters.length > 1) {
        reasons.push('跨托承托开关已关闭，禁止同时跨压多个下层托盘');
      }
      const supportRatio = (supportedArea / Math.max(1, areaSelf)) * 100;
      if (supportRatio < repack.minSupportRatioPct - 0.5) {
        reasons.push(`支承率 ${supportRatio.toFixed(1)}% 低于阈值 ${repack.minSupportRatioPct}%`);
      }
      // Single-support and cross-pallet support share one static-stability rule:
      // the upper pallet's CoG projection must lie inside the convex hull of the
      // effective contact regions (boundary inclusive).
      const cogX = candidate.posXMm + candidate.sizeXMm / 2;
      const cogY = candidate.posYMm + candidate.sizeYMm / 2;
      const contactCorners: SupportPoint[] = [];
      for (const r of contactRects) {
        contactCorners.push(
          { x: r.minX, y: r.minY },
          { x: r.maxX, y: r.minY },
          { x: r.maxX, y: r.maxY },
          { x: r.minX, y: r.maxY },
        );
      }
      if (!convexHullContainsPoint(computeConvexHull(contactCorners), { x: cogX, y: cogY })) {
        reasons.push('上托重心投影未落在有效接触支撑凸包内');
      }
      for (const sup of validSupporters) {
        if (sup.isHazmat) {
          reasons.push(`严禁将货物压覆在危险品 ${sup.unitCode} 上方`);
        } else if (!canStackBearing(candidate.bearingLevel, sup.bearingLevel)) {
          reasons.push(`承重冲突：${candidate.bearingLevel} 级不可叠放在 ${sup.bearingLevel} 级 (${sup.unitCode}) 上方`);
        }
        if (rule.noBigOnSmall && validSupporters.length === 1) {
          const maxL = sup.sizeXMm * (1 + rule.maxOverhangPct / 100);
          const maxW = sup.sizeYMm * (1 + rule.maxOverhangPct / 100);
          if (candidate.sizeXMm > maxL + 10 || candidate.sizeYMm > maxW + 10) {
            reasons.push(`违反「大不压小」约束：超出下层 ${sup.unitCode} 承载面悬挑限值`);
          }
        }
        const sx = sup.posXMm + sup.sizeXMm / 2;
        const sy = sup.posYMm + sup.sizeYMm / 2;
        const shortSide = Math.min(sup.sizeXMm, sup.sizeYMm);
        const offsetPct = (Math.hypot(cogX - sx, cogY - sy) / Math.max(1, shortSide)) * 100;
        if (validSupporters.length === 1 && offsetPct > repack.maxCenterOffsetPct + 1) {
          reasons.push(`支承对中度偏移 ${offsetPct.toFixed(1)}% 超过 ${repack.maxCenterOffsetPct}%`);
        }
      }
    }
  }

  const arrangement: Placement3D[] = others
    .filter((o) => o.unitId !== candidate.unitId)
    .concat(candidate);
  const supportAnalysis = computePlacementSupportLoads(arrangement);
  for (const p of arrangement) {
    const loadKg = supportAnalysis.loadOnTopKg.get(p.unitId) ?? 0;
    if (loadKg <= 0) continue;
    const limitKg = effectiveMaxLoadOnTopKg(p);
    if (loadKg > limitKg + LOAD_ON_TOP_EPS_KG) {
      reasons.push(`托盘 ${p.unitCode} 上压载荷 ${loadKg.toFixed(1)}kg 超过限值 ${limitKg}kg`);
    }
  }
  for (const reason of supportAnalysis.infeasible.values()) {
    if (!reasons.includes(reason)) reasons.push(reason);
  }

  return { ok: reasons.length === 0, reasons };
}

/** Step 8: Full ocean & container-level tri-state check */
export function evaluateContainer(
  placements: Placement3D[],
  container: ContainerTypeSpec,
  rule: SmartPackLoadingRule,
  repack: RepackConfig,
  destRule?: OceanDestRule,
  allContainersAvgPct?: number,
  strategyPolicy?: StrategyPolicySnapshot | null,
): {
  cargoWeightKg: number;
  usedVolumeM3: number;
  volumeLoadPct: number;
  hasHazmat: boolean;
  checks: ContainerCheckReport;
} {
  const cargoWeightKg = placements.reduce((s, p) => s + p.grossWeightKg, 0);
  const usedVolumeM3 = placements.reduce((s, p) => s + (p.sizeXMm * p.sizeYMm * p.sizeZMm) / 1e9, 0);
  const volumeLoadPct = Number(((usedVolumeM3 / container.volumeM3) * 100).toFixed(2));
  const hasHazmat = placements.some((p) => p.isHazmat);

  // Dunnage estimation: 25kg base + 6kg per pallet for maritime securing
  const dunnageEstKg = placements.length > 0 ? Math.round(25 + placements.length * 6) : 0;
  const rawVgmWeightKg = cargoWeightKg + container.tareWeightKg + dunnageEstKg;
  const vgmWeightKg = Number(rawVgmWeightKg.toFixed(2));
  const vgmLimitKg =
    destRule?.maxVgmOverrideKg !== null && destRule?.maxVgmOverrideKg !== undefined
      ? Math.min(container.maxGrossVgmKg, destRule.maxVgmOverrideKg)
      : container.maxGrossVgmKg;

  // COG weighted by mass
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (const p of placements) {
    mx += p.grossWeightKg * (p.posXMm + p.sizeXMm / 2);
    my += p.grossWeightKg * (p.posYMm + p.sizeYMm / 2);
    mz += p.grossWeightKg * (p.posZMm + p.sizeZMm / 2);
  }
  const cogXMm = cargoWeightKg > 0 ? mx / cargoWeightKg : container.innerLengthMm / 2;
  const cogYMm = cargoWeightKg > 0 ? my / cargoWeightKg : container.innerWidthMm / 2;
  const cogZMm = cargoWeightKg > 0 ? mz / cargoWeightKg : 0;

  const cogXOffsetPct = Number(((Math.abs(cogXMm - container.innerLengthMm / 2) / container.innerLengthMm) * 100).toFixed(2));
  const cogYOffsetPct = Number(((Math.abs(cogYMm - container.innerWidthMm / 2) / container.innerWidthMm) * 100).toFixed(2));
  const cogOffsetXMm = Math.abs(cogXMm - container.innerLengthMm / 2);
  const cogOffsetYMm = Math.abs(cogYMm - container.innerWidthMm / 2);
  const rawCogEccentricMm = Math.hypot(cogOffsetXMm, cogOffsetYMm);
  const cogEccentricMm = Number(rawCogEccentricMm.toFixed(1));

  // Axial segment weight distribution (default 3 segments)
  const segCount = Math.max(2, container.weightSegments);
  const segLen = container.innerLengthMm / segCount;
  const segWeights = Array.from({ length: segCount }, () => 0);
  for (const p of placements) {
    const pMin = p.posXMm;
    const pMax = p.posXMm + p.sizeXMm;
    const pLen = Math.max(1, pMax - pMin);
    for (let s = 0; s < segCount; s++) {
      const sMin = s * segLen;
      const sMax = (s + 1) * segLen;
      const ov = Math.max(0, Math.min(pMax, sMax) - Math.max(pMin, sMin));
      if (ov > 0) segWeights[s] += p.grossWeightKg * (ov / pLen);
    }
  }
  const segmentSharesPct = segWeights.map((w) =>
    cargoWeightKg > 0 ? Number(((w / cargoWeightKg) * 100).toFixed(1)) : 0,
  );
  const maxEndSharePct = Math.max(segmentSharesPct[0] ?? 0, segmentSharesPct[segCount - 1] ?? 0);

  // Peak 1m running floor load (weights transferred through the support graph onto
  // floor-contact pallets, exact continuous window evaluation, precision preserved before comparison)
  const rawFloorPeakKgPerM = computePeakRunningFloorLoadKgPerM(
    computeFloorLoadPlacements(placements),
    container.innerLengthMm,
  );
  const floorPeakKgPerM = Number(rawFloorPeakKgPerM.toFixed(2));

  // Highway ISO chassis axle simulation (empirical kingpin/tandem balance)
  const cogNorm = cogXMm / container.innerLengthMm; // 0 front, 1 rear
  const rearShare = Math.max(0.35, Math.min(0.68, 0.42 + cogNorm * 0.22));
  const rawHighwayAxleRatioPct = ((cargoWeightKg * rearShare + 4200) / 18000) * 100;
  const highwayAxleRatioPct = Number(rawHighwayAxleRatioPct.toFixed(1));

  // Void gap check for maritime sway bracing
  const maxOccupiedX = placements.reduce((m, p) => Math.max(m, p.posXMm + p.sizeXMm), 0);
  const doorGapMm = Math.max(0, container.innerLengthMm - maxOccupiedX);
  let maxRowSideGapMm = 0;
  const floorUnits = placements.filter((p) => p.posZMm < 20);
  for (const u of floorUnits) {
    const rowUnits = floorUnits.filter((o) => Math.min(u.posXMm + u.sizeXMm, o.posXMm + o.sizeXMm) - Math.max(u.posXMm, o.posXMm) > 100);
    const usedY = rowUnits.reduce((s, r) => s + r.sizeYMm, 0);
    maxRowSideGapMm = Math.max(maxRowSideGapMm, Math.max(0, container.innerWidthMm - usedY));
  }
  const maxVoidGapMm = Math.round(Math.max(doorGapMm > 600 ? 0 : doorGapMm, maxRowSideGapMm));

  const braceSuggestions: string[] = [];
  if (maxRowSideGapMm > rule.voidBraceWarnMm) {
    braceSuggestions.push(`横向存在 ${Math.round(maxRowSideGapMm)}mm 空隙，建议填充充气袋/防撞泡沫板`);
  }
  if (doorGapMm > rule.voidBraceWarnMm) {
    braceSuggestions.push(`柜门尾端留白 ${Math.round(doorGapMm)}mm，需加装井字垫木与绑扎带锁止`);
  }
  if (hasHazmat) {
    braceSuggestions.push('含危险品：柜门内侧需粘贴 IMDG 警示标牌并确保开箱优先查验通道');
  }
  if (destRule?.ippcWoodNotice) {
    braceSuggestions.push(destRule.ippcWoodNotice);
  }

  // Shared strategy-snapshot policy judgement (hazmat isolation / no order merge)
  const policyEval = evaluateContainerPolicy(placements, strategyPolicy);

  // Hazmat matrix co-loading compatibility (shared hard validation rule)
  const hazmatMatrixConflicts = hasHazmat
    ? findHazmatMatrixConflicts(placements, rule.hazmatMatrix, rule)
    : [];
  const neverMatrixConflicts = hazmatMatrixConflicts.filter((c) => c.rule === 'never');
  const separateMatrixConflicts = hazmatMatrixConflicts.filter((c) => c.rule === 'separate');
  const hazmatMatrixConflictText = [
    neverMatrixConflicts.length > 0
      ? `危规矩阵禁止同柜：${Array.from(
          new Set(
            neverMatrixConflicts.map((c) =>
              [c.classA || '未标注', c.classB || '未标注'].sort().join('+'),
            ),
          ),
        ).join('、')}`
      : '',
    separateMatrixConflicts.length > 0
      ? `危规矩阵隔离间距不足：${Array.from(
          new Set(
            separateMatrixConflicts.map((c) =>
              `${[c.classA || '未标注', c.classB || '未标注'].sort().join('+')}（要求 ≥ ${c.requiredSeparationMm} mm，实测 ${Math.round(c.actualSeparationMm ?? 0)} mm）`,
            ),
          ),
        ).join('、')}`
      : '',
  ]
    .filter(Boolean)
    .join('；');

  // Hazmat door-zone check (only enforced when mixed with general cargo)
  const hasMixed = hasHazmat && placements.some((p) => !p.isHazmat);
  const hazmatMixForbidden = policyEval.hazmatMixForbidden;
  const doorZoneStartMm = container.innerLengthMm * 0.55;
  const hazmatOutOfDoor = hasMixed && placements.some((p) => p.isHazmat && p.posXMm + p.sizeXMm < doorZoneStartMm);
  const hazmatCrushed = placements.some(
    (p) =>
      p.isHazmat &&
      placements.some(
        (top) =>
          top.unitId !== p.unitId &&
          top.posZMm >= p.posZMm + p.sizeZMm - 20 &&
          overlapAreaMm2(
            { minX: p.posXMm, maxX: p.posXMm + p.sizeXMm, minY: p.posYMm, maxY: p.posYMm + p.sizeYMm },
            { minX: top.posXMm, maxX: top.posXMm + top.sizeXMm, minY: top.posYMm, maxY: top.posYMm + top.sizeYMm },
          ) > 100,
      ),
  );

  // Tri-state evaluation
  const items: RawCheckItem[] = [];
  const pushCheck = (
    code: string,
    label: string,
    actualText: string,
    thresholdText: string,
    status: TriStateStatus,
    raw?: { actualValue?: CheckRawValue; thresholdValue?: CheckRawValue },
  ) => {
    items.push({
      code,
      label,
      actualText,
      thresholdText,
      status,
      ...(raw?.actualValue !== undefined ? { actualValue: raw.actualValue } : {}),
      ...(raw?.thresholdValue !== undefined ? { thresholdValue: raw.thresholdValue } : {}),
    });
  };

  pushCheck(
    'VGM',
    'VGM 核实总重',
    `${formatCheckNumber(vgmWeightKg)} kg`,
    `≤ ${formatCheckNumber(vgmLimitKg)} kg`,
    rawVgmWeightKg <= vgmLimitKg + WEIGHT_CMP_EPSILON ? 'PASS' : 'FAIL',
    { actualValue: rawVgmWeightKg, thresholdValue: vgmLimitKg },
  );

  const displayCargoWeightKg = Number(cargoWeightKg.toFixed(2));
  pushCheck(
    'PAYLOAD',
    '柜体最大净载荷',
    `${formatCheckNumber(displayCargoWeightKg)} kg`,
    `≤ ${formatCheckNumber(container.maxPayloadKg)} kg`,
    cargoWeightKg <= container.maxPayloadKg + WEIGHT_CMP_EPSILON ? 'PASS' : 'FAIL',
    { actualValue: cargoWeightKg, thresholdValue: container.maxPayloadKg },
  );

  pushCheck(
    'COG_X',
    '重心纵向偏移',
    `${cogXOffsetPct}%`,
    `≤${repack.cogXPassPct}% 通过 / ≤${repack.cogXTolPct}% 容忍`,
    cogXOffsetPct <= repack.cogXPassPct ? 'PASS' : cogXOffsetPct <= repack.cogXTolPct ? 'TOLERATE' : 'FAIL',
    {
      actualValue: cogXOffsetPct,
      thresholdValue: { passPct: repack.cogXPassPct, tolPct: repack.cogXTolPct },
    },
  );

  pushCheck(
    'COG_Y',
    '重心横向偏移',
    `${cogYOffsetPct}%`,
    `≤${repack.cogYPassPct}% 通过 / ≤${repack.cogYTolPct}% 容忍`,
    cogYOffsetPct <= repack.cogYPassPct ? 'PASS' : cogYOffsetPct <= repack.cogYTolPct ? 'TOLERATE' : 'FAIL',
    {
      actualValue: cogYOffsetPct,
      thresholdValue: { passPct: repack.cogYPassPct, tolPct: repack.cogYTolPct },
    },
  );

  if (destRule?.maxCogEccentricMm !== null && destRule?.maxCogEccentricMm !== undefined) {
    pushCheck(
      'COG_ECCENTRIC',
      '航线重心偏心上限',
      `${formatCheckNumber(cogEccentricMm)} mm`,
      `≤ ${formatCheckNumber(destRule.maxCogEccentricMm)} mm`,
      rawCogEccentricMm <= destRule.maxCogEccentricMm + WEIGHT_CMP_EPSILON ? 'PASS' : 'FAIL',
      { actualValue: rawCogEccentricMm, thresholdValue: destRule.maxCogEccentricMm },
    );
  }

  const routeForbidsCoLoad = Boolean(destRule && !destRule.allowCoLoad);
  const strategyForbidsOrderMerge = strategyPolicy?.allowOrderMerge === false;
  if (routeForbidsCoLoad || strategyForbidsOrderMerge) {
    pushCheck(
      'CO_LOAD',
      strategyForbidsOrderMerge ? '跨订单拼柜限制' : '航线拼柜限制',
      policyEval.orderCount <= 1 ? '单订单独立装柜' : `混装 ${policyEval.orderCount} 笔订单`,
      strategyForbidsOrderMerge
        ? '方案策略禁止跨订单拼柜 (≤ 1 单/柜)'
        : '禁止跨订单拼柜 (≤ 1 单/柜)',
      policyEval.orderCount <= 1 ? 'PASS' : 'FAIL',
      {
        actualValue: policyEval.orderCount,
        thresholdValue: {
          maxOrders: 1,
          rule: strategyForbidsOrderMerge ? 'STRATEGY_NO_ORDER_MERGE' : 'ROUTE_NO_CO_LOAD',
        },
      },
    );
  }

  pushCheck(
    'END_WEIGHT',
    '轴向两端配重比(3段)',
    `${maxEndSharePct}% (${segmentSharesPct.join(' / ')}%)`,
    `≤${repack.endWeightPassPct}% 通过 / ≤${repack.endWeightTolPct}% 容忍`,
    maxEndSharePct <= repack.endWeightPassPct ? 'PASS' : maxEndSharePct <= repack.endWeightTolPct ? 'TOLERATE' : 'FAIL',
    {
      actualValue: { maxEndSharePct, segmentSharesPct },
      thresholdValue: { passPct: repack.endWeightPassPct, tolPct: repack.endWeightTolPct },
    },
  );

  pushCheck(
    'FLOOR_LOAD',
    '地板集中载荷',
    `${formatCheckNumber(floorPeakKgPerM)} kg/m`,
    `≤ ${formatCheckNumber(container.unitLengthLoadKgPerM)} kg/m`,
    rawFloorPeakKgPerM <= container.unitLengthLoadKgPerM + WEIGHT_CMP_EPSILON ? 'PASS' : 'FAIL',
    { actualValue: rawFloorPeakKgPerM, thresholdValue: container.unitLengthLoadKgPerM },
  );

  const hazmatRawActual: CheckRawValue = !hasHazmat
    ? 'NO_HAZMAT'
    : hazmatMixForbidden
      ? 'MIX_FORBIDDEN'
      : hazmatCrushed
        ? 'CRUSHED'
        : hazmatOutOfDoor
          ? 'OUT_OF_DOOR'
          : hazmatMatrixConflicts.length > 0
            ? hazmatMatrixConflicts.map((c) => ({
                rule: c.rule,
                classes: [c.classA || 'UNKNOWN', c.classB || 'UNKNOWN'].sort().join('+'),
                requiredSeparationMm: c.requiredSeparationMm ?? null,
                actualSeparationMm:
                  c.actualSeparationMm === undefined ? null : Math.round(c.actualSeparationMm),
              }))
            : 'OK';
  pushCheck(
    'HAZMAT',
    'IMDG 危规靠门与禁压',
    !hasHazmat
      ? '无危险品'
      : hazmatMixForbidden
        ? '危险品与普货混装'
        : hazmatCrushed
          ? '存在普货压顶'
          : hazmatOutOfDoor
            ? '未靠门区'
            : hazmatMatrixConflicts.length > 0
              ? hazmatMatrixConflictText
              : '合规靠门不压顶',
    strategyPolicy?.hazmatMixMode === 'FORBID'
      ? '危险品独立装柜，严禁与普货混装、靠门且严禁被压'
      : '靠门可见且严禁被压',
    !hasHazmat ||
    (!hazmatCrushed && !hazmatOutOfDoor && !hazmatMixForbidden && hazmatMatrixConflicts.length === 0)
      ? 'PASS'
      : 'FAIL',
    {
      actualValue: hazmatRawActual,
      thresholdValue:
        strategyPolicy?.hazmatMixMode === 'FORBID' ? 'HAZMAT_ISOLATED' : 'DOOR_VISIBLE_NO_CRUSH',
    },
  );

  pushCheck(
    'LOAD_RATE',
    '单柜满载率',
    `${volumeLoadPct}%`,
    `≥ ${container.targetLoadMinPct}%`,
    volumeLoadPct >= container.targetLoadMinPct
      ? 'PASS'
      : volumeLoadPct >= container.targetLoadMinPct - 15
        ? 'TOLERATE'
        : 'FAIL',
    { actualValue: volumeLoadPct, thresholdValue: container.targetLoadMinPct },
  );

  if (allContainersAvgPct !== undefined) {
    const diff = volumeLoadPct - allContainersAvgPct;
    pushCheck(
      'TAIL_DIFF',
      '与均载率偏差',
      `${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pp`,
      '≥ -10pp 通过 / -20pp 容忍',
      diff >= -10 ? 'PASS' : diff >= -20 ? 'TOLERATE' : 'FAIL',
      { actualValue: diff },
    );
  }

  pushCheck(
    'AXLE',
    '标准骨架车公路轴重',
    `${highwayAxleRatioPct}%`,
    rule.highwayAxleMode === 'HARD' ? '≤ 100% (硬约束)' : '≤ 100% (预警)',
    rawHighwayAxleRatioPct <= 90 + WEIGHT_CMP_EPSILON
      ? 'PASS'
      : rawHighwayAxleRatioPct <= 100 + WEIGHT_CMP_EPSILON || rule.highwayAxleMode === 'WARN'
        ? 'TOLERATE'
        : 'FAIL',
    {
      actualValue: rawHighwayAxleRatioPct,
      thresholdValue: { passPct: 90, hardPct: 100, mode: rule.highwayAxleMode },
    },
  );

  const triState: TriStateStatus = items.some((i) => i.status === 'FAIL')
    ? 'FAIL'
    : items.some((i) => i.status === 'TOLERATE') || braceSuggestions.length > 0
      ? 'TOLERATE'
      : 'PASS';

  return {
    cargoWeightKg: Math.round(cargoWeightKg),
    usedVolumeM3: Number(usedVolumeM3.toFixed(2)),
    volumeLoadPct,
    hasHazmat,
    checks: {
      triState,
      cogXMm: Math.round(cogXMm),
      cogYMm: Math.round(cogYMm),
      cogZMm: Math.round(cogZMm),
      cogXOffsetPct,
      cogYOffsetPct,
      segmentSharesPct,
      maxEndSharePct,
      floorPeakKgPerM,
      dunnageEstKg,
      vgmWeightKg,
      vgmLimitKg,
      highwayAxleRatioPct,
      maxVoidGapMm,
      braceSuggestions,
      items,
    },
  };
}

/** Constructive 3D layer-by-layer packing inside one container (Steps 5, 6, 9) */
export function packUnitsIntoSingleContainer(
  units: LoadingUnit[],
  container: ContainerTypeSpec,
  rule: SmartPackLoadingRule,
  repack: RepackConfig,
  opts: { samePartPriority?: boolean; crossPalletSupport: boolean; preferFlat?: boolean; heavyMiddle?: boolean },
): { placements: Placement3D[]; unplaced: LoadingUnit[] } {
  const gap = rule.defaultGapMm;
  const effLen = container.innerLengthMm - container.cornerCastingMm;
  const effW = container.innerWidthMm;
  const effH = container.innerHeightMm;
  const hasMixedCargo = units.some((u) => u.isHazmat) && units.some((u) => !u.isHazmat);

  // Sort: non-hazmat inner first, hazmat door-zone last; A -> B -> C -> D bearing; heavier / larger footprint first
  const sorted = [...units].sort((a, b) => {
    if (a.isHazmat !== b.isHazmat) return a.isHazmat ? 1 : -1;
    const ra = BEARING_RANK[a.bearingLevel];
    const rb = BEARING_RANK[b.bearingLevel];
    if (ra !== rb) return ra - rb;
    if (opts.samePartPriority && a.unitName !== b.unitName) return a.unitName < b.unitName ? -1 : 1;
    if (opts.heavyMiddle) return b.grossWeightKg - a.grossWeightKg;
    return b.lengthMm * b.widthMm - a.lengthMm * a.widthMm;
  });

  const placed: Placement3D[] = [];
  const unplaced: LoadingUnit[] = [];
  let totalCargoKg = 0;

  for (const u of sorted) {
    if (totalCargoKg + u.grossWeightKg > container.maxPayloadKg - 150) {
      unplaced.push(u);
      continue;
    }

    const orients: Array<{ sx: number; sy: number; sz: number; rot: boolean }> = [
      { sx: u.lengthMm, sy: u.widthMm, sz: u.heightMm, rot: false },
    ];
    if (u.allowYaw90 && u.lengthMm !== u.widthMm) {
      orients.push({ sx: u.widthMm, sy: u.lengthMm, sz: u.heightMm, rot: true });
    }

    // Generate candidate anchor coordinates from existing boxes + origin + door-zone start for mixed hazmat
    const xSet = new Set<number>([0]);
    const ySet = new Set<number>([0]);
    const zSet = new Set<number>([0]);
    if (hasMixedCargo && u.isHazmat) xSet.add(Math.round(container.innerLengthMm * 0.62));

    for (const p of placed) {
      if (p.posXMm + p.sizeXMm + gap < effLen) xSet.add(p.posXMm + p.sizeXMm + gap);
      if (p.posYMm + p.sizeYMm + gap < effW) ySet.add(p.posYMm + p.sizeYMm + gap);
      if (p.posZMm + p.sizeZMm < effH) zSet.add(p.posZMm + p.sizeZMm);
      xSet.add(p.posXMm);
      ySet.add(p.posYMm);
      // Hazmat `separate` pairs need anchors exactly at the required clearance,
      // mirroring `rules/placement.ts` so the packer can place them without violating validation.
      if (
        u.isHazmat &&
        p.isHazmat &&
        resolveHazmatMatrixRule(rule.hazmatMatrix, u.hazmatClass, p.hazmatClass) === 'separate'
      ) {
        const separationMm = resolveHazmatSeparationMm(rule);
        if (p.posXMm + p.sizeXMm + separationMm < effLen) xSet.add(p.posXMm + p.sizeXMm + separationMm);
        if (p.posYMm + p.sizeYMm + separationMm < effW) ySet.add(p.posYMm + p.sizeYMm + separationMm);
      }
    }

    const xs = Array.from(xSet).sort((a, b) => (hasMixedCargo && u.isHazmat ? b - a : a - b));
    const ys = Array.from(ySet).sort((a, b) => a - b);
    const zs = Array.from(zSet).sort((a, b) => a - b);
    if (opts.preferFlat) {
      // Floor first (z=0), then upper layers
      zs.sort((a, b) => a - b);
    }

    let bestPlacement: Placement3D | null = null;
    let bestScore = Infinity;

    for (const z of zs) {
      if (z > 0 && u.bearingLevel === 'A') continue;
      for (const x of xs) {
        if (hasMixedCargo && u.isHazmat && x < container.innerLengthMm * 0.52) continue;
        for (const y of ys) {
          for (const o of orients) {
            if (x + o.sx > effLen || y + o.sy > effW || z + o.sz > effH) continue;
            if (o.sy > container.doorWidthMm || o.sz > container.doorHeightMm) continue;

            const cand: Placement3D = {
              unitId: u.id,
              unitCode: u.unitCode,
              unitName: u.unitName,
              partSummary: u.partSummary,
              orderId: u.orderId,
              orderNo: u.orderNo,
              loadStepNo: 0,
              posXMm: x,
              posYMm: y,
              posZMm: z,
              sizeXMm: o.sx,
              sizeYMm: o.sy,
              sizeZMm: o.sz,
              rotated90: o.rot,
              layerNo: z < 20 ? 1 : 2,
              grossWeightKg: u.grossWeightKg,
              bearingLevel: u.bearingLevel,
              ...(u.maxLoadOnTopKg !== undefined ? { maxLoadOnTopKg: u.maxLoadOnTopKg } : {}),
              isHazmat: u.isHazmat,
              hazmatClass: u.hazmatClass,
            };

            const check = validateUnitMove(cand, placed, container, rule, repack, opts.crossPalletSupport);
            if (check.ok) {
              // Score prefers lower Z (floor first unless stacking needed), smaller X (front-to-door), or closer to door for mixed hazmat
              const score =
                (opts.preferFlat ? z * 10 : z * 2) +
                (hasMixedCargo && u.isHazmat ? (effLen - x) * 1.5 : x) +
                y * 0.15 +
                (o.rot ? 5 : 0);
              if (score < bestScore) {
                bestScore = score;
                bestPlacement = cand;
              }
            }
          }
        }
        if (bestPlacement && z === 0) break;
      }
      if (bestPlacement) break;
    }

    if (bestPlacement) {
      placed.push(bestPlacement);
      totalCargoKg += u.grossWeightKg;
    } else {
      unplaced.push(u);
    }
  }

  // Slice-aware X balancing + rigid-body horizontal centering pass to keep container COG within millimeter eccentricity limits
  const centerRigid = (items: Placement3D[]): Placement3D[] => {
    if (items.length === 0 || totalCargoKg <= 0) return items;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let mx = 0;
    let my = 0;
    for (const p of items) {
      minX = Math.min(minX, p.posXMm);
      maxX = Math.max(maxX, p.posXMm + p.sizeXMm);
      minY = Math.min(minY, p.posYMm);
      maxY = Math.max(maxY, p.posYMm + p.sizeYMm);
      mx += p.grossWeightKg * (p.posXMm + p.sizeXMm / 2);
      my += p.grossWeightKg * (p.posYMm + p.sizeYMm / 2);
    }
    const cogX = mx / totalCargoKg;
    const cogY = my / totalCargoKg;
    const dx = Math.round(Math.max(-minX, Math.min(effLen - maxX, container.innerLengthMm / 2 - cogX)));
    const dy = Math.round(Math.max(-minY, Math.min(effW - maxY, container.innerWidthMm / 2 - cogY)));
    if (dx === 0 && dy === 0) return items;
    const shifted = items.map((p) => ({
      ...p,
      posXMm: p.posXMm + dx,
      posYMm: p.posYMm + dy,
    }));
    const doorZoneStartMm = container.innerLengthMm * 0.55;
    const hazmatOk =
      !hasMixedCargo || shifted.every((p) => !p.isHazmat || p.posXMm + p.sizeXMm >= doorZoneStartMm);
    const validShift =
      hazmatOk &&
      shifted.every(
        (p) => validateUnitMove(p, shifted, container, rule, repack, opts.crossPalletSupport).ok,
      );
    if (!validShift) return items;
    const oldEcc = Math.hypot(cogX - container.innerLengthMm / 2, cogY - container.innerWidthMm / 2);
    const newEcc = Math.hypot(cogX + dx - container.innerLengthMm / 2, cogY + dy - container.innerWidthMm / 2);
    return newEcc < oldEcc ? shifted : items;
  };

  const computeEcc = (items: Placement3D[]) => {
    if (items.length === 0 || totalCargoKg <= 0) return 0;
    let mx = 0;
    let my = 0;
    for (const p of items) {
      mx += p.grossWeightKg * (p.posXMm + p.sizeXMm / 2);
      my += p.grossWeightKg * (p.posYMm + p.sizeYMm / 2);
    }
    return Math.hypot(mx / totalCargoKg - container.innerLengthMm / 2, my / totalCargoKg - container.innerWidthMm / 2);
  };

  let balancedPlaced = centerRigid(placed);
  if (placed.length >= 2 && totalCargoKg > 0) {
    interface XSlice {
      minX: number;
      maxX: number;
      width: number;
      totalWeight: number;
      hasHazmat: boolean;
      items: Placement3D[];
    }
    const byX = [...placed].sort((a, b) => a.posXMm - b.posXMm);
    const slices: XSlice[] = [];
    for (const item of byX) {
      const itemMaxX = item.posXMm + item.sizeXMm;
      const last = slices[slices.length - 1];
      if (last && item.posXMm < last.maxX) {
        last.maxX = Math.max(last.maxX, itemMaxX);
        last.width = last.maxX - last.minX;
        last.totalWeight += item.grossWeightKg;
        last.hasHazmat = last.hasHazmat || item.isHazmat;
        last.items.push(item);
      } else {
        slices.push({
          minX: item.posXMm,
          maxX: itemMaxX,
          width: item.sizeXMm,
          totalWeight: item.grossWeightKg,
          hasHazmat: item.isHazmat,
          items: [item],
        });
      }
    }

    if (slices.length >= 2) {
      const movable = hasMixedCargo ? slices.filter((s) => !s.hasHazmat) : slices;
      const fixedDoor = hasMixedCargo ? slices.filter((s) => s.hasHazmat) : [];
      const totalSliceWidth = slices.reduce((sum, s) => sum + s.width, 0);
      const sliceGap = totalSliceWidth + Math.max(0, slices.length - 1) * gap <= effLen ? gap : 0;

      const layoutSlices = (seqSlices: XSlice[]): Placement3D[] => {
        const laidOut: Placement3D[] = [];
        let curX = 0;
        for (const s of seqSlices) {
          const shiftX = curX - s.minX;
          for (const it of s.items) {
            laidOut.push({ ...it, posXMm: it.posXMm + shiftX });
          }
          curX += s.width + sliceGap;
        }
        return laidOut;
      };

      const scoreSeqX = (seqSlices: XSlice[]): number => {
        const laidOut = layoutSlices(seqSlices);
        let minX = Infinity;
        let maxX = -Infinity;
        let mx = 0;
        for (const p of laidOut) {
          minX = Math.min(minX, p.posXMm);
          maxX = Math.max(maxX, p.posXMm + p.sizeXMm);
          mx += p.grossWeightKg * (p.posXMm + p.sizeXMm / 2);
        }
        const cogX = mx / totalCargoKg;
        const dx = Math.round(Math.max(-minX, Math.min(effLen - maxX, container.innerLengthMm / 2 - cogX)));
        return Math.abs(cogX + dx - container.innerLengthMm / 2);
      };

      let ordered = movable;
      if (movable.length >= 2) {
        const byWeight = [...movable].sort((a, b) => b.totalWeight - a.totalWeight);
        ordered = [byWeight[0]];
        for (const s of byWeight.slice(1)) {
          const frontScore = scoreSeqX([s, ...ordered, ...fixedDoor]);
          const backScore = scoreSeqX([...ordered, s, ...fixedDoor]);
          ordered = frontScore < backScore ? [s, ...ordered] : [...ordered, s];
        }
      }

      const candidate = centerRigid(layoutSlices([...ordered, ...fixedDoor]));
      const doorZoneStartMm = container.innerLengthMm * 0.55;
      const withinBounds = candidate.every(
        (p) => p.posXMm >= 0 && p.posXMm + p.sizeXMm <= effLen && p.posYMm >= 0 && p.posYMm + p.sizeYMm <= effW,
      );
      const hazmatOk =
        !hasMixedCargo || candidate.every((p) => !p.isHazmat || p.posXMm + p.sizeXMm >= doorZoneStartMm);
      const validMoves =
        withinBounds &&
        hazmatOk &&
        candidate.every((p) => validateUnitMove(p, candidate, container, rule, repack, opts.crossPalletSupport).ok);
      if (validMoves) {
        const oldFloorPeak = computePeakRunningFloorLoadKgPerM(
          computeFloorLoadPlacements(balancedPlaced),
          container.innerLengthMm,
        );
        const newFloorPeak = computePeakRunningFloorLoadKgPerM(
          computeFloorLoadPlacements(candidate),
          container.innerLengthMm,
        );
        if (
          newFloorPeak <= Math.max(container.unitLengthLoadKgPerM, oldFloorPeak) + WEIGHT_CMP_EPSILON &&
          computeEcc(candidate) < computeEcc(balancedPlaced)
        ) {
          balancedPlaced = candidate;
        }
      }
    }
  }

  // Step 9: Assign physical loading sequence (supporters before supported, then inside -> out, bottom -> up, heavy -> light)
  const sequenced = sequencePlacementsWithSteps(balancedPlaced);
  sequenced.forEach((p) => {
    if (p.isHazmat) p.braceNote = '危险品靠门区隔离，严禁上方压货';
  });

  return { placements: sequenced, unplaced };
}

/** Full 10-step batch solver generating 3 distinct candidate plans + rule hits + step 10 veto scoring */
export function solveBatch3Candidates(params: {
  taskNo: string;
  orders: KdOrder[];
  units: LoadingUnit[];
  containers: ContainerTypeSpec[];
  strategy: LoadingStrategy;
  rule: SmartPackLoadingRule;
  repack: RepackConfig;
  destRules: OceanDestRule[];
}): LoadingPlanCandidate[] {
  const { taskNo, orders, units, containers, strategy, rule, repack, destRules } = params;
  const primaryOrder = orders[0];
  const orderMap = new Map(orders.map((o) => [o.id, o]));

  const orderAllowsCoLoad = (orderId: string, ctnCode: string): boolean => {
    const ord = orderMap.get(orderId);
    if (!ord) return true;
    const r = resolveOceanDestRuleForContainer({
      containerCode: ctnCode,
      destRules,
      orders: [ord],
      fallbackDestCountry: ord.destCountry,
      fallbackShippingLine: ord.shippingLine,
    });
    return r ? r.allowCoLoad : true;
  };

  // Container mode (F6 D-2): `strategy.containerMode` now participates in candidate container
  // selection. SINGLE locks every candidate to one container type (40HQ when available, else the
  // largest allowed type) and never tail-downgrades; SPECIFIED/MIXED/AUTO honour allowedContainerCodes.
  const allowedContainers =
    strategy.allowedContainerCodes.length > 0
      ? containers.filter((c) => strategy.allowedContainerCodes.includes(c.code))
      : containers;
  const singleMode = strategy.containerMode === 'SINGLE';
  const singlePool = allowedContainers.length > 0 ? allowedContainers : containers;
  const singleContainer =
    singlePool.find((c) => c.code === '40HQ') ??
    [...singlePool].sort((a, b) => b.volumeM3 - a.volumeM3)[0];
  const availContainers = singleMode
    ? singleContainer
      ? [singleContainer]
      : []
    : allowedContainers;

  const findContainer = (code: string) =>
    availContainers.find((c) => c.code === code) ?? availContainers[0] ?? containers[0];

  const runStrategy = (
    idx: 1 | 2 | 3,
    strategyCode: StrategyCode,
    strategyLabel: string,
    preferOrder: string[],
    opts: { samePartPriority: boolean; crossPalletSupport: boolean; preferFlat: boolean; heavyMiddle: boolean; tailDowngrade: boolean },
  ): LoadingPlanCandidate => {
    const traces: RuleTraceEvent[] = [];
    let traceSeq = 1;
    const addTrace = (stepNo: number, ruleNo: number | null, ruleName: string, action: string, result: RuleTraceEvent['result'], containerSeq?: number) => {
      traces.push({ seq: traceSeq++, stepNo, ruleNo, ruleName, containerSeq, action, result });
    };

    addTrace(1, null, '数据预校验', `校验 ${units.length} 个装柜单元齐套与门框通过性`, 'OK');
    addTrace(2, null, 'P2车架内槽钩子', 'P1 阶段无车架对象，直通跳过', 'OK');

    const totalVol = units.reduce((s, u) => s + (u.lengthMm * u.widthMm * u.heightMm) / 1e9, 0);
    const totalKg = units.reduce((s, u) => s + u.grossWeightKg, 0);
    const mainCtn = findContainer(preferOrder[0]);
    const estCount = Math.max(
      1,
      Math.ceil(totalVol / (mainCtn.volumeM3 * (strategy.targetMaxLoadPct / 100))),
      Math.ceil(totalKg / mainCtn.maxPayloadKg),
    );
    addTrace(3, null, '柜数与柜型预估', `主选柜型 ${mainCtn.code}，理论预估柜数 N0 = ${estCount}`, 'OK');

    const solvedContainers: SolvedContainer[] = [];
    let remaining = [...units];
    let seq = 1;

    // Step 4..8 iterative packing across containers
    if (strategy.hazmatMixMode === 'FORBID') {
      const haz = remaining.filter((u) => u.isHazmat);
      const normal = remaining.filter((u) => !u.isHazmat);
      if (haz.length > 0 && normal.length > 0) {
        addTrace(4, 3, '危规独立分柜', `危险品 ${haz.length} 托与普货隔离独立算柜`, 'TRIGGERED');
      }
      remaining = [...normal, ...haz];
    }

    while (remaining.length > 0 && seq <= 20) {
      // Tail downgrade check if remaining fits in 20GP
      const remVol = remaining.reduce((s, u) => s + (u.lengthMm * u.widthMm * u.heightMm) / 1e9, 0);
      const remKg = remaining.reduce((s, u) => s + u.grossWeightKg, 0);
      const c20 = availContainers.find((c) => c.code === '20GP');
      let chosenCtn = mainCtn;
      let tailDowngradedFrom: ContainerTypeSpec | null = null;
      if (
        opts.tailDowngrade &&
        c20 &&
        c20.code !== chosenCtn.code &&
        remVol <= c20.volumeM3 * 0.92 &&
        remKg <= c20.maxPayloadKg &&
        remaining.every((u) => u.lengthMm <= c20.innerLengthMm && u.widthMm <= c20.doorWidthMm && u.heightMm <= c20.doorHeightMm)
      ) {
        chosenCtn = c20;
        tailDowngradedFrom = mainCtn;
      } else if (
        opts.tailDowngrade &&
        preferOrder[1] &&
        seq > 1 &&
        chosenCtn.code !== preferOrder[1] &&
        remVol < chosenCtn.volumeM3 * 0.72
      ) {
        chosenCtn = findContainer(preferOrder[1]);
      }

      const filterPoolForContainer = (basePool: LoadingUnit[], ctnCode: string): LoadingUnit[] => {
        let filtered = basePool;
        if (strategy.hazmatMixMode === 'FORBID') {
          const firstIsHaz = filtered[0].isHazmat;
          filtered = filtered.filter((u) => u.isHazmat === firstIsHaz);
        }
        const leadOrderId = filtered[0]?.orderId;
        if (leadOrderId) {
          if (!strategy.allowOrderMerge || !orderAllowsCoLoad(leadOrderId, ctnCode)) {
            filtered = filtered.filter((u) => u.orderId === leadOrderId);
          } else {
            filtered = filtered.filter(
              (u) => u.orderId === leadOrderId || orderAllowsCoLoad(u.orderId, ctnCode),
            );
          }
        }
        return filtered;
      };

      const pool = filterPoolForContainer(remaining, chosenCtn.code);
      const packRes = packUnitsIntoSingleContainer(pool, chosenCtn, rule, repack, opts);
      if (packRes.placements.length === 0) {
        // Fallback try largest container if smaller couldn't fit a single item
        const largest = [...availContainers].sort((a, b) => b.volumeM3 - a.volumeM3)[0];
        if (largest && largest.code !== chosenCtn.code) {
          const retryPool = filterPoolForContainer(remaining, largest.code);
          const retry = packUnitsIntoSingleContainer(retryPool, largest, rule, repack, opts);
          if (retry.placements.length > 0) {
            chosenCtn = largest;
            tailDowngradedFrom = null;
            packRes.placements = retry.placements;
            packRes.unplaced = retry.unplaced;
          }
        }
      }

      if (packRes.placements.length === 0) break;

      // F6 D-3: a 20GP tail downgrade must itself satisfy hard constraints. Dense cargo that
      // only fits a 20GP by double-stacking can breach FLOOR_LOAD (e.g. 12 pallets at ~800 kg
      // stacked in a 20GP), so re-pack into the main container instead of emitting an
      // infeasible downgraded candidate.
      if (tailDowngradedFrom) {
        const trialDestRule = resolveOceanDestRuleForContainer({
          containerCode: chosenCtn.code,
          destRules,
          orders,
          placements: packRes.placements,
          fallbackOrderId: orders.length === 1 ? primaryOrder.id : null,
          fallbackDestCountry: primaryOrder.destCountry,
          fallbackShippingLine: primaryOrder.shippingLine,
        });
        const trialEval = evaluateContainer(
          packRes.placements,
          chosenCtn,
          rule,
          repack,
          trialDestRule,
          undefined,
          strategy,
        );
        if (getHardConstraintFailures(trialEval.checks).length > 0) {
          const mainPool = filterPoolForContainer(remaining, tailDowngradedFrom.code);
          const mainPack = packUnitsIntoSingleContainer(mainPool, tailDowngradedFrom, rule, repack, opts);
          if (mainPack.placements.length > 0) {
            const fallbackCode = tailDowngradedFrom.code;
            chosenCtn = tailDowngradedFrom;
            tailDowngradedFrom = null;
            packRes.placements = mainPack.placements;
            packRes.unplaced = mainPack.unplaced;
            addTrace(3, null, '尾柜降柜型', `20GP 试装触发硬约束失败，回退主选柜型 ${fallbackCode}`, 'WARN', seq);
          }
        }
        if (tailDowngradedFrom) {
          addTrace(3, null, '尾柜降柜型', `剩余货物 ${remVol.toFixed(1)}m³ / ${Math.round(remKg)}kg 降型为 20GP`, 'TRIGGERED', seq);
        }
      }

      const placedSet = new Set(packRes.placements.map((p) => p.unitId));
      remaining = remaining.filter((u) => !placedSet.has(u.id));

      const containerDestRule = resolveOceanDestRuleForContainer({
        containerCode: chosenCtn.code,
        destRules,
        orders,
        placements: packRes.placements,
        fallbackOrderId: orders.length === 1 ? primaryOrder.id : null,
        fallbackDestCountry: primaryOrder.destCountry,
        fallbackShippingLine: primaryOrder.shippingLine,
      });
      const evalRes = evaluateContainer(
        packRes.placements,
        chosenCtn,
        rule,
        repack,
        containerDestRule,
        undefined,
        strategy,
      );
      if (evalRes.checks.maxEndSharePct > repack.endWeightPassPct) {
        addTrace(8, 13, '轴向配重均衡检测', `两端配重 ${evalRes.checks.maxEndSharePct}%，触发重货居中调整`, 'WARN', seq);
      }
      if (evalRes.hasHazmat) {
        addTrace(8, 12, '危规靠门检测', '危险品已布置在靠门优先查验区且上方无压货', 'OK', seq);
      }
      if (evalRes.checks.braceSuggestions.length > 0) {
        addTrace(8, null, '海运防晃加固预警', evalRes.checks.braceSuggestions[0], 'WARN', seq);
      }

      const ctnOrderIds = Array.from(new Set(packRes.placements.map((p) => p.orderId)));
      const ctnOrderNos = Array.from(new Set(packRes.placements.map((p) => p.orderNo)));
      solvedContainers.push({
        id: `${taskNo}-S${idx}-C${seq}`,
        planId: `${taskNo}-P${idx}`,
        orderId: ctnOrderIds.length === 1 ? ctnOrderIds[0] : null,
        orderNo: ctnOrderNos.join('+'),
        virtualCtnNo: null,
        containerSeq: seq,
        containerCode: chosenCtn.code,
        status: 'WAIT_OP',
        hasHazmat: evalRes.hasHazmat,
        unitCount: packRes.placements.length,
        cargoWeightKg: evalRes.cargoWeightKg,
        volumeLoadPct: evalRes.volumeLoadPct,
        usedVolumeM3: evalRes.usedVolumeM3,
        placements: packRes.placements,
        checks: evalRes.checks,
      });
      seq++;
    }

    // Re-evaluate with cross-container average for tail difference check
    const weightedLoadPct = computeVolumeWeightedLoadPct(solvedContainers, containers);
    for (const c of solvedContainers) {
      const spec = findContainer(c.containerCode);
      const containerDestRule = resolveOceanDestRuleForContainer({
        containerCode: spec.code,
        destRules,
        orders,
        placements: c.placements,
        fallbackOrderId: c.orderId,
        fallbackDestCountry: primaryOrder.destCountry,
        fallbackShippingLine: primaryOrder.shippingLine,
      });
      c.checks = evaluateContainer(
        c.placements,
        spec,
        rule,
        repack,
        containerDestRule,
        weightedLoadPct,
        strategy,
      ).checks;
    }

    const totalTeu = solvedContainers.reduce((s, c) => s + findContainer(c.containerCode).teuFactor, 0);
    const minCtnLoadPct = solvedContainers.length > 0 ? Math.min(...solvedContainers.map((c) => c.volumeLoadPct)) : 0;
    const totalCargoKg = solvedContainers.reduce((s, c) => s + c.cargoWeightKg, 0);

    addTrace(9, null, '生成装载顺序', `已生成 ${solvedContainers.length} 柜由内到外/由下到上作业步骤`, 'OK');

    return {
      id: `${taskNo}-P${idx}`,
      planNo: `SP-${taskNo.slice(-4)}-0${idx}`,
      taskNo,
      orderIds: orders.map((o) => o.id),
      orderNos: orders.map((o) => o.orderNo),
      candidateIdx: idx,
      strategyCode,
      strategyLabel,
      isRecommended: false,
      vetoFlag: false,
      planStatus: 'CANDIDATE',
      brandCode: primaryOrder.brandCode,
      kdMode: primaryOrder.kdMode,
      destCountry: primaryOrder.destCountry,
      totalContainers: solvedContainers.length,
      totalTeu,
      weightedLoadPct,
      minCtnLoadPct,
      totalCargoKg,
      unplacedCount: remaining.length,
      unplacedUnitIds: remaining.map((u) => u.id),
      containers: solvedContainers,
      ruleHits: traces,
      strategySnapshot: strategy,
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
    };
  };

  // F6 D-2: allowTailDowngrade now governs every candidate (including MIN_TEU); SINGLE mode
  // fixes one container type (40HQ when available) and never downgrades a container type.
  const tailDowngradeEnabled = strategy.allowTailDowngrade && !singleMode;
  const preferForMode = (preferOrder: string[]): string[] =>
    singleMode && singleContainer ? [singleContainer.code] : preferOrder;

  const c1 = runStrategy(1, 'MAX_UTIL', '方案 A · 装载率极致优先', preferForMode(['40HQ', '40GP', '20GP']), {
    samePartPriority: false,
    crossPalletSupport: true,
    preferFlat: false,
    heavyMiddle: false,
    tailDowngrade: tailDowngradeEnabled,
  });

  const c2 = runStrategy(2, 'MIN_TEU', '方案 B · 最少柜当量与尾柜降型', preferForMode(['40GP', '40HQ', '20GP']), {
    samePartPriority: strategy.samePartGrouping !== 'NONE',
    crossPalletSupport: strategy.crossPalletSupport,
    preferFlat: false,
    heavyMiddle: true,
    tailDowngrade: tailDowngradeEnabled,
  });

  const c3 = runStrategy(3, 'BALANCED', '方案 C · 均衡易作业优先', preferForMode(['40HQ', '40GP', '20GP']), {
    samePartPriority: true,
    crossPalletSupport: false,
    preferFlat: true,
    heavyMiddle: true,
    tailDowngrade: tailDowngradeEnabled,
  });

  const candidates = [c1, c2, c3];

  // Step 10: Scoring & Veto check
  // Hard-constraint failures (e.g. FLOOR_LOAD=FAIL) make a candidate infeasible for
  // recommendation and field output even when every pallet was placed (R4-P0-3).
  const describeHardFailures = (
    failing: Array<{ container: SolvedContainer; failures: ContainerCheckReport['items'] }>,
  ): string =>
    failing
      .map(
        ({ container, failures }) =>
          `第 ${container.containerSeq} 柜（${container.containerCode}）：${failures
            .map((f) => `${f.code} ${f.label}(${f.actualText}，要求 ${f.thresholdText})`)
            .join('、')}`,
      )
      .join('；');

  const hardFailuresByCandidate = new Map<
    LoadingPlanCandidate,
    Array<{ container: SolvedContainer; failures: ContainerCheckReport['items'] }>
  >();
  for (const c of candidates) {
    const failing = c.containers
      .map((container) => ({ container, failures: getHardConstraintFailures(container.checks) }))
      .filter((entry) => entry.failures.length > 0);
    hardFailuresByCandidate.set(c, failing);
    if (failing.length > 0) {
      c.ruleHits.push({
        seq: c.ruleHits.length + 1,
        stepNo: 10,
        ruleNo: null,
        ruleName: '第10步硬约束否决',
        action: `硬约束失败，不参与推荐与作业输出：${describeHardFailures(failing)}`,
        result: 'TRIGGERED',
      });
    }
  }

  const isFeasibleCandidate = (c: LoadingPlanCandidate): boolean =>
    c.unplacedCount === 0 && (hardFailuresByCandidate.get(c)?.length ?? 0) === 0;

  const feasible = candidates.filter(isFeasibleCandidate);
  const poolForVeto = feasible.length > 0 ? feasible : candidates;
  const minTeu = Math.min(...poolForVeto.map((c) => c.totalTeu));
  const minTeuBestEta = Math.max(...poolForVeto.filter((c) => c.totalTeu === minTeu).map((c) => c.weightedLoadPct));

  for (const c of feasible) {
    if (c.totalTeu - minTeu >= 2 && c.weightedLoadPct - minTeuBestEta < 3) {
      c.vetoFlag = true;
      c.vetoReason = `柜当量多出 ≥2 TEU (${c.totalTeu} vs ${minTeu}) 且装载率提升不足 3pp，触发第10步否决条款`;
      c.ruleHits.push({
        seq: c.ruleHits.length + 1,
        stepNo: 10,
        ruleNo: null,
        ruleName: '第10步否决条款',
        action: c.vetoReason,
        result: 'TRIGGERED',
      });
    }
  }

  const compareCandidates = (a: LoadingPlanCandidate, b: LoadingPlanCandidate): number => {
    if (a.unplacedCount !== b.unplacedCount) return a.unplacedCount - b.unplacedCount;
    if (Math.abs(b.weightedLoadPct - a.weightedLoadPct) > 0.05) return b.weightedLoadPct - a.weightedLoadPct;
    return b.minCtnLoadPct - a.minCtnLoadPct;
  };

  const eligible = feasible.filter((c) => !c.vetoFlag).sort(compareCandidates);
  const winner = eligible[0] ?? [...feasible].sort(compareCandidates)[0];

  if (winner) {
    winner.isRecommended = true;
    winner.ruleHits.push({
      seq: winner.ruleHits.length + 1,
      stepNo: 10,
      ruleNo: null,
      ruleName: '第10步综合评价',
      action: `加权装载率 ${winner.weightedLoadPct}% · 最低柜 ${winner.minCtnLoadPct}% · 当量 ${winner.totalTeu} TEU，设为系统推荐`,
      result: 'OK',
    });
  } else {
    // No feasible candidate: keep every candidate and its diagnostics, and record the
    // explicit no-feasible-plan reason on each candidate.
    for (const c of candidates) {
      const failing = hardFailuresByCandidate.get(c) ?? [];
      const reasons: string[] = [];
      if (c.unplacedCount > 0) reasons.push(`存在 ${c.unplacedCount} 个未装托盘`);
      if (failing.length > 0) reasons.push(describeHardFailures(failing));
      c.ruleHits.push({
        seq: c.ruleHits.length + 1,
        stepNo: 10,
        ruleNo: null,
        ruleName: '第10步综合评价',
        action: `无可行方案：${reasons.join('；') || '没有满足全部约束的候选方案'}`,
        result: 'TRIGGERED',
      });
    }
  }

  return candidates;
}

/** Single-container fast synchronous repack for 3D editor */
export function repackSingleContainer(
  units: LoadingUnit[],
  containerSpec: ContainerTypeSpec,
  rule: SmartPackLoadingRule,
  repack: RepackConfig,
  crossPalletSupport: boolean,
  destRule?: OceanDestRule,
  strategyPolicy?: StrategyPolicySnapshot | null,
): { placements: Placement3D[]; unplaced: LoadingUnit[]; evalResult: ReturnType<typeof evaluateContainer> } {
  const res = packUnitsIntoSingleContainer(units, containerSpec, rule, repack, {
    samePartPriority: true,
    crossPalletSupport,
    preferFlat: rule.flatFirst,
    heavyMiddle: true,
  });
  const evalResult = evaluateContainer(
    res.placements,
    containerSpec,
    rule,
    repack,
    destRule,
    undefined,
    strategyPolicy,
  );
  return { ...res, evalResult };
}

const CSV_FORMULA_PREFIX_RE = /^[ \t]*[=+\-@\t\r]/;

/**
 * Escapes a single CSV cell per RFC-4180 while neutralizing spreadsheet formula triggers.
 * Finite numeric cells are serialized directly so measurements retain numeric fidelity.
 */
export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let text = String(value);
  if (CSV_FORMULA_PREFIX_RE.test(text) || /^[\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function encodeCsvRow(cells: Array<string | number | null | undefined>): string {
  return cells.map((cell) => escapeCsvCell(cell)).join(',');
}

/** Build Excel-compatible UTF-8 BOM CSV with preparation list + loading steps (pure, no DOM). */
export function buildContainerStepsCsv(
  container: SolvedContainer,
  orderNos: string[],
  locale: 'zh' | 'en' = 'zh',
  options: { draftPreview?: boolean } = {},
): { filename: string; content: string } {
  const isEn = locale === 'en';
  const draftPreview = Boolean(options.draftPreview);
  const lines: string[] = [];
  lines.push(
    encodeCsvRow(
      isEn
        ? [
            draftPreview
              ? 'SmartPack Container Loading Guide (DRAFT PREVIEW - NOT A CONSTRUCTION INSTRUCTION)'
              : 'SmartPack Container Loading Guide',
            'Virtual Container:',
            container.virtualCtnNo ?? 'Unselected Draft',
            'Container Type:',
            container.containerCode,
            'Volume Load:',
            `${container.volumeLoadPct}%`,
          ]
        : [
            draftPreview
              ? 'SmartPack 装柜作业指导书（草稿预览·非正式施工指令）'
              : 'SmartPack 装柜作业指导书',
            '虚拟柜号:',
            container.virtualCtnNo ?? '未选定草稿',
            '柜型:',
            container.containerCode,
            '满载率:',
            `${container.volumeLoadPct}%`,
          ],
    ),
  );
  if (draftPreview) {
    lines.push(
      encodeCsvRow([
        isEn
          ? 'Draft preview: unsaved local 3D draft, for review only; not a formal construction instruction'
          : '草稿预览：本文件来自尚未保存至服务端的本地 3D 草稿，仅供核对预览，不作为现场正式施工指令',
      ]),
    );
  }
  lines.push(
    encodeCsvRow(
      isEn
        ? [
            'Orders:',
            orderNos.join(' / '),
            'Cargo Weight (kg):',
            container.cargoWeightKg,
            'VGM Total (kg):',
            container.checks.vgmWeightKg,
            'Assessment:',
            container.checks.triState,
          ]
        : [
            '关联订单:',
            orderNos.join(' / '),
            '货重(kg):',
            container.cargoWeightKg,
            'VGM总重(kg):',
            container.checks.vgmWeightKg,
            '三态评估:',
            container.checks.triState,
          ],
    ),
  );
  lines.push('');
  lines.push(
    encodeCsvRow(
      isEn
        ? [
            'Step',
            'Load Sequence',
            'Pallet Code',
            'Cargo Name',
            'Part Summary',
            'Order No.',
            'X (mm)',
            'Y (mm)',
            'Z (mm)',
            'Placed Dims (L×W×H mm)',
            'Orientation',
            'Layer',
            'Gross Weight (kg)',
            'Bearing Level',
            'Hazmat',
            'Bracing & Handling Note',
          ]
        : [
            '步骤序号',
            '进门顺序',
            '托盘号',
            '货物名称',
            '零件摘要',
            '所属订单',
            'X(mm)',
            'Y(mm)',
            'Z(mm)',
            '放置尺寸(长×宽×高mm)',
            '朝向',
            '层号',
            '毛重(kg)',
            '承重等级',
            '危险品',
            '加固与作业提示',
          ],
    ),
  );
  const orderedPlacements = sequencePlacementsWithSteps(container.placements);
  for (const p of orderedPlacements) {
    const dims = `${p.sizeXMm}×${p.sizeYMm}×${p.sizeZMm}`;
    const orient = isEn
      ? p.rotated90
        ? 'Upright + Yaw 90 deg'
        : 'Upright Default'
      : p.rotated90
        ? '立放+水平旋转90°'
        : '立放默认方向';
    const haz = p.isHazmat
      ? isEn
        ? `Yes (${p.hazmatClass ?? ''})`
        : `是(${p.hazmatClass ?? ''})`
      : isEn
        ? 'No'
        : '否';
    const note =
      p.braceNote ??
      (isEn
        ? p.layerNo === 1
          ? 'Flush tight to front/left wall'
          : 'Verify lower layer support alignment'
        : p.layerNo === 1
          ? '靠左/靠前紧贴摆放'
          : '核对下层支承对中度');
    lines.push(
      encodeCsvRow([
        p.loadStepNo,
        isEn ? `Door Entry #${p.loadStepNo}` : `第 ${p.loadStepNo} 进`,
        p.unitCode,
        p.unitName,
        p.partSummary,
        p.orderNo,
        p.posXMm,
        p.posYMm,
        p.posZMm,
        dims,
        orient,
        isEn ? `Layer ${p.layerNo}` : `第 ${p.layerNo} 层`,
        p.grossWeightKg,
        p.bearingLevel,
        haz,
        note,
      ]),
    );
  }
  if (container.checks.braceSuggestions.length > 0) {
    lines.push('');
    lines.push(
      encodeCsvRow([
        isEn
          ? 'Maritime Bracing & Securing Recommendations'
          : '海运防晃动与安全加固提示',
      ]),
    );
    for (const s of container.checks.braceSuggestions) {
      lines.push(encodeCsvRow([`• ${s}`]));
    }
  }

  return {
    filename: isEn
      ? `SmartPack_${draftPreview ? 'Draft_Preview_' : ''}Loading_Steps_${container.virtualCtnNo ?? container.id}_${container.containerCode}.csv`
      : `SmartPack_${draftPreview ? '草稿预览_' : ''}装柜步骤_${container.virtualCtnNo ?? container.id}_${container.containerCode}.csv`,
    content: '\ufeff' + lines.join('\n'),
  };
}
