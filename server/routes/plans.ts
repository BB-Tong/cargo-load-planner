import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildContainerStepsCsv,
  findDisallowedOrientationPlacements,
  getHardConstraintFailures,
  qualifyPlanInputsAgainstCurrentMaster,
  resolveOceanDestRuleForContainer,
  runPrecheck,
  STALE_PLAN_INPUTS_CODE,
  validateUnitMove,
} from '../../src/smartpack/engine';
import {
  getEffectiveOperationalContainers,
  isEffectiveOperationalContainer,
} from '../../src/smartpack/operationalContainers';
import type {
  BearingLevel,
  ContainerTypeSpec,
  KdMode,
  KdOrder,
  KdOrderItem,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  OceanDestRule,
  OrderPlanStatus,
  PlanStatus,
  RepackConfig,
  RuleTraceEvent,
  SolvedContainer,
  StrategyCode,
} from '../../src/smartpack/types';
import type { ConcreteBrandCode } from '../auth/jwt';
import type { AppEnv } from '../config/env';
import { withTenantTx, type DbClient, type DbPool } from '../db/pool';
import {
  AppHttpError,
  assertBrandAllowed,
  effectiveAllowedBrands,
  type AuthContext,
  type AuthGuards,
} from '../middleware/auth';
import { recordAuditLog } from '../services/audit';
import {
  attachOperationalSnapshot,
  computePlanMetrics,
  qualifyContainerJobOutput,
  readOperationalSnapshot,
  revalidateDraftContainers,
  type PackingRunner,
} from '../services/packingWorker';
import { acquireOrderedOrderLocks } from './orders';
import { acquireMasterDataCommitLock } from './masterData';

const solveSchema = z.object({
  orderIds: z.array(z.string().min(1)).min(1, '请至少选择一个订单'),
  unitIds: z.array(z.string().min(1)).optional(),
  strategy: z.object({
    containerMode: z.enum(['SINGLE', 'MIXED', 'AUTO', 'SPECIFIED']),
    allowedContainerCodes: z.array(z.string().min(1)).min(1),
    targetMaxLoadPct: z.number().min(30).max(100),
    allowTailDowngrade: z.boolean(),
    samePartGrouping: z.enum(['NONE', 'VERTICAL', 'FLAT']),
    allowOrderMerge: z.boolean(),
    hazmatMixMode: z.enum(['ALLOW', 'CONDITIONAL_DOOR', 'FORBID']),
    kitCheck: z.boolean(),
    kitBatchScope: z.enum(['ORDER', 'PROD', 'SHIP']),
    crossPalletSupport: z.boolean(),
    allowIrregularStack: z.boolean(),
  }),
});

const draftPlacementSchema = z.object({
  unitId: z.string().trim().min(1),
  posXMm: z.number().finite(),
  posYMm: z.number().finite(),
  posZMm: z.number().finite(),
  rotated90: z.boolean().optional().default(false),
  pinned: z.boolean().optional(),
  braceNote: z.string().max(256).optional(),
});

const draftContainerSchema = z.object({
  id: z.string().trim().min(1),
  containerCode: z.string().trim().min(1),
  status: z.enum(['WAIT_OP', 'OPERATED', 'VOIDED']).optional(),
  placements: z.array(draftPlacementSchema),
});

const saveDraftSchema = z.object({
  containers: z.array(draftContainerSchema).min(1, '至少需要保留一个集装箱'),
  changeSummary: z.string().trim().max(200).optional(),
  expectedVersion: z.number().int().min(1),
});

const repackContainerSchema = z.object({
  containerId: z.string().min(1),
  containerCode: z.string().min(1).optional(),
  unitIds: z.array(z.string().min(1)),
  expectedVersion: z.number().int().min(1),
});

const expectedVersionSchema = z.object({
  expectedVersion: z.number().int().min(1),
});

const voidContainersSchema = z.object({
  containerIds: z.array(z.string().min(1)).min(1, '请至少选择一个集装箱'),
  expectedVersion: z.number().int().min(1),
});

interface PlanRow {
  id: string;
  plan_no: string;
  task_no: string;
  brand_code: ConcreteBrandCode;
  kd_mode: KdMode;
  dest_country: string;
  order_ids: string[];
  order_nos: string[];
  candidate_idx: 1 | 2 | 3;
  strategy_code: StrategyCode;
  strategy_label: string;
  is_recommended: boolean;
  veto_flag: boolean;
  veto_reason: string | null;
  plan_status: PlanStatus;
  total_containers: number;
  total_teu: number;
  weighted_load_pct: number;
  min_ctn_load_pct: number;
  total_cargo_kg: number;
  unplaced_count: number;
  unplaced_unit_ids: string[];
  containers_json: SolvedContainer[];
  rule_hits_json: RuleTraceEvent[];
  strategy_snapshot_json: LoadingStrategy;
  current_version_no: number;
  version: number;
  created_at: string;
}

// P1-3: version list summaries only need metadata/metrics; the heavy layout snapshot
// columns (containers_json, unplaced_unit_ids) are read exclusively by rollback.
type PlanVersionSummaryRow = Omit<PlanVersionRow, 'containers_json' | 'unplaced_unit_ids'>;

interface PlanVersionRow {
  id: string;
  plan_id: string;
  version_no: number;
  change_type: 'INITIAL_SOLVE' | 'EDIT_3D' | 'REPACK' | 'ROLLBACK' | 'SELECT' | 'VOID';
  change_summary: string;
  metrics_json: {
    totalContainers: number;
    totalTeu: number;
    weightedLoadPct: number;
    minCtnLoadPct: number;
    totalCargoKg: number;
    unplacedCount: number;
  };
  containers_json: SolvedContainer[];
  unplaced_unit_ids: string[];
  created_by_name: string;
  created_at: string;
}

function mapPlanRow(r: PlanRow): LoadingPlanCandidate {
  return {
    id: r.id,
    planNo: r.plan_no,
    taskNo: r.task_no,
    orderIds: r.order_ids,
    orderNos: r.order_nos,
    candidateIdx: r.candidate_idx,
    strategyCode: r.strategy_code,
    strategyLabel: r.strategy_label,
    isRecommended: r.is_recommended,
    vetoFlag: r.veto_flag,
    ...(r.veto_reason ? { vetoReason: r.veto_reason } : {}),
    planStatus: r.plan_status,
    brandCode: r.brand_code,
    kdMode: r.kd_mode,
    destCountry: r.dest_country,
    totalContainers: r.total_containers,
    totalTeu: r.total_teu,
    weightedLoadPct: r.weighted_load_pct,
    minCtnLoadPct: r.min_ctn_load_pct,
    totalCargoKg: r.total_cargo_kg,
    unplacedCount: r.unplaced_count,
    unplacedUnitIds: r.unplaced_unit_ids,
    containers: r.containers_json,
    ruleHits: r.rule_hits_json,
    strategySnapshot: r.strategy_snapshot_json,
    createdAt: r.created_at,
    currentVersionNo: r.current_version_no,
    version: r.version,
  };
}

async function loadMasterContext(client: DbClient, organizationId: string) {
  const [cRes, oRes, rRes, tRes] = await Promise.all([
    client.query<{ spec_json: ContainerTypeSpec }>(
      'SELECT spec_json FROM container_type_specs WHERE organization_id = $1',
      [organizationId],
    ),
    client.query<{ rule_json: OceanDestRule }>(
      'SELECT rule_json FROM ocean_dest_rules WHERE organization_id = $1',
      [organizationId],
    ),
    client.query<{ loading_rule_json: LoadingRuleConfig; repack_config_json: RepackConfig }>(
      'SELECT loading_rule_json, repack_config_json FROM org_rule_configs WHERE organization_id = $1',
      [organizationId],
    ),
    client.query<{
      max_pallets_per_solve: number;
      solve_timeout_sec: number;
      max_plan_versions: number;
    }>(
      'SELECT max_pallets_per_solve, solve_timeout_sec, max_plan_versions FROM system_thresholds WHERE organization_id = $1',
      [organizationId],
    ),
  ]);

  const thresholds = tRes.rows[0] ?? {
    max_pallets_per_solve: 300,
    solve_timeout_sec: 30,
    max_plan_versions: 20,
  };
  const ruleCfg = rRes.rows[0];
  if (!ruleCfg) {
    throw new AppHttpError(500, 'MISSING_RULE_CONFIG', '缺少组织装柜规则配置');
  }

  return {
    containerSpecs: cRes.rows.map((r) => r.spec_json),
    oceanRules: oRes.rows.map((r) => r.rule_json),
    loadingRule: ruleCfg.loading_rule_json,
    repackConfig: ruleCfg.repack_config_json,
    thresholds,
  };
}

async function loadUnitsForOrders(client: DbClient, organizationId: string, orderIds: string[]) {
  const uRes = await client.query<{
    id: string;
    order_id: string;
    order_no: string;
    unit_code: string;
    unit_name: string;
    part_summary: string;
    length_mm: number;
    width_mm: number;
    height_mm: number;
    gross_weight_kg: number;
    bearing_level: BearingLevel;
    bearing_source: 'DERIVED' | 'MANUAL';
    max_load_on_top_kg: number | null;
    allow_yaw_90: boolean;
    allow_side_lying: boolean;
    load_priority: number;
    is_hazmat: boolean;
    hazmat_class: string | null;
    un_number: string | null;
    is_irregular: boolean;
    plan_status: 'UNPLANNED' | 'PLANNED';
    current_plan_id: string | null;
    current_container_id: string | null;
    version: number;
  }>(
    `SELECT id, order_id, order_no, unit_code, unit_name, part_summary,
            length_mm, width_mm, height_mm, gross_weight_kg, bearing_level, bearing_source,
            max_load_on_top_kg, allow_yaw_90, allow_side_lying, load_priority,
            is_hazmat, hazmat_class, un_number, is_irregular, plan_status,
            current_plan_id, current_container_id, version
     FROM loading_units
     WHERE organization_id = $1 AND order_id = ANY($2::text[])
     ORDER BY created_at ASC`,
    [organizationId, orderIds],
  );

  return uRes.rows.map<LoadingUnit>((r) => ({
    id: r.id,
    orderId: r.order_id,
    orderNo: r.order_no,
    unitCode: r.unit_code,
    unitName: r.unit_name,
    partSummary: r.part_summary,
    lengthMm: r.length_mm,
    widthMm: r.width_mm,
    heightMm: r.height_mm,
    grossWeightKg: r.gross_weight_kg,
    bearingLevel: r.bearing_level,
    bearingSource: r.bearing_source,
    ...(r.max_load_on_top_kg !== null ? { maxLoadOnTopKg: r.max_load_on_top_kg } : {}),
    allowYaw90: r.allow_yaw_90,
    allowSideLying: r.allow_side_lying,
    loadPriority: r.load_priority,
    isHazmat: r.is_hazmat,
    ...(r.hazmat_class ? { hazmatClass: r.hazmat_class } : {}),
    ...(r.un_number ? { unNumber: r.un_number } : {}),
    isIrregular: r.is_irregular,
    planStatus: r.plan_status,
    ...(r.current_plan_id ? { currentPlanId: r.current_plan_id } : {}),
    ...(r.current_container_id ? { currentContainerId: r.current_container_id } : {}),
    version: r.version,
  }));
}

async function loadOrdersForPlan(
  client: DbClient,
  organizationId: string,
  orderIds: string[],
  lockRows = false,
): Promise<KdOrder[]> {
  if (orderIds.length === 0) return [];
  const oRes = await client.query<{
    id: string;
    order_no: string;
    order_batch_no: string;
    prod_batch_no: string;
    ship_batch_no: string;
    brand_code: ConcreteBrandCode;
    kd_mode: KdMode;
    dest_country: string;
    dest_country_name: string;
    shipping_line: string;
    vehicle_model: string;
    set_qty: number;
    etd_date: string;
    plan_status: OrderPlanStatus;
    version: number;
  }>(
    `SELECT id, order_no, order_batch_no, prod_batch_no, ship_batch_no, brand_code,
            kd_mode, dest_country, dest_country_name, shipping_line, vehicle_model,
            set_qty, etd_date, plan_status, version
     FROM kd_orders WHERE organization_id = $1 AND id = ANY($2::text[])
     ${lockRows ? 'ORDER BY id FOR UPDATE' : ''}`,
    [organizationId, orderIds],
  );
  return oRes.rows.map((r) => ({
    id: r.id,
    orderNo: r.order_no,
    orderBatchNo: r.order_batch_no,
    prodBatchNo: r.prod_batch_no,
    shipBatchNo: r.ship_batch_no,
    brandCode: r.brand_code,
    kdMode: r.kd_mode,
    destCountry: r.dest_country,
    destCountryName: r.dest_country_name,
    shippingLine: r.shipping_line,
    vehicleModel: r.vehicle_model,
    setQty: r.set_qty,
    etdDate: r.etd_date,
    planStatus: r.plan_status,
    version: r.version,
  }));
}

function sameIds(ids: string[], expected: Set<string>): boolean {
  return ids.length === expected.size && new Set(ids).size === ids.length && ids.every((id) => expected.has(id));
}

function assertOrderParticipation(orderIds: string[], units: LoadingUnit[]): void {
  const participants = new Set(units.map((unit) => unit.orderId));
  if (!orderIds.length || orderIds.some((id) => !participants.has(id))) {
    throw new AppHttpError(400, 'NO_UNITS_TO_SOLVE', '每个所选订单都必须有参与算柜的装柜单元（托盘）');
  }
}

function resolvePlanUnitIds(plan: PlanRow, units: LoadingUnit[]): string[] {
  const ids = Array.from(
    new Set([
      ...plan.containers_json.flatMap((c) => c.placements.map((p) => p.unitId)),
      ...plan.unplaced_unit_ids,
    ]),
  );
  return ids.length > 0 ? ids : units.map((u) => u.id);
}

/**
 * R7-P0-2: the participating pallet scope used by the solve request is persisted
 * alongside the strategy switches inside `strategy_snapshot_json` (same additive
 * JSON payload pattern as `operationalSnapshot`, schema unchanged). Full-batch
 * candidates must keep matching the complete current pallet set of their orders,
 * while explicit `unitIds` candidates are checked against their original set so
 * later additions outside that scope stay valid.
 */
const PARTICIPATION_SCOPE_KEY = 'participationScope';

interface PlanParticipationScope {
  mode: 'FULL_ORDER' | 'EXPLICIT';
  unitIds: string[];
}

function attachParticipationScope(
  strategySnapshot: LoadingStrategy,
  scope: PlanParticipationScope,
): LoadingStrategy {
  return {
    ...strategySnapshot,
    [PARTICIPATION_SCOPE_KEY]: scope,
  } as unknown as LoadingStrategy;
}

