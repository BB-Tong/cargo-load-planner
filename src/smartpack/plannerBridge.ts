import { lineIdOfUnit, unitIdOf } from '../domain/geometry';
import { createVehicle } from '../domain/presets';
import { defaultSettings } from '../domain/settings';
import type { CargoLine, Customer, Id, ItemSpec, Orientation, PackagingKind, Placement, Plan, Stop, Vehicle } from '../domain/types';
import { registerSharedConstructionOrder } from '../sim/sequence';
import { evaluateContainer, sequencePlacementsBySupport, sequencePlacementsWithSteps, type StrategyPolicySnapshot } from './engine';
import type {
  BearingLevel,
  ContainerTypeSpec,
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

/** Convert SmartPack plan / container draft + order units into a native cargo-load-planner Plan */
export function smartpackToPlannerPlan(params: {
  plan: LoadingPlanCandidate;
  containers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
}): Plan {
  const { plan, containers, containerSpecs, allUnits, loadingRule, repackConfig } = params;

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
    const spec = containerSpecs.find((s) => s.code === c.containerCode) ?? containerSpecs[0];
    return buildVehicleFromContainer(c, spec);
  });

  // Include all units belonging to the plan's orders (placed stay inside containers; unplaced/removed appear on dock staging lanes!)
  const orderSet = new Set(plan.orderIds);
  const relevantUnits = allUnits.filter((u) => orderSet.has(u.orderId));

  const lines: CargoLine[] = relevantUnits.map((u) => ({
    id: u.id,
    spec: specForUnit(u),
    quantity: 1,
    contents: u.partSummary,
    stopId: `stop-${u.bearingLevel}`,
    priority: u.isHazmat ? 'urgent' : 'normal',
  }));

  const placements: Record<string, Placement> = {};
  const constructionOrders: Array<{ vehicleId: Id; unitIds: Id[] }> = [];
  for (const c of containers) {
    // Consume the shared support-aware construction order (20 mm contact and
    // 100 mm² overlap boundaries) instead of re-sorting by raw coordinates, so
    // 3D replay matches server CSV, local CSV and print preview.
    const orderedPlacements = sequencePlacementsBySupport(c.placements);
    constructionOrders.push({
      vehicleId: c.id,
      unitIds: orderedPlacements.map((p) => unitIdOf(p.unitId, 0)),
    });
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
      supportRatio: repackConfig.minSupportRatioPct / 100,
      ceilingClearance: 0.01,
      overlapTolerance: 0.015,
      snapGrid: loadingRule.defaultGapMm >= 50 ? 0.05 : 0.025,
    },
  };
  for (const { vehicleId, unitIds } of constructionOrders) {
    registerSharedConstructionOrder(plannerPlan, vehicleId, unitIds);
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
