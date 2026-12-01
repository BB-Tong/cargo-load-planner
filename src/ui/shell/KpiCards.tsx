import { Boxes, ClipboardCheck, Droplets, Fuel, Gauge, LayoutGrid, Mountain, Ruler, Weight } from 'lucide-react';
import type { ReactNode } from 'react';
import { bigLengthUnit, formatConsumption, formatLength, formatMass, formatMoney, formatNumber, formatPercent, fromMetres, litreParts, massParts } from '../../domain/units';
import { useI18n } from '../../i18n';
import { translateLimitLabel } from '../../i18n/domain';
import { useActiveVehicleEval, useEvaluation, useUnitSystem } from '../../state/hooks';
import { Card } from '../common/Card';
import { lowerFirst } from './shellFormat';
import { bulkState, bulkVolumeValue, compartmentRows, formatBulkVolume, overload } from './bulk';

function Kpi({ icon, label, value, unit, sub, tone = 'neutral' }: { icon: ReactNode; label: string; value: string; unit?: string; sub: ReactNode; tone?: 'neutral' | 'bad' | 'ok' }) {
  return (
    <Card className="flex min-w-0 flex-col gap-1 px-4 py-3">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
        <span className="[&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden>
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <p className="num truncate text-[22px] font-semibold leading-tight text-ink">
        {value}
        {unit && <span className="ml-1 text-sm font-medium text-muted">{unit}</span>}
      </p>
      <p className={`truncate text-xs ${tone === 'bad' ? 'font-medium text-bad' : tone === 'ok' ? 'text-ok' : 'text-ink-soft'}`}>{sub}</p>
    </Card>
  );
}