function readParticipationScope(strategySnapshot: unknown): PlanParticipationScope | null {
  if (!strategySnapshot || typeof strategySnapshot !== 'object') return null;
  const raw = (strategySnapshot as Record<string, unknown>)[PARTICIPATION_SCOPE_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<PlanParticipationScope>;
  if (
    (candidate.mode !== 'FULL_ORDER' && candidate.mode !== 'EXPLICIT') ||
    !Array.isArray(candidate.unitIds) ||
    !candidate.unitIds.every((id) => typeof id === 'string')
  ) {
    return null;
  }
  return { mode: candidate.mode, unitIds: Array.from(new Set(candidate.unitIds)) };
}

type ParticipationScopeResolution =
  | { status: 'resolved'; scope: PlanParticipationScope; source: 'stored' | 'recovered' }
  | { status: 'unrecoverable'; reason: string };

function deriveRecordedPlanUnitIds(plan: PlanRow): string[] {
  return Array.from(
    new Set([
      ...plan.containers_json.flatMap((c) => c.placements.map((p) => p.unitId)),
      ...plan.unplaced_unit_ids,
    ]),
  );
}

async function loadVerifiedSolveTaskRecord(
  client: DbClient,
  organizationId: string,
  plan: PlanRow,
): Promise<{ strategyJson: unknown; startedAt: Date; finishedAt: Date | null } | null> {
  if (!plan.task_no) return null;
  const res = await client.query<{
    strategy_json: unknown;
    order_ids: string[];
    brand_code: string;
    status: string;
    started_at: Date | string;
    finished_at: Date | string | null;
  }>(
    `SELECT strategy_json, order_ids, brand_code, status, started_at, finished_at
     FROM solve_tasks
     WHERE organization_id = $1 AND task_no = $2
     ORDER BY started_at DESC
     LIMIT 1`,
    [organizationId, plan.task_no],
  );
  const row = res.rows[0];
  if (!row || row.status !== 'COMPLETED') return null;
  if (row.brand_code !== plan.brand_code) return null;
  if (!sameIds(Array.from(new Set(row.order_ids ?? [])), new Set(plan.order_ids))) return null;
  const startedAt = new Date(row.started_at);
  if (Number.isNaN(startedAt.getTime())) return null;
  const finishedAt = row.finished_at ? new Date(row.finished_at) : null;
  if (row.finished_at && Number.isNaN(finishedAt!.getTime())) return null;
  return { strategyJson: row.strategy_json, startedAt, finishedAt };
}

/**
 * R8-P0-3: candidates persisted before `participationScope` existed must not skip the
 * pallet-scope freshness check. Recover the scope from verifiable historical solve
 * records: first the scope stored with the historical solve task itself, then (for
 * older task rows) the recorded layout set cross-checked against current pallet rows
 * by creation time relative to the solve task. If no verifiable evidence exists the
 * candidate cannot be qualified and must be re-solved.
 */
async function resolvePlanParticipationScope(
  client: DbClient,
  organizationId: string,
  plan: PlanRow,
  units: LoadingUnit[],
): Promise<ParticipationScopeResolution> {
  const stored = readParticipationScope(plan.strategy_snapshot_json);
  if (stored) return { status: 'resolved', scope: stored, source: 'stored' };

  const task = await loadVerifiedSolveTaskRecord(client, organizationId, plan);
  if (!task) {
    return { status: 'unrecoverable', reason: 'SOLVE_TASK_RECORD_MISSING' };
  }

  // Preferred historical record: the scope captured with the solve request itself.
  const recordedTaskScope = readParticipationScope(task.strategyJson);
  if (recordedTaskScope) {
    return { status: 'resolved', scope: recordedTaskScope, source: 'recovered' };
  }

  const recordedIds = deriveRecordedPlanUnitIds(plan);
  if (recordedIds.length === 0) {
    return { status: 'unrecoverable', reason: 'RECORDED_UNITS_MISSING' };
  }
  const recordedSet = new Set(recordedIds);
  const addedUnits = units.filter((unit) => !recordedSet.has(unit.id));
  if (addedUnits.length === 0) {
    // Nothing outside the recorded set exists now; either mode is fresh as-is.
    return {
      status: 'resolved',
      scope: { mode: 'FULL_ORDER', unitIds: recordedIds },
      source: 'recovered',
    };
  }
  if (!task.finishedAt) {
    return { status: 'unrecoverable', reason: 'SOLVE_TASK_TIME_UNKNOWN' };
  }
  const createdRes = await client.query<{ id: string; created_at: Date | string }>(
    `SELECT id, created_at FROM loading_units
     WHERE organization_id = $1 AND id = ANY($2::text[])`,
    [organizationId, addedUnits.map((unit) => unit.id)],
  );
  const createdAtById = new Map(
    createdRes.rows.map((row) => [row.id, new Date(row.created_at).getTime()]),
  );
  if (addedUnits.some((unit) => !Number.isFinite(createdAtById.get(unit.id)))) {
    return { status: 'unrecoverable', reason: 'UNIT_CREATION_TIME_MISSING' };
  }
  const startedAtMs = task.startedAt.getTime();
  const finishedAtMs = task.finishedAt.getTime();
  let skippedBeforeSolve = false;
  let createdDuringSolve = false;
  for (const unit of addedUnits) {
    const createdMs = createdAtById.get(unit.id)!;
    if (createdMs <= startedAtMs) {
      skippedBeforeSolve = true;
    } else if (createdMs <= finishedAtMs) {
      createdDuringSolve = true;
    }
  }
  // A current pallet that existed before the solve and was omitted proves explicit selection.
  if (skippedBeforeSolve) {
    return {
      status: 'resolved',
      scope: { mode: 'EXPLICIT', unitIds: recordedIds },
      source: 'recovered',
    };
  }
  if (createdDuringSolve) {
    return { status: 'unrecoverable', reason: 'UNIT_CREATION_DURING_SOLVE' };
  }
  // Every unit outside the recorded set appeared after the solve finished: the recorded
  // set was the full order scope at solve time, so later additions make it stale.
  return {
    status: 'resolved',
    scope: { mode: 'FULL_ORDER', unitIds: recordedIds },
    source: 'recovered',
  };
}

function assertParticipationScopeFresh(
  resolution: ParticipationScopeResolution,
  units: LoadingUnit[],
  stage: '选定' | '导出作业步骤表' | '整单重排',
): PlanParticipationScope {
  if (resolution.status === 'unrecoverable') {
    throw new AppHttpError(
      409,
      'STALE_PLAN_INPUTS',
      `方案输入已过期：缺少参与范围记录且无法从历史算柜记录恢复（${resolution.reason}），请重新算柜后再${stage}`,
      { reason: 'PARTICIPATION_SCOPE_UNRECOVERABLE', cause: resolution.reason },
    );
  }
  const scope = resolution.scope;
  const currentById = new Map(units.map((unit) => [unit.id, unit]));
  const scopedIds = new Set(scope.unitIds);
  const missingUnitIds = scope.unitIds.filter((id) => !currentById.has(id));
  if (scope.mode === 'EXPLICIT') {
    if (missingUnitIds.length > 0) {
      throw new AppHttpError(
        409,
        'STALE_PLAN_INPUTS',
        `方案输入已过期：显式选托中的 ${missingUnitIds.length} 个托盘已不存在或已移出关联订单，请重新算柜后再${stage}`,
        { mode: scope.mode, missingUnitIds },
      );
    }
    return scope;
  }
  const addedUnits = units.filter((unit) => !scopedIds.has(unit.id));
  if (missingUnitIds.length > 0 || addedUnits.length > 0) {
    throw new AppHttpError(
      409,
      'STALE_PLAN_INPUTS',
      `方案输入已过期：订单托盘全集已变更（新增 ${addedUnits.length} 托、移除 ${missingUnitIds.length} 托），请重新算柜后再${stage}`,
      {
        mode: scope.mode,
        addedUnitIds: addedUnits.map((unit) => unit.id),
        addedUnitCodes: addedUnits.map((unit) => unit.unitCode),
        missingUnitIds,
      },
    );
  }
  return scope;
}

type MasterContext = Awaited<ReturnType<typeof loadMasterContext>>;

/**
 * Locale-independent code-unit string order, matching the pure engine's canonical signature
 * key ordering (`src/smartpack/engine.ts:316-320`). `localeCompare` without an explicit
 * collator follows the host default locale, so browser and server hosts can disagree.
 */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => compareCodeUnits(a, b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function masterInputsFingerprint(master: Pick<MasterContext, 'containerSpecs' | 'oceanRules' | 'loadingRule' | 'repackConfig'>): string {
  return canonicalJson({
    containerSpecs: [...master.containerSpecs].sort((a, b) => compareCodeUnits(a.code, b.code)),
    oceanRules: [...master.oceanRules].sort((a, b) => compareCodeUnits(String(a.id), String(b.id))),
    loadingRule: master.loadingRule,
    repackConfig: master.repackConfig,
  });
}

function unitSolverSnapshot(unit: LoadingUnit): Record<string, unknown> {
  return {
    id: unit.id,
    orderId: unit.orderId,
    orderNo: unit.orderNo,
    unitCode: unit.unitCode,
    unitName: unit.unitName,
    partSummary: unit.partSummary,
    lengthMm: unit.lengthMm,
    widthMm: unit.widthMm,
    heightMm: unit.heightMm,
    grossWeightKg: unit.grossWeightKg,
    bearingLevel: unit.bearingLevel,
    maxLoadOnTopKg: unit.maxLoadOnTopKg ?? null,
    allowYaw90: unit.allowYaw90,
    allowSideLying: unit.allowSideLying,
    loadPriority: unit.loadPriority,
    isHazmat: unit.isHazmat,
    hazmatClass: unit.hazmatClass ?? null,
    unNumber: unit.unNumber ?? null,
    isIrregular: unit.isIrregular,
    version: unit.version ?? null,
  };
}

function orderSolverSnapshot(order: KdOrder): Record<string, unknown> {
  return {
    id: order.id,
    orderNo: order.orderNo,
    brandCode: order.brandCode,
    kdMode: order.kdMode,
    destCountry: order.destCountry,
    shippingLine: order.shippingLine,
    version: order.version ?? null,
  };
}

function assertMasterInputsUnchanged(
  original: Pick<MasterContext, 'containerSpecs' | 'oceanRules' | 'loadingRule' | 'repackConfig'>,
  latest: Pick<MasterContext, 'containerSpecs' | 'oceanRules' | 'loadingRule' | 'repackConfig'>,
  stage: string,
): void {
  if (masterInputsFingerprint(original) !== masterInputsFingerprint(latest)) {
    throw new AppHttpError(
      409,
      'OPTIMISTIC_LOCK_CONFLICT',
      `航线或装柜规则输入在${stage}期间已被修改，请重新算柜`,
    );
  }
}

function assertOrderSolverInputsUnchanged(
  originalOrders: KdOrder[],
  latestOrders: KdOrder[],
  stage: string,
): void {
  const latestById = new Map(latestOrders.map((order) => [order.id, order]));
  for (const original of originalOrders) {
    const latest = latestById.get(original.id);
    if (
      !latest ||
      canonicalJson(orderSolverSnapshot(original)) !== canonicalJson(orderSolverSnapshot(latest))
    ) {
      throw new AppHttpError(
        409,
        'OPTIMISTIC_LOCK_CONFLICT',
        `订单信息在${stage}期间已被他人更新，请刷新后重试`,
      );
    }
  }
}

function assertParticipatingUnitsUnchanged(
  originalUnits: LoadingUnit[],
  latestUnits: LoadingUnit[],
  stage: string,
  options: { requireSameSet?: boolean } = {},
): void {
  const latestById = new Map(latestUnits.map((unit) => [unit.id, unit]));
  for (const original of originalUnits) {
    const latest = latestById.get(original.id);
    if (
      !latest ||
      canonicalJson(unitSolverSnapshot(original)) !== canonicalJson(unitSolverSnapshot(latest))
    ) {
      throw new AppHttpError(
        409,
        'OPTIMISTIC_LOCK_CONFLICT',
        `参与${stage}的托盘 ${original.unitCode} 已被修改，请重新算柜`,
      );
    }
  }
  // R6-P0-5: for full-batch operations (no explicit unitIds scope), the participating
  // set must still be identical to the one the worker solved. Check the latest rows
  // rebuilt inside the commit transaction so a pallet added or removed while the worker
  // was running can never be silently omitted from the committed candidate.
  if (options.requireSameSet) {
    const originalIds = new Set(originalUnits.map((unit) => unit.id));
    const latestIds = new Set(latestUnits.map((unit) => unit.id));
    const added = latestUnits.filter((unit) => !originalIds.has(unit.id));
    const removed = originalUnits.filter((unit) => !latestIds.has(unit.id));
    if (
      added.length > 0 ||
      removed.length > 0 ||
      latestIds.size !== originalIds.size ||
      latestUnits.length !== originalUnits.length
    ) {
      throw new AppHttpError(
        409,
        'OPTIMISTIC_LOCK_CONFLICT',
        `参与${stage}的托盘集合已变更（新增或移除托盘），请重新算柜`,
      );
    }
  }
}

/**
 * R5-P0-4 / R6-P0-1: block step-CSV export for an unselected candidate whose stored
 * snapshot no longer matches current pallet rows or the applicable route / loading-rule
 * inputs (including dynamic bracing notes from `voidBraceWarnMm` / route wood notice,
 * check statuses and the current hard-constraint verdict such as FLOOR_LOAD after a
 * container limit change). Selected (or operational partially voided) plans keep
 * operating from their selected snapshot and skip this guard before reaching this helper.
 */
function assertCandidateInputsFresh(params: {
  plan: PlanRow;
  units: LoadingUnit[];
  master: Pick<MasterContext, 'containerSpecs' | 'oceanRules' | 'loadingRule' | 'repackConfig'>;
  orders: KdOrder[];
  participationScope: ParticipationScopeResolution;
}): void {
  const unitById = new Map(params.units.map((unit) => [unit.id, unit]));
  const effectiveContainers = params.plan.containers_json.filter((c) => c.status !== 'VOIDED');

  // R8-P0-6: never infer orientation permission from derived dimensions alone. A stored
  // rotated90 placement whose pallet row has since revoked allowYaw90 (square pallets keep
  // identical dimensions) must block formal output instead of emitting "Yaw 90 deg".
  const disallowedOrientations = findDisallowedOrientationPlacements(
    effectiveContainers,
    params.units,
  );
  if (disallowedOrientations.length > 0) {
    const primary = disallowedOrientations[0];
    throw new AppHttpError(
      409,
      'STALE_PLAN_INPUTS',
      `方案输入已过期：托盘 ${primary.unitCode} 当前不允许水平旋转 90°，但候选布局仍为旋转朝向，请重新算柜后再导出作业步骤表`,
      {
        containerId: primary.containerId,
        containerSeq: primary.containerSeq,
        unitId: primary.unitId,
        unitCode: primary.unitCode,
        rotated90: true,
        allowYaw90: false,
        mismatches: disallowedOrientations,
      },
    );
  }

  for (const ctn of effectiveContainers) {
    const spec = params.master.containerSpecs.find((s) => s.code === ctn.containerCode);
    if (!spec) {
      throw new AppHttpError(
        409,
        'STALE_PLAN_INPUTS',
        `方案输入已过期：第 ${ctn.containerSeq} 柜柜型 ${ctn.containerCode} 已不存在，请重新算柜`,
        { containerId: ctn.id, containerSeq: ctn.containerSeq },
      );
    }

    for (const placement of ctn.placements) {
      const unit = unitById.get(placement.unitId);
      if (!unit) {
        throw new AppHttpError(
          409,
          'STALE_PLAN_INPUTS',
          `方案输入已过期：托盘 ${placement.unitCode} 已不存在，请重新算柜后再导出作业步骤表`,
          { containerId: ctn.id, unitId: placement.unitId },
        );
      }
      const rotated = Boolean(placement.rotated90);
      const currentSnapshot = {
        unitCode: unit.unitCode,
        orderId: unit.orderId,
        sizeXMm: rotated ? unit.widthMm : unit.lengthMm,
        sizeYMm: rotated ? unit.lengthMm : unit.widthMm,
        sizeZMm: unit.heightMm,
        grossWeightKg: unit.grossWeightKg,
        bearingLevel: unit.bearingLevel,
        maxLoadOnTopKg: unit.maxLoadOnTopKg ?? null,
        isHazmat: unit.isHazmat,
        hazmatClass: unit.hazmatClass ?? null,
      };
      const storedSnapshot = {
        unitCode: placement.unitCode,
        orderId: placement.orderId,
        sizeXMm: placement.sizeXMm,
        sizeYMm: placement.sizeYMm,
        sizeZMm: placement.sizeZMm,
        grossWeightKg: placement.grossWeightKg,
        bearingLevel: placement.bearingLevel,
        maxLoadOnTopKg: placement.maxLoadOnTopKg ?? null,
        isHazmat: placement.isHazmat,
        hazmatClass: placement.hazmatClass ?? null,
      };
      if (canonicalJson(currentSnapshot) !== canonicalJson(storedSnapshot)) {
        throw new AppHttpError(
          409,
          'STALE_PLAN_INPUTS',
          `方案输入已过期：托盘 ${unit.unitCode} 的重量、尺寸或编号等属性已变更，请重新算柜后再导出作业步骤表`,
          {
            containerId: ctn.id,
            containerSeq: ctn.containerSeq,
            unitId: unit.id,
            unitCode: unit.unitCode,
          },
        );
      }
    }
  }

  // R7-P0-2 / R8-P0-3: full-batch candidates must still cover the complete current
  // pallet set of their orders. Legacy candidates without a stored scope recover it
  // from verifiable historical solve records or require a re-solve.
  assertParticipationScopeFresh(params.participationScope, params.units, '导出作业步骤表');

  // R6-P0-1: consume the same pure qualification used by browser print / local step-card
  // output. It re-evaluates each effective container with current master inputs and flags
  // both snapshot drift (brace notes, thresholds, statuses) and current hard failures.
  const inputQualification = qualifyPlanInputsAgainstCurrentMaster({
    containers: effectiveContainers,
    context: {
      containerSpecs: params.master.containerSpecs,
      loadingRule: params.master.loadingRule,
      repackConfig: params.master.repackConfig,
      strategySnapshot: params.plan.strategy_snapshot_json,
      oceanRules: params.master.oceanRules,
      orders: params.orders,
      fallbackDestCountry: params.plan.dest_country,
      weightedLoadPct: params.plan.weighted_load_pct,
    },
  });
  if (inputQualification.stale || inputQualification.blockers.length > 0) {
    const blocker = inputQualification.blockers[0];
    const staleFailures = blocker.failures.filter((f) => f.code === STALE_PLAN_INPUTS_CODE);
    const currentHardFailures = blocker.failures.filter((f) => f.code !== STALE_PLAN_INPUTS_CODE);
    const details = [
      ...staleFailures.map((f) => f.actualText),
      ...currentHardFailures.map(
        (f) => `${f.code}(${f.actualText}，要求 ${f.thresholdText})`,
      ),
    ].join('；');
    throw new AppHttpError(
      409,
      'STALE_PLAN_INPUTS',
      `方案输入已过期：第 ${blocker.containerSeq} 柜适用的航线或装柜规则已变更${details ? `（${details}）` : ''}，请重新算柜后再导出作业步骤表`,
      {
        containerId: blocker.containerId,
        containerSeq: blocker.containerSeq,
        containerCode: blocker.containerCode,
        stale: staleFailures.length > 0,
        staleReasons: staleFailures.map((f) => f.actualText),
        currentHardFailures,
      },
    );
  }
}

export interface PlanOutputEligibilityBlocker {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
}

export interface ContainerJobOutputEligibility {
  eligible: boolean;
  planId: string;
  planNo: string;
  planStatus: PlanStatus;
  containerId: string;
  containerCode: string | null;
  planVersion: number;
  currentVersionNo: number;
  requestedVersion: number | null;
  versionMatch: boolean;
  operationalSelected: boolean;
  blockers: PlanOutputEligibilityBlocker[];
}

/**
 * R8-P0-2: print payload returned together with an eligible verdict so formal printing
 * consumes the same stored container snapshot the server qualified for that plan version.
 */
export interface ContainerJobOutputPrintData {
  planId: string;
  planNo: string;
  planVersion: number;
  orderNos: string[];
  containerId: string;
  container: SolvedContainer;
}

function toEligibilityBlocker(error: AppHttpError): PlanOutputEligibilityBlocker {
  return {
    statusCode: error.statusCode,
    code: error.code,
    message: error.message,
    ...(error.details !== undefined ? { details: error.details } : {}),
  };
}

/**
 * R7-P0-1: single server-side qualification for a plan version's formal job output,
 * shared by the step CSV export route and the browser formal-print gate. It covers the
 * current pallet rows (existence, dimensions, weight, attributes), current container
 * types and current route / loading rule inputs, plus hard constraints, per-pallet
 * physical validation and participating-pallet completeness. Selected operational
 * plans are qualified from their frozen selection snapshot instead of current masters.
 */
async function evaluateContainerJobOutput(params: {
  client: DbClient;
  auth: AuthContext;
  plan: PlanRow;
  containerId: string;
  requestedVersion?: number | null;
}): Promise<{ eligibility: ContainerJobOutputEligibility; container: SolvedContainer | null }> {
  const { client, auth, plan, containerId } = params;
  const requestedVersion = params.requestedVersion ?? null;
  const container = plan.containers_json.find((c) => c.id === containerId) ?? null;
  const eligibility: ContainerJobOutputEligibility = {
    eligible: false,
    planId: plan.id,
    planNo: plan.plan_no,
    planStatus: plan.plan_status,
    containerId,
    containerCode: container?.containerCode ?? null,
    planVersion: plan.version,
    currentVersionNo: plan.current_version_no,
    requestedVersion,
    versionMatch: requestedVersion === null ? true : requestedVersion === plan.version,
    operationalSelected: false,
    blockers: [],
  };

  if (
    auth.role === 'OPERATOR' &&
    !(await isOperationalPlanForOperator(client, auth.organizationId, plan))
  ) {
    throw new AppHttpError(403, 'FORBIDDEN', '现场作业仅可导出已选定方案的有效集装箱作业步骤表');
  }

  if (requestedVersion !== null && requestedVersion !== plan.version) {
    eligibility.blockers = [
      {
        statusCode: 409,
        code: 'PLAN_VERSION_CONFLICT',
        message: '方案版本已更新，请刷新后再输出正式施工指令',
        details: { expectedVersion: requestedVersion, currentVersion: plan.version },
      },
    ];
    return { eligibility, container };
  }

  try {
    if (!container) throw new AppHttpError(404, 'CONTAINER_NOT_FOUND', '未找到目标集装箱');
    if (!isEffectiveOperationalContainer(container)) {
      throw new AppHttpError(409, 'CONTAINER_VOIDED', '已作废集装箱禁止导出装柜作业步骤表');
    }
    if (container.placements.length === 0) {
      throw new AppHttpError(422, 'EMPTY_CONTAINER', '空集装箱无装载托盘，无法导出装柜作业步骤表');
    }
    // R4-P0-3: exclude candidates with hard-constraint failures from job output.
    // Diagnostics stay on the stored plan; only effective (non-voided) containers gate export.
    const failingContainers = getEffectiveOperationalContainers(plan.containers_json)
      .map((effectiveContainer) => ({
        container: effectiveContainer,
        failures: getHardConstraintFailures(effectiveContainer.checks),
      }))
      .filter((entry) => entry.failures.length > 0);
    if (failingContainers.length > 0) {
      const primary =
        failingContainers.find((entry) => entry.container.id === container.id) ?? failingContainers[0];
      const detail = primary.failures
        .map((f) => `${f.label}(${f.actualText}，要求 ${f.thresholdText})`)
        .join('；');
      throw new AppHttpError(
        422,
        'HARD_CONSTRAINT_FAILED',
        `第 ${primary.container.containerSeq} 柜（${primary.container.containerCode}）未通过硬约束校验：${detail}`,
        {
          containerId: primary.container.id,
          containerSeq: primary.container.containerSeq,
          containerCode: primary.container.containerCode,
          failures: primary.failures,
        },
      );
    }
    // R5-P0-2: complete job-output qualification shared with browser print/local CSV.
    // Per-pallet physical validation runs over effective containers (catching dangling
    // pallets after a support is removed) and participating-pallet completeness blocks
    // unplaced candidates, while an operational selected/partially-voided plan keeps
    // permission for its remaining effective containers.
    const operationalSelected =
      plan.plan_status === 'SELECTED' ||
      (plan.plan_status === 'PARTIAL_VOID' &&
        (await planHasOperationalOccupancy(client, auth.organizationId, plan.id)));
    eligibility.operationalSelected = operationalSelected;
    // R6-P0-3: a selected/partially-voided operational plan must build its
    // construction guidance from the inputs frozen at selection, not from the
    // current master data. Explicit disable/revalidate flows are the only way to
    // bring an existing job under new rules.
    const frozenSnapshot = operationalSelected
      ? readOperationalSnapshot(plan.strategy_snapshot_json)
      : null;
    // R7-P0-3: legacy selected records without a frozen snapshot must never silently
    // fall back to current master data. They are blocked until an explicit selection
    // revalidation freezes a verifiable snapshot.
    if (operationalSelected && !frozenSnapshot) {
      throw new AppHttpError(
        409,
        'SELECTION_SNAPSHOT_MISSING',
        '已选定方案缺少冻结的选定快照（旧选定记录），禁止回退当前主数据输出；请先执行选定复验并固化快照',
        {
          planId: plan.id,
          planNo: plan.plan_no,
          revalidationRequired: true,
          revalidatePath: `/api/v1/plans/${plan.id}/revalidate-selection`,
        },
      );
    }
    const [master, planOrders, planUnits] = await Promise.all([
      loadMasterContext(client, auth.organizationId),
      loadOrdersForPlan(client, auth.organizationId, plan.order_ids),
      loadUnitsForOrders(client, auth.organizationId, plan.order_ids),
    ]);
    // R8-P0-3: resolve (or recover from historical solve records) the participating
    // pallet scope before export qualification so completeness cannot be inferred only
    // from the plan's own stored layout records.
    const participationScopeResolution = operationalSelected
      ? null
      : await resolvePlanParticipationScope(client, auth.organizationId, plan, planUnits);
    // R5-P0-2: per-pallet physical validation and participating-pallet completeness.
    // Run before the candidate freshness guard so a dangling pallet or unplaced unit
    // keeps its dedicated physical/unplaced error code.
    // R8-P0-4: for selected / partially-voided operational plans the frozen snapshot's
    // specs, rules and layout are preserved here while container-level hard constraints
    // are re-evaluated with the current algorithm (see qualifyContainerJobOutput).
    qualifyContainerJobOutput({
      containers: plan.containers_json,
      planId: plan.id,
      operationalSelected,
      planUnplacedCount: plan.unplaced_count,
      planUnplacedUnitIds: plan.unplaced_unit_ids,
      units: frozenSnapshot ? frozenSnapshot.units : planUnits,
      containerSpecs: frozenSnapshot ? frozenSnapshot.containerSpecs : master.containerSpecs,
      rule: frozenSnapshot ? frozenSnapshot.loadingRule : master.loadingRule,
      repack: frozenSnapshot ? frozenSnapshot.repackConfig : master.repackConfig,
      strategySnapshot: plan.strategy_snapshot_json,
      oceanRules: frozenSnapshot ? frozenSnapshot.oceanRules : master.oceanRules,
      orders: frozenSnapshot ? frozenSnapshot.orders : planOrders,
      fallbackDestCountry: plan.dest_country,
      ...(participationScopeResolution?.status === 'resolved' &&
      participationScopeResolution.source === 'recovered'
        ? { participationUnitIds: participationScopeResolution.scope.unitIds }
        : {}),
    });
    // R5-P0-4 / R6-P0-1: unselected candidates whose pallet rows or route/rule inputs
    // changed after the snapshot was produced must not emit construction instructions.
    // A selected / operational partially-voided plan keeps operating from its snapshot.
    if (!operationalSelected && participationScopeResolution) {
      assertCandidateInputsFresh({
        plan,
        units: planUnits,
        master,
        orders: planOrders,
        participationScope: participationScopeResolution,
      });
    }
    eligibility.eligible = true;
    return { eligibility, container };
  } catch (error) {
    if (error instanceof AppHttpError) {
      if (error.statusCode === 403 || error.statusCode === 404) throw error;
      eligibility.blockers = [toEligibilityBlocker(error)];
      return { eligibility, container };
    }
    throw error;
  }
}

async function startExclusiveSolveTask(
  client: DbClient,
  params: {
    auth: AuthContext;
    orderIds: string[];
    brandCode: ConcreteBrandCode;
    taskNo: string;
    strategy: LoadingStrategy;
    solveTimeoutSec: number;
  },
): Promise<string> {
  const uniqueOrderIds = Array.from(new Set(params.orderIds));
  await acquireOrderedOrderLocks(client, params.auth.organizationId, uniqueOrderIds);

  const staleSec = Math.max(params.solveTimeoutSec * 2, params.solveTimeoutSec + 30);
  await client.query(
    `UPDATE solve_tasks
     SET status = 'FAILED',
         error_message = '算柜任务超时或进程异常中断，已自动清理释放',
         finished_at = NOW()
     WHERE organization_id = $1
       AND status = 'RUNNING'
       AND order_ids && $2::text[]
       AND started_at < NOW() - ($3::int * INTERVAL '1 second')`,
    [params.auth.organizationId, uniqueOrderIds, staleSec],
  );

  const runningRes = await client.query<{ id: string; task_no: string }>(
    `SELECT id, task_no FROM solve_tasks
     WHERE organization_id = $1 AND status = 'RUNNING' AND order_ids && $2::text[]
     LIMIT 1`,
    [params.auth.organizationId, uniqueOrderIds],
  );
  if (runningRes.rows.length > 0) {
    throw new AppHttpError(
      409,
      'SOLVE_ALREADY_RUNNING',
      `所选订单已有正在执行的算柜任务（${runningRes.rows[0].task_no}），请勿重复提交`,
    );
  }

  const taskRes = await client.query<{ id: string }>(
    `INSERT INTO solve_tasks (
       organization_id, task_no, brand_code, order_ids, status, strategy_json, created_by
     ) VALUES ($1,$2,$3,$4::text[],'RUNNING',$5::jsonb,$6)
     RETURNING id`,
    [
      params.auth.organizationId,
      params.taskNo,
      params.brandCode,
      uniqueOrderIds,
      JSON.stringify(params.strategy),
      params.auth.userId,
    ],
  );
  return taskRes.rows[0].id;
}

async function claimRunningTaskCompletion(
  client: DbClient,
  params: { organizationId: string; taskId: string },
): Promise<void> {
  const res = await client.query<{ id: string }>(
    `UPDATE solve_tasks
     SET status = 'COMPLETED', finished_at = NOW()
     WHERE id = $1 AND organization_id = $2 AND status = 'RUNNING'
     RETURNING id`,
    [params.taskId, params.organizationId],
  );
  if (res.rows.length === 0) {
    throw new AppHttpError(
      409,
      'SOLVE_TASK_SUPERSEDED',
      '当前算柜任务已超龄失效或被新任务接管，结果已放弃',
    );
  }
}

async function markSolveTaskFailed(
  pool: DbPool,
  params: { organizationId: string; taskId: string; isTimeout: boolean; message: string },
): Promise<void> {
  await withTenantTx(pool, params.organizationId, async (client) => {
    await client.query(
      `UPDATE solve_tasks
       SET status = $1, error_message = $2, finished_at = NOW()
       WHERE id = $3 AND organization_id = $4 AND status = 'RUNNING'`,
      [params.isTimeout ? 'TIMEOUT' : 'FAILED', params.message, params.taskId, params.organizationId],
    );
  }).catch(() => {});
}

interface UnitOccupancyRow {
  id: string;
  order_id: string;
  current_plan_id: string | null;
}

async function planHasOperationalOccupancy(
  client: DbClient,
  organizationId: string,
  planId: string,
): Promise<boolean> {
  const res = await client.query<{ has_operational_occupancy: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM loading_units
       WHERE organization_id = $1 AND current_plan_id = $2
     ) AS has_operational_occupancy`,
    [organizationId, planId],
  );
  return Boolean(res.rows[0]?.has_operational_occupancy);
}

/**
 * Operational plans are plans selected for field execution. A partially voided plan
 * keeps operational authorization only while it still owns active occupancy from its
 * original selection; a candidate/unselected plan partially voided later never gains
 * field-execution permission.
 */
async function isOperationalPlanForOperator(
  client: DbClient,
  organizationId: string,
  plan: Pick<PlanRow, 'id' | 'plan_status'>,
): Promise<boolean> {
  if (plan.plan_status === 'SELECTED') return true;
  if (plan.plan_status !== 'PARTIAL_VOID') return false;
  return planHasOperationalOccupancy(client, organizationId, plan.id);
}

function isPlanLockedForEdit(plan: Pick<PlanRow, 'plan_status'>): boolean {
  return (
    plan.plan_status === 'SELECTED' ||
    plan.plan_status === 'PARTIAL_VOID' ||
    plan.plan_status === 'VOIDED'
  );
}

async function loadUnitOccupancyMap(
  client: DbClient,
  organizationId: string,
  orderIds: string[],
): Promise<Map<string, UnitOccupancyRow>> {
  const uniqueOrderIds = Array.from(new Set(orderIds));
  if (uniqueOrderIds.length === 0) return new Map();
  const res = await client.query<UnitOccupancyRow>(
    `SELECT id, order_id, current_plan_id FROM loading_units
     WHERE organization_id = $1 AND order_id = ANY($2::text[])`,
    [organizationId, uniqueOrderIds],
  );
  return new Map(res.rows.map((r) => [r.id, r]));
}

function planHasActiveOccupancyForOrder(
  plan: Pick<PlanRow, 'id' | 'plan_status' | 'order_ids' | 'containers_json'>,
  orderId: string,
  unitById: Map<string, UnitOccupancyRow>,
): boolean {
  if (!plan.order_ids.includes(orderId)) return false;
  if (plan.plan_status === 'SELECTED') return true;
  if (plan.plan_status !== 'PARTIAL_VOID') return false;

  for (const c of plan.containers_json) {
    if (c.status === 'VOIDED') continue;
    for (const p of c.placements) {
      const unit = unitById.get(p.unitId);
      if (unit && unit.order_id === orderId && unit.current_plan_id === plan.id) {
        return true;
      }
    }
  }
  return false;
}

async function reconcileOrdersStatus(
  client: DbClient,
  organizationId: string,
  orderIds: string[],
  actorUserId: string,
): Promise<void> {
  const uniqueOrderIds = Array.from(new Set(orderIds)).sort();
  if (uniqueOrderIds.length === 0) return;

  const plansRes = await client.query<Pick<PlanRow, 'id' | 'plan_status' | 'order_ids' | 'containers_json'>>(
    `SELECT id, plan_status, order_ids, containers_json FROM loading_plans
     WHERE organization_id = $1 AND order_ids && $2::text[]`,
    [organizationId, uniqueOrderIds],
  );
  const unitById = await loadUnitOccupancyMap(client, organizationId, uniqueOrderIds);

  for (const orderId of uniqueOrderIds) {
    const relatedPlans = plansRes.rows.filter((p) => p.order_ids.includes(orderId));
    let targetStatus: OrderPlanStatus = 'UNPLANNED';
    if (relatedPlans.some((p) => planHasActiveOccupancyForOrder(p, orderId, unitById))) {
      targetStatus = 'SELECTED';
    } else if (relatedPlans.some((p) => p.plan_status === 'CANDIDATE')) {
      targetStatus = 'CANDIDATE';
    } else if (relatedPlans.some((p) => p.plan_status === 'VOIDED' || p.plan_status === 'PARTIAL_VOID')) {
      targetStatus = 'VOIDED';
    }

    await client.query(
      `UPDATE kd_orders
       SET plan_status = $1, version = version + 1, updated_by = $2, updated_at = NOW()
       WHERE organization_id = $3 AND id = $4 AND plan_status IS DISTINCT FROM $1`,
      [targetStatus, actorUserId, organizationId, orderId],
    );
  }
}

async function assertOrdersNotSelected(
  client: DbClient,
  organizationId: string,
  orders: Array<Pick<KdOrder, 'id' | 'orderNo' | 'planStatus'>>,
  excludePlanId?: string,
): Promise<void> {
  const selectedOrderNos = orders
    .filter((o) => o.planStatus === 'SELECTED')
    .map((o) => o.orderNo);
  if (selectedOrderNos.length > 0) {
    throw new AppHttpError(
      409,
      'ORDER_ALREADY_SELECTED',
      `订单 ${selectedOrderNos.join('、')} 已选定装柜方案，请先作废原方案后再操作`,
    );
  }

  const orderIds = orders.map((o) => o.id);
  if (orderIds.length === 0) return;

  const existingRes = excludePlanId
    ? await client.query<Pick<PlanRow, 'id' | 'plan_no' | 'plan_status' | 'order_ids' | 'containers_json'>>(
        `SELECT id, plan_no, plan_status, order_ids, containers_json FROM loading_plans
         WHERE organization_id = $1 AND plan_status IN ('SELECTED', 'PARTIAL_VOID') AND order_ids && $2::text[] AND id <> $3`,
        [organizationId, orderIds, excludePlanId],
      )
    : await client.query<Pick<PlanRow, 'id' | 'plan_no' | 'plan_status' | 'order_ids' | 'containers_json'>>(
        `SELECT id, plan_no, plan_status, order_ids, containers_json FROM loading_plans
         WHERE organization_id = $1 AND plan_status IN ('SELECTED', 'PARTIAL_VOID') AND order_ids && $2::text[]`,
        [organizationId, orderIds],
      );

  if (existingRes.rows.length === 0) return;

  const selectedPlan = existingRes.rows.find((p) => p.plan_status === 'SELECTED');
  if (selectedPlan) {
    throw new AppHttpError(
      409,
      'ORDER_ALREADY_SELECTED',
      `所选订单已被方案 ${selectedPlan.plan_no} 选定锁定，禁止重复算柜或选定`,
    );
  }

  const unitById = await loadUnitOccupancyMap(client, organizationId, orderIds);
  const partialBlockingPlan = existingRes.rows.find((p) =>
    orderIds.some((orderId) => planHasActiveOccupancyForOrder(p, orderId, unitById)),
  );
  if (partialBlockingPlan) {
    throw new AppHttpError(
      409,
      'ORDER_ALREADY_SELECTED',
      `所选订单已被方案 ${partialBlockingPlan.plan_no} 选定锁定，禁止重复算柜或选定`,
    );
  }
}

async function appendPlanVersionAndTrim(
  client: DbClient,
  params: {
    auth: AuthContext;
    plan: PlanRow;
    nextVersionNo: number;
    changeType: PlanVersionRow['change_type'];
    changeSummary: string;
    containers: SolvedContainer[];
    metrics: ReturnType<typeof computePlanMetrics>;
    maxVersions: number;
  },
) {
  await client.query(
    `INSERT INTO loading_plan_versions (
       organization_id, plan_id, brand_code, version_no, change_type, change_summary,
       metrics_json, containers_json, unplaced_unit_ids, created_by, created_by_name
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::text[],$10,$11)`,
    [
      params.auth.organizationId,
      params.plan.id,
      params.plan.brand_code,
      params.nextVersionNo,
      params.changeType,
      params.changeSummary,
      JSON.stringify({
        totalContainers: params.metrics.totalContainers,
        totalTeu: params.metrics.totalTeu,
        weightedLoadPct: params.metrics.weightedLoadPct,
        minCtnLoadPct: params.metrics.minCtnLoadPct,
        totalCargoKg: params.metrics.totalCargoKg,
        unplacedCount: params.metrics.unplacedCount,
      }),
      JSON.stringify(params.containers),
      params.metrics.unplacedUnitIds,
      params.auth.userId,
      params.auth.displayName,
    ],
  );

  // P1-2: SELECT snapshots are frozen selection evidence and must survive retention
  // trimming; only non-SELECT versions are eligible for the oldest-first cleanup.
  await client.query(
    `DELETE FROM loading_plan_versions
     WHERE plan_id = $1 AND organization_id = $2
       AND change_type <> 'SELECT'
       AND version_no NOT IN (
         SELECT version_no FROM loading_plan_versions
         WHERE plan_id = $1 AND organization_id = $2
         ORDER BY version_no DESC
         LIMIT $3
       )`,
    [params.plan.id, params.auth.organizationId, params.maxVersions],
  );
}

const PLAN_SELECT_COLS = `
  id, plan_no, task_no, brand_code, kd_mode, dest_country, order_ids, order_nos,
  candidate_idx, strategy_code, strategy_label, is_recommended, veto_flag, veto_reason,
  plan_status, total_containers, total_teu, weighted_load_pct, min_ctn_load_pct,
  total_cargo_kg, unplaced_count, unplaced_unit_ids, containers_json, rule_hits_json,
  strategy_snapshot_json, current_version_no, version, created_at
`;

const VOID_PLANS_MAX_LOCK_ATTEMPTS = 5;

class VoidPlansOrderSetExpandedError extends Error {
  readonly orderIds: string[];

  constructor(orderIds: string[]) {
    super('void-plans affected order set expanded after locking');
    this.name = 'VoidPlansOrderSetExpandedError';
    this.orderIds = orderIds;
  }
}

export function registerPlanRoutes(
  app: FastifyInstance,
  deps: { env: AppEnv; pool: DbPool; guards: AuthGuards; packingRunner: PackingRunner },
): void {
  const { pool, guards, packingRunner } = deps;
  const planWriteGuard = [guards.requireAuth, guards.requireRoles('BIZ_ADMIN', 'LOAD_PLANNER')];

  app.get<{ Querystring: { brandCode?: string } }>(
    '/api/v1/plans',
    { preHandler: [guards.requireAuth] },
    async (req, reply) => {
      const auth = req.auth!;
      const qBrand = req.query?.brandCode;
      let targetBrands: ConcreteBrandCode[];
      if (qBrand && qBrand !== 'ALL') {
        assertBrandAllowed(auth, qBrand);
        targetBrands = [qBrand as ConcreteBrandCode];
      } else {
        targetBrands = effectiveAllowedBrands(auth);
      }

      const plans = await withTenantTx(pool, auth.organizationId, async (client) => {
        const res = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS}
           FROM loading_plans
           WHERE organization_id = $1 AND brand_code = ANY($2::text[])
           ORDER BY created_at DESC, candidate_idx ASC`,
          [auth.organizationId, targetBrands],
        );
        let rows = res.rows;
        if (auth.role === 'OPERATOR') {
          const visibleRows: PlanRow[] = [];
          for (const row of res.rows) {
            if (await isOperationalPlanForOperator(client, auth.organizationId, row)) {
              visibleRows.push(row);
            }
          }
          rows = visibleRows;
        }
        return rows.map((row) => {
          const plan = mapPlanRow(row);
          if (auth.role === 'OPERATOR') {
            plan.containers = getEffectiveOperationalContainers(plan.containers);
          }
          return plan;
        });
      });

      return reply.status(200).send({ plans });
    },
  );

  app.post('/api/v1/plans/solve', { preHandler: planWriteGuard }, async (req, reply) => {
    const auth = req.auth!;
    const body = solveSchema.parse(req.body);
    const uniqueOrderIds = Array.from(new Set(body.orderIds));
    const taskNo = `TASK-${Date.now().toString().slice(-8)}-${crypto.randomBytes(2).toString('hex')}`;

    const prep = await withTenantTx(pool, auth.organizationId, async (client) => {
      await acquireOrderedOrderLocks(client, auth.organizationId, uniqueOrderIds);

      const orders = await loadOrdersForPlan(client, auth.organizationId, uniqueOrderIds, true);
      if (orders.length !== uniqueOrderIds.length) {
        throw new AppHttpError(404, 'ORDER_NOT_FOUND', '部分所选 KD 订单不存在');
      }
      for (const order of orders) assertBrandAllowed(auth, order.brandCode);

      const distinctBrands = new Set(orders.map((o) => o.brandCode));
      if (distinctBrands.size > 1) {
        throw new AppHttpError(
          422,
          'MIXED_BRAND_BATCH_FORBIDDEN',
          `禁止跨品牌混批算柜（当前包含：${[...distinctBrands].sort().join('、')}），请按单一品牌分别算柜`,
        );
      }
      const batchBrand = orders[0].brandCode;

      await assertOrdersNotSelected(client, auth.organizationId, orders);

      const master = await loadMasterContext(client, auth.organizationId);
      const allUnits = await loadUnitsForOrders(client, auth.organizationId, uniqueOrderIds);
      const targetUnits =
        body.unitIds && body.unitIds.length > 0
          ? allUnits.filter((u) => body.unitIds!.includes(u.id))
          : allUnits;
      const hasExplicitUnitScope = Boolean(body.unitIds && body.unitIds.length > 0);

      assertOrderParticipation(uniqueOrderIds, targetUnits);

      if (targetUnits.length > master.thresholds.max_pallets_per_solve) {
        throw new AppHttpError(
          400,
          'PALLET_LIMIT_EXCEEDED',
          `本批待算托盘数（${targetUnits.length} 托）超过系统上限（${master.thresholds.max_pallets_per_solve} 托），请分批算柜`,
        );
      }

      const iRes = await client.query<{
        id: string;
        order_id: string;
        line_no: string;
        part_no: string;
        part_name: string;
        req_qty: number;
        packed_qty: number;
        pallet_no: string | null;
        loading_unit_id: string | null;
        with_rack_flag: boolean;
        bearing_level: BearingLevel;
        is_hazmat: boolean;
        hazmat_class: string | null;
        plan_status: 'UNPLANNED' | 'PLANNED';
      }>(
        `SELECT id, order_id, line_no, part_no, part_name, req_qty, packed_qty,
                pallet_no, loading_unit_id, with_rack_flag, bearing_level,
                is_hazmat, hazmat_class, plan_status
         FROM kd_order_items
         WHERE organization_id = $1 AND order_id = ANY($2::text[])`,
        [auth.organizationId, uniqueOrderIds],
      );

      const orderItems: KdOrderItem[] = iRes.rows.map((r) => ({
        id: r.id,
        orderId: r.order_id,
        lineNo: r.line_no,
        partNo: r.part_no,
        partName: r.part_name,
        reqQty: r.req_qty,
        packedQty: r.packed_qty,
        palletNo: r.pallet_no,
        loadingUnitId: r.loading_unit_id,
        withRackFlag: r.with_rack_flag,
        bearingLevel: r.bearing_level,
        isHazmat: r.is_hazmat,
        ...(r.hazmat_class ? { hazmatClass: r.hazmat_class } : {}),
        planStatus: r.plan_status,
      }));

      const precheck = runPrecheck(
        orders,
        orderItems,
        targetUnits,
        master.containerSpecs,
        body.strategy,
      );
      if (!precheck.ok) {
        throw new AppHttpError(
          422,
          'PRECHECK_FAILED',
          precheck.issues[0]?.reason ?? '步骤 1 齐套校验未通过',
          { issues: precheck.issues },
        );
      }

      const participationScope: PlanParticipationScope = {
        mode: hasExplicitUnitScope ? 'EXPLICIT' : 'FULL_ORDER',
        unitIds: Array.from(new Set(targetUnits.map((unit) => unit.id))).sort(),
      };

      // R8-P0-3: persist the participation scope with the historical solve task record
      // as well as the candidate snapshot so a missing snapshot scope can be recovered.
      const taskId = await startExclusiveSolveTask(client, {
        auth,
        orderIds: uniqueOrderIds,
        brandCode: batchBrand,
        taskNo,
        strategy: attachParticipationScope(body.strategy, participationScope),
        solveTimeoutSec: master.thresholds.solve_timeout_sec,
      });

      return {
        taskId,
        batchBrand,
        orders,
        targetUnits,
        hasExplicitUnitScope,
        participationScope,
        master,
      };
    });

    let savedPlans: LoadingPlanCandidate[];
    try {
      const candidates = await packingRunner.solveBatch3(
        {
          taskNo,
          orders: prep.orders,
          units: prep.targetUnits,
          containers: prep.master.containerSpecs,
          strategy: body.strategy,
          rule: prep.master.loadingRule,
          repack: prep.master.repackConfig,
          destRules: prep.master.oceanRules,
        },
        prep.master.thresholds.solve_timeout_sec * 1000,
      );

      savedPlans = await withTenantTx(pool, auth.organizationId, async (client) => {
        await acquireOrderedOrderLocks(client, auth.organizationId, uniqueOrderIds);
        // R6-P0-5: hold the shared master-data commit lock across the final rule /
        // container-spec recheck and the plan writes so rule updates cannot interleave.
        await acquireMasterDataCommitLock(client, auth.organizationId);
        // 先确认任务仍有写入权。后续任何冲突都会回滚 COMPLETED，再由外层标记 FAILED。
        await claimRunningTaskCompletion(client, {
          organizationId: auth.organizationId,
          taskId: prep.taskId,
        });
        const latestOrders = await loadOrdersForPlan(client, auth.organizationId, uniqueOrderIds, true);
        const originalOrders = new Map(prep.orders.map((order) => [order.id, order]));
        if (
          latestOrders.length !== originalOrders.size ||
          latestOrders.some((order) =>
            order.brandCode !== prep.batchBrand || order.version !== originalOrders.get(order.id)?.version
          )
        ) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '订单信息已被他人更新，请刷新后重试');
        }
        for (const order of latestOrders) assertBrandAllowed(auth, order.brandCode);
        assertOrderSolverInputsUnchanged(prep.orders, latestOrders, '算柜');
        await assertOrdersNotSelected(client, auth.organizationId, latestOrders);
        const latestMaster = await loadMasterContext(client, auth.organizationId);
        assertMasterInputsUnchanged(prep.master, latestMaster, '算柜');
        const latestUnits = await loadUnitsForOrders(client, auth.organizationId, uniqueOrderIds);
        const unitOwners = new Map(latestUnits.map((unit) => [unit.id, unit.orderId]));
        if (prep.targetUnits.some((unit) => unitOwners.get(unit.id) !== unit.orderId)) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '托盘归属已变更，请重新算柜');
        }
        // R5-P0-4 / R6-P0-5: re-check participating pallet row versions and the complete
        // participating set under the order lock so a worker result based on stale rows
        // or missing newly added pallets is discarded. Explicit unitIds keep their
        // original selection-scope validation.
        assertParticipatingUnitsUnchanged(prep.targetUnits, latestUnits, '算柜', {
          requireSameSet: !prep.hasExplicitUnitScope,
        });
        const batchIds = new Set(uniqueOrderIds);
        const targetIds = new Set(prep.targetUnits.map((unit) => unit.id));
        for (const candidate of candidates) {
          const resultIds = [
            ...candidate.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
            ...candidate.unplacedUnitIds,
          ];
          if (
            candidate.brandCode !== prep.batchBrand ||
            !sameIds(candidate.orderIds, batchIds) ||
            !sameIds(resultIds, targetIds)
          ) {
            throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '算柜结果与订单批次不一致，请重新算柜');
          }
        }

        const created: LoadingPlanCandidate[] = [];

        for (const rawPlan of candidates) {
          const scopedPlanId = `${auth.organizationId}:plan-${crypto.randomUUID().slice(0, 8)}`;
          const scopedContainers = rawPlan.containers.map((c) => ({
            ...c,
            id: `${scopedPlanId}-c${c.containerSeq}`,
            planId: scopedPlanId,
          }));

          const strategySnapshot = attachParticipationScope(
            rawPlan.strategySnapshot,
            prep.participationScope,
          );
          const pRes = await client.query<PlanRow>(
            `INSERT INTO loading_plans (
               id, organization_id, plan_no, task_no, brand_code, kd_mode, dest_country,
               order_ids, order_nos, candidate_idx, strategy_code, strategy_label,
               is_recommended, veto_flag, veto_reason, plan_status, total_containers,
               total_teu, weighted_load_pct, min_ctn_load_pct, total_cargo_kg,
               unplaced_count, unplaced_unit_ids, containers_json, rule_hits_json,
               strategy_snapshot_json, current_version_no, created_by, updated_by
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],$9::text[],$10,$11,$12,$13,$14,$15,'CANDIDATE',$16,$17,$18,$19,$20,$21,$22::text[],$23::jsonb,$24::jsonb,$25::jsonb,1,$26,$26)
             RETURNING ${PLAN_SELECT_COLS}`,
            [
              scopedPlanId,
              auth.organizationId,
              rawPlan.planNo,
              taskNo,
              prep.batchBrand,
              rawPlan.kdMode,
              rawPlan.destCountry,
              rawPlan.orderIds,
              rawPlan.orderIds.map((id) => originalOrders.get(id)!.orderNo),
              rawPlan.candidateIdx,
              rawPlan.strategyCode,
              rawPlan.strategyLabel,
              rawPlan.isRecommended,
              rawPlan.vetoFlag,
              rawPlan.vetoReason ?? null,
              rawPlan.totalContainers,
              rawPlan.totalTeu,
              rawPlan.weightedLoadPct,
              rawPlan.minCtnLoadPct,
              rawPlan.totalCargoKg,
              rawPlan.unplacedCount,
              rawPlan.unplacedUnitIds,
              JSON.stringify(scopedContainers),
              JSON.stringify(rawPlan.ruleHits),
              JSON.stringify(strategySnapshot),
              auth.userId,
            ],
          );

          const row = pRes.rows[0];
          await client.query(
            `INSERT INTO loading_plan_versions (
               organization_id, plan_id, brand_code, version_no, change_type, change_summary,
               metrics_json, containers_json, unplaced_unit_ids, created_by, created_by_name
             ) VALUES ($1,$2,$3,1,'INITIAL_SOLVE',$4,$5::jsonb,$6::jsonb,$7::text[],$8,$9)`,
            [
              auth.organizationId,
              scopedPlanId,
              row.brand_code,
              `智能算柜生成候选方案 v1（${row.strategy_label}）`,
              JSON.stringify({
                totalContainers: row.total_containers,
                totalTeu: row.total_teu,
                weightedLoadPct: row.weighted_load_pct,
                minCtnLoadPct: row.min_ctn_load_pct,
                totalCargoKg: row.total_cargo_kg,
                unplacedCount: row.unplaced_count,
              }),
              JSON.stringify(scopedContainers),
              row.unplaced_unit_ids,
              auth.userId,
              auth.displayName,
            ],
          );

          created.push(mapPlanRow(row));
        }

        await client.query(
          `UPDATE kd_orders
           SET plan_status = 'CANDIDATE', version = version + 1, updated_by = $1, updated_at = NOW()
           WHERE organization_id = $2 AND id = ANY($3::text[]) AND plan_status IN ('UNPLANNED', 'VOIDED')`,
          [auth.userId, auth.organizationId, uniqueOrderIds],
        );

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SOLVE_PLANS',
          resourceType: 'SOLVE_TASK',
          resourceId: taskNo,
          summary: `完成算柜任务 ${taskNo}（订单 ${prep.orders.map((o) => o.orderNo).join(',')}，生成 ${created.length} 套候选方案）`,
        });

        return created;
      });
    } catch (err) {
      await markSolveTaskFailed(pool, {
        organizationId: auth.organizationId,
        taskId: prep.taskId,
        isTimeout: err instanceof AppHttpError && err.code === 'SOLVE_TIMEOUT',
        message: err instanceof Error ? err.message : '算柜失败',
      });
      throw err;
    }

    return reply.status(201).send({ taskNo, plans: savedPlans });
  });

  app.put<{ Params: { id: string } }>(
    '/api/v1/plans/:id/draft',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = saveDraftSchema.parse(req.body);

      const saved = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const initialPlan = pRes.rows[0];
        if (!initialPlan) {
          throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        }
        assertBrandAllowed(auth, initialPlan.brand_code);

        await acquireOrderedOrderLocks(client, auth.organizationId, initialPlan.order_ids);
        // R10-P1-2: draft save must reuse the same order -> master-data commit lock ordering
        // as selection and repack commits, so a concurrent container-spec or rule update can
        // never commit between revalidation and the layout write.
        await acquireMasterDataCommitLock(client, auth.organizationId);
        const lockedRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
          [req.params.id, auth.organizationId],
        );
        const plan = lockedRes.rows[0];
        if (!plan) {
          throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        }
        assertBrandAllowed(auth, plan.brand_code);
        if (isPlanLockedForEdit(plan)) {
          throw new AppHttpError(
            409,
            'PLAN_LOCKED',
            `当前方案状态为 ${plan.plan_status}，已锁定只读`,
          );
        }
        if (
          plan.version !== body.expectedVersion ||
          !sameIds(plan.order_ids, new Set(initialPlan.order_ids))
        ) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新最新数据');
        }

        const master = await loadMasterContext(client, auth.organizationId);
        const orders = await loadOrdersForPlan(client, auth.organizationId, plan.order_ids);
        if (orders.length !== plan.order_ids.length) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '部分关联 KD 订单不存在');
        }
        await assertOrdersNotSelected(client, auth.organizationId, orders, plan.id);
        const units = await loadUnitsForOrders(client, auth.organizationId, plan.order_ids);
        const planUnitIds = resolvePlanUnitIds(plan, units);

        const validated = revalidateDraftContainers({
          draftContainers: body.containers,
          existingContainers: plan.containers_json,
          planId: plan.id,
          planUnitIds,
          units,
          containerSpecs: master.containerSpecs,
          rule: master.loadingRule,
          repack: master.repackConfig,
          strategySnapshot: plan.strategy_snapshot_json,
          oceanRules: master.oceanRules,
          orders,
          fallbackDestCountry: plan.dest_country,
        });

        const nextVersionNo = plan.current_version_no + 1;
        const updRes = await client.query<PlanRow>(
          `UPDATE loading_plans
           SET containers_json = $1::jsonb,
               total_containers = $2,
               total_teu = $3,
               weighted_load_pct = $4,
               min_ctn_load_pct = $5,
               total_cargo_kg = $6,
               unplaced_count = $7,
               unplaced_unit_ids = $8::text[],
               current_version_no = $9,
               version = version + 1,
               updated_by = $10,
               updated_at = NOW()
           WHERE id = $11 AND organization_id = $12 AND version = $13
           RETURNING ${PLAN_SELECT_COLS}`,
          [
            JSON.stringify(validated.containers),
            validated.metrics.totalContainers,
            validated.metrics.totalTeu,
            validated.metrics.weightedLoadPct,
            validated.metrics.minCtnLoadPct,
            validated.metrics.totalCargoKg,
            validated.metrics.unplacedCount,
            validated.metrics.unplacedUnitIds,
            nextVersionNo,
            auth.userId,
            plan.id,
            auth.organizationId,
            body.expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新最新数据');
        }

        await appendPlanVersionAndTrim(client, {
          auth,
          plan,
          nextVersionNo,
          changeType: 'EDIT_3D',
          changeSummary: body.changeSummary ?? `3D 精调保存 v${nextVersionNo}`,
          containers: validated.containers,
          metrics: validated.metrics,
          maxVersions: master.thresholds.max_plan_versions,
        });

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SAVE_PLAN_DRAFT',
          resourceType: 'LOADING_PLAN',
          resourceId: plan.id,
          summary: `保存方案 ${plan.plan_no} 3D 精调版本 v${nextVersionNo}`,
        });

        return mapPlanRow(updRes.rows[0]);
      });

      return reply.status(200).send({ plan: saved });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/plans/:id/repack-container',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = repackContainerSchema.parse(req.body);

      const prep = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const plan = pRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        if (isPlanLockedForEdit(plan)) {
          throw new AppHttpError(409, 'PLAN_LOCKED', '已选定、部分作废或已废止方案禁止重排');
        }
        if (plan.version !== body.expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }
        const targetCtn = plan.containers_json.find((c) => c.id === body.containerId);
        if (!targetCtn) {
          throw new AppHttpError(404, 'CONTAINER_NOT_FOUND', '未找到目标集装箱');
        }
        if (targetCtn.status === 'VOIDED') {
          throw new AppHttpError(409, 'CONTAINER_VOIDED', '已作废集装箱禁止重排');
        }
        const master = await loadMasterContext(client, auth.organizationId);
        const ctnCode = body.containerCode ?? targetCtn.containerCode;
        const spec = master.containerSpecs.find((c) => c.code === ctnCode);
        if (!spec) throw new AppHttpError(400, 'INVALID_CONTAINER_CODE', `未知柜型 ${ctnCode}`);
        const orders = await loadOrdersForPlan(client, auth.organizationId, plan.order_ids);
        const units = await loadUnitsForOrders(client, auth.organizationId, plan.order_ids);
        const planUnitIds = resolvePlanUnitIds(plan, units);
        const allowedUnitSet = new Set(planUnitIds);
        const unitMap = new Map(units.map((u) => [u.id, u]));

        const seenReqUnitIds = new Set<string>();
        const targetUnits: LoadingUnit[] = [];
        for (const uid of body.unitIds) {
          if (seenReqUnitIds.has(uid)) {
            throw new AppHttpError(422, 'DUPLICATE_UNIT', `重排请求包含重复托盘 ${uid}`);
          }
          seenReqUnitIds.add(uid);
          const u = unitMap.get(uid);
          if (!u || !allowedUnitSet.has(uid)) {
            throw new AppHttpError(422, 'UNKNOWN_UNIT', `托盘 ${uid} 不属于当前方案`);
          }
          targetUnits.push(u);
        }

        const destRule = resolveOceanDestRuleForContainer({
          containerCode: ctnCode,
          destRules: master.oceanRules,
          orders,
          placements: targetUnits.map((u) => ({ orderId: u.orderId })),
          fallbackOrderId: targetCtn.orderId,
          fallbackDestCountry: plan.dest_country,
        });
        return { plan, targetCtn, ctnCode, spec, orders, units, planUnitIds, targetUnits, master, destRule };
      });

      const strategyPolicy = {
        hazmatMixMode: prep.plan.strategy_snapshot_json.hazmatMixMode,
        allowOrderMerge: prep.plan.strategy_snapshot_json.allowOrderMerge,
      };
      const repackRes = await packingRunner.repackSingle(
        {
          units: prep.targetUnits,
          containerSpec: prep.spec,
          rule: prep.master.loadingRule,
          repack: prep.master.repackConfig,
          crossPalletSupport: prep.plan.strategy_snapshot_json.crossPalletSupport,
          destRule: prep.destRule,
          strategyPolicy,
        },
        prep.master.thresholds.solve_timeout_sec * 1000,
      );

      const placedInTargetSet = new Set(repackRes.placements.map((p) => p.unitId));
      const unitById = new Map(prep.units.map((u) => [u.id, u]));
      const candidateContainers: SolvedContainer[] = [];

      for (const c of prep.plan.containers_json) {
        if (c.id === prep.targetCtn.id) {
          candidateContainers.push({
            ...c,
            containerCode: prep.ctnCode,
            unitCount: repackRes.placements.length,
            cargoWeightKg: repackRes.evalResult.cargoWeightKg,
            usedVolumeM3: repackRes.evalResult.usedVolumeM3,
            volumeLoadPct: repackRes.evalResult.volumeLoadPct,
            hasHazmat: repackRes.evalResult.hasHazmat,
            placements: repackRes.placements,
            checks: repackRes.evalResult.checks,
          });
          continue;
        }
        if (c.status === 'VOIDED') {
          candidateContainers.push(c);
          continue;
        }

        const remainingPlacements = c.placements
          .filter((p) => !placedInTargetSet.has(p.unitId))
          .map((p, idx) => ({ ...p, loadStepNo: idx + 1 }));

        if (remainingPlacements.length === c.placements.length) {
          candidateContainers.push(c);
          continue;
        }

        const otherSpec = prep.master.containerSpecs.find((s) => s.code === c.containerCode);
        if (!otherSpec) {
          throw new AppHttpError(400, 'INVALID_CONTAINER_CODE', `未知柜型 ${c.containerCode}`);
        }

        const needsRepack = remainingPlacements.some(
          (p) =>
            !validateUnitMove(
              p,
              remainingPlacements,
              otherSpec,
              prep.master.loadingRule,
              prep.master.repackConfig,
              prep.plan.strategy_snapshot_json.crossPalletSupport,
            ).ok,
        );

        if (needsRepack) {
          const otherUnits = remainingPlacements
            .map((p) => unitById.get(p.unitId))
            .filter((u): u is LoadingUnit => Boolean(u));
          const otherDestRule = resolveOceanDestRuleForContainer({
            containerCode: otherSpec.code,
            destRules: prep.master.oceanRules,
            orders: prep.orders,
            placements: otherUnits.map((u) => ({ orderId: u.orderId })),
            fallbackOrderId: c.orderId,
            fallbackDestCountry: prep.plan.dest_country,
          });
          const otherRepack = await packingRunner.repackSingle(
            {
              units: otherUnits,
              containerSpec: otherSpec,
              rule: prep.master.loadingRule,
              repack: prep.master.repackConfig,
              crossPalletSupport: prep.plan.strategy_snapshot_json.crossPalletSupport,
              destRule: otherDestRule,
              strategyPolicy,
            },
            prep.master.thresholds.solve_timeout_sec * 1000,
          );
          const repackedIds = new Set(otherRepack.placements.map((p) => p.unitId));
          const droppedPlacements = remainingPlacements.filter((p) => !repackedIds.has(p.unitId));
          const droppedUnitIds = Array.from(
            new Set([
              ...droppedPlacements.map((p) => p.unitId),
              ...otherRepack.unplaced.map((u) => u.id),
            ]),
          );
          if (droppedUnitIds.length > 0) {
            const droppedUnitCodes = droppedUnitIds.map(
              (uid) => unitById.get(uid)?.unitCode ?? uid,
            );
            throw new AppHttpError(
              422,
              'SOURCE_CONTAINER_REPACK_DROPPED_UNITS',
              `移出支撑托盘后，来源第 ${c.containerSeq} 柜剩余托盘（${droppedUnitCodes.join('、')}）无法在柜内重新摆放，已中止跨柜重排`,
              {
                sourceContainerId: c.id,
                sourceContainerSeq: c.containerSeq,
                droppedUnitIds,
                droppedUnitCodes,
              },
            );
          }
          candidateContainers.push({
            ...c,
            unitCount: otherRepack.placements.length,
            cargoWeightKg: otherRepack.evalResult.cargoWeightKg,
            usedVolumeM3: otherRepack.evalResult.usedVolumeM3,
            volumeLoadPct: otherRepack.evalResult.volumeLoadPct,
            hasHazmat: otherRepack.evalResult.hasHazmat,
            placements: otherRepack.placements,
            checks: otherRepack.evalResult.checks,
          });
        } else {
          candidateContainers.push({
            ...c,
            placements: remainingPlacements,
          });
        }
      }

      const validated = revalidateDraftContainers({
        draftContainers: candidateContainers,
        existingContainers: prep.plan.containers_json,
        planId: prep.plan.id,
        planUnitIds: prep.planUnitIds,
        units: prep.units,
        containerSpecs: prep.master.containerSpecs,
        rule: prep.master.loadingRule,
        repack: prep.master.repackConfig,
        strategySnapshot: prep.plan.strategy_snapshot_json,
        oceanRules: prep.master.oceanRules,
        orders: prep.orders,
        fallbackDestCountry: prep.plan.dest_country,
      });

      const updated = await withTenantTx(pool, auth.organizationId, async (client) => {
        // R7-P0-5: reuse the shared order + master-data commit locks and re-verify the
        // pallet rows, container specs and rules under those locks before persisting the
        // single-container repack, so a concurrent weight or master-data update committed
        // while the worker ran can never be written from stale safety inputs.
        await acquireOrderedOrderLocks(client, auth.organizationId, prep.plan.order_ids);
        await acquireMasterDataCommitLock(client, auth.organizationId);
        const lockedRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
          [prep.plan.id, auth.organizationId],
        );
        const lockedPlan = lockedRes.rows[0];
        if (!lockedPlan) {
          throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        }
        if (isPlanLockedForEdit(lockedPlan)) {
          throw new AppHttpError(409, 'PLAN_LOCKED', '已选定、部分作废或已废止方案禁止重排');
        }
        if (lockedPlan.version !== body.expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }
        const latestOrders = await loadOrdersForPlan(
          client,
          auth.organizationId,
          lockedPlan.order_ids,
          true,
        );
        if (latestOrders.length !== lockedPlan.order_ids.length) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '部分关联 KD 订单不存在');
        }
        assertOrderSolverInputsUnchanged(prep.orders, latestOrders, '单柜重排');
        const latestMaster = await loadMasterContext(client, auth.organizationId);
        assertMasterInputsUnchanged(prep.master, latestMaster, '单柜重排');
        const latestUnits = await loadUnitsForOrders(client, auth.organizationId, lockedPlan.order_ids);
        assertParticipatingUnitsUnchanged(prep.units, latestUnits, '单柜重排', {
          requireSameSet: true,
        });

        const nextContainers = validated.containers;
        const metrics = validated.metrics;
        const nextVersionNo = lockedPlan.current_version_no + 1;

        const updRes = await client.query<PlanRow>(
          `UPDATE loading_plans
           SET containers_json = $1::jsonb, total_containers = $2, total_teu = $3,
               weighted_load_pct = $4, min_ctn_load_pct = $5, total_cargo_kg = $6,
               unplaced_count = $7, unplaced_unit_ids = $8::text[],
               current_version_no = $9, version = version + 1, updated_by = $10, updated_at = NOW()
           WHERE id = $11 AND organization_id = $12 AND version = $13
           RETURNING ${PLAN_SELECT_COLS}`,
          [
            JSON.stringify(nextContainers),
            metrics.totalContainers,
            metrics.totalTeu,
            metrics.weightedLoadPct,
            metrics.minCtnLoadPct,
            metrics.totalCargoKg,
            metrics.unplacedCount,
            metrics.unplacedUnitIds,
            nextVersionNo,
            auth.userId,
            lockedPlan.id,
            auth.organizationId,
            body.expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        await appendPlanVersionAndTrim(client, {
          auth,
          plan: lockedPlan,
          nextVersionNo,
          changeType: 'REPACK',
          changeSummary: `单柜重排 #${prep.targetCtn.containerSeq} (${prep.ctnCode})`,
          containers: nextContainers,
          metrics,
          maxVersions: prep.master.thresholds.max_plan_versions,
        });

        return mapPlanRow(updRes.rows[0]);
      });

      return reply.status(200).send({ plan: updated });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/plans/:id/repack-order',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = expectedVersionSchema.parse(req.body);

      const repackTaskNo = `RP-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`;
      const prep = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const initialPlan = pRes.rows[0];
        if (!initialPlan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, initialPlan.brand_code);

        const uniqueOrderIds = Array.from(new Set(initialPlan.order_ids));
        await acquireOrderedOrderLocks(client, auth.organizationId, uniqueOrderIds);

        const lockedPlanRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const plan = lockedPlanRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        if (isPlanLockedForEdit(plan)) {
          throw new AppHttpError(409, 'PLAN_LOCKED', '已选定、部分作废或已废止方案禁止重排');
        }
        if (plan.version !== body.expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }
        const orders = await loadOrdersForPlan(client, auth.organizationId, plan.order_ids);
        if (orders.length !== uniqueOrderIds.length) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '部分关联 KD 订单不存在');
        }
        for (const o of orders) {
          assertBrandAllowed(auth, o.brandCode);
        }
        const distinctBrands = new Set(orders.map((o) => o.brandCode));
        if (distinctBrands.size > 1 || (orders.length > 0 && orders[0].brandCode !== plan.brand_code)) {
          throw new AppHttpError(
            422,
            'MIXED_BRAND_BATCH_FORBIDDEN',
            '禁止跨品牌混批重排，请按单一品牌分别处理',
          );
        }
        await assertOrdersNotSelected(client, auth.organizationId, orders, plan.id);
        const master = await loadMasterContext(client, auth.organizationId);
        const allUnits = await loadUnitsForOrders(client, auth.organizationId, plan.order_ids);
        // R10-P1-1: keep order-level repack inside the plan's original participation scope.
        // Explicit selections keep their original pallet set even if the order gained new
        // pallets; full-order plans take every current pallet of the order and write the
        // refreshed scope back together with the layout and version.
        const participationResolution = await resolvePlanParticipationScope(
          client,
          auth.organizationId,
          plan,
          allUnits,
        );
        let participationScope: PlanParticipationScope;
        let targetUnits: LoadingUnit[];
        if (participationResolution.status === 'unrecoverable') {
          throw new AppHttpError(
            409,
            'STALE_PLAN_INPUTS',
            `方案输入已过期：缺少参与范围记录且无法从历史算柜记录恢复（${participationResolution.reason}），请重新算柜后再整单重排`,
            { reason: 'PARTICIPATION_SCOPE_UNRECOVERABLE', cause: participationResolution.reason },
          );
        }
        if (participationResolution.scope.mode === 'EXPLICIT') {
          participationScope = assertParticipationScopeFresh(
            participationResolution,
            allUnits,
            '整单重排',
          );
          const scopedIds = new Set(participationScope.unitIds);
          targetUnits = allUnits.filter((unit) => scopedIds.has(unit.id));
        } else {
          targetUnits = allUnits;
          participationScope = {
            mode: 'FULL_ORDER',
            unitIds: Array.from(new Set(targetUnits.map((unit) => unit.id))).sort(),
          };
        }
        // Validate the current threshold before allocating a solve task so a rejected
        // repack leaves the plan version and solve_tasks untouched.
        if (targetUnits.length > master.thresholds.max_pallets_per_solve) {
          throw new AppHttpError(
            400,
            'PALLET_LIMIT_EXCEEDED',
            `本批待算托盘数（${targetUnits.length} 托）超过系统上限（${master.thresholds.max_pallets_per_solve} 托），请分批算柜`,
          );
        }
        assertOrderParticipation(plan.order_ids, targetUnits);
        const strategySnapshot = attachParticipationScope(
          plan.strategy_snapshot_json,
          participationScope,
        );
        const taskId = await startExclusiveSolveTask(client, {
          auth,
          orderIds: uniqueOrderIds,
          brandCode: plan.brand_code,
          taskNo: repackTaskNo,
          strategy: strategySnapshot,
          solveTimeoutSec: master.thresholds.solve_timeout_sec,
        });
        return {
          plan,
          uniqueOrderIds,
          orders,
          units: targetUnits,
          master,
          taskId,
          participationScope,
          strategySnapshot,
        };
      });

      let updated: LoadingPlanCandidate;
      try {
        const candidates = await packingRunner.solveBatch3(
          {
            taskNo: prep.plan.task_no,
            orders: prep.orders,
            units: prep.units,
            containers: prep.master.containerSpecs,
            strategy: prep.strategySnapshot,
            rule: prep.master.loadingRule,
            repack: prep.master.repackConfig,
            destRules: prep.master.oceanRules,
          },
          prep.master.thresholds.solve_timeout_sec * 1000,
        );

        const matched =
          candidates.find((c) => c.strategyCode === prep.plan.strategy_code) ?? candidates[0];

        updated = await withTenantTx(pool, auth.organizationId, async (client) => {
          await acquireOrderedOrderLocks(client, auth.organizationId, prep.uniqueOrderIds);
          await acquireMasterDataCommitLock(client, auth.organizationId);
          const latestOrders = await loadOrdersForPlan(
            client,
            auth.organizationId,
            prep.uniqueOrderIds,
            true,
          );
          assertOrderSolverInputsUnchanged(prep.orders, latestOrders, '整单重排');
          await assertOrdersNotSelected(client, auth.organizationId, latestOrders, prep.plan.id);
          await claimRunningTaskCompletion(client, {
            organizationId: auth.organizationId,
            taskId: prep.taskId,
          });
          // R5-P0-4 / R6-P0-5: re-check pallet row versions, the complete participating
          // set and route/rule inputs under the order + master-data commit locks before
          // persisting the repacked layout; stale worker results are discarded and the
          // task is released back to FAILED by the outer catch.
          const latestMaster = await loadMasterContext(client, auth.organizationId);
          assertMasterInputsUnchanged(prep.master, latestMaster, '整单重排');
          const latestUnits = await loadUnitsForOrders(client, auth.organizationId, prep.plan.order_ids);
          assertParticipatingUnitsUnchanged(prep.units, latestUnits, '整单重排', {
            requireSameSet: prep.participationScope.mode === 'FULL_ORDER',
          });
          const expectedResultIds = new Set(prep.units.map((unit) => unit.id));
          const matchedResultIds = matched
            ? [
                ...matched.containers.flatMap((c) => c.placements.map((p) => p.unitId)),
                ...matched.unplacedUnitIds,
              ]
            : [];
          if (!matched || !sameIds(matchedResultIds, expectedResultIds)) {
            throw new AppHttpError(
              409,
              'OPTIMISTIC_LOCK_CONFLICT',
              '整单重排结果与参与托盘范围不一致，请重新算柜',
            );
          }

          const rawContainers = matched.containers.map((c) => ({
            ...c,
            id: `${prep.plan.id}-c${c.containerSeq}`,
            planId: prep.plan.id,
          }));
          const validated = revalidateDraftContainers({
            draftContainers: rawContainers,
            planId: prep.plan.id,
            planUnitIds: prep.units.map((u) => u.id),
            units: prep.units,
            containerSpecs: prep.master.containerSpecs,
            rule: prep.master.loadingRule,
            repack: prep.master.repackConfig,
            strategySnapshot: prep.strategySnapshot,
            oceanRules: prep.master.oceanRules,
            orders: prep.orders,
            fallbackDestCountry: prep.plan.dest_country,
          });
          const nextContainers = validated.containers;
          const metrics = validated.metrics;
          const nextVersionNo = prep.plan.current_version_no + 1;

          const updRes = await client.query<PlanRow>(
            `UPDATE loading_plans
             SET containers_json = $1::jsonb, total_containers = $2, total_teu = $3,
                 weighted_load_pct = $4, min_ctn_load_pct = $5, total_cargo_kg = $6,
                 unplaced_count = $7, unplaced_unit_ids = $8::text[],
                 current_version_no = $9, strategy_snapshot_json = $14::jsonb,
                 version = version + 1, updated_by = $10, updated_at = NOW()
             WHERE id = $11 AND organization_id = $12 AND version = $13
             RETURNING ${PLAN_SELECT_COLS}`,
            [
              JSON.stringify(nextContainers),
              metrics.totalContainers,
              metrics.totalTeu,
              metrics.weightedLoadPct,
              metrics.minCtnLoadPct,
              metrics.totalCargoKg,
              metrics.unplacedCount,
              metrics.unplacedUnitIds,
              nextVersionNo,
              auth.userId,
              prep.plan.id,
              auth.organizationId,
              body.expectedVersion,
              JSON.stringify(prep.strategySnapshot),
            ],
          );
          if (updRes.rows.length === 0) {
            throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
          }
          await appendPlanVersionAndTrim(client, {
            auth,
            plan: prep.plan,
            nextVersionNo,
            changeType: 'REPACK',
            changeSummary: `整单重算重排 v${nextVersionNo}`,
            containers: nextContainers,
            metrics,
            maxVersions: prep.master.thresholds.max_plan_versions,
          });
          return mapPlanRow(updRes.rows[0]);
        });
      } catch (err) {
        await markSolveTaskFailed(pool, {
          organizationId: auth.organizationId,
          taskId: prep.taskId,
          isTimeout: err instanceof AppHttpError && err.code === 'SOLVE_TIMEOUT',
          message: err instanceof Error ? err.message : '整单重排失败',
        });
        throw err;
      }

      return reply.status(200).send({ plan: updated });
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/plans/:id/versions',
    { preHandler: [guards.requireAuth] },
    async (req, reply) => {
      const auth = req.auth!;
      const versions = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const plan = pRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        if (
          auth.role === 'OPERATOR' &&
          !(await isOperationalPlanForOperator(client, auth.organizationId, plan))
        ) {
          throw new AppHttpError(403, 'FORBIDDEN', '现场作业仅可查看已选定方案的历史版本');
        }

        const vRes = await client.query<PlanVersionSummaryRow>(
          `SELECT id, plan_id, version_no, change_type, change_summary, metrics_json,
                  created_by_name, created_at
           FROM loading_plan_versions
           WHERE plan_id = $1 AND organization_id = $2
           ORDER BY version_no DESC`,
          [plan.id, auth.organizationId],
        );
        return vRes.rows.map((v) => ({
          id: v.id,
          planId: v.plan_id,
          versionNo: v.version_no,
          changeType: v.change_type,
          changeSummary: v.change_summary,
          metrics: v.metrics_json,
          createdByName: v.created_by_name,
          createdAt: v.created_at,
        }));
      });

      return reply.status(200).send({ versions });
    },
  );

  app.post<{ Params: { id: string; versionNo: string } }>(
    '/api/v1/plans/:id/versions/:versionNo/rollback',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = expectedVersionSchema.parse(req.body);
      const targetVersionNo = Number(req.params.versionNo);
      if (!Number.isInteger(targetVersionNo) || targetVersionNo < 1) {
        throw new AppHttpError(400, 'INVALID_VERSION_NO', '无效的历史版本号');
      }

      const restoredPlan = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const initialPlan = pRes.rows[0];
        if (!initialPlan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, initialPlan.brand_code);

        await acquireOrderedOrderLocks(client, auth.organizationId, initialPlan.order_ids);
        // R10-P1-2: version rollback reuses the same order -> master-data commit lock
        // ordering as selection and repack commits so changed container specs or rules can
        // never interleave with rollback revalidation and the restored layout write.
        await acquireMasterDataCommitLock(client, auth.organizationId);
        const lockedRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
          [req.params.id, auth.organizationId],
        );
        const plan = lockedRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        if (isPlanLockedForEdit(plan)) {
          throw new AppHttpError(409, 'PLAN_LOCKED', '已选定、部分作废或已废止方案不允许回滚');
        }
        if (
          plan.version !== body.expectedVersion ||
          !sameIds(plan.order_ids, new Set(initialPlan.order_ids))
        ) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        const vRes = await client.query<PlanVersionRow>(
          `SELECT id, plan_id, version_no, change_type, change_summary, metrics_json,
                  containers_json, unplaced_unit_ids, created_by_name, created_at
           FROM loading_plan_versions
           WHERE plan_id = $1 AND organization_id = $2 AND version_no = $3`,
          [plan.id, auth.organizationId, targetVersionNo],
        );
        const snap = vRes.rows[0];
        if (!snap) {
          throw new AppHttpError(404, 'VERSION_NOT_FOUND', `未找到版本 v${targetVersionNo} 快照`);
        }

        const master = await loadMasterContext(client, auth.organizationId);
        const orders = await loadOrdersForPlan(client, auth.organizationId, plan.order_ids);
        if (orders.length !== plan.order_ids.length) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '部分关联 KD 订单不存在');
        }
        await assertOrdersNotSelected(client, auth.organizationId, orders, plan.id);
        const units = await loadUnitsForOrders(client, auth.organizationId, plan.order_ids);
        const snapUnitIds = Array.from(
          new Set([
            ...snap.containers_json.flatMap((c) => c.placements.map((p) => p.unitId)),
            ...snap.unplaced_unit_ids,
          ]),
        );
        const validated = revalidateDraftContainers({
          draftContainers: snap.containers_json,
          planUnitIds: snapUnitIds.length > 0 ? snapUnitIds : resolvePlanUnitIds(plan, units),
          units,
          containerSpecs: master.containerSpecs,
          rule: master.loadingRule,
          repack: master.repackConfig,
          strategySnapshot: plan.strategy_snapshot_json,
          oceanRules: master.oceanRules,
          orders,
          fallbackDestCountry: plan.dest_country,
        });
        const nextVersionNo = plan.current_version_no + 1;
        const metrics = validated.metrics;

        const updRes = await client.query<PlanRow>(
          `UPDATE loading_plans
           SET containers_json = $1::jsonb,
               total_containers = $2,
               total_teu = $3,
               weighted_load_pct = $4,
               min_ctn_load_pct = $5,
               total_cargo_kg = $6,
               unplaced_count = $7,
               unplaced_unit_ids = $8::text[],
               current_version_no = $9,
               version = version + 1,
               updated_by = $10,
               updated_at = NOW()
           WHERE id = $11 AND organization_id = $12 AND version = $13
           RETURNING ${PLAN_SELECT_COLS}`,
          [
            JSON.stringify(validated.containers),
            metrics.totalContainers,
            metrics.totalTeu,
            metrics.weightedLoadPct,
            metrics.minCtnLoadPct,
            metrics.totalCargoKg,
            metrics.unplacedCount,
            metrics.unplacedUnitIds,
            nextVersionNo,
            auth.userId,
            plan.id,
            auth.organizationId,
            body.expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        await appendPlanVersionAndTrim(client, {
          auth,
          plan,
          nextVersionNo,
          changeType: 'ROLLBACK',
          changeSummary: `从历史版本 v${targetVersionNo} 回滚恢复为 v${nextVersionNo}`,
          containers: validated.containers,
          metrics,
          maxVersions: master.thresholds.max_plan_versions,
        });

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'ROLLBACK_PLAN_VERSION',
          resourceType: 'LOADING_PLAN',
          resourceId: plan.id,
          summary: `方案 ${plan.plan_no} 回滚至 v${targetVersionNo}（生成 v${nextVersionNo}）`,
        });

        return mapPlanRow(updRes.rows[0]);
      });

      return reply.status(200).send({ plan: restoredPlan });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/plans/:id/select',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = expectedVersionSchema.parse(req.body);

      const selectedPlan = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const initialPlan = pRes.rows[0];
        if (!initialPlan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, initialPlan.brand_code);
        await acquireOrderedOrderLocks(client, auth.organizationId, initialPlan.order_ids);
        // R7-P0-5: hold the shared master-data commit lock before reading container specs,
        // rules and route inputs, so a concurrent master-data update cannot commit between
        // validation and freezing the operational snapshot at selection time.
        await acquireMasterDataCommitLock(client, auth.organizationId);
        const locked = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
          [req.params.id, auth.organizationId],
        );
        const plan = locked.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        if (plan.plan_status !== 'CANDIDATE') {
          throw new AppHttpError(409, 'INVALID_PLAN_STATUS', '仅候选方案（CANDIDATE）可执行选定');
        }
        if (
          plan.version !== body.expectedVersion ||
          plan.brand_code !== initialPlan.brand_code ||
          !sameIds(plan.order_ids, new Set(initialPlan.order_ids))
        ) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        const orders = await loadOrdersForPlan(client, auth.organizationId, plan.order_ids, true);
        if (orders.length !== plan.order_ids.length) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '部分关联 KD 订单不存在');
        }
        for (const order of orders) {
          assertBrandAllowed(auth, order.brandCode);
          if (order.brandCode !== plan.brand_code) {
            throw new AppHttpError(422, 'MIXED_BRAND_BATCH_FORBIDDEN', '订单品牌与装柜方案不一致，禁止选定');
          }
        }
        await assertOrdersNotSelected(client, auth.organizationId, orders, plan.id);
        const units = await loadUnitsForOrders(client, auth.organizationId, plan.order_ids);
        // R7-P0-2 / R8-P0-3: re-check the persisted or historically recovered participation
        // scope under the order locks so a full-batch candidate can never be selected after
        // a pallet was added/removed, and legacy scope-less candidates are recovered or blocked.
        const participationResolution = await resolvePlanParticipationScope(
          client,
          auth.organizationId,
          plan,
          units,
        );
        const participationScope = assertParticipationScopeFresh(
          participationResolution,
          units,
          '选定',
        );
        const planUnitIds =
          participationResolution.status === 'resolved' &&
          participationResolution.source === 'recovered'
            ? participationScope.unitIds
            : resolvePlanUnitIds(plan, units);
        const participatingIds = new Set(planUnitIds);
        assertOrderParticipation(plan.order_ids, units.filter((u) => participatingIds.has(u.id)));
        const master = await loadMasterContext(client, auth.organizationId);
        const validated = revalidateDraftContainers({
          draftContainers: plan.containers_json,
          existingContainers: plan.containers_json,
          planId: plan.id,
          planUnitIds,
          units,
          containerSpecs: master.containerSpecs,
          rule: master.loadingRule,
          repack: master.repackConfig,
          strategySnapshot: plan.strategy_snapshot_json,
          oceanRules: master.oceanRules,
          orders,
          fallbackDestCountry: plan.dest_country,
        });
        const activeContainers = validated.containers.filter((c) => c.status !== 'VOIDED');
        const nonEmptyActive = activeContainers.filter((c) => c.placements.length > 0);
        if (nonEmptyActive.length === 0) {
          throw new AppHttpError(422, 'NO_ACTIVE_CONTAINERS', '方案没有实际装入托盘的有效集装箱，无法选定');
        }
        if (activeContainers.some((c) => c.placements.length === 0)) {
          throw new AppHttpError(
            422,
            'EMPTY_ACTIVE_CONTAINER',
            '存在未装入任何托盘的活动集装箱，请先移除空柜或重新算柜后再选定',
          );
        }
        if (
          validated.metrics.unplacedCount > 0 ||
          validated.metrics.unplacedUnitIds.length > 0
        ) {
          throw new AppHttpError(
            422,
            'UNPLACED_UNITS_REMAIN',
            `方案仍有 ${validated.metrics.unplacedUnitIds.length} 个托盘未装入有效作业柜，请全部装入或重新算柜后再选定`,
            {
              unplacedCount: validated.metrics.unplacedUnitIds.length,
              unplacedUnitIds: validated.metrics.unplacedUnitIds,
            },
          );
        }

        const stampedContainers = validated.containers.map((c, idx) => ({
          ...c,
          virtualCtnNo:
            c.virtualCtnNo ??
            `VCTN-${plan.plan_no.slice(-6)}-${String(idx + 1).padStart(2, '0')}`,
        }));

        // R6-P0-3: freeze the operational inputs used at selection time so subsequent
        // master-data edits (container specs, rules, route notices, pallet attributes)
        // cannot invalidate an already-locked job plan's construction output.
        const frozenUnitIds = new Set(planUnitIds);
        const strategySnapshotWithOperational = attachOperationalSnapshot(
          plan.strategy_snapshot_json,
          {
            containerSpecs: master.containerSpecs,
            loadingRule: master.loadingRule,
            repackConfig: master.repackConfig,
            oceanRules: master.oceanRules,
            orders: orders.map((order) => ({
              id: order.id,
              destCountry: order.destCountry,
              shippingLine: order.shippingLine,
            })),
            units: units.filter((unit) => frozenUnitIds.has(unit.id)),
          },
        );

        const nextVersionNo = plan.current_version_no + 1;

        const updRes = await client.query<PlanRow>(
          `UPDATE loading_plans
           SET plan_status = 'SELECTED',
               containers_json = $1::jsonb,
               total_containers = $2,
               total_teu = $3,
               weighted_load_pct = $4,
               min_ctn_load_pct = $5,
               total_cargo_kg = $6,
               unplaced_count = $7,
               unplaced_unit_ids = $8::text[],
               current_version_no = $9,
               version = version + 1,
               updated_by = $10,
               updated_at = NOW(),
               strategy_snapshot_json = $14::jsonb
           WHERE id = $11 AND organization_id = $12 AND version = $13
           RETURNING ${PLAN_SELECT_COLS}`,
          [
            JSON.stringify(stampedContainers),
            validated.metrics.totalContainers,
            validated.metrics.totalTeu,
            validated.metrics.weightedLoadPct,
            validated.metrics.minCtnLoadPct,
            validated.metrics.totalCargoKg,
            validated.metrics.unplacedCount,
            validated.metrics.unplacedUnitIds,
            nextVersionNo,
            auth.userId,
            plan.id,
            auth.organizationId,
            body.expectedVersion,
            JSON.stringify(strategySnapshotWithOperational),
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        await client.query(
          `UPDATE loading_plans
           SET plan_status = 'UNSELECTED', version = version + 1, updated_by = $1, updated_at = NOW()
           WHERE organization_id = $2
             AND id <> $3
             AND plan_status = 'CANDIDATE'
             AND (task_no = $4 OR order_ids && $5::text[])
             AND brand_code = $6`,
          [auth.userId, auth.organizationId, plan.id, plan.task_no, plan.order_ids, plan.brand_code],
        );

        await client.query(
          `UPDATE kd_orders
           SET plan_status = 'SELECTED', version = version + 1, updated_by = $1, updated_at = NOW()
           WHERE organization_id = $2 AND id = ANY($3::text[])`,
          [auth.userId, auth.organizationId, plan.order_ids],
        );

        for (const container of stampedContainers) {
          if (container.status === 'VOIDED') continue;
          const containerUnitIds = Array.from(new Set(container.placements.map((p) => p.unitId)));
          if (containerUnitIds.length === 0) continue;
          await client.query(
            `UPDATE loading_units
             SET plan_status = 'PLANNED', current_plan_id = $1, current_container_id = $2,
                 version = version + 1, updated_by = $3, updated_at = NOW()
             WHERE organization_id = $4 AND id = ANY($5::text[])`,
            [plan.id, container.id, auth.userId, auth.organizationId, containerUnitIds],
          );
        }

        await appendPlanVersionAndTrim(client, {
          auth,
          plan,
          nextVersionNo,
          changeType: 'SELECT',
          changeSummary: `选定最终方案（分配 ${stampedContainers.length} 个虚拟柜并锁定只读）`,
          containers: stampedContainers,
          metrics: validated.metrics,
          maxVersions: master.thresholds.max_plan_versions,
        });

        await client.query(
          `INSERT INTO esb_outbound_logs (
             id, organization_id, brand_code, trace_id, biz_type, biz_ref_no, send_status, summary
           ) VALUES ($1,$2,$3,$4,'PLAN_SELECTED',$5,'SUCCESS',$6)`,
          [
            `${auth.organizationId}:out-${crypto.randomUUID().slice(0, 8)}`,
            auth.organizationId,
            plan.brand_code,
            `ESB-OUT-${Date.now().toString().slice(-6)}`,
            plan.plan_no,
            `方案 ${plan.plan_no} 已选定，分配 ${stampedContainers.length} 个虚拟柜`,
          ],
        );

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SELECT_PLAN',
          resourceType: 'LOADING_PLAN',
          resourceId: plan.id,
          summary: `选定并锁定方案 ${plan.plan_no}`,
        });

        return mapPlanRow(updRes.rows[0]);
      });

      return reply.status(200).send({ plan: selectedPlan });
    },
  );

  /**
   * R7-P0-3: explicit selection revalidation for existing operational plans. It
   * revalidates the frozen layout against the current master inputs under the order
   * locks and the shared master-data commit lock, then persists a fresh verifiable
   * `operationalSnapshot` so legacy records (without a snapshot) and explicitly
   * revalidated jobs keep print/CSV output free of silent master-data fallbacks.
   */
  app.post<{ Params: { id: string } }>(
    '/api/v1/plans/:id/revalidate-selection',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = expectedVersionSchema.parse(req.body);

      const revalidatedPlan = await withTenantTx(pool, auth.organizationId, async (client) => {
        const preRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const prePlan = preRes.rows[0];
        if (!prePlan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, prePlan.brand_code);
        const lockedOrderIds = Array.from(new Set(prePlan.order_ids)).sort();
        await acquireOrderedOrderLocks(client, auth.organizationId, lockedOrderIds);
        await acquireMasterDataCommitLock(client, auth.organizationId);
        const lockedRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
          [req.params.id, auth.organizationId],
        );
        const plan = lockedRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        if (plan.plan_status !== 'SELECTED' && plan.plan_status !== 'PARTIAL_VOID') {
          throw new AppHttpError(409, 'INVALID_PLAN_STATUS', '仅已选定或部分作废的方案可执行选定复验');
        }
        if (
          plan.version !== body.expectedVersion ||
          !sameIds(plan.order_ids, new Set(prePlan.order_ids))
        ) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }
        if (
          plan.plan_status === 'PARTIAL_VOID' &&
          !(await planHasOperationalOccupancy(client, auth.organizationId, plan.id))
        ) {
          throw new AppHttpError(
            409,
            'INVALID_PLAN_STATUS',
            '部分作废方案已无有效占用托盘，禁止执行选定复验',
          );
        }

        const orders = await loadOrdersForPlan(client, auth.organizationId, plan.order_ids, true);
        if (orders.length !== plan.order_ids.length) {
          throw new AppHttpError(404, 'ORDER_NOT_FOUND', '部分关联 KD 订单不存在');
        }
        for (const order of orders) assertBrandAllowed(auth, order.brandCode);
        const units = await loadUnitsForOrders(client, auth.organizationId, plan.order_ids);
        const master = await loadMasterContext(client, auth.organizationId);

        const voidedPlacementIds = new Set(
          plan.containers_json
            .filter((c) => c.status === 'VOIDED')
            .flatMap((c) => c.placements.map((p) => p.unitId)),
        );
        const effectivePlacementIds = plan.containers_json
          .filter((c) => c.status !== 'VOIDED')
          .flatMap((c) => c.placements.map((p) => p.unitId));
        const eligibleUnplacedIds = plan.unplaced_unit_ids.filter(
          (id) => !voidedPlacementIds.has(id),
        );
        if (eligibleUnplacedIds.length > 0) {
          throw new AppHttpError(
            422,
            'UNPLACED_UNITS_REMAIN',
            `方案仍有 ${eligibleUnplacedIds.length} 个托盘未装入有效作业柜，无法通过选定复验`,
            { unplacedCount: eligibleUnplacedIds.length, unplacedUnitIds: eligibleUnplacedIds },
          );
        }
        const participatingIds = Array.from(new Set(effectivePlacementIds));
        const validated = revalidateDraftContainers({
          draftContainers: plan.containers_json,
          existingContainers: plan.containers_json,
          planId: plan.id,
          planUnitIds: participatingIds,
          units,
          containerSpecs: master.containerSpecs,
          rule: master.loadingRule,
          repack: master.repackConfig,
          strategySnapshot: plan.strategy_snapshot_json,
          oceanRules: master.oceanRules,
          orders,
          fallbackDestCountry: plan.dest_country,
        });
        // Keep the operational partial-void metrics convention used by void-containers:
        // released placements of voided containers remain recorded as unplaced ids while
        // `qualifyContainerJobOutput` filters them out for operational plans.
        const storedMetrics = computePlanMetrics(
          validated.containers,
          master.containerSpecs,
          Array.from(
            new Set(plan.containers_json.flatMap((c) => c.placements.map((p) => p.unitId))),
          ),
        );
        const nextVersionNo = plan.current_version_no + 1;
        const frozenUnitIds = new Set(participatingIds);
        const strategySnapshotWithOperational = attachOperationalSnapshot(
          plan.strategy_snapshot_json,
          {
            containerSpecs: master.containerSpecs,
            loadingRule: master.loadingRule,
            repackConfig: master.repackConfig,
            oceanRules: master.oceanRules,
            orders: orders.map((order) => ({
              id: order.id,
              destCountry: order.destCountry,
              shippingLine: order.shippingLine,
            })),
            units: units.filter((unit) => frozenUnitIds.has(unit.id)),
          },
        );

        const updRes = await client.query<PlanRow>(
          `UPDATE loading_plans
           SET strategy_snapshot_json = $1::jsonb,
               containers_json = $2::jsonb,
               total_containers = $3, total_teu = $4, weighted_load_pct = $5,
               min_ctn_load_pct = $6, total_cargo_kg = $7, unplaced_count = $8,
               unplaced_unit_ids = $9::text[], current_version_no = $10,
               version = version + 1, updated_by = $11, updated_at = NOW()
           WHERE id = $12 AND organization_id = $13 AND version = $14
           RETURNING ${PLAN_SELECT_COLS}`,
          [
            JSON.stringify(strategySnapshotWithOperational),
            JSON.stringify(validated.containers),
            storedMetrics.totalContainers,
            storedMetrics.totalTeu,
            storedMetrics.weightedLoadPct,
            storedMetrics.minCtnLoadPct,
            storedMetrics.totalCargoKg,
            storedMetrics.unplacedCount,
            storedMetrics.unplacedUnitIds,
            nextVersionNo,
            auth.userId,
            plan.id,
            auth.organizationId,
            body.expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        await appendPlanVersionAndTrim(client, {
          auth,
          plan,
          nextVersionNo,
          changeType: 'SELECT',
          changeSummary: '显式复验选定方案并固化冻结快照',
          containers: validated.containers,
          metrics: storedMetrics,
          maxVersions: master.thresholds.max_plan_versions,
        });

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'REVALIDATE_SELECTION_SNAPSHOT',
          resourceType: 'LOADING_PLAN',
          resourceId: plan.id,
          summary: `显式复验选定方案 ${plan.plan_no} 并固化冻结快照`,
        });

        return mapPlanRow(updRes.rows[0]);
      });

      return reply.status(200).send({ plan: revalidatedPlan });
    },
  );

  /**
   * R10-P1-3: voiding an order's plans reconciles every order referenced by the
   * affected plans. If the affected order set grows between the pre-lock read and
   * the lock acquisition (e.g. a concurrent solve/select commits a plan spanning
   * another order), roll back and retry locking the complete ordered set before
   * mutating any state.
   */
  app.post<{ Params: { id: string } }>(
    '/api/v1/orders/:id/void-plans',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      let retryOrderIds: string[] | null = null;

      for (let attempt = 0; attempt < VOID_PLANS_MAX_LOCK_ATTEMPTS; attempt += 1) {
        try {
          await withTenantTx(pool, auth.organizationId, async (client) => {
            const oRes = await client.query<{ id: string; order_no: string; brand_code: ConcreteBrandCode }>(
              'SELECT id, order_no, brand_code FROM kd_orders WHERE id = $1 AND organization_id = $2',
              [req.params.id, auth.organizationId],
            );
            const order = oRes.rows[0];
            if (!order) throw new AppHttpError(404, 'ORDER_NOT_FOUND', '未找到目标 KD 订单');
            assertBrandAllowed(auth, order.brand_code);

            let lockOrderIds: string[];
            if (retryOrderIds) {
              lockOrderIds = Array.from(new Set([order.id, ...retryOrderIds])).sort();
            } else {
              const prePlanRes = await client.query<{ id: string; order_ids: string[] }>(
                `SELECT id, order_ids FROM loading_plans
                 WHERE organization_id = $1 AND $2 = ANY(order_ids) AND plan_status <> 'VOIDED'`,
                [auth.organizationId, order.id],
              );
              lockOrderIds = Array.from(
                new Set([order.id, ...prePlanRes.rows.flatMap((r) => r.order_ids)]),
              ).sort();
            }
            await acquireOrderedOrderLocks(client, auth.organizationId, lockOrderIds);

            const plansRes = await client.query<PlanRow>(
              `SELECT ${PLAN_SELECT_COLS} FROM loading_plans
               WHERE organization_id = $1 AND $2 = ANY(order_ids) AND plan_status <> 'VOIDED'
               ORDER BY id`,
              [auth.organizationId, order.id],
            );
            const plansToVoid = plansRes.rows;
            const lockedOrderIdSet = new Set(lockOrderIds);
            const allAffectedOrderIds = Array.from(
              new Set([...lockOrderIds, ...plansToVoid.flatMap((p) => p.order_ids)]),
            ).sort();
            if (allAffectedOrderIds.some((id) => !lockedOrderIdSet.has(id))) {
              throw new VoidPlansOrderSetExpandedError(allAffectedOrderIds);
            }

            if (plansToVoid.length > 0) {
              const master = await loadMasterContext(client, auth.organizationId);
              for (const plan of plansToVoid) {
                const voidedContainers = plan.containers_json.map((c) => ({
                  ...c,
                  status: 'VOIDED' as const,
                }));
                const metrics = computePlanMetrics(voidedContainers, master.containerSpecs, []);
                const nextVersionNo = plan.current_version_no + 1;

                await client.query<PlanRow>(
                  `UPDATE loading_plans
                   SET plan_status = $1, containers_json = $2::jsonb,
                       total_containers = $3, total_teu = $4, weighted_load_pct = $5,
                       min_ctn_load_pct = $6, total_cargo_kg = $7, unplaced_count = $8,
                       unplaced_unit_ids = $9::text[], current_version_no = $10,
                       version = version + 1, updated_by = $11, updated_at = NOW()
                   WHERE id = $12 AND organization_id = $13 AND version = $14
                   RETURNING ${PLAN_SELECT_COLS}`,
                  [
                    'VOIDED',
                    JSON.stringify(voidedContainers),
                    metrics.totalContainers,
                    metrics.totalTeu,
                    metrics.weightedLoadPct,
                    metrics.minCtnLoadPct,
                    metrics.totalCargoKg,
                    metrics.unplacedCount,
                    metrics.unplacedUnitIds,
                    nextVersionNo,
                    auth.userId,
                    plan.id,
                    auth.organizationId,
                    plan.version,
                  ],
                );

                await appendPlanVersionAndTrim(client, {
                  auth,
                  plan,
                  nextVersionNo,
                  changeType: 'VOID',
                  changeSummary: `整单作废订单 ${order.order_no} 关联装柜方案`,
                  containers: voidedContainers,
                  metrics,
                  maxVersions: master.thresholds.max_plan_versions,
                });
              }

              const voidedPlanIds = plansToVoid.map((p) => p.id);
              await client.query(
                `UPDATE loading_units
                 SET plan_status = 'UNPLANNED', current_plan_id = NULL, current_container_id = NULL,
                     version = version + 1, updated_by = $1, updated_at = NOW()
                 WHERE organization_id = $2
                   AND (current_plan_id = ANY($3::text[]) OR (order_id = $4 AND current_plan_id IS NULL AND plan_status = 'PLANNED'))`,
                [auth.userId, auth.organizationId, voidedPlanIds, order.id],
              );
            }

            await reconcileOrdersStatus(client, auth.organizationId, allAffectedOrderIds, auth.userId);

            await client.query(
              `INSERT INTO esb_outbound_logs (
                 id, organization_id, brand_code, trace_id, biz_type, biz_ref_no, send_status, summary
               ) VALUES ($1,$2,$3,$4,'PLAN_VOIDED',$5,'SUCCESS',$6)`,
              [
                `${auth.organizationId}:out-${crypto.randomUUID().slice(0, 8)}`,
                auth.organizationId,
                order.brand_code,
                `ESB-VOID-${Date.now().toString().slice(-6)}`,
                order.order_no,
                `订单 ${order.order_no} 关联装柜方案已整单作废`,
              ],
            );

            await recordAuditLog(client, {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              actorUsername: auth.username,
              action: 'VOID_ORDER_PLANS',
              resourceType: 'KD_ORDER',
              resourceId: order.id,
              summary: `整单作废订单 ${order.order_no} 的装柜方案`,
            });
          });

          return reply.status(200).send({ ok: true });
        } catch (err) {
          if (err instanceof VoidPlansOrderSetExpandedError) {
            retryOrderIds = err.orderIds;
            continue;
          }
          throw err;
        }
      }

      throw new AppHttpError(
        409,
        'OPTIMISTIC_LOCK_CONFLICT',
        '关联订单方案在加锁期间持续变化，请刷新后重试',
      );
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/plans/:id/void-containers',
    { preHandler: planWriteGuard },
    async (req, reply) => {
      const auth = req.auth!;
      const body = voidContainersSchema.parse(req.body);
      const voidSet = new Set(body.containerIds);

      const updatedPlan = await withTenantTx(pool, auth.organizationId, async (client) => {
        const preRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const prePlan = preRes.rows[0];
        if (!prePlan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, prePlan.brand_code);

        const sortedOrderIds = [...prePlan.order_ids].sort();
        await acquireOrderedOrderLocks(client, auth.organizationId, sortedOrderIds);

        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const plan = pRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        if (plan.version !== body.expectedVersion) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        const existingContainerIds = new Set(plan.containers_json.map((c) => c.id));
        const unknownContainerIds = body.containerIds.filter((cid) => !existingContainerIds.has(cid));
        if (unknownContainerIds.length > 0) {
          throw new AppHttpError(
            404,
            'CONTAINER_NOT_FOUND',
            `未找到待作废的集装箱：${unknownContainerIds.join('、')}`,
          );
        }

        const newlyVoidedContainerIds: string[] = [];
        const releasedUnitIds: string[] = [];
        const nextContainers = plan.containers_json.map((c) => {
          if (!voidSet.has(c.id) || c.status === 'VOIDED') return c;
          newlyVoidedContainerIds.push(c.id);
          for (const p of c.placements) releasedUnitIds.push(p.unitId);
          return { ...c, status: 'VOIDED' as const };
        });

        // P1-2: repeated voiding of already-VOIDED containers changes no container
        // state and releases no pallet, so it must not consume version quota, insert
        // a VOID snapshot, or write outbound/audit records.
        if (newlyVoidedContainerIds.length === 0 && releasedUnitIds.length === 0) {
          return mapPlanRow(plan);
        }

        const allVoided = nextContainers.every((c) => c.status === 'VOIDED');
        const nextStatus: PlanStatus = allVoided ? 'VOIDED' : 'PARTIAL_VOID';
        const master = await loadMasterContext(client, auth.organizationId);
        const planUnitIds = Array.from(
          new Set([
            ...plan.containers_json.flatMap((c) => c.placements.map((p) => p.unitId)),
            ...plan.unplaced_unit_ids,
          ]),
        );
        const metrics = computePlanMetrics(
          nextContainers,
          master.containerSpecs,
          allVoided ? [] : planUnitIds,
        );
        const nextVersionNo = plan.current_version_no + 1;

        const updRes = await client.query<PlanRow>(
          `UPDATE loading_plans
           SET plan_status = $1, containers_json = $2::jsonb,
               total_containers = $3, total_teu = $4, weighted_load_pct = $5,
               min_ctn_load_pct = $6, total_cargo_kg = $7, unplaced_count = $8,
               unplaced_unit_ids = $9::text[], current_version_no = $10,
               version = version + 1, updated_by = $11, updated_at = NOW()
           WHERE id = $12 AND organization_id = $13 AND version = $14
           RETURNING ${PLAN_SELECT_COLS}`,
          [
            nextStatus,
            JSON.stringify(nextContainers),
            metrics.totalContainers,
            metrics.totalTeu,
            metrics.weightedLoadPct,
            metrics.minCtnLoadPct,
            metrics.totalCargoKg,
            metrics.unplacedCount,
            metrics.unplacedUnitIds,
            nextVersionNo,
            auth.userId,
            plan.id,
            auth.organizationId,
            body.expectedVersion,
          ],
        );
        if (updRes.rows.length === 0) {
          throw new AppHttpError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新后重试');
        }

        if (releasedUnitIds.length > 0) {
          await client.query(
            `UPDATE loading_units
             SET plan_status = 'UNPLANNED', current_plan_id = NULL, current_container_id = NULL,
                 version = version + 1, updated_by = $1, updated_at = NOW()
             WHERE organization_id = $2 AND current_plan_id = $3 AND id = ANY($4::text[])`,
            [auth.userId, auth.organizationId, plan.id, releasedUnitIds],
          );
        }

        await reconcileOrdersStatus(client, auth.organizationId, plan.order_ids, auth.userId);

        await appendPlanVersionAndTrim(client, {
          auth,
          plan,
          nextVersionNo,
          changeType: 'VOID',
          changeSummary: `部分作废 ${newlyVoidedContainerIds.length} 个集装箱并释放 ${releasedUnitIds.length} 托`,
          containers: nextContainers,
          metrics,
          maxVersions: master.thresholds.max_plan_versions,
        });

        await client.query(
          `INSERT INTO esb_outbound_logs (
             id, organization_id, brand_code, trace_id, biz_type, biz_ref_no, send_status, summary
           ) VALUES ($1,$2,$3,$4,'PLAN_VOIDED',$5,'SUCCESS',$6)`,
          [
            `${auth.organizationId}:out-${crypto.randomUUID().slice(0, 8)}`,
            auth.organizationId,
            plan.brand_code,
            `ESB-PVOID-${Date.now().toString().slice(-6)}`,
            plan.plan_no,
            `方案 ${plan.plan_no} 作废 ${newlyVoidedContainerIds.length} 个集装箱`,
          ],
        );

        await recordAuditLog(client, {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'VOID_CONTAINERS',
          resourceType: 'LOADING_PLAN',
          resourceId: plan.id,
          summary: `方案 ${plan.plan_no} 作废 ${newlyVoidedContainerIds.length} 柜`,
        });

        return mapPlanRow(updRes.rows[0]);
      });

      return reply.status(200).send({ plan: updatedPlan });
    },
  );

  app.get<{ Params: { id: string; containerId: string }; Querystring: { version?: string } }>(
    '/api/v1/plans/:id/containers/:containerId/job-output-qualification',
    { preHandler: [guards.requireAuth] },
    async (req, reply) => {
      const auth = req.auth!;
      const expectedVersion = Number(req.query?.version);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        throw new AppHttpError(400, 'VALIDATION_ERROR', '缺少有效的方案版本号 version');
      }
      const qualification = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const plan = pRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        const result = await evaluateContainerJobOutput({
          client,
          auth,
          plan,
          containerId: req.params.containerId,
          requestedVersion: expectedVersion,
        });
        // R8-P0-2: formal printing re-fetches this verdict at trigger time together with
        // the exact print data qualified for the requested plan version and container.
        const printData: ContainerJobOutputPrintData | null =
          result.eligibility.eligible && result.container
            ? {
                planId: plan.id,
                planNo: plan.plan_no,
                planVersion: plan.version,
                orderNos: plan.order_nos,
                containerId: result.container.id,
                container: result.container,
              }
            : null;
        return { eligibility: result.eligibility, printData };
      });
      return reply.status(200).send({
        eligibility: qualification.eligibility,
        printData: qualification.printData,
      });
    },
  );

  app.get<{ Params: { id: string; containerId: string }; Querystring: { lang?: string } }>(
    '/api/v1/plans/:id/containers/:containerId/steps.csv',
    { preHandler: [guards.requireAuth] },
    async (req, reply) => {
      const auth = req.auth!;
      const lang: 'zh' | 'en' = req.query?.lang === 'en' ? 'en' : 'zh';
      const csv = await withTenantTx(pool, auth.organizationId, async (client) => {
        const pRes = await client.query<PlanRow>(
          `SELECT ${PLAN_SELECT_COLS} FROM loading_plans WHERE id = $1 AND organization_id = $2`,
          [req.params.id, auth.organizationId],
        );
        const plan = pRes.rows[0];
        if (!plan) throw new AppHttpError(404, 'PLAN_NOT_FOUND', '未找到目标装柜方案');
        assertBrandAllowed(auth, plan.brand_code);
        // R7-P0-1 / R5-P0-2 / R6-P0-1: formal step CSV and browser formal print consume the
        // same server eligibility verdict for this plan version.
        const { eligibility, container } = await evaluateContainerJobOutput({
          client,
          auth,
          plan,
          containerId: req.params.containerId,
        });
        if (!eligibility.eligible || !container) {
          const blocker = eligibility.blockers[0] ?? {
            statusCode: 422,
            code: 'JOB_OUTPUT_NOT_ELIGIBLE',
            message: '当前方案未通过作业资格校验，禁止导出作业步骤表',
            details: undefined,
          };
          throw new AppHttpError(blocker.statusCode, blocker.code, blocker.message, blocker.details);
        }
        return buildContainerStepsCsv(container, plan.order_nos, lang);
      });

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(csv.filename)}`)
        .status(200)
        .send(csv.content);
    },
  );
}
