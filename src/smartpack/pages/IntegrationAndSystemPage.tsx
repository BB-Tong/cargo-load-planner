import { Activity, Play, PlusCircle, ShieldCheck } from 'lucide-react';
import { Button } from '../../ui/common/Button';
import { Card, CardHeader } from '../../ui/common/Card';
import { useSmartPackStore } from '../store';

export function IntegrationAndSystemPage() {
  const { inboundLogs, outboundLogs, actualRecords, activeRole, brandFilter, injectMockOrder, runActualRecalcMock } =
    useSmartPackStore();

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h2 className="text-sm font-semibold text-ink">KDMS / ESB 接口集成、XXL-JOB 调度与实绩复盘</h2>
          <p className="text-xs text-muted">
            模拟「ESB 异步报文接入 → 中间表 → XXL-JOB 定时解析 → 方案回推 → 现场扫码实绩同口径重算」全链路。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" icon={<PlusCircle className="h-4 w-4" />} onClick={injectMockOrder}>
            Mock 注入新 KD 订单 (10托齐套)
          </Button>
          <Button variant="secondary" size="sm" icon={<Play className="h-4 w-4" />} onClick={runActualRecalcMock}>
            执行 XXL-JOB 实绩满载率重算
          </Button>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Card className="p-4">
          <CardHeader icon={<Activity />} title="接收报文日志 (int_inbound_log)" />
          <div className="mt-3 space-y-2 text-xs">
            {inboundLogs.map((l) => (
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
            ))}
          </div>
        </Card>

        <Card className="p-4">
          <CardHeader icon={<Activity />} title="推 ESB 记录 (int_esb_outbound_log)" />
          <div className="mt-3 space-y-2 text-xs">
            {outboundLogs.map((l) => (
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
            ))}
          </div>
        </Card>
      </div>

      <Card className="p-4">
        <h3 className="mb-3 text-sm font-semibold text-ink">装柜实绩回传与满载率同口径重算复盘 (biz_actual_loading_record)</h3>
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
                <td className="num px-3 py-2 font-mono font-semibold text-accent-strong">{r.actualLoadPct}%</td>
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
      </Card>

      <Card className="p-4 text-xs">
        <div className="flex items-center gap-2 font-semibold text-ink">
          <ShieldCheck className="h-4 w-4 text-ok" /> SSO + 本地 RBAC 与多维数据隔离状态
        </div>
        <div className="mt-2 text-ink-soft">
          当前体验角色：<b className="font-mono text-ink">{activeRole}</b> · 当前品牌隔离范围：
          <b className="font-mono text-accent-strong">{brandFilter}</b>（可在右上角切换品牌体验 MyBatis-Plus 拦截效果）。
        </div>
      </Card>
    </div>
  );
}
