import { parentPort, workerData } from 'node:worker_threads';
import { repackSingleContainer, solveBatch3Candidates } from '../../src/smartpack/engine';
import type {
  ContainerTypeSpec,
  KdOrder,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  OceanDestRule,
  RepackConfig,
} from '../../src/smartpack/types';

export type PackingWorkerInput =
  | {
      op: 'solveBatch3';
      params: {
        taskNo: string;
        orders: KdOrder[];
        units: LoadingUnit[];
        containers: ContainerTypeSpec[];
        strategy: LoadingStrategy;
        rule: LoadingRuleConfig;
        repack: RepackConfig;
        destRules: OceanDestRule[];
      };
    }
  | {
      op: 'repackSingle';
      params: {
        units: LoadingUnit[];
        containerSpec: ContainerTypeSpec;
        rule: LoadingRuleConfig;
        repack: RepackConfig;
        crossPalletSupport: boolean;
        destRule?: OceanDestRule;
        strategyPolicy?: Pick<LoadingStrategy, 'hazmatMixMode' | 'allowOrderMerge'>;
      };
    };

function run() {
  const input = workerData as PackingWorkerInput;
  if (!parentPort) return;

  try {
    if (input.op === 'solveBatch3') {
      const result = solveBatch3Candidates(input.params);
      parentPort.postMessage({ ok: true, result });
      return;
    }
    if (input.op === 'repackSingle') {
      const p = input.params;
      const result = repackSingleContainer(
        p.units,
        p.containerSpec,
        p.rule,
        p.repack,
        p.crossPalletSupport,
        p.destRule,
        p.strategyPolicy,
      );
      parentPort.postMessage({ ok: true, result });
      return;
    }
    parentPort.postMessage({ ok: false, message: '未知的算柜 Worker 操作类型' });
  } catch (err) {
    parentPort.postMessage({
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

run();
