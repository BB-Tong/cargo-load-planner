import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  computeVolumeWeightedLoadPct,
  evaluateContainer,
  findDisallowedOrientationPlacements,
  getHardConstraintFailures,
  qualifyFrozenContainerHardConstraints,
  resolveOceanDestRuleForContainer,
  sequencePlacementsWithSteps,
  validateUnitMove,
} from '../../src/smartpack/engine';
import type {
  ContainerTypeSpec,
  KdOrder,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  OceanDestRule,
  Placement3D,
  RepackConfig,
  SolvedContainer,
} from '../../src/smartpack/types';
import { AppHttpError } from '../middleware/auth';
import type { PackingWorkerInput } from './packingWorkerEntry';

export interface RepackSingleResult {
  placements: Placement3D[];
  unplaced: LoadingUnit[];
  evalResult: ReturnType<typeof evaluateContainer>;
}

export interface PackingRunner {
  solveBatch3: (
    params: Extract<PackingWorkerInput, { op: 'solveBatch3' }>['params'],
    timeoutMs: number,
  ) => Promise<LoadingPlanCandidate[]>;
  repackSingle: (
    params: Extract<PackingWorkerInput, { op: 'repackSingle' }>['params'],
    timeoutMs: number,
  ) => Promise<RepackSingleResult>;
}

function resolveWorkerScript(): { file: string; useTsx: boolean } {
  const tsPath = path.resolve(process.cwd(), 'server/services/packingWorkerEntry.ts');
  const isTestRuntime = Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test';
  if (isTestRuntime && fs.existsSync(tsPath)) {
    return { file: tsPath, useTsx: true };
  }
  const builtPath = path.resolve(process.cwd(), 'dist-server/packingWorkerEntry.mjs');
  if (fs.existsSync(builtPath)) {
    return { file: builtPath, useTsx: false };
  }
  return { file: tsPath, useTsx: true };
}

function runWorker<T>(input: PackingWorkerInput, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const { file, useTsx } = resolveWorkerScript();
    const worker = new Worker(file, {
      workerData: input,
      ...(useTsx ? { execArgv: ['--import', 'tsx'] } : {}),
    });

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      reject(
        new AppHttpError(
          504,
          'SOLVE_TIMEOUT',
          `算柜任务超过系统超时限制（${Math.round(timeoutMs / 1000)} 秒），请减少单批托盘数或调整超时阈值后重试`,
        ),
      );
    }, timeoutMs);

    worker.once('message', (msg: { ok: boolean; result?: T; message?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (msg.ok && msg.result !== undefined) {
        resolve(msg.result);
      } else {
        reject(new AppHttpError(500, 'WORKER_SOLVE_FAILED', msg.message ?? '算柜引擎执行失败'));
      }
    });

    worker.once('error', (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new AppHttpError(500, 'WORKER_ERROR', err instanceof Error ? err.message : String(err)));
    });

    worker.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new AppHttpError(500, 'WORKER_EXIT', `算柜 Worker 异常退出（code=${code}）`));
    });
  });
}

export function createWorkerPackingRunner(): PackingRunner {
  return {
    solveBatch3: (params, timeoutMs) =>
      runWorker<LoadingPlanCandidate[]>({ op: 'solveBatch3', params }, timeoutMs),
    repackSingle: (params, timeoutMs) =>
      runWorker<RepackSingleResult>({ op: 'repackSingle', params }, timeoutMs),
  };
}

export function computePlanMetrics(
  containers: SolvedContainer[],
  containerSpecs: ContainerTypeSpec[],
  allPlanUnitIds: string[],
) {
  const activeContainers = containers.filter((c) => c.status !== 'VOIDED');
  const totalContainers = activeContainers.length;
  const totalTeu = Number(
    activeContainers
      .reduce((acc, c) => {
        const spec = containerSpecs.find((s) => s.code === c.containerCode);
        return acc + (spec?.teuFactor ?? 2);
      }, 0)
      .toFixed(2),
  );
  const totalCargoKg = Math.round(activeContainers.reduce((acc, c) => acc + c.cargoWeightKg, 0));
  const weightedLoadPct = computeVolumeWeightedLoadPct(activeContainers, containerSpecs);
  const minCtnLoadPct =
    activeContainers.length > 0
      ? Number(Math.min(...activeContainers.map((c) => c.volumeLoadPct)).toFixed(2))
      : 0;

  const placedSet = new Set(activeContainers.flatMap((c) => c.placements.map((p) => p.unitId)));
  const unplacedUnitIds = allPlanUnitIds.filter((id) => !placedSet.has(id));

  return {
    totalContainers,
    totalTeu,
    weightedLoadPct,
    minCtnLoadPct,
    totalCargoKg,
    unplacedCount: unplacedUnitIds.length,
    unplacedUnitIds,
  };
}

