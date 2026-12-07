import { History, RotateCcw } from 'lucide-react';
import { Button } from '../../ui/common/Button';
import { Modal } from '../../ui/common/Modal';
import type { LoadingPlanCandidate, PlanVersionSummary } from '../types';

interface PlanVersionsModalProps {
  open: boolean;
  onClose: () => void;
  plan: LoadingPlanCandidate;
  versions: PlanVersionSummary[];
  loading: boolean;
  canEditPlan: boolean;
  saving: boolean;
  onRollback: (versionNo: number) => void;
}

const CHANGE_TYPE_LABEL: Record<PlanVersionSummary['changeType'], string> = {
  INITIAL_SOLVE: '初次算柜',
  EDIT_3D: '3D 微调',
  REPACK: '重算',
  ROLLBACK: '版本回滚',
  SELECT: '选定方案',
  VOID: '废止变更',
};

const CHANGE_TYPE_TONE: Record<PlanVersionSummary['changeType'], string> = {
  INITIAL_SOLVE: 'bg-info-soft text-info',
  EDIT_3D: 'bg-accent-soft text-accent-strong',
  REPACK: 'bg-warn-soft text-warn',
  ROLLBACK: 'bg-warn-soft text-warn',
  SELECT: 'bg-ok-soft text-ok',
  VOID: 'bg-bad-soft text-bad',
};

export function PlanVersionsModal({
  open,
  onClose,
  plan,
  versions,
  loading,
  canEditPlan,
  saving,
  onRollback,
}: PlanVersionsModalProps) {
  const currentVersion = plan.currentVersionNo ?? 1;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`方案版本历史 · ${plan.planNo}（当前 v${currentVersion}）`}
      icon={<History className="h-4 w-4 text-accent-strong" />}
      width="max-w-3xl"
      footer={
        <div className="flex items-center justify-between text-xs text-muted">
          <span>
            {canEditPlan
              ? '回滚会生成一条递增的新版本号，不会覆盖历史快照。'
              : '当前处于只读/锁定状态，不可执行版本回滚。'}
          </span>
          <Button size="sm" variant="secondary" onClick={onClose}>
            关闭
          </Button>
        </div>
      }
    >
      {loading ? (
        <div className="py-10 text-center text-xs text-muted">正在加载方案版本快照...</div>
      ) : versions.length === 0 ? (
        <div className="py-10 text-center text-xs text-muted">暂无历史版本记录</div>
      ) : (
        <div className="max-h-[60vh] space-y-2.5 overflow-y-auto pr-1">
          {versions.map((v) => {
            const isCurrent = v.versionNo === currentVersion;
            return (
              <div
                key={v.id}
                className={`rounded-xl border p-3 text-xs transition-colors ${
                  isCurrent ? 'border-accent bg-accent-soft/25' : 'border-line bg-canvas/50'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="num rounded bg-ink px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                      v{v.versionNo}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold ${CHANGE_TYPE_TONE[v.changeType]}`}
                    >
                      {CHANGE_TYPE_LABEL[v.changeType]}
                    </span>
                    {isCurrent && (
                      <span className="rounded bg-ok-soft px-2 py-0.5 text-[10.5px] font-semibold text-ok">
                        当前版本
                      </span>
                    )}
                    <span className="font-medium text-ink">{v.changeSummary || '方案快照保存'}</span>
                  </div>
                  {canEditPlan && !isCurrent && (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<RotateCcw className="h-3 w-3" />}
                      disabled={saving}
                      onClick={() => onRollback(v.versionNo)}
                    >
                      一键回滚
                    </Button>
                  )}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-soft">
                  <div className="num flex flex-wrap items-center gap-3 font-mono">
                    <span>
                      {v.metrics.totalContainers} 柜 / {v.metrics.totalTeu} TEU
                    </span>
                    <span>
                      加权装载 <b className="text-ok">{v.metrics.weightedLoadPct}%</b>
                    </span>
                    <span>最低单柜 {v.metrics.minCtnLoadPct}%</span>
                    <span>货重 {v.metrics.totalCargoKg.toLocaleString()} kg</span>
                    {v.metrics.unplacedCount > 0 && (
                      <span className="text-warn">未装 {v.metrics.unplacedCount} 托</span>
                    )}
                  </div>
                  <div className="text-muted">
                    {v.createdByName || '系统'} · {new Date(v.createdAt).toLocaleString()}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
