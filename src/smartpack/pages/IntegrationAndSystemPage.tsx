import { Activity, Play, Plus, PlusCircle, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/common/Button';
import { Card, CardHeader } from '../../ui/common/Card';
import { Modal } from '../../ui/common/Modal';
import { useAuthStore } from '../authStore';
import { useSmartPackStore } from '../store';
import type { ActualLoadingRecord, ConcreteBrandCode } from '../types';

export function IntegrationAndSystemPage() {
  const { t } = useI18n();
  const { user } = useAuthStore();
  const {
    inboundLogs,
    outboundLogs,
    actualRecords,
    activeRole,
    brandFilter,
    injectMockOrder,
    runActualRecalcMock,
    createActualRecord,
  } = useSmartPackStore();

  const canWrite = activeRole === 'BIZ_ADMIN' || activeRole === 'LOAD_PLANNER';
  const allowedBrands: ConcreteBrandCode[] =
    user?.role === 'BIZ_ADMIN'
      ? ['GAC_AION', 'GAC_TRUMPCHI']
      : user?.allowedBrands?.length
        ? user.allowedBrands
        : ['GAC_AION'];

  const [manualOpen, setManualOpen] = useState(false);
  const [brandCode, setBrandCode] = useState<ConcreteBrandCode>(allowedBrands[0]);
  const [virtualCtnNo, setVirtualCtnNo] = useState('');
  const [realCtnNo, setRealCtnNo] = useState('');
  const [containerCode, setContainerCode] = useState('40HQ');
  const [plannedLoadPct, setPlannedLoadPct] = useState(86);
  const [actualLoadPct, setActualLoadPct] = useState(84.5);
  const [diffReasonCode, setDiffReasonCode] =
    useState<ActualLoadingRecord['diffReasonCode']>('MATCH');
  const [diffNote, setDiffNote] = useState('');

  const handleManualSubmit = async () => {
    if (!virtualCtnNo.trim() || !realCtnNo.trim()) return;
    const ok = await createActualRecord({
      brandCode,
      virtualCtnNo: virtualCtnNo.trim(),
      realCtnNo: realCtnNo.trim(),
      containerCode: containerCode.trim() || '40HQ',
      plannedLoadPct: Number(plannedLoadPct),
      actualLoadPct: Number(actualLoadPct),
      diffReasonCode,
      diffNote: diffNote.trim(),
    });
    if (ok) {
      setManualOpen(false);
      setVirtualCtnNo('');
      setRealCtnNo('');
      setDiffNote('');
    }
  };

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h2 className="text-sm font-semibold text-ink">{t('sp.integration.title')}</h2>
          <p className="text-xs text-muted">{t('sp.integration.subtitle')}</p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              icon={<PlusCircle className="h-4 w-4" />}
              onClick={() => void injectMockOrder()}
            >
              {t('sp.integration.btnMockOrder')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Play className="h-4 w-4" />}
              onClick={() => void runActualRecalcMock()}
            >
              {t('sp.integration.btnRecalcMock')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus className="h-4 w-4" />}
              onClick={() => {
                setBrandCode(allowedBrands[0]);
                setManualOpen(true);
              }}
            >
              {t('sp.integration.btnManualActual')}
            </Button>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Card className="p-4">
          <CardHeader icon={<Activity />} title={t('sp.integration.inboundTitle')} />
          <div className="mt-3 space-y-2 text-xs">
            {inboundLogs.length === 0 ? (
              <div className="text-muted">{t('sp.integration.inboundEmpty')}</div>
            ) : (
              inboundLogs.map((l) => (
                <div key={l.id} className="rounded-lg border border-line bg-canvas/50 p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="num font-mono font-semibold text-ink">{l.traceId}</span>
                    <span className="rounded bg-ok-soft px-1.5 py-0.5 text-[10px] font-semibold text-ok">
                      {l.processStatus}
                    </span>
                  </div>
                  <div className="mt-1 text-ink-soft">
                    [{l.sourceSys} · {l.bizType}] {l.summary}
                  </div>
                  <div className="num mt-0.5 font-mono text-[10px] text-muted">{l.receivedTime}</div>
                </div>
              ))
            )}
          </div>
        </Card>

        <Card className="p-4">
          <CardHeader icon={<Activity />} title={t('sp.integration.outboundTitle')} />
          <div className="mt-3 space-y-2 text-xs">
            {outboundLogs.length === 0 ? (
              <div className="text-muted">{t('sp.integration.outboundEmpty')}</div>
            ) : (
              outboundLogs.map((l) => (
                <div key={l.id} className="rounded-lg border border-line bg-canvas/50 p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="num font-mono font-semibold text-ink">{l.traceId}</span>
                    <span className="rounded bg-info-soft px-1.5 py-0.5 text-[10px] font-semibold text-info">
                      {l.sendStatus}
                    </span>
                  </div>
                  <div className="mt-1 text-ink-soft">
                    [{l.bizType} · {l.bizRefNo}] {l.summary}
                  </div>
                  <div className="num mt-0.5 font-mono text-[10px] text-muted">{l.createTime}</div>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      <Card className="p-4">
        <h3 className="mb-3 text-sm font-semibold text-ink">{t('sp.integration.actualTitle')}</h3>
        {actualRecords.length === 0 ? (
          <div className="text-xs text-muted">{t('sp.integration.actualEmpty')}</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas/70 text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">{t('sp.integration.colVirtualCtnNo')}</th>
                <th className="px-3 py-2 font-medium">{t('sp.integration.colRealCtnNo')}</th>
                <th className="px-3 py-2 font-medium">{t('sp.integration.colContainerType')}</th>
                <th className="px-3 py-2 font-medium">{t('sp.integration.colPlannedLoadPct')}</th>
                <th className="px-3 py-2 font-medium">{t('sp.integration.colActualLoadPct')}</th>
                <th className="px-3 py-2 font-medium">{t('sp.integration.colDiffReason')}</th>
                <th className="px-3 py-2 font-medium">{t('sp.integration.colRecalcTime')}</th>
              </tr>
            </thead>
            <tbody>
              {actualRecords.map((r) => (
                <tr key={r.id} className="border-b border-line/60">
                  <td className="num px-3 py-2 font-mono font-semibold text-ink">{r.virtualCtnNo}</td>
                  <td className="num px-3 py-2 font-mono text-ink-soft">{r.realCtnNo}</td>
                  <td className="px-3 py-2 font-semibold">{r.containerCode}</td>
                  <td className="num px-3 py-2 font-mono">{r.plannedLoadPct}%</td>
                  <td className="num px-3 py-2 font-mono font-semibold text-accent-strong">
                    {r.actualLoadPct}%
                  </td>
                  <td className="px-3 py-2">
                    <span className="rounded bg-warn-soft px-1.5 py-0.5 text-[10px] font-semibold text-warn">
                      {r.diffReasonCode}
                    </span>{' '}
                    <span className="text-ink-soft">{r.diffNote}</span>
                  </td>
                  <td className="num px-3 py-2 font-mono text-muted">{r.recalcTime}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card className="p-4 text-xs">
        <div className="flex items-center gap-2 font-semibold text-ink">
          <ShieldCheck className="h-4 w-4 text-ok" /> {t('sp.integration.securityTitle')}
        </div>
        <div className="mt-2 text-ink-soft">
          {t('sp.integration.currentRoleLabel')}
          <b className="font-mono text-ink">{activeRole}</b>
          {t('sp.integration.currentBrandScopeLabel')}
          <b className="font-mono text-accent-strong">{brandFilter}</b>
          {t('sp.integration.securityDescSuffix')}
        </div>
      </Card>

      <Modal
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        title={t('sp.integration.manualModalTitle')}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setManualOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleManualSubmit()}>
              {t('sp.integration.btnSaveRecord')}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <label className="space-y-1">
            <span className="font-medium text-ink">{t('sp.integration.fieldBrand')}</span>
            <select
              value={brandCode}
              onChange={(e) => setBrandCode(e.target.value as ConcreteBrandCode)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3"
            >
              {allowedBrands.map((b) => (
                <option key={b} value={b}>
                  {t(`sp.brand.${b}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">{t('sp.integration.colContainerType')}</span>
            <input
              type="text"
              value={containerCode}
              onChange={(e) => setContainerCode(e.target.value)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">{t('sp.integration.colVirtualCtnNo')}</span>
            <input
              type="text"
              value={virtualCtnNo}
              onChange={(e) => setVirtualCtnNo(e.target.value)}
              placeholder="VCTN-261207-01"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">{t('sp.integration.colRealCtnNo')}</span>
            <input
              type="text"
              value={realCtnNo}
              onChange={(e) => setRealCtnNo(e.target.value)}
              placeholder="CSLU6428910"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">{t('sp.integration.fieldPlannedLoadPct')}</span>
            <input
              type="number"
              step="0.1"
              value={plannedLoadPct}
              onChange={(e) => setPlannedLoadPct(Number(e.target.value))}
              className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">{t('sp.integration.fieldActualLoadPct')}</span>
            <input
              type="number"
              step="0.1"
              value={actualLoadPct}
              onChange={(e) => setActualLoadPct(Number(e.target.value))}
              className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">{t('sp.integration.colDiffReason')}</span>
            <select
              value={diffReasonCode}
              onChange={(e) =>
                setDiffReasonCode(e.target.value as ActualLoadingRecord['diffReasonCode'])
              }
              className="h-9 w-full rounded-lg border border-line bg-card px-3"
            >
              <option value="MATCH">{t('sp.integration.diffMatch')}</option>
              <option value="SHORT_LOAD">{t('sp.integration.diffShortLoad')}</option>
              <option value="WRONG_LOAD">{t('sp.integration.diffWrongLoad')}</option>
              <option value="SWAP">{t('sp.integration.diffSwap')}</option>
            </select>
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-ink">{t('sp.integration.fieldDiffNote')}</span>
            <input
              type="text"
              value={diffNote}
              onChange={(e) => setDiffNote(e.target.value)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3"
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