/**
 * R6-P0-3: Frozen operational snapshot captured when a plan is selected. It lives
 * alongside the strategy switches inside `strategy_snapshot_json` so selected /
 * partially-voided operational plans keep generating construction output from the
 * specs, layout and checks frozen at selection time even after master data changes.
 * (Server and browser both read this additive JSON payload; the schema is unchanged.)
 */
export const OPERATIONAL_SNAPSHOT_KEY = 'operationalSnapshot';

export interface OperationalSnapshot {
  schemaVersion: 1;
  containerSpecs: ContainerTypeSpec[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  oceanRules: OceanDestRule[];
  orders: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  units: LoadingUnit[];
}

export function attachOperationalSnapshot(
  strategySnapshot: LoadingStrategy,
  snapshot: Omit<OperationalSnapshot, 'schemaVersion'>,
): LoadingStrategy {
  const frozen: OperationalSnapshot = { schemaVersion: 1, ...snapshot };
  return { ...strategySnapshot, [OPERATIONAL_SNAPSHOT_KEY]: frozen } as unknown as LoadingStrategy;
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
    !snapshot.repackConfig ||
    !Array.isArray(snapshot.oceanRules) ||
    !Array.isArray(snapshot.orders) ||
    !Array.isArray(snapshot.units)
  ) {
    return null;
  }
  return snapshot as OperationalSnapshot;
}

/**
 * Complete server-side job-output qualification shared by the step CSV export route
 * (R5-P0-2). Reuses revalidateDraftContainers for per-pallet physical validation over
 * effective containers (including dangling pallets left after a support was removed),
 * then enforces participating-pallet completeness (no unplaced pallets).
 *
 * `operationalSelected` marks a selected/partially-voided plan that still owns active
 * occupancy: pallets released by voided containers are no longer participating, so the
 * remaining effective containers retain their operational export permission.
 */
