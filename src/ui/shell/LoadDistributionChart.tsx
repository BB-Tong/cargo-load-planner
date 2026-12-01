import { ChartArea } from 'lucide-react';
import { useId } from 'react';
import { bigLengthUnit, formatLength, formatMass, formatNumber, fromKg, fromMetres, toKg, toMetres } from '../../domain/units';
import type { CurvePoint } from '../../domain/types';
import { useI18n } from '../../i18n';
import { translateLimitLabel } from '../../i18n/domain';
import { useUnitSystem } from '../../state/hooks';
import { frontLabel } from './bulk';
import { Section } from './Section';
import { lowerFirst, niceTicks, STATUS_COLOR } from './shellFormat';
import type { ShownState } from './useShownState';

const W = 320;
const H = 180;
const PAD = { l: 36, r: 10, t: 12, b: 28 };

/** Linear interpolation of the curve's max payload at x. */
function curveAt(curve: readonly CurvePoint[], x: number): number {
  if (x <= curve[0].x) return curve[0].maxKg;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (x <= b.x) return a.maxKg + ((b.maxKg - a.maxKg) * (x - a.x)) / Math.max(1e-9, b.x - a.x);
  }
  return curve[curve.length - 1].maxKg;
}

/** Max legal payload vs cargo COG position, legal area shaded, current point marked. */
export function LoadDistributionChart({ shown }: { shown: ShownState }) {
  const { locale, t } = useI18n();
  const sys = useUnitSystem();
  const clipId = `ldc${useId().replace(/[^\w-]/g, '')}`;
  const { vehicleEval: ve, axle, remaining } = shown;
  const v = ve.vehicle;
  const front = frontLabel(v, locale);
  const curve = ve.curve;
  const lenUnit = bigLengthUnit(sys);
  const massUnit = sys === 'metric' ? 't' : 'lb';
  const massScale = sys === 'metric' ? 1 : 1000;

  const yMaxKg = Math.max(ve.peak.maxKg, v.payloadKg, axle.cargoKg, 1) * 1.12;
  const sx = (x: number) => PAD.l + (x / v.cargo.l) * (W - PAD.l - PAD.r);
  const sy = (kg: number) => H - PAD.b - (Math.max(0, kg) / yMaxKg) * (H - PAD.t - PAD.b);

  const pts = curve.map((p) => `${sx(p.x).toFixed(1)},${sy(p.maxKg).toFixed(1)}`);
  const line = `M${pts.join('L')}`;
  const area = `M${sx(0)},${sy(0)}L${pts.join('L')}L${sx(v.cargo.l)},${sy(0)}Z`;
  const xTicks = niceTicks(fromMetres(v.cargo.l, lenUnit), 5).map((tk) => ({ label: formatNumber(tk, tk % 1 ? 1 : 0), x: toMetres(tk, lenUnit) }));
  const yTicks = niceTicks(fromKg(yMaxKg, massUnit) / massScale, 5).map((tk) => ({ label: formatNumber(tk, tk % 1 ? 1 : 0), kg: toKg(tk * massScale, massUnit) }));

  const cog = axle.cog;
  const color = STATUS_COLOR[axle.status];
  const allowedHere = cog ? curveAt(curve, cog.x) : ve.peak.maxKg;
  const limitedHere = cog ? (curve.reduce((best, p) => (Math.abs(p.x - cog.x) < Math.abs(best.x - cog.x) ? p : best), curve[0]).limitedBy) : ve.peak.limitedBy;
  const formatLim = (raw: string) => {
    const tr = translateLimitLabel(raw, locale);
    return locale === 'en' ? lowerFirst(tr) : tr;
  };
  const detail = cog
    ? t('ldc.ariaLoaded', { load: formatMass(axle.cargoKg, sys), pos: formatLength(cog.x, sys, { big: true }), allowed: formatMass(allowedHere, sys) })
    : t('ldc.ariaEmpty');

  return (
    <Section title={t('ldc.title')} icon={<ChartArea />}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('ldc.aria', { detail })}>
        <defs>
          <clipPath id={clipId}>
            <rect x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} />
          </clipPath>
        </defs>
        {yTicks.map((tk) => (
          <g key={`y${tk.kg}`}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(tk.kg)} y2={sy(tk.kg)} stroke="var(--color-line)" strokeWidth={0.75} />
            <text x={PAD.l - 4} y={sy(tk.kg) + 3} textAnchor="end" className="fill-muted num" fontSize={8.5}>
              {tk.label}
            </text>
          </g>
        ))}
        {xTicks.map((tk) => (
          <g key={`x${tk.x}`}>
            <line x1={sx(tk.x)} x2={sx(tk.x)} y1={H - PAD.b} y2={H - PAD.b + 3} stroke="var(--color-line-strong)" />
            <text x={sx(tk.x)} y={H - PAD.b + 12} textAnchor="middle" className="fill-muted num" fontSize={8.5}>
              {tk.label}
            </text>
          </g>
        ))}
        <text x={W - PAD.r} y={H - 2} textAnchor="end" className="fill-muted" fontSize={8.5}>
          {t('ldc.xAxis', { front, unit: lenUnit })}
        </text>
        <text x={4} y={PAD.t - 3} className="fill-muted" fontSize={8.5}>
          {t(sys === 'metric' ? 'ldc.yAxisMetric' : 'ldc.yAxisImperial')}
        </text>
        <g clipPath={`url(#${clipId})`}>
          <path d={area} fill="var(--color-ok)" fillOpacity={0.12} />
          <path d={line} fill="none" stroke="var(--color-ok)" strokeWidth={1.75} strokeLinejoin="round" />
          <line x1={PAD.l} x2={W - PAD.r} y1={sy(v.payloadKg)} y2={sy(v.payloadKg)} stroke="var(--color-ink-soft)" strokeDasharray="4 3" strokeWidth={1} />
        </g>
        <text x={W - PAD.r - 2} y={sy(v.payloadKg) - 3} textAnchor="end" className="fill-ink-soft" fontSize={8.5}>
          {t('ldc.ratedPayload', { mass: formatMass(v.payloadKg, sys) })}
        </text>
        <line x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} stroke="var(--color-line-strong)" />
        {cog && (
          <g>
            <line x1={sx(cog.x)} x2={sx(cog.x)} y1={sy(axle.cargoKg)} y2={H - PAD.b} stroke={color} strokeDasharray="2 2" />
            <circle cx={sx(cog.x)} cy={sy(axle.cargoKg)} r={5} fill={color} stroke="white" strokeWidth={1.75} />
          </g>
        )}
      </svg>
      <p className="mt-1 text-xs leading-relaxed text-ink-soft">
        {cog ? (
          <>
            {t('ldc.summaryLoaded', {
              pos: formatLength(cog.x, sys, { big: true }),
              front,
              aboard: formatMass(axle.cargoKg, sys),
              allowed: formatMass(allowedHere, sys),
              limit: formatLim(limitedHere),
            })}
            {remaining.kg > 0 ? (
              t('ldc.remaining', { rem: formatMass(remaining.kg, sys), limit: formatLim(remaining.limitedBy) })
            ) : (
              <b className="text-bad">{t('ldc.noCapacity', { limit: formatLim(remaining.limitedBy) })}</b>
            )}
          </>
        ) : (
          t('ldc.empty', { peak: formatMass(ve.peak.maxKg, sys), pos: formatLength(ve.peak.x, sys, { big: true }), front, limit: formatLim(ve.peak.limitedBy) })
        )}
      </p>
    </Section>
  );
}
