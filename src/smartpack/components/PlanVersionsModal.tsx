import { History, RotateCcw } from 'lucide-react';
import { useI18n, type MessageKey } from '../../i18n';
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

const CHANGE_TYPE_LABEL_KEY: Record<PlanVersionSummary['changeType'], MessageKey> = {
  INITIAL_SOLVE: 'sp.versions.changeInitialSolve',
  EDIT_3D: 'sp.versions.changeEdit3d',
  REPACK: 'sp.versions.changeRepack',
  ROLLBACK: 'sp.versions.changeRollback',
  SELECT: 'sp.versions.changeSelect',
  VOID: 'sp.versions.changeVoid',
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
  const { t } = useI18n();
  const currentVersion = plan.currentVersionNo ?? 1;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('sp.versions.title', { planNo: plan.planNo, version: currentVersion })}
      icon={<History className="h-4 w-4 text-accent-strong" />}
      width="max-w-3xl"
      footer={
        <div className="flex items-center justify-between text-xs text-muted">
          <span>
            {canEditPlan
              ? t('sp.versions.rollbackHintEditable')
              : t('sp.versions.rollbackHintReadOnly')}
          </span>
          <Button size="sm" variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      }
    >
      {loading ? (
        <div className="py-10 text-center text-xs text-muted">{t('sp.versions.loading')}</div>
      ) : versions.length === 0 ? (
        <div className="py-10 text-center text-xs text-muted">{t('sp.versions.empty')}</div>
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
                      {t(CHANGE_TYPE_LABEL_KEY[v.changeType])}
                    </span>
                    {isCurrent && (
                      <span className="rounded bg-ok-soft px-2 py-0.5 text-[10.5px] font-semibold text-ok">
                        {t('sp.versions.currentBadge')}
                      </span>
                    )}
                    <span className="font-medium text-ink">
                      {v.changeSummary || t('sp.versions.defaultSummary')}
                    </span>
                  </div>
                  {canEditPlan && !isCurrent && (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<RotateCcw className="h-3 w-3" />}
                      disabled={saving}
                      onClick={() => onRollback(v.versionNo)}
                    >
                      {t('sp.versions.rollbackButton')}
                    </Button>
                  )}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-soft">
                  <div className="num flex flex-wrap items-center gap-3 font-mono">
                    <span>
                      {t('sp.versions.metricContainers', {
                        containers: v.metrics.totalContainers,
                        teu: v.metrics.totalTeu,
                        plural: v.metrics.totalContainers === 1 ? '' : 's',
                      })}
                    </span>
                    <span>
                      {t('sp.versions.metricWeightedLoad')}
                      <b className="text-ok">{v.metrics.weightedLoadPct}%</b>
                    </span>
                    <span>
                      {t('sp.versions.metricMinContainer')}
                      {v.metrics.minCtnLoadPct}%
                    </span>
                    <span>
                      {t('sp.versions.metricCargoWeight')}
                      {v.metrics.totalCargoKg.toLocaleString()} kg
                    </span>
                    {v.metrics.unplacedCount > 0 && (
                      <span className="text-warn">
                        {t('sp.versions.metricUnplaced', {
                          count: v.metrics.unplacedCount,
                          plural: v.metrics.unplacedCount === 1 ? '' : 's',
                        })}
                      </span>
                    )}
                  </div>
                  <div className="text-muted">
                    {v.createdByName || t('sp.versions.systemActor')} ·{' '}
                    {new Date(v.createdAt).toLocaleString()}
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