export function qualifyContainerJobOutput(params: {
  containers: SolvedContainer[];
  planId?: string;
  operationalSelected: boolean;
  planUnplacedCount: number;
  planUnplacedUnitIds: string[];
  units: LoadingUnit[];
  containerSpecs: ContainerTypeSpec[];
  rule: LoadingRuleConfig;
  repack: RepackConfig;
  strategySnapshot: LoadingStrategy;
  oceanRules?: OceanDestRule[];
  orders?: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  fallbackDestCountry?: string;
  /**
   * R8-P0-3: authoritative participating pallet scope for an unselected candidate,
   * recovered from the persisted participation scope or verifiable historical solve
   * records. When supplied, completeness is measured against this scope instead of
   * deriving the set only from the plan's stored layout records.
   */
  participationUnitIds?: string[];
}): void {
  const voidedPlacementIds = new Set(
    params.containers
      .filter((c) => c.status === 'VOIDED')
      .flatMap((c) => c.placements.map((p) => p.unitId)),
  );
  const allPlacementIds = params.containers.flatMap((c) => c.placements.map((p) => p.unitId));
  const effectivePlacementIds = params.containers
    .filter((c) => c.status !== 'VOIDED')
    .flatMap((c) => c.placements.map((p) => p.unitId));
  const eligibleStoredUnplaced = params.operationalSelected
    ? params.planUnplacedUnitIds.filter((id) => !voidedPlacementIds.has(id))
    : params.planUnplacedUnitIds;
  const candidateScopeUnitIds =
    !params.operationalSelected && params.participationUnitIds
      ? params.participationUnitIds
      : null;
  const planUnitIds = Array.from(
    new Set(
      params.operationalSelected
        ? [...effectivePlacementIds, ...eligibleStoredUnplaced]
        : candidateScopeUnitIds
          ? [...candidateScopeUnitIds, ...eligibleStoredUnplaced]
          : [...allPlacementIds, ...eligibleStoredUnplaced],
    ),
  );

  // R8-P0-6: explicitly reject stored rotated90 placements once the pallet row revokes
  // allowYaw90. Comparing yaw-derived dimensions misses square pallets and previously let
  // a stale candidate keep exporting "Yaw 90 deg" formal instructions.
  const disallowedOrientations = findDisallowedOrientationPlacements(
    params.containers,
    params.units,
  );
  if (disallowedOrientations.length > 0) {
    const primary = disallowedOrientations[0];
    throw new AppHttpError(
      409,
      'STALE_PLAN_INPUTS',
      `方案输入已过期：托盘 ${primary.unitCode} 当前不允许水平旋转 90°，但方案布局仍为旋转朝向，请重新算柜或修正摆放后再输出正式施工指令`,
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

  // Per-pallet physical validation over effective containers only, using the same
  // validateUnitMove verdict as revalidateDraftContainers. Voided containers are skipped;
  // stored checks gate candidates separately, and selected / partially-voided operational
  // snapshots are re-checked below against the current container-level algorithm.
  const unitMap = new Map(params.units.map((u) => [u.id, u]));
  const allowedUnitSet = new Set(planUnitIds);
  const seenUnitIds = new Set<string>();
  for (const ctn of params.containers) {
    if (ctn.status === 'VOIDED') continue;
    const spec = params.containerSpecs.find((s) => s.code === ctn.containerCode);
    if (!spec) {
      throw new AppHttpError(400, 'INVALID_CONTAINER_CODE', `未知的柜型代码：${ctn.containerCode}`);
    }
    const normalizedPlacements: Placement3D[] = ctn.placements.map((p) => {
      if (!Number.isFinite(p.posXMm) || !Number.isFinite(p.posYMm) || !Number.isFinite(p.posZMm)) {
        throw new AppHttpError(422, 'INVALID_PLACEMENT_COORDINATES', `托盘 ${p.unitId} 包含非法坐标`);
      }
      const authUnit = unitMap.get(p.unitId);
      if (!authUnit || !allowedUnitSet.has(p.unitId)) {
        throw new AppHttpError(422, 'UNKNOWN_UNIT', `托盘 ${p.unitId} 不属于当前方案`);
      }
      if (seenUnitIds.has(p.unitId)) {
        throw new AppHttpError(422, 'DUPLICATE_UNIT', `托盘 ${authUnit.unitCode} 在多个柜中重复出现`);
      }
      seenUnitIds.add(p.unitId);
      // R8-P0-6: disallowed yaw was rejected above; keep the stored orientation explicit.
      const rotated = Boolean(p.rotated90);
      return {
        unitId: authUnit.id,
        unitCode: authUnit.unitCode,
        unitName: authUnit.unitName,
        partSummary: authUnit.partSummary,
        orderId: authUnit.orderId,
        orderNo: authUnit.orderNo,
        loadStepNo: p.loadStepNo,
        posXMm: Math.round(p.posXMm),
        posYMm: Math.round(p.posYMm),
        posZMm: Math.round(p.posZMm),
        sizeXMm: rotated ? authUnit.widthMm : authUnit.lengthMm,
        sizeYMm: rotated ? authUnit.lengthMm : authUnit.widthMm,
        sizeZMm: authUnit.heightMm,
        rotated90: rotated,
        layerNo: p.layerNo,
        grossWeightKg: authUnit.grossWeightKg,
        bearingLevel: authUnit.bearingLevel,
        ...(authUnit.maxLoadOnTopKg !== undefined ? { maxLoadOnTopKg: authUnit.maxLoadOnTopKg } : {}),
        isHazmat: authUnit.isHazmat,
        ...(authUnit.hazmatClass ? { hazmatClass: authUnit.hazmatClass } : {}),
      };
    });
    for (const placement of normalizedPlacements) {
      const check = validateUnitMove(
        placement,
        normalizedPlacements,
        spec,
        params.rule,
        params.repack,
        params.strategySnapshot.crossPalletSupport,
      );
      if (!check.ok) {
        throw new AppHttpError(
          422,
          'PHYSICAL_VALIDATION_FAILED',
          `第 ${ctn.containerSeq} 柜托盘 ${placement.unitCode} 违反物理约束：${check.reasons[0]}`,
          { containerId: ctn.id, unitId: placement.unitId, reasons: check.reasons },
        );
      }
    }
  }

  // R8-P0-4: selected / partially-voided operational plans keep their frozen specs,
  // rules and layout, but container-level hard constraints (notably the support-transferred
  // floor-load algorithm) must be re-evaluated with the current algorithm so a snapshot
  // produced by an older revision cannot keep exporting an overloaded plan. Stored check
  // text is not compared, so frozen construction guidance stays unchanged.
  if (params.operationalSelected) {
    const frozenHardBlockers = qualifyFrozenContainerHardConstraints({
      containers: params.containers,
      context: {
        containerSpecs: params.containerSpecs,
        loadingRule: params.rule,
        repackConfig: params.repack,
        strategySnapshot: params.strategySnapshot,
        oceanRules: params.oceanRules,
        orders: params.orders,
        fallbackDestCountry: params.fallbackDestCountry,
      },
    });
    if (frozenHardBlockers.length > 0) {
      const primary = frozenHardBlockers[0];
      const detail = primary.failures
        .map((f) => `${f.label}(${f.actualText}，要求 ${f.thresholdText})`)
        .join('；');
      throw new AppHttpError(
        422,
        'HARD_CONSTRAINT_FAILED',
        `第 ${primary.containerSeq} 柜（${primary.containerCode}）按当前算法复核未通过硬约束校验：${detail}`,
        {
          containerId: primary.containerId,
          containerSeq: primary.containerSeq,
          containerCode: primary.containerCode,
          failures: primary.failures,
          currentAlgorithmRecheck: true,
        },
      );
    }
  }

  const effectivePlaced = new Set(effectivePlacementIds);
  const unplacedUnitIds = Array.from(new Set(planUnitIds.filter((id) => !effectivePlaced.has(id))));
  if (unplacedUnitIds.length > 0) {
    throw new AppHttpError(
      422,
      'UNPLACED_UNITS_REMAIN',
      `方案仍有 ${unplacedUnitIds.length} 个托盘未装入有效作业柜，禁止导出作业步骤卡`,
      { unplacedCount: unplacedUnitIds.length, unplacedUnitIds },
    );
  }
  if (!params.operationalSelected && params.planUnplacedCount > 0) {
    throw new AppHttpError(
      422,
      'UNPLACED_UNITS_REMAIN',
      `方案仍有 ${params.planUnplacedCount} 个托盘未装入有效作业柜，禁止导出作业步骤卡`,
      { unplacedCount: params.planUnplacedCount, unplacedUnitIds: [] },
    );
  }
}

export interface DraftPlacementInput {
  unitId: string;
  posXMm: number;
  posYMm: number;
  posZMm: number;
  rotated90?: boolean;
  pinned?: boolean;
  braceNote?: string;
}

export interface DraftContainerInput {
  id: string;
  containerCode: string;
  status?: SolvedContainer['status'];
  orderId?: string | null;
  orderNo?: string;
  virtualCtnNo?: string | null;
  planId?: string;
  containerSeq?: number;
  placements: DraftPlacementInput[];
}

export function revalidateDraftContainers(params: {
  draftContainers: DraftContainerInput[];
  existingContainers?: SolvedContainer[];
  planId?: string;
  planUnitIds: string[];
  units: LoadingUnit[];
  containerSpecs: ContainerTypeSpec[];
  rule: LoadingRuleConfig;
  repack: RepackConfig;
  strategySnapshot: LoadingStrategy;
  destRule?: OceanDestRule;
  oceanRules?: OceanDestRule[];
  orders?: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  fallbackDestCountry?: string;
}): {
  containers: SolvedContainer[];
  metrics: ReturnType<typeof computePlanMetrics>;
} {
  const {
    draftContainers,
    existingContainers,
    planId,
    planUnitIds,
    units,
    containerSpecs,
    rule,
    repack,
    strategySnapshot,
    destRule,
    oceanRules,
    orders,
    fallbackDestCountry,
  } = params;
  const unitMap = new Map(units.map((u) => [u.id, u]));
  const allowedUnitSet = new Set(planUnitIds);
  const seenUnitIds = new Set<string>();
  const seenContainerIds = new Set<string>();
  const existingById = existingContainers ? new Map(existingContainers.map((c) => [c.id, c])) : null;

  const revalidated: SolvedContainer[] = [];
  const resolvedRuleByCtnId = new Map<string, OceanDestRule | undefined>();

  for (const ctn of draftContainers) {
    if (seenContainerIds.has(ctn.id)) {
      throw new AppHttpError(422, 'DUPLICATE_CONTAINER', `存在重复的集装箱 ID：${ctn.id}`);
    }
    seenContainerIds.add(ctn.id);

    const serverCtn = existingById?.get(ctn.id);
    if (existingById && !serverCtn) {
      throw new AppHttpError(422, 'UNKNOWN_CONTAINER', `未知或越权的集装箱 ID：${ctn.id}`);
    }

    if (ctn.status !== undefined && serverCtn && ctn.status !== serverCtn.status) {
      throw new AppHttpError(
        422,
        'INVALID_CONTAINER_STATUS',
        '草稿保存禁止篡改集装箱状态，请使用专用作废接口',
      );
    }

    const effectiveStatus: SolvedContainer['status'] = serverCtn
      ? serverCtn.status
      : (ctn.status ?? 'WAIT_OP');

    if (effectiveStatus === 'VOIDED') {
      if (serverCtn) {
        revalidated.push(serverCtn);
      }
      continue;
    }

    const spec = containerSpecs.find((s) => s.code === ctn.containerCode);
    if (!spec) {
      throw new AppHttpError(400, 'INVALID_CONTAINER_CODE', `未知的柜型代码：${ctn.containerCode}`);
    }

    const containerSeq = revalidated.length + 1;
    const normalizedPlacements: Placement3D[] = ctn.placements.map((p, idx) => {
      if (!Number.isFinite(p.posXMm) || !Number.isFinite(p.posYMm) || !Number.isFinite(p.posZMm)) {
        throw new AppHttpError(422, 'INVALID_PLACEMENT_COORDINATES', `托盘 ${p.unitId} 包含非法坐标`);
      }
      const authUnit = unitMap.get(p.unitId);
      if (!authUnit || !allowedUnitSet.has(p.unitId)) {
        throw new AppHttpError(422, 'UNKNOWN_UNIT', `托盘 ${p.unitId} 不属于当前方案`);
      }
      if (seenUnitIds.has(p.unitId)) {
        throw new AppHttpError(422, 'DUPLICATE_UNIT', `托盘 ${authUnit.unitCode} 在多个柜中重复出现`);
      }
      seenUnitIds.add(p.unitId);

      const rotated = Boolean(p.rotated90) && authUnit.allowYaw90;
      const sizeXMm = rotated ? authUnit.widthMm : authUnit.lengthMm;
      const sizeYMm = rotated ? authUnit.lengthMm : authUnit.widthMm;
      const posZMm = Math.round(p.posZMm);

      return {
        unitId: authUnit.id,
        unitCode: authUnit.unitCode,
        unitName: authUnit.unitName,
        partSummary: authUnit.partSummary,
        orderId: authUnit.orderId,
        orderNo: authUnit.orderNo,
        loadStepNo: idx + 1,
        posXMm: Math.round(p.posXMm),
        posYMm: Math.round(p.posYMm),
        posZMm,
        sizeXMm,
        sizeYMm,
        sizeZMm: authUnit.heightMm,
        rotated90: rotated,
        layerNo: 1,
        grossWeightKg: authUnit.grossWeightKg,
        bearingLevel: authUnit.bearingLevel,
        ...(authUnit.maxLoadOnTopKg !== undefined ? { maxLoadOnTopKg: authUnit.maxLoadOnTopKg } : {}),
        isHazmat: authUnit.isHazmat,
        ...(authUnit.hazmatClass ? { hazmatClass: authUnit.hazmatClass } : {}),
        ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
        ...(p.braceNote !== undefined ? { braceNote: p.braceNote } : {}),
      };
    });

    for (const p of normalizedPlacements) {
      const chk = validateUnitMove(
        p,
        normalizedPlacements,
        spec,
        rule,
        repack,
        strategySnapshot.crossPalletSupport,
      );
      if (!chk.ok) {
        throw new AppHttpError(
          422,
          'PHYSICAL_VALIDATION_FAILED',
          `第 ${containerSeq} 柜托盘 ${p.unitCode} 违反物理约束：${chk.reasons[0]}`,
          { containerId: ctn.id, unitId: p.unitId, reasons: chk.reasons },
        );
      }
    }

    const sequencedPlacements = sequencePlacementsWithSteps(normalizedPlacements);

    const ctnOrderIds = Array.from(new Set(sequencedPlacements.map((p) => p.orderId)));
    const ctnOrderNos = Array.from(new Set(sequencedPlacements.map((p) => p.orderNo)));
    const derivedOrderId =
      ctnOrderIds.length === 1
        ? ctnOrderIds[0]
        : ctnOrderIds.length > 1
          ? null
          : (serverCtn?.orderId ?? ctn.orderId ?? null);
    const derivedOrderNo =
      ctnOrderNos.length > 0
        ? ctnOrderNos.join('+')
        : (serverCtn?.orderNo ?? ctn.orderNo ?? '');

    const containerDestRule = oceanRules
      ? resolveOceanDestRuleForContainer({
          containerCode: spec.code,
          destRules: oceanRules,
          orders,
          placements: sequencedPlacements,
          fallbackOrderId: derivedOrderId,
          fallbackDestCountry,
        })
      : destRule;
    resolvedRuleByCtnId.set(ctn.id, containerDestRule);

    const evalRes = evaluateContainer(
      sequencedPlacements,
      spec,
      rule,
      repack,
      containerDestRule,
      undefined,
      strategySnapshot,
    );
    const hardFailures = getHardConstraintFailures(evalRes.checks);
    if (hardFailures.length > 0) {
      throw new AppHttpError(
        422,
        'HARD_CONSTRAINT_FAILED',
        `第 ${containerSeq} 柜（${spec.code}）未通过硬约束校验：${hardFailures.map((f) => `${f.label}(${f.actualText}，要求 ${f.thresholdText})`).join('；')}`,
        {
          containerId: ctn.id,
          containerSeq,
          containerCode: spec.code,
          failures: hardFailures,
        },
      );
    }

    revalidated.push({
      id: ctn.id,
      planId: serverCtn?.planId ?? ctn.planId ?? planId ?? '',
      orderId: derivedOrderId,
      orderNo: derivedOrderNo,
      virtualCtnNo: serverCtn?.virtualCtnNo ?? ctn.virtualCtnNo ?? null,
      containerSeq,
      containerCode: spec.code,
      status: effectiveStatus,
      hasHazmat: evalRes.hasHazmat,
      unitCount: sequencedPlacements.length,
      cargoWeightKg: evalRes.cargoWeightKg,
      usedVolumeM3: evalRes.usedVolumeM3,
      volumeLoadPct: evalRes.volumeLoadPct,
      placements: sequencedPlacements,
      checks: evalRes.checks,
    });
  }

  if (existingContainers) {
    for (const ec of existingContainers) {
      if (ec.status === 'VOIDED' && !seenContainerIds.has(ec.id)) {
        revalidated.push(ec);
      }
    }
  }

  const metrics = computePlanMetrics(revalidated, containerSpecs, planUnitIds);
  const finalContainers = revalidated.map((c) => {
    if (c.status === 'VOIDED') return c;
    const spec = containerSpecs.find((s) => s.code === c.containerCode)!;
    const cRule = resolvedRuleByCtnId.get(c.id);
    const refreshed = evaluateContainer(
      c.placements,
      spec,
      rule,
      repack,
      cRule,
      metrics.weightedLoadPct,
      strategySnapshot,
    );
    return {
      ...c,
      checks: refreshed.checks,
    };
  });

  return {
    containers: finalContainers,
    metrics,
  };
}