/** Seven live KPIs for the active vehicle (orders across the plan). */
export function KpiCards() {
  const { locale, t } = useI18n();
  const sys = useUnitSystem();
  const evaluation = useEvaluation();
  const ve = useActiveVehicleEval();
  const v = ve.vehicle;
  const multi = evaluation.plan.vehicles.length > 1;
  const cargoKg = ve.axle.cargoKg;
  const [cargoValue, cargoUnit] = massParts(cargoKg, sys);
  const [remValue, remUnit] = massParts(ve.remaining.kg, sys);
  const broken = ve.violations.filter((x) => x.severity === 'error').length;
  const occupied = ve.bays.filter((b) => b.kg > 0.5);
  const fullest = ve.bays.reduce((best, b) => (b.fill > best.fill ? b : best), ve.bays[0]);
  const lenUnit = bigLengthUnit(sys);
  const unplaced = evaluation.unplaced.length;
  const fuel = ve.fuel;
  const [fuelValue, fuelUnit] = litreParts(fuel.totalL, sys);
  const currency = evaluation.plan.settings.currency;
  const bulkRows = v.bulk ? compartmentRows(evaluation.plan, evaluation.units, v, ve.points) : [];
  const bulkOver = bulkRows.reduce(
    (acc, r) => {
      const o = overload(r);
      return { litres: acc.litres + o.litres, kg: acc.kg + o.kg };
    },
    { litres: 0, kg: 0 },
  );
  const state = bulkState(v);
  const overPayloadKg = cargoKg - v.payloadKg;
  const tipper = v.bulk?.kind === 'tipper';
  const formatLim = (raw: string) => {
    const tr = translateLimitLabel(raw, locale);
    return locale === 'en' ? lowerFirst(tr) : tr;
  };
  const kindWord = t(v.bulk ? 'common.fill' : 'common.unit');
  const cargoSub =
    t('kpi.cargoWeightSub', { pct: formatPercent(ve.fill.weight), payload: formatMass(v.payloadKg, sys) }) +
    (overPayloadKg > 0.5 ? t('kpi.cargoWeightOver', { over: formatMass(overPayloadKg, sys) }) : '');

  return (
    <section
      aria-label={multi ? t('kpi.sectionAriaFor', { name: v.name }) : t('kpi.sectionAria')}
      className={`grid shrink-0 grid-cols-2 gap-3 ${v.bulk ? 'md:grid-cols-3 2xl:grid-cols-6' : 'md:grid-cols-4 2xl:grid-cols-7'}`}
    >
      <Kpi
        icon={<Weight />}
        label={t('kpi.cargoWeight')}
        value={cargoValue}
        unit={cargoUnit}
        tone={overPayloadKg > 0.5 ? 'bad' : 'neutral'}
        sub={cargoSub}
      />
      <Kpi
        icon={<Gauge />}
        label={t('kpi.remaining')}
        value={remValue}
        unit={remUnit}
        tone={broken > 0 || bulkOver.litres > 0 ? 'bad' : 'neutral'}
        sub={
          bulkOver.litres > 0
            ? t('kpi.overloadedBy', { vol: formatBulkVolume(bulkOver.litres, state, sys), mass: formatMass(bulkOver.kg, sys) })
            : broken > 0
              ? t(broken === 1 ? 'kpi.rulesBroken' : 'kpi.rulesBrokenPlural', { n: broken })
              : t('kpi.limitedBy', { limit: formatLim(ve.remaining.limitedBy) })
        }
      />
      {v.bulk ? (
        <Kpi
          icon={tipper ? <Mountain /> : <Droplets />}
          label={t(tipper ? 'kpi.bodyVolWeight' : 'kpi.tankVolWeight')}
          value={bulkVolumeValue(ve.fill.placedVolume * 1000, state, sys)}
          unit={`/ ${formatBulkVolume(ve.fill.usableVolume * 1000, state, sys)}`}
          sub={t('kpi.bulkVolSub', { volPct: formatPercent(ve.fill.volume), wtPct: formatPercent(ve.fill.weight) })}
        />
      ) : (
        <Kpi
          icon={<Boxes />}
          label={t('kpi.fillVolWeight')}
          value={`${formatPercent(ve.fill.volume)} · ${formatPercent(ve.fill.weight)}`}
          sub={t(ve.fill.units === 1 ? 'kpi.unitsInLength' : 'kpi.unitsInLengthPlural', {
            n: ve.fill.units,
            len: formatLength(ve.fill.usedLength, sys, { big: true, digits: 1 }),
          })}
        />
      )}
      {v.bulk && tipper ? (
        <Kpi
          icon={<LayoutGrid />}
          label={t('kpi.dumpBody')}
          value={formatPercent(ve.fill.volume)}
          unit={t('kpi.full')}
          tone={bulkOver.litres > 0 ? 'bad' : 'neutral'}
          sub={
            bulkRows[0]?.legal
              ? t('kpi.dumpSub', {
                  vol: formatBulkVolume(bulkRows[0].legal.litres, state, sys),
                  pct: formatPercent(bulkRows[0].legal.litres / bulkRows[0].compartment.capacityL),
                  limit: formatLim(bulkRows[0].legal.limitedBy),
                })
              : t('kpi.bodyEmpty')
          }
        />
      ) : v.bulk ? (
        <Kpi
          icon={<LayoutGrid />}
          label={t('kpi.compartments')}
          value={`${occupied.length} / ${ve.bays.length}`}
          unit={t('kpi.used')}
          tone={bulkOver.litres > 0 ? 'bad' : 'neutral'}
          sub={
            bulkOver.litres > 0
              ? t('kpi.compOver', {
                  list: bulkRows
                    .filter((r) => overload(r).litres > 0)
                    .map((r) => r.compartment.label)
                    .join(', '),
                })
              : occupied.length
                ? t('kpi.fullestAt', { label: fullest.label, pct: formatPercent(fullest.fill) })
                : t('kpi.allCompsEmpty')
          }
        />
      ) : (
        <>
          <Kpi
            icon={<Ruler />}
            label={t('kpi.loadingMetres')}
            value={formatNumber(fromMetres(ve.fill.ldm, lenUnit), 1)}
            unit={sys === 'metric' ? 'ldm' : 'ft'}
            sub={t('kpi.ldmSub', { len: formatLength(v.cargo.l, sys, { big: true, digits: 1 }), pct: formatPercent(ve.fill.ldm / v.cargo.l) })}
          />
          <Kpi
            icon={<LayoutGrid />}
            label={t('kpi.activeBays')}
            value={`${occupied.length} / ${ve.bays.length}`}
            unit={t('kpi.baysUnit')}
            sub={occupied.length ? t('kpi.fullestAt', { label: fullest.label, pct: formatPercent(fullest.fill) }) : t('kpi.noBays')}
          />
        </>
      )}
      <Kpi
        icon={<ClipboardCheck />}
        label={t('kpi.ordersLoaded')}
        value={t('kpi.ordersValue', { loaded: evaluation.orders.loaded, total: evaluation.orders.total })}
        tone={unplaced > 0 ? 'bad' : evaluation.orders.total > 0 ? 'ok' : 'neutral'}
        sub={
          unplaced > 0
            ? t(unplaced === 1 ? 'kpi.notLoadedCount' : 'kpi.notLoadedCountPlural', { n: unplaced, kind: kindWord })
            : evaluation.orders.total > 0
              ? t('kpi.allOnVehicle', { kind: kindWord })
              : t('kpi.noOrdersYet')
        }
      />
      <Kpi
        icon={<Fuel />}
        label={t('kpi.fuelEstimate')}
        value={fuel.km > 0 ? fuelValue : '-'}
        unit={fuel.km > 0 ? fuelUnit : undefined}
        sub={
          fuel.km > 0
            ? `${formatConsumption(fuel.avgLPer100km, sys)} · ${formatMoney(fuel.cost, currency)}${multi ? t('kpi.fuelPlan', { cost: formatMoney(evaluation.fuel.cost, currency) }) : ''}`
            : fuel.legs.length
              ? t('kpi.addStopDistances')
              : t('kpi.noCargoOnVehicle')
        }
      />
    </section>
  );
}
