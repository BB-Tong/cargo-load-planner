import { Crosshair } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatLength, formatPercent, formatWeight, lbToKg, M_PER_FT } from '../../domain/units';
import { bridgeFormulaChecks, lateralImbalance } from '../../physics';
import { useI18n } from '../../i18n';
import { useUnitSystem } from '../../state/hooks';
import { Chip } from '../common/Chip';
import { frontLabel } from './bulk';
import { Section } from './Section';
import { formatLinearLoad } from './shellFormat';
import type { ShownState } from './useShownState';

function Row({ label, value, sub, ok }: { label: string; value: ReactNode; sub?: ReactNode; ok?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex items-baseline gap-2 py-1 text-xs">
      <span className="w-28 shrink-0 text-ink-soft">{label}</span>
      <span className="flex-1 text-right">
        <span className="num font-mono text-[11.5px] text-ink">{value}</span>
        {sub && <span className="block text-[11px] text-muted">{sub}</span>}
      </span>
      {ok !== undefined && (
        <Chip tone={ok ? 'ok' : 'bad'} className="w-11 justify-center">
          {t(ok ? 'common.ok' : 'common.over')}
        </Chip>
      )}
    </div>
  );
}

/** Cargo COG (longitudinal, lateral, height), floor load and Bridge Formula readout for the shown state. */
export function CogPanel({ shown }: { shown: ShownState }) {
  const { locale, t } = useI18n();
  const sys = useUnitSystem();
  const { axle, vehicleEval: ve } = shown;
  const v = ve.vehicle;
  const cog = axle.cog;
  const lateral = lateralImbalance(v, cog);
  const bridge = v.bridgeFormula ? (shown.stage === 0 ? ve.bridge : bridgeFormulaChecks(v, axle)) : [];
  const worstBridge = bridge.reduce<(typeof bridge)[number] | null>((w, b) => (!w || b.actualLb / b.allowedLb > w.actualLb / w.allowedLb ? b : w), null);
  const space = t(v.bulk ? (v.bulk.kind === 'tipper' ? 'cog.spaceBody' : 'cog.spaceTank') : 'cog.spaceFloor');

  return (
    <Section title={t('cog.title')} icon={<Crosshair />}>
      {cog ? (
        <div className="divide-y divide-line/70">
          <Row
            label={t('cog.fromFront', { front: frontLabel(v, locale) })}
            value={formatLength(cog.x, sys, { big: true })}
            sub={t('cog.ofFloor', { len: formatLength(v.cargo.l, sys, { big: true }), space })}
          />
          <Row
            label={t('cog.lateralOffset')}
            value={
              Math.abs(cog.y - v.cargo.w / 2) < 0.005
                ? t('cog.centred')
                : `${formatLength(Math.abs(cog.y - v.cargo.w / 2), sys, { unit: sys === 'metric' ? 'cm' : 'in' })} ${t(cog.y < v.cargo.w / 2 ? 'cog.left' : 'cog.right')}`
            }
            sub={t('cog.imbalance', { pct: formatPercent(lateral), max: formatPercent(v.lateralMaxImbalance) })}
            ok={lateral <= v.lateralMaxImbalance + 1e-9}
          />
          <Row
            label={t('cog.heightAboveFloor')}
            value={formatLength(cog.z, sys, { big: true })}
            sub={t('cog.aboveGroundMax', { ground: formatLength(cog.z + v.deckHeight, sys, { big: true }), max: formatLength(v.maxCogHeight, sys, { big: true }) })}
            ok={cog.z <= v.maxCogHeight + 1e-9}
          />
          {shown.stage === 0 && !v.bulk && (
            <Row
              label={t('cog.floorPeakLoad')}
              value={formatLinearLoad(ve.floorPeak.kgPerM, sys)}
              sub={t('cog.floorRatingAt', { rating: formatLinearLoad(v.floorKgPerM, sys), pos: formatLength(ve.floorPeak.x, sys, { big: true }) })}
              ok={ve.floorPeak.kgPerM <= v.floorKgPerM + 0.5}
            />
          )}
          {worstBridge && (
            <Row
              label={t('cog.bridgeFormula')}
              value={`${formatWeight(lbToKg(worstBridge.actualLb), sys)} / ${formatWeight(lbToKg(worstBridge.allowedLb), sys)}`}
              sub={t('cog.bridgeDetail', { label: worstBridge.label, n: worstBridge.n, len: formatLength(worstBridge.lengthFt * M_PER_FT, sys, { big: true }) })}
              ok={bridge.every((b) => b.ok)}
            />
          )}
        </div>
      ) : (
        <p className="text-xs text-muted">{t('cog.noCargo', { when: shown.stage ? ` ${shown.caption}` : '' })}</p>
      )}
    </Section>
  );
}
