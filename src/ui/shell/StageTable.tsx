import { Route } from 'lucide-react';
import { formatMass, formatPercent } from '../../domain/units';
import { useI18n } from '../../i18n';
import { translateAxleLabel, translateStageLabel } from '../../i18n/domain';
import { useUnitSystem } from '../../state/hooks';
import { useStore } from '../../state/store';
import { AxleStatusChip } from '../common/Chip';
import { Section } from './Section';
import { STATUS_SOFT } from './shellFormat';
import type { ShownState } from './useShownState';

/** Stop-by-stop axle utilisation: one row per stage, one column per axle group (% of limit). */
export function StageTable({ shown }: { shown: ShownState }) {
  const { locale, t } = useI18n();
  const sys = useUnitSystem();
  const setAnimation = useStore((s) => s.setAnimation);
  const ve = shown.vehicleEval;
  const groups = ve.stages[0].axle.axles;
  const worst = ve.stages.reduce((w, st) => (rank(st.axle.status) > rank(w) ? st.axle.status : w), ve.stages[0].axle.status);
  return (
    <Section title={t('stage.title')} icon={<Route />} right={<AxleStatusChip status={worst} />}>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-y-0.5 text-xs">
          <thead>
            <tr className="text-left text-[10.5px] uppercase tracking-wide text-muted">
              <th scope="col" className="py-1 pr-2 font-semibold">
                {t('stage.colStage')}
              </th>
              {groups.map((g) => {
                const label = translateAxleLabel(g.label, locale);
                return (
                  <th key={g.id} scope="col" className="px-1 py-1 text-right font-semibold" title={label}>
                    {locale === 'en' ? label.replace(/ (axle|tandem|tridem|group)$/i, '') : label}
                  </th>
                );
              })}
              <th scope="col" className="py-1 pl-2 text-right font-semibold">
                {t('stage.colCargo')}
              </th>
            </tr>
          </thead>
          <tbody>
            {ve.stages.map((st, i) => {
              const current = shown.stage === st.stage;
              return (
                <tr
                  key={st.stage}
                  className={`cursor-pointer ${current ? 'outline outline-2 -outline-offset-1 outline-accent/60 rounded' : ''}`}
                  onClick={() => setAnimation({ mode: 'unload', vehicleId: ve.vehicle.id, step: i, playing: false })}
                  title={t('stage.rowTitle', { when: st.stage === 0 ? t('stage.atDeparture') : t('stage.afterStop', { n: st.stage }) })}
                >
                  <th scope="row" className="py-1 pr-2 text-left font-medium text-ink-soft">
                    {translateStageLabel(st.label, locale)}
                  </th>
                  {st.axle.axles.map((a) => {
                    const label = translateAxleLabel(a.label, locale);
                    return (
                      <td key={a.id} className="px-0.5 py-0.5 text-right">
                        <span
                          className={`num inline-block min-w-12 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold ${STATUS_SOFT[a.status]}`}
                          title={t('stage.cellTitle', { label, pct: formatPercent(a.ratio), under: a.status === 'under' ? t('stage.underNote') : '' })}
                        >
                          {formatPercent(a.ratio)}
                        </span>
                      </td>
                    );
                  })}
                  <td className="num py-1 pl-2 text-right font-mono text-[11px] text-ink-soft">{formatMass(st.axle.cargoKg, sys)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 text-[11px] text-muted">{t('stage.hint')}</p>
    </Section>
  );
}

function rank(s: 'legal' | 'near' | 'over' | 'under'): number {
  return { legal: 0, near: 1, under: 2, over: 3 }[s];
}
