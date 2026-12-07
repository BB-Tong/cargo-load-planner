import {
  AlertTriangle,
  Ban,
  Box,
  CheckSquare,
  DatabaseZap,
  Edit3,
  FileSpreadsheet,
  Layers,
  Play,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
  Truck,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../ui/common/Button';
import { Card } from '../../ui/common/Card';
import { SegmentedControl } from '../../ui/common/fields';
import { CsvImportModal } from '../components/CsvImportModal';
import { OrderFormModal } from '../components/OrderFormModal';
import { UnitFormModal } from '../components/UnitFormModal';
import { DEFAULT_STRATEGY, useSmartPackStore } from '../store';
import type { BearingLevel, KdOrder, LoadingStrategy, LoadingUnit } from '../types';

export function OrdersPage({ initialTab = 'orders' }: { initialTab?: 'orders' | 'items' }) {
  const {
    orders,
    items,
    units,
    plans,
    actualRecords,
    activeRole,
    brandFilter,
    loadingData,
    lastPrecheckIssues,
    solveOrders,
    clearPrecheckIssues,
    openEditorForPlan,
    voidOrderPlans,
    overrideUnitAttr,
    seedDemoData,
    showToast,
  } = useSmartPackStore();

  const canWriteOrders = activeRole === 'BIZ_ADMIN' || activeRole === 'LOAD_PLANNER';
  const isAdmin = activeRole === 'BIZ_ADMIN';

  const [tab, setTab] = useState<'orders' | 'items'>(initialTab);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [selectedUnitIds, setSelectedUnitIds] = useState<string[]>([]);
  const [strategyModalOpen, setStrategyModalOpen] = useState(false);
  const [strategy, setStrategy] = useState<LoadingStrategy>(DEFAULT_STRATEGY);
  const [solvingProgress, setSolvingProgress] = useState<number | null>(null);
  const [overrideTarget, setOverrideTarget] = useState<LoadingUnit | null>(null);
  const [overrideBearing, setOverrideBearing] = useState<BearingLevel>('C');
  const [overrideHaz, setOverrideHaz] = useState(false);
  const [overrideHazCls, setOverrideHazCls] = useState('9');
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<KdOrder | null>(null);
  const [unitModalOpen, setUnitModalOpen] = useState(false);
  const [csvModalOpen, setCsvModalOpen] = useState(false);

  const visibleOrders = orders.filter((o) => brandFilter === 'ALL' || o.brandCode === brandFilter);
  const visibleOrderSet = new Set(visibleOrders.map((o) => o.id));
  const visibleItems = items.filter((it) => visibleOrderSet.has(it.orderId));
  const recPlan = plans.find((p) => p.isRecommended) ?? plans[0];
  const latestActual = actualRecords[0];

  const toggleOrder = (id: string) => {
    setSelectedOrderIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleUnit = (id: string) => {
    setSelectedUnitIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleOpenStrategy = () => {
    if (tab === 'orders' && selectedOrderIds.length === 0) {
      showToast('请先勾选至少一个 KD 订单', 'warn');
      return;
    }
    if (tab === 'items' && selectedUnitIds.length === 0) {
      showToast('请先勾选至少一条已打托的未计划明细', 'warn');
      return;
    }
    setStrategyModalOpen(true);
  };

  const handleRunSolve = async () => {
    setStrategyModalOpen(false);
    setSolvingProgress(35);

    const targetOrders =
      tab === 'orders'
        ? selectedOrderIds
        : Array.from(new Set(units.filter((u) => selectedUnitIds.includes(u.id)).map((u) => u.orderId)));

    try {
      await solveOrders(targetOrders, tab === 'items' ? selectedUnitIds : null, strategy);
    } finally {
      setSolvingProgress(null);
    }
  };

  const openOverrideModal = (u: LoadingUnit) => {
    setOverrideTarget(u);
    setOverrideBearing(u.bearingLevel);
    setOverrideHaz(u.isHazmat);
    setOverrideHazCls(u.hazmatClass ?? '9');
  };

  return (
    <div className="space-y-3">
      {/* Compact KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="flex items-center justify-between px-4 py-3">
          <div>
            <div className="text-[11px] text-muted">在管 KD 批次订单</div>
            <div className="num font-mono text-lg font-semibold text-ink">{visibleOrders.length} 笔</div>
          </div>
          <Layers className="h-4 w-4 text-muted" />
        </Card>
        <Card className="flex items-center justify-between px-4 py-3">
          <div>
            <div className="text-[11px] text-muted">已打托装柜单元</div>
            <div className="num font-mono text-lg font-semibold text-ink">{units.length} 托</div>
          </div>
          <Box className="h-4 w-4 text-muted" />
        </Card>
        <Card className="flex items-center justify-between px-4 py-3">
          <div>
            <div className="text-[11px] text-muted">当前推荐方案装载率</div>
            <div className="num font-mono text-lg font-semibold text-ok">{recPlan ? `${recPlan.weightedLoadPct}%` : '--'}</div>
          </div>
          <CheckSquare className="h-4 w-4 text-ok" />
        </Card>
        <Card className="flex items-center justify-between px-4 py-3">
          <div>
            <div className="text-[11px] text-muted">最近实绩满载偏差</div>
            <div className="num font-mono text-lg font-semibold text-ink">
              {latestActual ? `${(latestActual.actualLoadPct - latestActual.plannedLoadPct).toFixed(1)}pp` : '--'}
            </div>
          </div>
          <Truck className="h-4 w-4 text-muted" />
        </Card>
      </div>

      <Card className="flex flex-wrap items-center justify-between gap-3 p-3.5">
        <SegmentedControl<'orders' | 'items'>
          size="md"
          label="订单视图切换"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'orders', label: `KD 订单列表 (${visibleOrders.length})` },
            { value: 'items', label: `零件明细与打托 (${visibleItems.length})` },
          ]}
        />
        {canWriteOrders && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              icon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => {
                setEditingOrder(null);
                setOrderModalOpen(true);
              }}
            >
              新建订单
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={visibleOrders.length === 0}
              icon={<Box className="h-3.5 w-3.5" />}
              onClick={() => setUnitModalOpen(true)}
            >
              新增托盘
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<FileSpreadsheet className="h-3.5 w-3.5" />}
              onClick={() => setCsvModalOpen(true)}
            >
              CSV 批量导入
            </Button>
            <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={handleOpenStrategy}>
              创建装柜方案
            </Button>
          </div>
        )}
      </Card>

      {tab === 'orders' && visibleOrders.length === 0 && !loadingData && (
        <Card className="p-8 text-center">
          <div className="text-sm font-semibold text-ink">暂无 KD 业务订单</div>
          <p className="mt-1 text-xs text-muted">
            当前数据库尚未录入 KD 批次订单。您可以通过手工建单、CSV 批量导入快速创建，或由管理员一键加载演示数据。
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {canWriteOrders && (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={() => {
                    setEditingOrder(null);
                    setOrderModalOpen(true);
                  }}
                >
                  手工新建订单
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<FileSpreadsheet className="h-3.5 w-3.5" />}
                  onClick={() => setCsvModalOpen(true)}
                >
                  CSV 批量导入
                </Button>
              </>
            )}
            {isAdmin && (
              <Button
                size="sm"
                variant="secondary"
                icon={<DatabaseZap className="h-3.5 w-3.5" />}
                onClick={() => void seedDemoData()}
              >
                一键加载演示数据
              </Button>
            )}
          </div>
        </Card>
      )}

      {tab === 'orders' && visibleOrders.length > 0 && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas/70 text-muted">
                <tr>
                  <th className="w-10 px-4 py-3 font-medium">选择</th>
                  <th className="px-3 py-3 font-medium">KD 订单号</th>
                  <th className="px-3 py-3 font-medium">批次号 (订单 / 生产)</th>
                  <th className="px-3 py-3 font-medium">品牌 / 模式</th>
                  <th className="px-3 py-3 font-medium">目的国 / 船司 / ETD</th>
                  <th className="px-3 py-3 font-medium">车型台套</th>
                  <th className="px-3 py-3 font-medium">打托齐套进度</th>
                  <th className="px-3 py-3 font-medium">装柜方案状态</th>
                  <th className="px-4 py-3 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleOrders.map((o) => {
                  const orderItems = items.filter((it) => it.orderId === o.id);
                  const packedCount = orderItems.filter((it) => it.palletNo || it.withRackFlag).length;
                  const isKitComplete = packedCount === orderItems.length;
                  const checked = selectedOrderIds.includes(o.id);

                  return (
                    <tr key={o.id} className={`border-b border-line/60 ${checked ? 'bg-accent-soft/50' : 'hover:bg-black/[0.02]'}`}>
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOrder(o.id)}
                          className="h-4 w-4 rounded border-line-strong accent-accent"
                        />
                      </td>
                      <td className="num px-3 py-3 font-mono font-semibold text-ink">{o.orderNo}</td>
                      <td className="num px-3 py-3">
                        <div className="font-mono text-ink-soft">{o.orderBatchNo}</div>
                        <div className="font-mono text-[10.5px] text-muted">{o.prodBatchNo}</div>
                      </td>
                      <td className="px-3 py-3">
                        <span className="rounded bg-canvas px-1.5 py-0.5 font-medium text-ink-soft">
                          {o.brandCode === 'GAC_AION' ? '广汽埃安' : '广汽传祺'}
                        </span>{' '}
                        <span className="rounded bg-info-soft px-1.5 py-0.5 font-semibold text-info">{o.kdMode}</span>
                      </td>
                      <td className="px-3 py-3">
                        <div className="text-ink-soft">
                          {o.destCountryName} ({o.destCountry}) · {o.shippingLine}
                        </div>
                        <div className="num text-[10.5px] text-muted">ETD: {o.etdDate}</div>
                      </td>
                      <td className="px-3 py-3 font-medium text-ink">
                        {o.vehicleModel} · {o.setQty} 台
                      </td>
                      <td className="num px-3 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                            isKitComplete ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'
                          }`}
                        >
                          {packedCount} / {orderItems.length} {isKitComplete ? '已齐套' : '缺托盘'}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <span className="rounded bg-canvas px-2 py-0.5 font-medium text-ink-soft">{o.planStatus}</span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex justify-end gap-1.5">
                          {canWriteOrders && (
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Edit3 className="h-3 w-3" />}
                              onClick={() => {
                                setEditingOrder(o);
                                setOrderModalOpen(true);
                              }}
                            >
                              编辑
                            </Button>
                          )}
                          {(() => {
                            const orderPlan =
                              plans.find((p) => p.orderIds.includes(o.id) && p.planStatus === 'SELECTED') ??
                              plans.find((p) => p.orderIds.includes(o.id) && p.isRecommended) ??
                              plans.find((p) => p.orderIds.includes(o.id) && p.planStatus !== 'VOIDED');
                            return orderPlan ? (
                              <Button size="sm" variant="primary" icon={<Box className="h-3 w-3" />} onClick={() => openEditorForPlan(orderPlan.id)}>
                                查看 3D 方案
                              </Button>
                            ) : null;
                          })()}
                          {canWriteOrders && o.planStatus !== 'UNPLANNED' && o.planStatus !== 'VOIDED' && (
                            <Button
                              size="sm"
                              variant="danger"
                              icon={<Ban className="h-3 w-3" />}
                              onClick={() => void voidOrderPlans(o.id)}
                            >
                              取消方案
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'items' && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas/70 text-muted">
                <tr>
                  <th className="w-10 px-4 py-3 font-medium">勾选</th>
                  <th className="px-3 py-3 font-medium">订单号</th>
                  <th className="px-3 py-3 font-medium">零件号 / 名称</th>
                  <th className="px-3 py-3 font-medium">托盘号 (LoadingUnit)</th>
                  <th className="px-3 py-3 font-medium">外廓尺寸(mm) / 毛重</th>
                  <th className="px-3 py-3 font-medium">承重等级</th>
                  <th className="px-3 py-3 font-medium">危险品</th>
                  <th className="px-3 py-3 font-medium">计划状态</th>
                  <th className="px-4 py-3 text-right font-medium">手工覆写</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((it) => {
                  const unit = units.find((u) => u.id === it.loadingUnitId);
                  const order = orders.find((o) => o.id === it.orderId);
                  const selectable = Boolean(unit && unit.planStatus === 'UNPLANNED');
                  const checked = unit ? selectedUnitIds.includes(unit.id) : false;

                  return (
                    <tr key={it.id} className="border-b border-line/60 hover:bg-black/[0.02]">
                      <td className="px-4 py-2.5">
                        <input
                          type="checkbox"
                          disabled={!selectable}
                          checked={checked}
                          onChange={() => unit && toggleUnit(unit.id)}
                          className="h-4 w-4 rounded border-line-strong accent-accent disabled:opacity-40"
                        />
                      </td>
                      <td className="num px-3 py-2.5 font-mono text-ink-soft">{order?.orderNo}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-ink">{it.partName}</div>
                        <div className="num font-mono text-[10.5px] text-muted">
                          {it.partNo} · 需求 {it.reqQty} / 已打托 {it.packedQty}
                        </div>
                      </td>
                      <td className="num px-3 py-2.5 font-mono">
                        {unit ? (
                          <span className="font-semibold text-info">{unit.unitCode}</span>
                        ) : (
                          <span className="font-semibold text-bad">未打托 (缺失)</span>
                        )}
                      </td>
                      <td className="num px-3 py-2.5 font-mono text-ink-soft">
                        {unit ? `${unit.lengthMm}×${unit.widthMm}×${unit.heightMm} / ${unit.grossWeightKg}kg` : '--'}
                      </td>
                      <td className="px-3 py-2.5">
                        {unit ? (
                          <span className="inline-flex items-center gap-1 rounded bg-canvas px-1.5 py-0.5 font-mono font-bold text-ink">
                            {unit.bearingLevel}
                            <span className="font-sans text-[9.5px] font-normal text-muted">
                              ({unit.bearingSource === 'MANUAL' ? '手工' : '推导'})
                            </span>
                          </span>
                        ) : (
                          it.bearingLevel
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {(unit?.isHazmat ?? it.isHazmat) ? (
                          <span className="inline-flex items-center gap-0.5 rounded bg-bad-soft px-1.5 py-0.5 font-semibold text-bad">
                            <ShieldAlert className="h-3 w-3" /> {unit?.hazmatClass ?? it.hazmatClass}类
                          </span>
                        ) : (
                          <span className="text-muted">普货</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                            (unit?.planStatus ?? it.planStatus) === 'PLANNED'
                              ? 'bg-ok-soft text-ok'
                              : 'bg-warn-soft text-warn'
                          }`}
                        >
                          {(unit?.planStatus ?? it.planStatus) === 'PLANNED' ? '已计划' : '未计划'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {unit && canWriteOrders && (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<SlidersHorizontal className="h-3 w-3" />}
                            onClick={() => openOverrideModal(unit)}
                          >
                            覆写属性
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Strategy Configuration Modal */}
      {strategyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]">
          <Card className="w-full max-w-2xl p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-base font-semibold text-ink">配置装柜策略 · 触发 10 步智能引擎</h3>
              <button onClick={() => setStrategyModalOpen(false)} className="rounded p-1 text-muted hover:bg-black/5">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 text-xs sm:grid-cols-2">
              <div>
                <label className="font-semibold text-ink-soft">柜型模式</label>
                <select
                  value={strategy.containerMode}
                  onChange={(e) => setStrategy({ ...strategy, containerMode: e.target.value as LoadingStrategy['containerMode'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="MIXED">混合柜型 (优先 40HQ/40GP + 尾柜20GP)</option>
                  <option value="SINGLE">单柜型 (统一 40HQ)</option>
                  <option value="AUTO">系统不限智能推荐</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-ink-soft">目标最高装载率 (%)</label>
                <input
                  type="number"
                  value={strategy.targetMaxLoadPct}
                  onChange={(e) => setStrategy({ ...strategy, targetMaxLoadPct: Number(e.target.value) })}
                  className="num mt-1 h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
                />
              </div>

              <div>
                <label className="font-semibold text-ink-soft">同批次相同零件优先相邻</label>
                <select
                  value={strategy.samePartGrouping}
                  onChange={(e) => setStrategy({ ...strategy, samePartGrouping: e.target.value as LoadingStrategy['samePartGrouping'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="FLAT">Y2 · 优先平铺相邻</option>
                  <option value="VERTICAL">Y1 · 优先竖放相邻</option>
                  <option value="NONE">N · 不约束自由填空</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-ink-soft">危险品混装策略 (IMDG)</label>
                <select
                  value={strategy.hazmatMixMode}
                  onChange={(e) => setStrategy({ ...strategy, hazmatMixMode: e.target.value as LoadingStrategy['hazmatMixMode'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="CONDITIONAL_DOOR">条件允许 (尾数合规混装·靠门不压顶)</option>
                  <option value="FORBID">禁止混装 (危险品独立成柜)</option>
                  <option value="ALLOW">允许自由混装</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-ink-soft">齐套校验批次口径</label>
                <select
                  value={strategy.kitBatchScope}
                  onChange={(e) => setStrategy({ ...strategy, kitBatchScope: e.target.value as LoadingStrategy['kitBatchScope'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="ORDER">按订单批次 (order_batch_no)</option>
                  <option value="PROD">按生产批次 (prod_batch_no)</option>
                  <option value="SHIP">按发运批次 (ship_batch_no)</option>
                </select>
              </div>

              <div className="flex flex-col justify-center gap-2 pt-1">
                <label className="flex items-center gap-2 font-medium text-ink-soft">
                  <input
                    type="checkbox"
                    checked={strategy.kitCheck}
                    onChange={(e) => setStrategy({ ...strategy, kitCheck: e.target.checked })}
                    className="accent-accent"
                  />
                  开启步骤 1 齐套校验 (缺失托号强阻断)
                </label>
                <label className="flex items-center gap-2 font-medium text-ink-soft">
                  <input
                    type="checkbox"
                    checked={strategy.allowTailDowngrade}
                    onChange={(e) => setStrategy({ ...strategy, allowTailDowngrade: e.target.checked })}
                    className="accent-accent"
                  />
                  尾柜允许降柜型 (如 40HQ → 20GP)
                </label>
                <label className="flex items-center gap-2 font-medium text-ink-soft">
                  <input
                    type="checkbox"
                    checked={strategy.crossPalletSupport}
                    onChange={(e) => setStrategy({ ...strategy, crossPalletSupport: e.target.checked })}
                    className="accent-accent"
                  />
                  开启跨托承托 (需垫板分摊)
                </label>
                <label className="flex items-center gap-2 font-medium text-ink-soft">
                  <input
                    type="checkbox"
                    checked={strategy.allowOrderMerge}
                    onChange={(e) => setStrategy({ ...strategy, allowOrderMerge: e.target.checked })}
                    className="accent-accent"
                  />
                  允许同船期多订单尾数拼柜
                </label>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2 border-t border-line pt-4">
              <Button variant="secondary" onClick={() => setStrategyModalOpen(false)}>
                取消
              </Button>
              <Button variant="primary" icon={<CheckSquare className="h-4 w-4" />} onClick={() => void handleRunSolve()}>
                确认并启动 3 策略求解
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Solving Progress Modal */}
      {solvingProgress !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-md p-6 text-center">
            <div className="text-sm font-semibold text-ink">正在并行求解 3 套候选方案...</div>
            <p className="mt-1 text-xs text-muted">执行 10 步排布流水线 · 18 条重排回退 · CTU/VGM/IMDG 海运校验</p>
            <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-black/[0.06]">
              <div className="h-full bg-accent transition-all duration-200" style={{ width: `${solvingProgress}%` }} />
            </div>
            <div className="num mt-2 font-mono text-xs text-accent-strong">{solvingProgress}%</div>
          </Card>
        </div>
      )}

      {/* Step 1 Precheck Blocking Modal */}
      {lastPrecheckIssues.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-xl border-bad/30 p-6">
            <div className="flex items-center gap-2 text-base font-semibold text-bad">
              <AlertTriangle className="h-5 w-5" /> 步骤 1 数据预校验未通过（已阻断生成方案）
            </div>
            <p className="mt-1 text-xs text-ink-soft">
              检测到以下明细缺失托盘号或未齐套。可在 KDMS 补齐打托后重试，或在策略弹窗关闭「齐套校验」以仅排已打托部分：
            </p>
            <div className="mt-3 max-h-60 overflow-y-auto rounded-lg border border-bad/20 bg-bad-soft/60 p-3 text-xs">
              {lastPrecheckIssues.map((iss, i) => (
                <div key={i} className="mb-1.5 last:mb-0">
                  <span className="font-mono font-semibold text-ink">[{iss.orderNo}] {iss.unitOrItemCode}</span>：
                  <span className="text-bad">{iss.reason}</span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end">
              <Button variant="primary" onClick={clearPrecheckIssues}>
                我知道了
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Bearing / Hazmat Manual Override Modal */}
      {overrideTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-md p-6">
            <h3 className="text-sm font-semibold text-ink">手工覆写单元属性 · {overrideTarget.unitCode}</h3>
            <p className="mt-1 text-xs text-muted">{overrideTarget.unitName}</p>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="font-semibold text-ink-soft">承重等级 (A-D)</label>
                <select
                  value={overrideBearing}
                  onChange={(e) => setOverrideBearing(e.target.value as BearingLevel)}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="A">A · 只能放底（严禁叠放于他物上）</option>
                  <option value="B">B · 可放底（可落于 A 上或地板）</option>
                  <option value="C">C · 可叠放（标准木箱/周转箱）</option>
                  <option value="D">D · 必须顶层（上方严禁压货）</option>
                </select>
              </div>
              <label className="flex items-center gap-2 font-semibold text-ink-soft">
                <input type="checkbox" checked={overrideHaz} onChange={(e) => setOverrideHaz(e.target.checked)} className="accent-accent" />
                标记为 IMDG 危险品
              </label>
              {overrideHaz && (
                <div>
                  <label className="font-semibold text-ink-soft">IMDG 类别</label>
                  <input
                    value={overrideHazCls}
                    onChange={(e) => setOverrideHazCls(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
                  />
                </div>
              )}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setOverrideTarget(null)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  void overrideUnitAttr(overrideTarget.id, overrideBearing, overrideHaz, overrideHazCls);
                  setOverrideTarget(null);
                }}
              >
                保存覆写
              </Button>
            </div>
          </Card>
        </div>
      )}

      <OrderFormModal
        open={orderModalOpen}
        initialOrder={editingOrder}
        onClose={() => {
          setOrderModalOpen(false);
          setEditingOrder(null);
        }}
      />
      <UnitFormModal
        open={unitModalOpen}
        orders={visibleOrders}
        defaultOrderId={selectedOrderIds[0]}
        onClose={() => setUnitModalOpen(false)}
      />
      <CsvImportModal open={csvModalOpen} onClose={() => setCsvModalOpen(false)} />
    </div>
  );
}
