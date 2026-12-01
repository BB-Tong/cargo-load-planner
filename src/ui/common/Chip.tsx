import type { ReactNode } from 'react';
import type { AxleStatus, UnitStatus } from '../../domain/types';
import { useLocale } from '../../i18n';
import { axleStatusLabel, unitStatusLabel } from '../../i18n/domain';

export type ChipTone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral' | 'accent';

const TONES: Record<ChipTone, string> = {
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  bad: 'bg-bad-soft text-bad',
  info: 'bg-info-soft text-info',
  neutral: 'bg-black/5 text-ink-soft',
  accent: 'bg-accent-soft text-accent-strong',
};

export function Chip({ tone = 'neutral', children, className = '', title }: { tone?: ChipTone; children: ReactNode; className?: string; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide ${TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

const AXLE_TONE: Record<AxleStatus, ChipTone> = {
  legal: 'ok',
  near: 'warn',
  over: 'bad',
  under: 'bad',
};

export function AxleStatusChip({ status }: { status: AxleStatus }) {
  const locale = useLocale();
  return <Chip tone={AXLE_TONE[status]}>{axleStatusLabel(status, locale)}</Chip>;
}

const UNIT_TONE: Record<UnitStatus, ChipTone> = {
  planned: 'info',
  loaded: 'ok',
  unplaced: 'neutral',
  check: 'bad',
  urgent: 'accent',
};

export function UnitStatusChip({ status }: { status: UnitStatus }) {
  const locale = useLocale();
  return <Chip tone={UNIT_TONE[status]}>{unitStatusLabel(status, locale)}</Chip>;
}

export function ColorDot({ color, size = 10, className = '' }: { color: string; size?: number; className?: string }) {
  return <span aria-hidden className={`inline-block shrink-0 rounded-full ${className}`} style={{ background: color, width: size, height: size }} />;
}
