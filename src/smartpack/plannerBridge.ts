import { lineIdOfUnit, unitIdOf } from '../domain/geometry';
import { createVehicle } from '../domain/presets';
import { defaultSettings } from '../domain/settings';
import type { CargoLine, Customer, Id, ItemSpec, Orientation, PackagingKind, Placement, Plan, Stop, Vehicle } from '../domain/types';
import { registerSharedConstructionOrder } from '../sim/sequence';
import { evaluateContainer, sequencePlacementsWithSteps, type StrategyPolicySnapshot } from './engine';
import type {
  BearingLevel,
  ContainerTypeSpec,
  KdOrder,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingUnit,
  OceanDestRule,
  Placement3D,
  RepackConfig,
  SolvedContainer,
} from './types';

const BEARING_STOPS: Array<{ level: BearingLevel; stopId: string; custId: string; seq: number; color: string; name: string }> = [
  { level: 'A', stopId: 'stop-A', custId: 'cust-A', seq: 1, color: '#1e40af', name: 'A · 只能放底' },
  { level: 'B', stopId: 'stop-B', custId: 'cust-B', seq: 1, color: '#0284c7', name: 'B · 可放底' },
  { level: 'C', stopId: 'stop-C', custId: 'cust-C', seq: 1, color: '#15803d', name: 'C · 可叠放' },
  { level: 'D', stopId: 'stop-D', custId: 'cust-D', seq: 1, color: '#f59e0b', name: 'D · 必须顶层' },
];

function presetIdForContainer(code: string): string {
  if (code === '20GP') return 'container-20';
  if (code === '40GP') return 'container-40';
  return 'container-40hc';
}

function specForUnit(u: LoadingUnit): ItemSpec {
  const name = u.unitName;
  const lower = `${name} ${u.partSummary}`.toLowerCase();

  let category = 'KD Auto Parts';
  let packaging: PackagingKind = 'eur-pallet';
  let palletHeight = 0.14;
  let fragile = u.bearingLevel === 'D';

  if (u.isHazmat || /电池|batter/.test(lower)) {
    category = 'batteries';
    packaging = 'industrial-pallet';
  } else if (/电驱|发动机|变速箱|motor|engine|gearbox/.test(lower)) {
    category = 'machine motor skid';
    packaging = 'industrial-pallet';
  } else if (/玻璃|天幕|windscreen|glass/.test(lower)) {
    category = 'glass windscreen';
    packaging = 'crate';
    palletHeight = 0.12;
    fragile = true;
  } else if (/副车架|钣金|车门|侧围|翼子板|悬架|crate|housing/.test(lower)) {
    category = 'gearbox housing crate';
    packaging = 'crate';
    palletHeight = 0.12;
  } else if (/仪表台|泡沫|内外饰/.test(lower)) {
    category = 'carton';
    packaging = 'eur-pallet';
    fragile = true;
  }

  return {
    name: `${u.unitCode} · ${u.unitName}`,
    sku: u.unitCode,
    category,
    origin: u.orderNo,
    notes: u.partSummary,
    shape: 'box',
    dims: {
      l: u.lengthMm / 1000,
      w: u.widthMm / 1000,
      h: u.heightMm / 1000,
    },
    weightKg: u.grossWeightKg,
    cogOffset: { x: 0, y: 0, z: 0 },
    packaging,
    palletHeight,
    stackable: u.bearingLevel !== 'D' && !u.isHazmat,
    maxLoadOnTopKg: u.maxLoadOnTopKg ?? (u.bearingLevel === 'A' ? 2200 : u.bearingLevel === 'B' ? 1500 : u.bearingLevel === 'C' ? 900 : 0),
    maxStackLayers: 4,
    fragile,
    keepUpright: !u.allowSideLying,
    rotation: u.allowYaw90 ? 'yaw' : 'none',
    temp: 'ambient',
    isFood: false,
    hazmat: u.isHazmat
      ? {
          unNumber: u.unNumber ?? 'UN3480',
          hazClass: u.hazmatClass ?? '9',
          packingGroup: 'II',
        }
      : undefined,
  };
}

