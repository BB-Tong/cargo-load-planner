import type { LoadStepAcross, LoadStepAlong, LoadStepPosition } from '../sim/sequence';
import { getLocale, t, type Locale, type MessageKey } from './index';

const ALONG_KEYS: Record<LoadStepAlong, MessageKey> = {
  front: 'seq.along.front',
  middle: 'seq.along.middle',
  rear: 'seq.along.rear',
};

const ACROSS_KEYS: Record<LoadStepAcross, MessageKey> = {
  left: 'seq.across.left',
  centre: 'seq.across.centre',
  right: 'seq.across.right',
};

/**
 * Presentation-layer translation of the pure structured load-step position returned by
 * `src/sim/sequence.ts` (R11-P1-3). The computation layer stays free of i18n runtime imports.
 */
export function formatLoadStepPosition(
  position: LoadStepPosition,
  locale: Locale = getLocale(),
): string {
  if (position.kind === 'fill') {
    const where =
      position.where.kind === 'body'
        ? t('seq.whereBody', undefined, locale)
        : t('seq.whereComp', { label: position.where.label }, locale);
    return t('seq.fillPos', { where, pct: position.fillPct }, locale);
  }
  const along = t(ALONG_KEYS[position.along], undefined, locale);
  const across = t(ACROSS_KEYS[position.across], undefined, locale);
  const vert =
    position.layer === 1
      ? t('seq.floor', undefined, locale)
      : t('seq.layer', { n: position.layer }, locale);
  return t('seq.pos', { along, across, vert }, locale);
}
