import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  computeVolumeWeightedLoadPct,
  evaluateContainer,
  getHardConstraintFailures,
  resolveOceanDestRuleForContainer,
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
  const builtPath = path.resolve(process.cwd(), 'dist-server/packingWorkerEntry.mjs');
  if (fs.existsSync(builtPath)) {
    return { file: builtPath, useTsx: false };
  }
  return {
    file: path.resolve(process.cwd(), 'server/services/packingWorkerEntry.ts'),
    useTsx: true,
  };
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

export function revalidateDraftContainers(params: {
  draftContainers: SolvedContainer[];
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

  const revalidated: SolvedContainer[] = [];
  const resolvedRuleByCtnId = new Map<string, OceanDestRule | undefined>();

  for (const ctn of draftContainers) {
    const spec = containerSpecs.find((s) => s.code === ctn.containerCode);
    if (!spec) {
      throw new AppHttpError(400, 'INVALID_CONTAINER_CODE', `未知的柜型代码：${ctn.containerCode}`);
    }

    if (ctn.status === 'VOIDED') {
      revalidated.push(ctn);
      continue;
    }

    const normalizedPlacements: Placement3D[] = ctn.placements.map((p, idx) => {
      const authUnit = unitMap.get(p.unitId);
      if (!authUnit || !allowedUnitSet.has(p.unitId)) {
        throw new AppHttpError(422, 'UNKNOWN_UNIT', `托盘 ${p.unitCode} 不属于当前方案`);
      }
      if (seenUnitIds.has(p.unitId)) {
        throw new AppHttpError(422, 'DUPLICATE_UNIT', `托盘 ${authUnit.unitCode} 在多个柜中重复出现`);
      }
      seenUnitIds.add(p.unitId);

      const rotated = Boolean(p.rotated90) && authUnit.allowYaw90;
      const sizeXMm = rotated ? authUnit.widthMm : authUnit.lengthMm;
      const sizeYMm = rotated ? authUnit.lengthMm : authUnit.widthMm;

      return {
        ...p,
        unitCode: authUnit.unitCode,
        unitName: authUnit.unitName,
        partSummary: authUnit.partSummary,
        orderId: authUnit.orderId,
        orderNo: authUnit.orderNo,
        loadStepNo: p.loadStepNo || idx + 1,
        posXMm: Math.round(p.posXMm),
        posYMm: Math.round(p.posYMm),
        posZMm: Math.round(p.posZMm),
        sizeXMm,
        sizeYMm,
        sizeZMm: authUnit.heightMm,
        rotated90: rotated,
        grossWeightKg: authUnit.grossWeightKg,
        bearingLevel: authUnit.bearingLevel,
        isHazmat: authUnit.isHazmat,
        ...(authUnit.hazmatClass ? { hazmatClass: authUnit.hazmatClass } : {}),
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
          `第 ${ctn.containerSeq} 柜托盘 ${p.unitCode} 违反物理约束：${chk.reasons[0]}`,
          { containerId: ctn.id, unitId: p.unitId, reasons: chk.reasons },
        );
      }
    }

    const containerDestRule = oceanRules
      ? resolveOceanDestRuleForContainer({
          containerCode: spec.code,
          destRules: oceanRules,
          orders,
          placements: normalizedPlacements,
          fallbackOrderId: ctn.orderId,
          fallbackDestCountry,
        })
      : destRule;
    resolvedRuleByCtnId.set(ctn.id, containerDestRule);

    const evalRes = evaluateContainer(normalizedPlacements, spec, rule, repack, containerDestRule);
    const hardFailures = getHardConstraintFailures(evalRes.checks);
    if (hardFailures.length > 0) {
      throw new AppHttpError(
        422,
        'HARD_CONSTRAINT_FAILED',
        `第 ${ctn.containerSeq} 柜（${spec.code}）未通过硬约束校验：${hardFailures.map((f) => `${f.label}(${f.actualText}，要求 ${f.thresholdText})`).join('；')}`,
        {
          containerId: ctn.id,
          containerSeq: ctn.containerSeq,
          containerCode: spec.code,
          failures: hardFailures,
        },
      );
    }

    revalidated.push({
      ...ctn,
      unitCount: normalizedPlacements.length,
      cargoWeightKg: evalRes.cargoWeightKg,
      usedVolumeM3: evalRes.usedVolumeM3,
      volumeLoadPct: evalRes.volumeLoadPct,
      hasHazmat: evalRes.hasHazmat,
      placements: normalizedPlacements,
      checks: evalRes.checks,
    });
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
