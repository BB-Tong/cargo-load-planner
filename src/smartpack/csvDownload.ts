import { buildContainerStepsCsv } from './engine';
import type { SolvedContainer } from './types';

/** Browser-side trigger to download the container loading steps CSV. */
export function exportContainerStepsCsv(container: SolvedContainer, orderNos: string[]): void {
  const { filename, content } = buildContainerStepsCsv(container, orderNos);
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
