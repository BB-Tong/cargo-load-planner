import { Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { isBulk } from '../../domain/geometry';
import type { CargoUnit, Plan, UnitSystem, Vehicle } from '../../domain/types';
import { formatConsumption, formatDims, formatDistance, formatLength, formatLitres, formatMass, formatMaterialDensity, formatMoney, formatPercent, formatWeight } from '../../domain/units';
import { useI18n, type Locale } from '../../i18n';
import {
  disclaimerText,
  materialName as localizedMaterialName,
  tempLabel,
  translateAxleLabel,
  translateFuelLegLabel,
  translateLimitLabel,
  translateStageLabel,
} from '../../i18n/domain';
import { routeKm } from '../../physics/fuel';
import { loadingSequence } from '../../sim/sequence';
import { formatLoadStepPosition } from '../../i18n/sequence';
import { evaluatePlan, type VehicleEval } from '../../state/evaluate';
import { useDisplayPlan } from '../../state/hooks';
import { useStore } from '../../state/store';
import { Button } from '../common/Button';
import { AxleStatusChip, ColorDot } from '../common/Chip';
import { Modal } from '../common/Modal';
import { PlanDiagram, PlanLegend } from './PlanDiagram';
import { countKindLabel, formatPlanDate, lowerFirst, severityLabel, SEVERITY_ORDER, STATUS_TEXT, stageShort, weightPair } from './shellFormat';
import { bulkState, bulkSummary, bulkTitle, compartmentRows, formatBulkVolume, frontLabel, overload, packagedContents, unitLitres, unitState, volumePair, type CompartmentRow } from './bulk';

const DIAGRAM_WIDTH = 700;

function formatLimit(raw: string, locale: Locale): string {
  const tr = translateLimitLabel(raw, locale);
  return locale === 'en' ? lowerFirst(tr) : tr;
}

function FuelReport({ plan, ve }: { plan: Plan; ve: VehicleEval }) {
  const { locale, t } = useI18n();
  const sys = plan.settings.units;
  const f = ve.fuel;
  if (!f.legs.length) return <p className="text-[11.5px] text-muted">{t('report.fuelNoCargo')}</p>;
  return (
    <>
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
            <th className="py-1 pr-2">{t('fuel.colLeg')}</th>
            <th className="px-2 py-1 text-right">{t('report.fuelColDist')}</th>
            <th className="px-2 py-1 text-right">{t('report.fuelColAboard')}</th>
            <th className="px-2 py-1 text-right">{t('report.fuelColCons')}</th>
            <th className="py-1 pl-2 text-right">{t('fuel.colFuel')}</th>
          </tr>
        </thead>
        <tbody>
          {f.legs.map((leg) => (
            <tr key={leg.label} className="border-t border-line">
              <td className="py-1 pr-2">
                {translateFuelLegLabel(leg.label, locale)}
                {leg.cold && <span className="text-muted">{t('report.fuelReeferOn')}</span>}
              </td>
              <td className="num px-2 py-1 text-right font-mono text-[10.5px]">{formatDistance(leg.km, sys, 1)}</td>
              <td className="num px-2 py-1 text-right font-mono text-[10.5px]">{formatMass(leg.cargoKg, sys)}</td>
              <td className="num px-2 py-1 text-right font-mono text-[10.5px]">{formatConsumption(leg.lPer100km, sys)}</td>
              <td className="num py-1 pl-2 text-right font-mono text-[10.5px]">{formatLitres(leg.litres, sys)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1.5 text-[11px]">
        <span className="font-semibold">
          {t('report.fuelTotalLine', { total: formatLitres(f.totalL, sys), cost: formatMoney(f.cost, plan.settings.currency), co2: formatMass(f.co2Kg, sys) })}
        </span>
        <span className="text-muted">
          {t('report.fuelDetailLine', {
            driving: formatLitres(f.drivingL, sys),
            avg: formatConsumption(f.avgLPer100km, sys),
            reefer: f.reeferL > 0 ? t('report.fuelReeferPart', { vol: formatLitres(f.reeferL, sys) }) : '',
            idle: formatLitres(f.idleL, sys),
            pct: formatPercent(f.tankShare),
            tank: formatLitres(ve.vehicle.fuel.tankL, sys, 0),
          })}
        </span>
      </p>
    </>
  );
}

/** "22.61 t · 5 fills · 28,300 L", "17.38 t · 26 units", or both counts for mixed plans (liquid and solid volumes listed apart). */
function totalCargoText(units: readonly CargoUnit[], totalKg: number, sys: UnitSystem, locale: Locale): string {
  const fills = units.filter((u) => isBulk(u.spec));
  const others = units.length - fills.length;
  const parts = [formatMass(totalKg, sys)];
  if (others > 0 || fills.length === 0) parts.push(countKindLabel(others, 'unit', locale));
  if (fills.length > 0) parts.push(countKindLabel(fills.length, 'fill', locale));
  for (const state of ['liquid', 'solid'] as const) {
    const litres = fills.filter((u) => unitState(u) === state).reduce((sum, u) => sum + unitLitres(u), 0);
    if (litres > 0) parts.push(formatBulkVolume(litres, state, sys));
  }
  return parts.join(' · ');
}

function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</dt>
      <dd className="text-[12px] text-ink">{value || '–'}</dd>
    </div>
  );
}

function H({ children }: { children: string }) {
  return <h3 className="mb-1.5 mt-4 border-b border-line pb-1 text-[12px] font-semibold uppercase tracking-wide text-ink-soft">{children}</h3>;
}

/** Bulk section (tanker or dump truck): compartment table with the legal maximum, loading order and discharge / tipping order per stop. */
function BulkReport({ plan, ve }: { plan: Plan; ve: VehicleEval }) {
  const { locale, t } = useI18n();
  const sys = plan.settings.units;
  const v = ve.vehicle;
  const tipper = v.bulk?.kind === 'tipper';
  const state = bulkState(v);
  const evaluation = evaluatePlan(plan, locale);
  const rows = compartmentRows(plan, evaluation.units, v, ve.points);
  const customers = new Map(plan.customers.map((c) => [c.id, c.name]));
  const stopsBySeq = new Map(plan.stops.map((s) => [s.sequence, s]));
  const filled = rows.filter((r) => r.fills.length > 0);
  const bySeq = new Map<number, CompartmentRow[]>();
  for (const r of filled) for (const u of r.fills) bySeq.set(u.stopSeq, [...(bySeq.get(u.stopSeq) ?? []), { ...r, fills: [u] }]);
  const matName = (u: CargoUnit) =>
    u.spec.material ? localizedMaterialName(u.spec.material.materialId, u.spec.material.name, locale) : u.spec.name;
  const fillText = (r: CompartmentRow) =>
    `${tipper ? '' : `${r.compartment.label} `}${matName(r.fills[0])} ${formatBulkVolume(unitLitres(r.fills[0]), unitState(r.fills[0]), sys)}`;
  const cell = 'num px-2 py-1 text-right font-mono text-[10.5px]';
  return (
    <>
      <H>{bulkTitle(v, locale)}</H>
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
            <th className="py-1 pr-2">{t(tipper ? 'report.bulkHeaderBody' : 'report.bulkHeaderComp')}</th>
            <th className="px-2 py-1 text-right">{t('report.bulkHeaderCap')}</th>
            <th className="px-2 py-1">{t('report.bulkHeaderMat')}</th>
            {tipper ? <th className="px-2 py-1 text-right">{t('report.bulkHeaderDensity')}</th> : <th className="px-2 py-1">{t('report.bulkHeaderUn')}</th>}
            <th className="px-2 py-1 text-right">{t('report.bulkHeaderVol')}</th>
            <th className="px-2 py-1 text-right">{t('report.bulkHeaderFill')}</th>
            <th className="px-2 py-1 text-right">{t('report.bulkHeaderWt')}</th>
            <th className="px-2 py-1 text-right">{t('report.bulkHeaderLegalMax')}</th>
            <th className="px-2 py-1">{t('report.bulkHeaderLimit')}</th>
            <th className="py-1 pl-2">{t('report.bulkHeaderStopCust')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const u = r.fills[0];
            const m = u?.spec.material;
            const stop = u ? stopsBySeq.get(u.stopSeq) : undefined;
            const over = overload(r);
            return (
              <tr key={r.compartment.id} className="border-t border-line">
                <td className="py-1 pr-2 font-mono font-semibold">{r.compartment.label}</td>
                <td className={cell}>{formatBulkVolume(r.compartment.capacityL, m?.state ?? state, sys)}</td>
                <td className="px-2 py-1">
                  {u ? (
                    <span className="flex items-center gap-1.5">
                      <ColorDot color={r.color} size={8} />
                      {matName(u)}
                      {r.fills.length > 1 && <span className="text-bad"> +{r.fills.length - 1}</span>}
                    </span>
                  ) : (
                    <span className="text-muted">{t('common.empty')}</span>
                  )}
                </td>
                {tipper ? (
                  <td className={cell}>{m ? formatMaterialDensity(m.densityKgPerL, m.state, sys) : '–'}</td>
                ) : (
                  <td className="px-2 py-1">{u?.spec.hazmat ? `${u.spec.hazmat.unNumber} · ${t('scene.legendClass', { cls: u.spec.hazmat.hazClass })}` : '–'}</td>
                )}
                <td className={`${cell} ${over.litres > 0 ? 'font-semibold text-bad' : ''}`}>{u ? formatBulkVolume(r.volumeL, m?.state ?? state, sys) : '–'}</td>
                <td className={`${cell} ${r.fill > r.maxFill + 1e-9 ? 'text-bad' : ''}`}>{u ? formatPercent(r.fill) : '–'}</td>
                <td className={`${cell} ${over.litres > 0 ? 'font-semibold text-bad' : ''}`}>{u ? formatWeight(r.kg, sys) : '–'}</td>
                <td className={cell}>{r.legal && m ? formatBulkVolume(r.legal.litres, m.state, sys) : '–'}</td>
                <td className="px-2 py-1">
                  {r.legal ? formatLimit(r.legal.limitedBy, locale) : r.blockedBy ? <span className="text-warn">{t('report.otherCargoBreaks', { limit: formatLimit(r.blockedBy, locale) })}</span> : '–'}
                  {over.litres > 0 && (
                    <span className="block font-semibold text-bad">
                      {t('bulk.overBy', {
                        kind: locale === 'en' ? 'overloaded' : t('bulk.overloaded'),
                        vol: formatBulkVolume(over.litres, m?.state ?? state, sys),
                        mass: formatMass(over.kg, sys),
                      })}
                    </span>
                  )}
                </td>
                <td className="py-1 pl-2">{u ? `${u.stopSeq} · ${stop ? (customers.get(stop.customerId) ?? stop.name) : ''}` : '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <H>{t(tipper ? 'report.loading' : 'report.fillingOrder')}</H>
      {filled.length === 0 ? (
        <p className="text-[11.5px] text-muted">{t(tipper ? 'report.bodyEmpty' : 'report.noTankerFills')}</p>
      ) : (
        <p className="text-[11px] leading-relaxed">{filled.map(fillText).join(' → ')}</p>
      )}
      <H>{t(tipper ? 'report.tippingOrder' : 'report.dischargeOrder')}</H>
      {bySeq.size === 0 ? (
        <p className="text-[11.5px] text-muted">{t(tipper ? 'report.nothingToTip' : 'report.nothingToDischarge')}</p>
      ) : (
        <ol className="space-y-0.5 text-[11px]">
          {[...bySeq.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([seq, list]) => (
              <li key={seq}>
                <span className="font-semibold">
                  {t('common.stopLabel', { seq })} · {stopsBySeq.get(seq)?.name ?? ''}:
                </span>{' '}
                {list.map(fillText).join(', ')}
              </li>
            ))}
        </ol>
      )}
    </>
  );
}

function VehicleReport({ plan, ve }: { plan: Plan; ve: VehicleEval }) {
  const { locale, t } = useI18n();
  const sys = plan.settings.units;
  const v: Vehicle = ve.vehicle;
  const evaluation = evaluatePlan(plan, locale);
  const steps = loadingSequence(plan, v.id);
  const stopName = new Map(plan.stops.map((s) => [s.sequence, s.name]));
  const ratios = ve.stages.map((st) => Math.max(...st.axle.axles.map((a) => a.ratio)));
  const worstStage = ratios.indexOf(Math.max(...ratios));
  return (
    <section className="report-vehicle mt-5">
      <div className="flex items-baseline gap-2 border-b-2 border-ink pb-1">
        <h2 className="flex-1 text-[15px] font-semibold">{v.name}</h2>
        <span className="num text-[11px] text-muted">
          {t('report.vehMeta', {
            summary: v.bulk ? bulkSummary(v, sys, locale) : formatDims(v.cargo, sys, { big: true }),
            payload: formatMass(v.payloadKg, sys),
            gross: formatMass(v.grossLimitKg, sys),
          })}
        </span>
      </div>
      <div className="mt-2 grid grid-cols-4 gap-3 text-[11.5px]">
        <MetaItem label={t('report.cargoWeight')} value={t('report.cargoWeightVal', { mass: formatMass(ve.axle.cargoKg, sys), pct: formatPercent(ve.fill.weight) })} />
        {v.bulk ? (
          <MetaItem
            label={t('report.fillsVol')}
            value={`${countKindLabel(ve.fill.units, 'fill', locale)} · ${volumePair(ve.fill.placedVolume * 1000, ve.fill.usableVolume * 1000, bulkState(v), sys)} (${formatPercent(ve.fill.volume)})`}
          />
        ) : (
          <MetaItem label={t('report.unitsVol')} value={`${countKindLabel(ve.fill.units, 'unit', locale)} · ${formatPercent(ve.fill.volume)}`} />
        )}
        <MetaItem
          label={t('kpi.remaining')}
          value={
            ve.remaining.kg > 0
              ? `${formatMass(ve.remaining.kg, sys)} (${formatLimit(ve.remaining.limitedBy, locale)})`
              : `${t('common.none').toLowerCase()}: ${formatLimit(ve.remaining.limitedBy, locale)}`
          }
        />
        <MetaItem
          label={t('cog.title')}
          value={
            ve.axle.cog
              ? t('report.cogHigh', {
                  x: formatLength(ve.axle.cog.x, sys, { big: true }),
                  front: frontLabel(v, locale),
                  z: formatLength(ve.axle.cog.z, sys, { big: true }),
                })
              : t('common.empty')
          }
        />
      </div>

      <div className="report-diagrams">
        {v.bulk ? (
          <>
            <H>{t(v.bulk.kind === 'tipper' ? 'report.sideDump' : 'report.sideTank')}</H>
            <PlanDiagram plan={plan} vehicleId={v.id} mode="side" width={DIAGRAM_WIDTH} />
            <H>{t('planView.topView')}</H>
            <PlanDiagram plan={plan} vehicleId={v.id} mode="top" width={DIAGRAM_WIDTH} />
          </>
        ) : (
          <>
            <H>{t('report.topFloor')}</H>
            <PlanDiagram plan={plan} vehicleId={v.id} mode="top" width={DIAGRAM_WIDTH} />
            <H>{t('report.sideBox')}</H>
            <PlanDiagram plan={plan} vehicleId={v.id} mode="side" width={DIAGRAM_WIDTH} />
          </>
        )}
        <div className="mt-2">
          <PlanLegend plan={plan} vehicleId={v.id} />
        </div>
      </div>

      {v.bulk ? (
        <BulkReport plan={plan} ve={ve} />
      ) : (
        <>
          <H>{t('report.loadingInstructions')}</H>
          {steps.length === 0 ? (
            <p className="text-[11.5px] text-muted">{t('report.noUnitsOnVehicle')}</p>
          ) : (
            <ol className="columns-2 gap-6 text-[11px] leading-snug">
              {steps.map((s, i) => (
                <li key={s.unitId} className="mb-0.5 flex break-inside-avoid gap-1.5">
                  <span className="num w-12 shrink-0 font-mono font-semibold">{t('common.step', { n: i + 1 })}</span>
                  <span>
                    {s.name} → {formatLoadStepPosition(s.position, locale)}
                    <span className="text-muted">
                      {t('report.bayStop', { bay: evaluation.bayOfUnit[s.unitId] ?? '', seq: s.stopSeq })}
                      {stopName.get(s.stopSeq) ? ` (${stopName.get(s.stopSeq)})` : ''}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      <H>{t('report.axlePerStage')}</H>
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wide text-muted">
            <th className="py-1 pr-2">{t('stage.colStage')}</th>
            {ve.stages[0].axle.axles.map((a) => (
              <th key={a.id} className="px-2 py-1 text-right">
                {translateAxleLabel(a.label, locale)}
              </th>
            ))}
            <th className="px-2 py-1 text-right">{t('report.gross')}</th>
            <th className="py-1 pl-2 text-right">{t('report.status')}</th>
          </tr>
        </thead>
        <tbody>
          {ve.stages.map((st, i) => (
            <tr key={st.stage} className={`border-t border-line ${i === worstStage && st.axle.status !== 'legal' ? 'font-semibold' : ''}`}>
              <td className="py-1 pr-2">{translateStageLabel(st.label, locale)}</td>
              {st.axle.axles.map((a) => (
                <td key={a.id} className={`num px-2 py-1 text-right font-mono text-[10.5px] ${STATUS_TEXT[a.status]}`}>
                  <span className="block whitespace-nowrap">{weightPair(a.kg, a.maxKg, sys)}</span>
                  <span className="block">{formatPercent(a.ratio)}</span>
                </td>
              ))}
              <td className={`num whitespace-nowrap px-2 py-1 text-right font-mono text-[10.5px] ${st.axle.grossOver ? 'text-bad' : ''}`}>{weightPair(st.axle.grossKg, v.grossLimitKg, sys)}</td>
              <td className="py-1 pl-2 text-right">
                <AxleStatusChip status={st.axle.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <H>{t('report.fuelEstimate')}</H>
      <FuelReport plan={plan} ve={ve} />

      <H>{t('report.violationsTitle')}</H>
      {ve.violations.length === 0 ? (
        <p className="text-[11.5px] text-ok">{t('checks.allPass')}</p>
      ) : (
        SEVERITY_ORDER.map((sev) => {
          const list = ve.violations.filter((x) => x.severity === sev);
          if (!list.length) return null;
          return (
            <div key={sev} className="mb-1.5">
              <p className={`text-[10.5px] font-semibold uppercase tracking-wide ${sev === 'error' ? 'text-bad' : sev === 'warning' ? 'text-warn' : 'text-info'}`}>
                {severityLabel(sev, locale)} ({list.length})
              </p>
              <ul className="list-disc pl-5 text-[11px]">
                {list.map((x) => (
                  <li key={x.id}>
                    {x.message}
                    {x.stage !== undefined && <span className="text-muted"> · {stageShort(x.stage, locale)}</span>}
                    {x.fix && <span className="text-muted">{t('report.suggestion', { label: x.fix.label })}</span>}
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}

/** Full printable load report of a plan (header, diagrams, loading steps, items, axle loads, checks, disclaimer). */
export function ReportView({ plan }: { plan: Plan }) {
  const { locale, t } = useI18n();
  const evaluation = evaluatePlan(plan, locale);
  const sys = plan.settings.units;
  const m = plan.meta;
  const customers = new Map(plan.customers.map((c) => [c.id, c.name]));
  const stops = new Map(plan.stops.map((s) => [s.id, s]));
  const vehicleIndex = new Map(plan.vehicles.map((v, i) => [v.id, i + 1]));
  const lines = [...plan.lines].sort((a, b) => (stops.get(a.stopId)?.sequence ?? 0) - (stops.get(b.stopId)?.sequence ?? 0));
  const generated = new Date();
  const dateTag = generated.toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-GB');
  const timeTag = generated.toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const stopCountText = t(plan.stops.length === 1 ? 'topbar.stopsCount' : 'topbar.stopsCountPlural', { count: plan.stops.length });
  return (
    <article className="report bg-white text-ink">
      <header className="flex items-start gap-3 border-b-2 border-ink pb-2">
        <div className="flex-1">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted">{t('report.headerSubtitle')}</p>
          <h1 className="text-[20px] font-semibold leading-tight">{plan.name}</h1>
        </div>
        <p className="num text-right text-[10px] text-muted">{t('report.generated', { date: dateTag, time: timeTag })}</p>
      </header>
      <dl className="mt-2 grid grid-cols-4 gap-3">
        <MetaItem label={t('report.departure')} value={locale === 'zh' ? `${formatPlanDate(m.date, locale)} ${m.time}` : `${formatPlanDate(m.date, locale)} ${m.date.slice(0, 4)}, ${m.time}`} />
        <MetaItem label={t('settings.dock')} value={m.dock} />
        <MetaItem label={t('settings.route')} value={`${m.route ? `${m.route} · ` : ''}${stopCountText}`} />
        <MetaItem label={t('report.distance')} value={routeKm(plan) > 0 ? formatDistance(routeKm(plan), sys) : ''} />
        <MetaItem label={t('settings.driver')} value={m.driver} />
        <MetaItem label={t('sidebar.vehicles')} value={plan.vehicles.map((v) => v.name).join(', ')} />
        <MetaItem label={t('report.totalCargo')} value={totalCargoText(evaluation.units, evaluation.totalKg, sys, locale)} />
        <MetaItem label={t('kpi.ordersLoaded')} value={t('kpi.ordersValue', { loaded: evaluation.orders.loaded, total: evaluation.orders.total })} />
        <MetaItem label={t('kpi.fuelEstimate')} value={evaluation.fuel.litres > 0 ? `${formatLitres(evaluation.fuel.litres, sys)} · ${formatMoney(evaluation.fuel.cost, plan.settings.currency)}` : ''} />
      </dl>
      {m.notes && <p className="mt-2 whitespace-pre-wrap rounded border border-line p-2 text-[11px]">{m.notes}</p>}

      {plan.vehicles.map((v) => (
        <VehicleReport key={v.id} plan={plan} ve={evaluation.byVehicle[v.id]} />
      ))}

      <section className="mt-5">
        <H>{t('report.itemList')}</H>
        <table className="w-full text-[10.5px]">
          <thead>
            <tr className="text-left text-[9.5px] uppercase tracking-wide text-muted">
              <th className="py-1 pr-1.5">{t('table.col.stop')}</th>
              <th className="px-1.5 py-1">{t('report.colItem')}</th>
              <th className="px-1.5 py-1">{t('table.col.sku')}</th>
              <th className="px-1.5 py-1 text-right">{t('report.colQty')}</th>
              <th className="px-1.5 py-1">{t(lines.some((l) => isBulk(l.spec)) ? 'report.colDimsVol' : 'report.colDims')}</th>
              <th className="px-1.5 py-1 text-right">{t('report.colWtUnit')}</th>
              <th className="px-1.5 py-1">{t('report.colHandling')}</th>
              <th className="py-1 pl-1.5">{t('report.colPlaced')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const stop = stops.get(l.stopId);
              const units = evaluation.units.filter((u) => u.lineId === l.id);
              const placed = units.filter((u) => plan.placements[u.id]);
              const bulk = isBulk(l.spec);
              const where = [
                ...new Set(
                  placed.map((u) => {
                    const p = plan.placements[u.id];
                    const bay = bulk ? evaluation.bayOfUnit[u.id] : undefined;
                    return `T${vehicleIndex.get(p.vehicleId)}${bay ? ` ${bay}` : ''}`;
                  }),
                ),
              ].join(', ');
              const contents = packagedContents(l, sys);
              const handling = [
                l.spec.temp !== 'ambient' ? tempLabel(l.spec.temp, locale) : '',
                l.spec.hazmat ? `${l.spec.hazmat.unNumber} · ${t('scene.legendClass', { cls: l.spec.hazmat.hazClass })}` : '',
                l.spec.material ? formatMaterialDensity(l.spec.material.densityKgPerL, l.spec.material.state, sys) : '',
                l.spec.fragile ? t('report.fragileTag') : '',
                bulk ? t('report.bulkTag') : l.spec.stackable ? t('report.stackTag', { n: l.spec.maxStackLayers }) : t('report.noStackTag'),
                l.priority === 'urgent' ? t('report.urgentTag') : '',
              ].filter(Boolean);
              return (
                <tr key={l.id} className="border-t border-line align-top">
                  <td className="py-1 pr-1.5">
                    <span className="num font-semibold">{stop?.sequence ?? '–'}</span> {stop ? customers.get(stop.customerId) : ''}
                  </td>
                  <td className="px-1.5 py-1">
                    {l.spec.name}
                    {contents && <span className="block text-muted">{contents}</span>}
                  </td>
                  <td className="whitespace-nowrap px-1.5 py-1 font-mono">{l.spec.sku}</td>
                  <td className="num px-1.5 py-1 text-right">{l.quantity}</td>
                  <td className="num whitespace-nowrap px-1.5 py-1">{bulk ? formatBulkVolume(l.spec.material?.volumeL ?? 0, unitState(l), sys) : formatDims(l.spec.dims, sys)}</td>
                  <td className="num px-1.5 py-1 text-right">{formatWeight(l.spec.weightKg, sys)}</td>
                  <td className="px-1.5 py-1">{handling.join(', ')}</td>
                  <td className={`py-1 pl-1.5 ${placed.length < units.length ? 'text-bad' : ''}`}>
                    {placed.length} / {units.length}
                    {where && <span className="text-muted"> · {where}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {evaluation.unplaced.length > 0 && (
          <p className="mt-1.5 text-[11px] text-bad">
            {t('bulk.notLoaded', { list: evaluation.unplaced.map((u) => `${u.spec.name} #${u.index + 1}`).join(', ') })}
          </p>
        )}
      </section>

      <footer className="mt-6 border-t border-line pt-2 text-[10px] leading-snug text-muted">{disclaimerText(locale)}</footer>
    </article>
  );
}

/**
 * Print-only copy of the report, mounted while the report dialog is open or the browser prints
 * (beforeprint), so Ctrl+P anywhere prints only the report.
 */
function PrintHost({ forceMount }: { forceMount: boolean }) {
  const plan = useDisplayPlan();
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);
  if (!printing && !forceMount) return null;
  return createPortal(
    <div className="print-only" aria-hidden>
      <ReportView plan={plan} />
    </div>,
    document.body,
  );
}

/** Report preview dialog with a Print button; also hosts the print-only report. */
export function ReportDialog() {
  const { t } = useI18n();
  const open = useStore((s) => !!s.ui.dialogs.report);
  const closeDialog = useStore((s) => s.closeDialog);
  const plan = useDisplayPlan();
  return (
    <>
      <PrintHost forceMount={open} />
      <Modal
        open={open}
        onClose={() => closeDialog('report')}
        title={t('report.dialogTitle')}
        icon={<Printer />}
        width="max-w-[820px]"
        footer={
          <>
            <Button variant="ghost" onClick={() => closeDialog('report')}>
              {t('common.close')}
            </Button>
            <Button variant="primary" icon={<Printer className="h-4 w-4" />} onClick={() => window.print()}>
              {t('report.printBtn')}
            </Button>
          </>
        }
      >
        {open && (
          <div className="rounded-lg border border-line p-5 shadow-inner">
            <ReportView plan={plan} />
          </div>
        )}
      </Modal>
    </>
  );
}