function buildVehicleFromContainer(c: SolvedContainer, spec: ContainerTypeSpec): Vehicle {
  const v = createVehicle(presetIdForContainer(c.containerCode), c.id);
  v.name = `#${c.containerSeq} · ${c.containerCode}${c.virtualCtnNo ? ` (${c.virtualCtnNo})` : ''}`;
  v.cargo = {
    l: spec.innerLengthMm / 1000,
    w: spec.innerWidthMm / 1000,
    h: spec.innerHeightMm / 1000,
  };
  v.door = {
    w: spec.doorWidthMm / 1000,
    h: spec.doorHeightMm / 1000,
  };
  v.payloadKg = spec.maxPayloadKg;
  v.grossLimitKg = spec.maxGrossVgmKg + 6500; // chassis + container VGM
  v.floorKgPerM = spec.unitLengthLoadKgPerM;
  return v;
}

/**
 * R7-P0-3: frozen operational inputs captured when a plan was selected. Stored as an
 * additive key inside `strategySnapshot` (schema unchanged) so browser print/local CSV
 * qualification uses the same frozen specs and rules as the server step CSV export.
 */
export const OPERATIONAL_SNAPSHOT_KEY = 'operationalSnapshot';

export interface OperationalSnapshot {
  schemaVersion: number;
  containerSpecs: ContainerTypeSpec[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  oceanRules?: OceanDestRule[];
  orders?: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  units?: LoadingUnit[];
}

export function readOperationalSnapshot(strategySnapshot: unknown): OperationalSnapshot | null {
  if (!strategySnapshot || typeof strategySnapshot !== 'object') return null;
  const raw = (strategySnapshot as Record<string, unknown>)[OPERATIONAL_SNAPSHOT_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const snapshot = raw as Partial<OperationalSnapshot>;
  if (
    snapshot.schemaVersion !== 1 ||
    !Array.isArray(snapshot.containerSpecs) ||
    !snapshot.loadingRule ||
    !snapshot.repackConfig
  ) {
    return null;
  }
  if (snapshot.oceanRules !== undefined && !Array.isArray(snapshot.oceanRules)) return null;
  if (snapshot.orders !== undefined && !Array.isArray(snapshot.orders)) return null;
  if (snapshot.units !== undefined && !Array.isArray(snapshot.units)) return null;
  return snapshot as OperationalSnapshot;
}

export function isOperationalSelectedPlanStatus(
  plan: Pick<LoadingPlanCandidate, 'planStatus'>,
): boolean {
  return plan.planStatus === 'SELECTED' || plan.planStatus === 'PARTIAL_VOID';
}

export interface ResolvedPlanPlanningInputs {
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  operationalSnapshot: OperationalSnapshot | null;
  /** True when the plan is an operational selected plan and inputs are frozen/synthesized from it. */
  frozen: boolean;
}

function unitFromFrozenPlacement(p: Placement3D, base?: LoadingUnit): LoadingUnit {
  const rotated = Boolean(p.rotated90);
  const lengthMm = rotated ? p.sizeYMm : p.sizeXMm;
  const widthMm = rotated ? p.sizeXMm : p.sizeYMm;
  return {
    id: p.unitId,
    orderId: base?.orderId ?? p.orderId,
    orderNo: base?.orderNo ?? p.orderNo,
    unitCode: base?.unitCode ?? p.unitCode,
    unitName: base?.unitName ?? p.unitName,
    partSummary: base?.partSummary ?? p.partSummary,
    lengthMm,
    widthMm,
    heightMm: p.sizeZMm,
    grossWeightKg: base?.grossWeightKg ?? p.grossWeightKg,
    bearingLevel: base?.bearingLevel ?? p.bearingLevel,
    bearingSource: base?.bearingSource ?? 'MANUAL',
    ...(base?.maxLoadOnTopKg !== undefined || p.maxLoadOnTopKg !== undefined
      ? { maxLoadOnTopKg: base?.maxLoadOnTopKg ?? p.maxLoadOnTopKg }
      : {}),
    allowYaw90: base?.allowYaw90 ?? rotated,
    allowSideLying: base?.allowSideLying ?? false,
    loadPriority: base?.loadPriority ?? 1,
    isHazmat: base?.isHazmat ?? p.isHazmat,
    ...(base?.hazmatClass || p.hazmatClass
      ? { hazmatClass: base?.hazmatClass ?? p.hazmatClass }
      : {}),
    ...(base?.unNumber !== undefined ? { unNumber: base.unNumber } : {}),
    isIrregular: base?.isIrregular ?? false,
    planStatus: base?.planStatus ?? 'PLANNED',
    ...(base?.version !== undefined ? { version: base.version } : {}),
  };
}

/**
 * Legacy selected records captured before `operationalSnapshot` existed have no frozen
 * master-data copy. Synthesize the minimum compatible container envelope purely from the
 * frozen plan placements (never from current master data) so 3D replay uses the frozen
 * pallet/container geometry; formal output stays blocked until explicit revalidation.
 */
function synthesizeSpecFromFrozenContainers(
  code: string,
  containers: SolvedContainer[],
): ContainerTypeSpec {
  let maxX = 0;
  let maxY = 0;
  let maxZ = 0;
  let maxCrossY = 0;
  let maxCrossZ = 0;
  let totalWeight = 0;
  for (const container of containers) {
    if (container.containerCode !== code || container.status === 'VOIDED') continue;
    for (const p of container.placements) {
      maxX = Math.max(maxX, p.posXMm + p.sizeXMm);
      maxY = Math.max(maxY, p.posYMm + p.sizeYMm);
      maxZ = Math.max(maxZ, p.posZMm + p.sizeZMm);
      maxCrossY = Math.max(maxCrossY, p.sizeYMm);
      maxCrossZ = Math.max(maxCrossZ, p.sizeZMm);
      totalWeight += p.grossWeightKg;
    }
  }
  const innerLengthMm = Math.max(1, Math.ceil(maxX));
  const innerWidthMm = Math.max(1, Math.ceil(maxY));
  const innerHeightMm = Math.max(1, Math.ceil(maxZ));
  const maxPayloadKg = Math.max(1, Math.ceil(totalWeight));
  return {
    code,
    name: code,
    teuFactor: code === '20GP' ? 1 : 2,
    innerLengthMm,
    innerWidthMm,
    innerHeightMm,
    doorWidthMm: Math.max(1, Math.ceil(maxCrossY || innerWidthMm)),
    doorHeightMm: Math.max(1, Math.ceil(maxCrossZ || innerHeightMm)),
    volumeM3: Number(((innerLengthMm * innerWidthMm * innerHeightMm) / 1e9).toFixed(3)),
    tareWeightKg: 0,
    maxPayloadKg,
    maxGrossVgmKg: maxPayloadKg,
    unitLengthLoadKgPerM: maxPayloadKg,
    targetLoadMinPct: 0,
    targetLoadMaxPct: 100,
    weightSegments: 3,
    endMaxSharePct: 45,
    cornerCastingMm: 0,
    chassisAxleLimitPctWarn: 100,
  };
}

/**
 * R7-P0-3: selected operational plans must use the exact same frozen container specs and
 * pallet dimensions as print preview / server step CSV. The persisted snapshot wins when
 * present; legacy selected records without a snapshot reconstruct frozen pallet sizes from
 * their stored placements; unselected candidates/drafts keep current master inputs.
 */
export function resolvePlanPlanningInputs(params: {
  plan: Pick<LoadingPlanCandidate, 'planStatus' | 'strategySnapshot'>;
  containers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
}): ResolvedPlanPlanningInputs {
  const { containers, containerSpecs, allUnits, loadingRule, repackConfig } = params;
  if (!isOperationalSelectedPlanStatus(params.plan)) {
    return {
      containerSpecs,
      allUnits,
      loadingRule,
      repackConfig,
      operationalSnapshot: null,
      frozen: false,
    };
  }
  const snapshot = readOperationalSnapshot(params.plan.strategySnapshot);
  const baseUnitById = new Map<string, LoadingUnit>();
  for (const u of snapshot?.units ?? allUnits) baseUnitById.set(u.id, u);

  const unitById = new Map<string, LoadingUnit>();
  for (const container of containers) {
    if (container.status === 'VOIDED') continue;
    for (const p of container.placements) {
      if (!unitById.has(p.unitId)) {
        unitById.set(p.unitId, unitFromFrozenPlacement(p, baseUnitById.get(p.unitId)));
      }
    }
  }
  for (const u of snapshot?.units ?? []) {
    if (!unitById.has(u.id)) unitById.set(u.id, u);
  }
  // Only an explicit legacy record (no snapshot) or a snapshot without units falls back
  // to current store rows for units that never appeared in any frozen placement.
  if (!snapshot?.units) {
    for (const u of allUnits) {
      if (!unitById.has(u.id)) unitById.set(u.id, u);
    }
  }

  const frozenSpecs = snapshot ? [...snapshot.containerSpecs] : [];
  const specByCode = new Set(frozenSpecs.map((s) => s.code));
  for (const code of Array.from(new Set(containers.map((c) => c.containerCode)))) {
    if (!specByCode.has(code)) {
      frozenSpecs.push(synthesizeSpecFromFrozenContainers(code, containers));
      specByCode.add(code);
    }
  }

  return {
    containerSpecs: frozenSpecs.length > 0 ? frozenSpecs : containerSpecs,
    allUnits: Array.from(unitById.values()),
    loadingRule: snapshot?.loadingRule ?? loadingRule,
    repackConfig: snapshot?.repackConfig ?? repackConfig,
    operationalSnapshot: snapshot,
    frozen: true,
  };
}

/** Convert SmartPack plan / container draft + order units into a native cargo-load-planner Plan */
export function smartpackToPlannerPlan(params: {
  plan: LoadingPlanCandidate;
  containers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
}): Plan {
  const { plan, containers } = params;
  // R7-P0-3: selected operational plans resolve the frozen snapshot (or legacy
  // placement-derived frozen geometry), so viewport/replay cannot diverge from print/CSV.
  const resolved = resolvePlanPlanningInputs({
    plan,
    containers,
    containerSpecs: params.containerSpecs,
    allUnits: params.allUnits,
    loadingRule: params.loadingRule,
    repackConfig: params.repackConfig,
  });
  const effectiveContainerSpecs = resolved.containerSpecs;
  const effectiveAllUnits = resolved.allUnits;
  const effectiveLoadingRule = resolved.loadingRule;
  const effectiveRepackConfig = resolved.repackConfig;

  const customers: Customer[] = BEARING_STOPS.map((b) => ({
    id: b.custId,
    name: b.name,
    color: b.color,
  }));

  const stops: Stop[] = BEARING_STOPS.map((b) => ({
    id: b.stopId,
    name: b.name,
    customerId: b.custId,
    sequence: b.seq,
    distanceKm: 0,
  }));

  const vehicles: Vehicle[] = containers.map((c) => {
    const spec = effectiveContainerSpecs.find((s) => s.code === c.containerCode) ?? effectiveContainerSpecs[0];
    return buildVehicleFromContainer(c, spec);
  });

  // Include all units belonging to the plan's orders (placed stay inside containers; unplaced/removed appear on dock staging lanes!)
  const orderSet = new Set(plan.orderIds);
  const relevantUnits = effectiveAllUnits.filter((u) => orderSet.has(u.orderId));

  const lines: CargoLine[] = relevantUnits.map((u) => ({
    id: u.id,
    spec: specForUnit(u),
    quantity: 1,
    contents: u.partSummary,
    stopId: `stop-${u.bearingLevel}`,
    priority: u.isHazmat ? 'urgent' : 'normal',
  }));

  const placements: Record<string, Placement> = {};
  const constructionOrders: Array<{
    vehicleId: Id;
    unitIds: Id[];
    layersByUnitId: Record<Id, number>;
  }> = [];
  for (const c of containers) {
    // Consume the shared support-aware construction order (20 mm contact and
    // 100 mm² overlap boundaries) instead of re-sorting by raw coordinates, so
    // 3D replay matches server CSV, local CSV and print preview. Layers come
    // from the same frozen placements (R7-P0-3).
    const orderedPlacements = sequencePlacementsWithSteps(c.placements);
    const layersByUnitId: Record<Id, number> = {};
    const unitIds = orderedPlacements.map((p) => {
      const uid = unitIdOf(p.unitId, 0);
      layersByUnitId[uid] = p.layerNo;
      return uid;
    });
    constructionOrders.push({ vehicleId: c.id, unitIds, layersByUnitId });
    for (const p of orderedPlacements) {
      const uid = unitIdOf(p.unitId, 0);
      placements[uid] = {
        unitId: uid,
        vehicleId: c.id,
        pos: {
          x: p.posXMm / 1000,
          y: p.posYMm / 1000,
          z: p.posZMm / 1000,
        },
        orient: (p.rotated90 ? 1 : 0) as Orientation,
        pinned: p.pinned,
      };
    }
  }

  const baseSettings = defaultSettings();
  const plannerPlan: Plan = {
    version: 1,
    id: plan.id,
    name: `${plan.planNo} · ${plan.orderNos.join('+')}`,
    meta: {
      date: plan.createdAt.slice(0, 10) || '2026-11-28',
      time: plan.createdAt.slice(11, 16) || '14:00',
      dock: `${plan.brandCode === 'GAC_AION' ? '埃安' : '传祺'} KD 捆包月台`,
      route: `${plan.kdMode} · 目的国 ${plan.destCountry}`,
      returnKm: 0,
      driver: '',
      notes: plan.strategyLabel,
    },
    customers,
    stops,
    lines,
    vehicles,
    placements,
    settings: {
      ...baseSettings,
      units: 'metric',
      supportRatio: effectiveRepackConfig.minSupportRatioPct / 100,
      ceilingClearance: 0.01,
      overlapTolerance: 0.015,
      snapGrid: effectiveLoadingRule.defaultGapMm >= 50 ? 0.05 : 0.025,
    },
  };
  for (const { vehicleId, unitIds, layersByUnitId } of constructionOrders) {
    registerSharedConstructionOrder(plannerPlan, vehicleId, unitIds, layersByUnitId);
  }
  return plannerPlan;
}

/** Extract updated container placements & removed units back from native cargo-load-planner Plan */
export function extractDraftFromPlannerPlan(params: {
  plannerPlan: Plan;
  prevContainers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  destRule?: OceanDestRule;
  strategySnapshot?: StrategyPolicySnapshot | null;
}): {
  containers: SolvedContainer[];
  removedUnits: LoadingUnit[];
} {
  const { plannerPlan, prevContainers, containerSpecs, allUnits, loadingRule, repackConfig, destRule, strategySnapshot } = params;
  const unitMap = new Map(allUnits.map((u) => [u.id, u]));
  const placedUnitIds = new Set<string>();

  const nextContainers: SolvedContainer[] = prevContainers.map((c) => {
    const spec = containerSpecs.find((s) => s.code === c.containerCode) ?? containerSpecs[0];
    const rawPlacements: Placement3D[] = [];

    for (const pl of Object.values(plannerPlan.placements)) {
      if (pl.vehicleId !== c.id) continue;
      const rawUnitId = lineIdOfUnit(pl.unitId);
      const u = unitMap.get(rawUnitId);
      if (!u) continue;
      placedUnitIds.add(u.id);

      const rotated90 = pl.orient === 1 || pl.orient === 3 || pl.orient === 5;
      const sizeXMm = rotated90 ? u.widthMm : u.lengthMm;
      const sizeYMm = rotated90 ? u.lengthMm : u.widthMm;
      const sizeZMm = u.heightMm;

      rawPlacements.push({
        unitId: u.id,
        unitCode: u.unitCode,
        unitName: u.unitName,
        partSummary: u.partSummary,
        orderId: u.orderId,
        orderNo: u.orderNo,
        loadStepNo: 0,
        posXMm: Math.round(pl.pos.x * 1000),
        posYMm: Math.round(pl.pos.y * 1000),
        posZMm: Math.round(pl.pos.z * 1000),
        sizeXMm,
        sizeYMm,
        sizeZMm,
        rotated90,
        layerNo: pl.pos.z < 0.02 ? 1 : pl.pos.z < 1.15 ? 2 : 3,
        grossWeightKg: u.grossWeightKg,
        bearingLevel: u.bearingLevel,
        ...(u.maxLoadOnTopKg !== undefined ? { maxLoadOnTopKg: u.maxLoadOnTopKg } : {}),
        isHazmat: u.isHazmat,
        hazmatClass: u.hazmatClass,
        pinned: pl.pinned,
      });
    }

    // Support-aware construction sequence (R4-P0-2): keep the same order as the
    // server CSV / 3D replay instead of sorting by raw X (which could emit an
    // upper pallet before the supporter it rests on).
    const nextPlacements = sequencePlacementsWithSteps(rawPlacements);
    for (const p of nextPlacements) {
      if (p.isHazmat) p.braceNote = '危险品靠门区隔离，严禁上方压货';
    }

    const evalRes = evaluateContainer(
      nextPlacements,
      spec,
      loadingRule,
      repackConfig,
      destRule,
      undefined,
      strategySnapshot,
    );
    return {
      ...c,
      placements: nextPlacements,
      unitCount: nextPlacements.length,
      ...evalRes,
    };
  });

  // Any line in plannerPlan without a placement is considered removed/unplaced
  const removedUnits: LoadingUnit[] = [];
  for (const line of plannerPlan.lines) {
    if (!placedUnitIds.has(line.id)) {
      const u = unitMap.get(line.id);
      if (u) removedUnits.push(u);
    }
  }

  return { containers: nextContainers, removedUnits };
}
