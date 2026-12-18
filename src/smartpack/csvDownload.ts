import { getLocale, type Locale } from '../i18n';
import { buildContainerStepsCsv } from './engine';
import { isEffectiveOperationalContainer } from './operationalContainers';
import type { SolvedContainer } from './types';

/** Browser-side trigger to download the container loading steps CSV. */
export function exportContainerStepsCsv(
  container: SolvedContainer,
  orderNos: string[],
  locale: Locale = getLocale(),
  options: { draftPreview?: boolean } = {},
): boolean {
  if (!isEffectiveOperationalContainer(container)) return false;
  const { filename, content } = buildContainerStepsCsv(container, orderNos, locale, options);
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}
