import { Activity, Play, Plus, PlusCircle, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../ui/common/Button';
import { Card, CardHeader } from '../../ui/common/Card';
import { Modal } from '../../ui/common/Modal';
import { useAuthStore } from '../authStore';
import { useSmartPackStore } from '../store';
import type { ActualLoadingRecord, ConcreteBrandCode } from '../types';

export function IntegrationAndSystemPage() {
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
          <h2 className="text-sm font-semibold text-ink">接口集成日志、Mock 接入与装柜实绩复盘</h2>
          <p className="text-xs text-muted">
            保留标准 REST / Mock 报文接入与实绩回传记录持久化（未来可平滑挂载真实 ESB / KDMS）。
          </p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              icon={<PlusCircle className="h-4 w-4" />}
              onClick={() => void injectMockOrder()}
            >
              Mock 注入新 KD 订单 (10托齐套)
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Play className="h-4 w-4" />}
              onClick={() => void runActualRecalcMock()}
            >
              模拟实绩重算记录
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
              手工录入实绩
            </Button>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Card className="p-4">
          <CardHeader icon={<Activity />} title="接收报文日志 (inbound_logs)" />
          <div className="mt-3 space-y-2 text-xs">
            {inboundLogs.length === 0 ? (
              <div className="text-muted">暂无入站报文日志</div>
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
          <CardHeader icon={<Activity />} title="推 ESB 记录 (esb_outbound_logs)" />
          <div className="mt-3 space-y-2 text-xs">
            {outboundLogs.length === 0 ? (
              <div className="text-muted">暂无出站推送日志</div>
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
        <h3 className="mb-3 text-sm font-semibold text-ink">
          装柜实绩回传与满载率同口径重算复盘 (actual_loading_records)
        </h3>
        {actualRecords.length === 0 ? (
          <div className="text-xs text-muted">暂无实绩复盘记录</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-line bg-canvas/70 text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">虚拟柜号</th>
                <th className="px-3 py-2 font-medium">实际箱号</th>
                <th className="px-3 py-2 font-medium">柜型</th>
                <th className="px-3 py-2 font-medium">计划满载率</th>
                <th className="px-3 py-2 font-medium">实绩重算满载率</th>
                <th className="px-3 py-2 font-medium">差异归因</th>
                <th className="px-3 py-2 font-medium">重算时间</th>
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
          <ShieldCheck className="h-4 w-4 text-ok" /> 服务端 RBAC + PostgreSQL RLS 与品牌行级隔离已启用
        </div>
        <div className="mt-2 text-ink-soft">
          当前认证角色：<b className="font-mono text-ink">{activeRole}</b> · 当前品牌视图范围：
          <b className="font-mono text-accent-strong">{brandFilter}</b>（所有查询与写入均由服务端独立校验登录态、角色权限与组织/品牌归属）。
        </div>
      </Card>

      <Modal
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        title="手工录入装柜实绩复盘"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setManualOpen(false)}>
              取消
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleManualSubmit()}>
              保存记录
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <label className="space-y-1">
            <span className="font-medium text-ink">品牌</span>
            <select
              value={brandCode}
              onChange={(e) => setBrandCode(e.target.value as ConcreteBrandCode)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3"
            >
              {allowedBrands.map((b) => (
                <option key={b} value={b}>
                  {b === 'GAC_AION' ? '广汽埃安' : '广汽传祺'}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">柜型</span>
            <input
              type="text"
              value={containerCode}
              onChange={(e) => setContainerCode(e.target.value)}
              className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">虚拟柜号</span>
            <input
              type="text"
              value={virtualCtnNo}
              onChange={(e) => setVirtualCtnNo(e.target.value)}
              placeholder="VCTN-261207-01"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">实际箱号</span>
            <input
              type="text"
              value={realCtnNo}
              onChange={(e) => setRealCtnNo(e.target.value)}
              placeholder="CSLU6428910"
              className="h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">计划满载率 (%)</span>
            <input
              type="number"
              step="0.1"
              value={plannedLoadPct}
              onChange={(e) => setPlannedLoadPct(Number(e.target.value))}
              className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">实绩满载率 (%)</span>
            <input
              type="number"
              step="0.1"
              value={actualLoadPct}
              onChange={(e) => setActualLoadPct(Number(e.target.value))}
              className="num h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
            />
          </label>
          <label className="space-y-1">
            <span className="font-medium text-ink">差异归因</span>
            <select
              value={diffReasonCode}
              onChange={(e) =>
                setDiffReasonCode(e.target.value as ActualLoadingRecord['diffReasonCode'])
              }
              className="h-9 w-full rounded-lg border border-line bg-card px-3"
            >
              <option value="MATCH">MATCH · 与计划一致</option>
              <option value="SHORT_LOAD">SHORT_LOAD · 少装</option>
              <option value="WRONG_LOAD">WRONG_LOAD · 错装</option>
              <option value="SWAP">SWAP · 换位</option>
            </select>
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="font-medium text-ink">差异说明</span>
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
