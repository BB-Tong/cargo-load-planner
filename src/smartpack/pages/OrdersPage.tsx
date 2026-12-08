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
import { useI18n } from '../../i18n';
import { Button } from '../../ui/common/Button';
import { Card } from '../../ui/common/Card';
import { SegmentedControl } from '../../ui/common/fields';
import { CsvImportModal } from '../components/CsvImportModal';
import { OrderFormModal } from '../components/OrderFormModal';
import { UnitFormModal } from '../components/UnitFormModal';
import { DEFAULT_STRATEGY, useSmartPackStore } from '../store';
import type { BearingLevel, KdOrder, LoadingStrategy, LoadingUnit } from '../types';

export function OrdersPage({ initialTab = 'orders' }: { initialTab?: 'orders' | 'items' }) {
  const { t } = useI18n();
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
      showToast(t('sp.orders.selectAtLeastOneOrder'), 'warn');
      return;
    }
    if (tab === 'items' && selectedUnitIds.length === 0) {
      showToast(t('sp.orders.selectAtLeastOneUnit'), 'warn');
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
            <div className="text-[11px] text-muted">{t('sp.orders.kpiOrders')}</div>
            <div className="num font-mono text-lg font-semibold text-ink">
              {t('sp.orders.kpiOrdersUnit', { count: visibleOrders.length })}
            </div>
          </div>
          <Layers className="h-4 w-4 text-muted" />
        </Card>
        <Card className="flex items-center justify-between px-4 py-3">
          <div>
            <div className="text-[11px] text-muted">{t('sp.orders.kpiUnits')}</div>
            <div className="num font-mono text-lg font-semibold text-ink">
              {t('sp.orders.kpiUnitsUnit', { count: units.length })}
            </div>
          </div>
          <Box className="h-4 w-4 text-muted" />
        </Card>
        <Card className="flex items-center justify-between px-4 py-3">
          <div>
            <div className="text-[11px] text-muted">{t('sp.orders.kpiRecLoad')}</div>
            <div className="num font-mono text-lg font-semibold text-ok">{recPlan ? `${recPlan.weightedLoadPct}%` : '--'}</div>
          </div>
          <CheckSquare className="h-4 w-4 text-ok" />
        </Card>
        <Card className="flex items-center justify-between px-4 py-3">
          <div>
            <div className="text-[11px] text-muted">{t('sp.orders.kpiActualGap')}</div>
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
          label={t('sp.orders.viewSwitchLabel')}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'orders', label: t('sp.orders.tabOrders', { count: visibleOrders.length }) },
            { value: 'items', label: t('sp.orders.tabItems', { count: visibleItems.length }) },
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
              {t('sp.orders.btnNewOrder')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={visibleOrders.length === 0}
              icon={<Box className="h-3.5 w-3.5" />}
              onClick={() => setUnitModalOpen(true)}
            >
              {t('sp.orders.btnNewUnit')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<FileSpreadsheet className="h-3.5 w-3.5" />}
              onClick={() => setCsvModalOpen(true)}
            >
              {t('sp.orders.btnCsvImport')}
            </Button>
            <Button variant="primary" icon={<Play className="h-4 w-4" />} onClick={handleOpenStrategy}>
              {t('sp.orders.btnCreatePlan')}
            </Button>
          </div>
        )}
      </Card>

      {tab === 'orders' && visibleOrders.length === 0 && !loadingData && (
        <Card className="p-8 text-center">
          <div className="text-sm font-semibold text-ink">{t('sp.orders.emptyTitle')}</div>
          <p className="mt-1 text-xs text-muted">{t('sp.orders.emptyDesc')}</p>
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
                  {t('sp.orders.btnCreateOrderManual')}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<FileSpreadsheet className="h-3.5 w-3.5" />}
                  onClick={() => setCsvModalOpen(true)}
                >
                  {t('sp.orders.btnCsvImport')}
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
                {t('sp.orders.btnSeedDemo')}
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
                  <th className="w-10 px-4 py-3 font-medium">{t('sp.orders.colSelect')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.colOrderNo')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.colBatchNo')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.colBrandMode')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.colDestLine')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.colModelQty')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.colKitProgress')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.colPlanStatus')}</th>
                  <th className="px-4 py-3 text-right font-medium">{t('sp.orders.colActions')}</th>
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
                          {o.brandCode === 'GAC_AION' ? t('sp.brand.GAC_AION') : t('sp.brand.GAC_TRUMPCHI')}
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
                        {t('sp.orders.setQty', { model: o.vehicleModel, qty: o.setQty })}
                      </td>
                      <td className="num px-3 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                            isKitComplete ? 'bg-ok-soft text-ok' : 'bg-bad-soft text-bad'
                          }`}
                        >
                          {packedCount} / {orderItems.length} {isKitComplete ? t('sp.orders.kitComplete') : t('sp.orders.kitMissing')}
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
                              {t('sp.orders.btnEdit')}
                            </Button>
                          )}
                          {(() => {
                            const orderPlan =
                              plans.find((p) => p.orderIds.includes(o.id) && p.planStatus === 'SELECTED') ??
                              plans.find((p) => p.orderIds.includes(o.id) && p.isRecommended) ??
                              plans.find((p) => p.orderIds.includes(o.id) && p.planStatus !== 'VOIDED');
                            return orderPlan ? (
                              <Button size="sm" variant="primary" icon={<Box className="h-3 w-3" />} onClick={() => openEditorForPlan(orderPlan.id)}>
                                {t('sp.orders.btnView3dPlan')}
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
                              {t('sp.orders.btnVoidPlan')}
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

      {tab === 'items' && visibleItems.length === 0 && !loadingData && (
        <Card className="p-8 text-center">
          <div className="text-sm font-semibold text-ink">{t('sp.orders.itemsEmptyTitle')}</div>
          <p className="mt-1 text-xs text-muted">{t('sp.orders.itemsEmptyDesc')}</p>
        </Card>
      )}

      {tab === 'items' && visibleItems.length > 0 && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-canvas/70 text-muted">
                <tr>
                  <th className="w-10 px-4 py-3 font-medium">{t('sp.orders.itemColCheck')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.itemColOrderNo')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.itemColPart')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.itemColUnit')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.itemColDimsWeight')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.itemColBearing')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.itemColHazmat')}</th>
                  <th className="px-3 py-3 font-medium">{t('sp.orders.itemColPlanStatus')}</th>
                  <th className="px-4 py-3 text-right font-medium">{t('sp.orders.itemColOverride')}</th>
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
                          {t('sp.orders.itemQtySummary', { partNo: it.partNo, reqQty: it.reqQty, packedQty: it.packedQty })}
                        </div>
                      </td>
                      <td className="num px-3 py-2.5 font-mono">
                        {unit ? (
                          <span className="font-semibold text-info">{unit.unitCode}</span>
                        ) : (
                          <span className="font-semibold text-bad">{t('sp.orders.itemUnpacked')}</span>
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
                              ({unit.bearingSource === 'MANUAL' ? t('sp.orders.bearingManual') : t('sp.orders.bearingDerived')})
                            </span>
                          </span>
                        ) : (
                          it.bearingLevel
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {(unit?.isHazmat ?? it.isHazmat) ? (
                          <span className="inline-flex items-center gap-0.5 rounded bg-bad-soft px-1.5 py-0.5 font-semibold text-bad">
                            <ShieldAlert className="h-3 w-3" />{' '}
                            {t('sp.orders.hazmatClass', { cls: unit?.hazmatClass ?? it.hazmatClass ?? '' })}
                          </span>
                        ) : (
                          <span className="text-muted">{t('sp.orders.generalCargo')}</span>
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
                          {(unit?.planStatus ?? it.planStatus) === 'PLANNED'
                            ? t('sp.orders.statusPlanned')
                            : t('sp.orders.statusUnplanned')}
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
                            {t('sp.orders.btnOverrideAttr')}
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
              <h3 className="text-base font-semibold text-ink">{t('sp.orders.strategyModalTitle')}</h3>
              <button onClick={() => setStrategyModalOpen(false)} className="rounded p-1 text-muted hover:bg-black/5">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 text-xs sm:grid-cols-2">
              <div>
                <label className="font-semibold text-ink-soft">{t('sp.orders.strategyContainerMode')}</label>
                <select
                  value={strategy.containerMode}
                  onChange={(e) => setStrategy({ ...strategy, containerMode: e.target.value as LoadingStrategy['containerMode'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="MIXED">{t('sp.orders.modeMixed')}</option>
                  <option value="SINGLE">{t('sp.orders.modeSingle')}</option>
                  <option value="AUTO">{t('sp.orders.modeAuto')}</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-ink-soft">{t('sp.orders.strategyTargetLoad')}</label>
                <input
                  type="number"
                  value={strategy.targetMaxLoadPct}
                  onChange={(e) => setStrategy({ ...strategy, targetMaxLoadPct: Number(e.target.value) })}
                  className="num mt-1 h-9 w-full rounded-lg border border-line bg-card px-3 font-mono"
                />
              </div>

              <div>
                <label className="font-semibold text-ink-soft">{t('sp.orders.strategySamePart')}</label>
                <select
                  value={strategy.samePartGrouping}
                  onChange={(e) => setStrategy({ ...strategy, samePartGrouping: e.target.value as LoadingStrategy['samePartGrouping'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="FLAT">{t('sp.orders.groupFlat')}</option>
                  <option value="VERTICAL">{t('sp.orders.groupVertical')}</option>
                  <option value="NONE">{t('sp.orders.groupNone')}</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-ink-soft">{t('sp.orders.strategyHazmatMix')}</label>
                <select
                  value={strategy.hazmatMixMode}
                  onChange={(e) => setStrategy({ ...strategy, hazmatMixMode: e.target.value as LoadingStrategy['hazmatMixMode'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="CONDITIONAL_DOOR">{t('sp.orders.hazConditional')}</option>
                  <option value="FORBID">{t('sp.orders.hazForbid')}</option>
                  <option value="ALLOW">{t('sp.orders.hazAllow')}</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-ink-soft">{t('sp.orders.strategyKitScope')}</label>
                <select
                  value={strategy.kitBatchScope}
                  onChange={(e) => setStrategy({ ...strategy, kitBatchScope: e.target.value as LoadingStrategy['kitBatchScope'] })}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="ORDER">{t('sp.orders.scopeOrder')}</option>
                  <option value="PROD">{t('sp.orders.scopeProd')}</option>
                  <option value="SHIP">{t('sp.orders.scopeShip')}</option>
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
                  {t('sp.orders.optKitCheck')}
                </label>
                <label className="flex items-center gap-2 font-medium text-ink-soft">
                  <input
                    type="checkbox"
                    checked={strategy.allowTailDowngrade}
                    onChange={(e) => setStrategy({ ...strategy, allowTailDowngrade: e.target.checked })}
                    className="accent-accent"
                  />
                  {t('sp.orders.optTailDowngrade')}
                </label>
                <label className="flex items-center gap-2 font-medium text-ink-soft">
                  <input
                    type="checkbox"
                    checked={strategy.crossPalletSupport}
                    onChange={(e) => setStrategy({ ...strategy, crossPalletSupport: e.target.checked })}
                    className="accent-accent"
                  />
                  {t('sp.orders.optCrossPallet')}
                </label>
                <label className="flex items-center gap-2 font-medium text-ink-soft">
                  <input
                    type="checkbox"
                    checked={strategy.allowOrderMerge}
                    onChange={(e) => setStrategy({ ...strategy, allowOrderMerge: e.target.checked })}
                    className="accent-accent"
                  />
                  {t('sp.orders.optOrderMerge')}
                </label>
              </div>
            </div>

            <div className="mt-6 flex justify-end gap-2 border-t border-line pt-4">
              <Button variant="secondary" onClick={() => setStrategyModalOpen(false)}>
                {t('sp.orders.btnCancel')}
              </Button>
              <Button variant="primary" icon={<CheckSquare className="h-4 w-4" />} onClick={() => void handleRunSolve()}>
                {t('sp.orders.btnConfirmSolve')}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Solving Progress Modal */}
      {solvingProgress !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-md p-6 text-center">
            <div className="text-sm font-semibold text-ink">{t('sp.orders.solvingTitle')}</div>
            <p className="mt-1 text-xs text-muted">{t('sp.orders.solvingDesc')}</p>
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
              <AlertTriangle className="h-5 w-5" /> {t('sp.orders.precheckTitle')}
            </div>
            <p className="mt-1 text-xs text-ink-soft">{t('sp.orders.precheckDesc')}</p>
            <div className="mt-3 max-h-60 overflow-y-auto rounded-lg border border-bad/20 bg-bad-soft/60 p-3 text-xs">
              {lastPrecheckIssues.map((iss, i) => (
                <div key={i} className="mb-1.5 last:mb-0">
                  <span className="font-mono font-semibold text-ink">[{iss.orderNo}] {iss.unitOrItemCode}</span>:{' '}
                  <span className="text-bad">{iss.reason}</span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end">
              <Button variant="primary" onClick={clearPrecheckIssues}>
                {t('sp.orders.btnAcknowledge')}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Bearing / Hazmat Manual Override Modal */}
      {overrideTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-md p-6">
            <h3 className="text-sm font-semibold text-ink">
              {t('sp.orders.overrideTitle', { unitCode: overrideTarget.unitCode })}
            </h3>
            <p className="mt-1 text-xs text-muted">{overrideTarget.unitName}</p>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="font-semibold text-ink-soft">{t('sp.orders.overrideBearingLabel')}</label>
                <select
                  value={overrideBearing}
                  onChange={(e) => setOverrideBearing(e.target.value as BearingLevel)}
                  className="mt-1 h-9 w-full rounded-lg border border-line bg-card px-3"
                >
                  <option value="A">{t('sp.orders.bearingA')}</option>
                  <option value="B">{t('sp.orders.bearingB')}</option>
                  <option value="C">{t('sp.orders.bearingC')}</option>
                  <option value="D">{t('sp.orders.bearingD')}</option>
                </select>
              </div>
              <label className="flex items-center gap-2 font-semibold text-ink-soft">
                <input type="checkbox" checked={overrideHaz} onChange={(e) => setOverrideHaz(e.target.checked)} className="accent-accent" />
                {t('sp.orders.overrideHazmatLabel')}
              </label>
              {overrideHaz && (
                <div>
                  <label className="font-semibold text-ink-soft">{t('sp.orders.overrideHazmatClass')}</label>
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
                {t('sp.orders.btnCancel')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  void overrideUnitAttr(overrideTarget.id, overrideBearing, overrideHaz, overrideHazCls);
                  setOverrideTarget(null);
                }}
              >
                {t('sp.orders.btnSaveOverride')}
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
