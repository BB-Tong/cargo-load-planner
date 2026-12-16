import type { SolvedContainer } from './types';

/**
 * Single source of truth for "effective operational container" across the SmartPack
 * workbench, 3D preview/replay, CSV export and printing. A voided container is never
 * considered effective, even when it remains in a plan's history snapshot.
 */
export function isEffectiveOperationalContainer(
  container: Pick<SolvedContainer, 'status'>,
): boolean {
  return container.status !== 'VOIDED';
}

export function getEffectiveOperationalContainers<T extends Pick<SolvedContainer, 'status'>>(
  containers: T[],
): T[] {
  return containers.some((c) => !isEffectiveOperationalContainer(c))
    ? containers.filter(isEffectiveOperationalContainer)
    : containers;
}

/**
 * Resolve the active container from the effective (non-voided) set. Falls back to the
 * first effective container when the previously selected container has been voided.
 */
export function resolveEffectiveActiveContainer<
  T extends Pick<SolvedContainer, 'id' | 'status'>,
>(containers: T[], activeContainerId?: string | null): T | undefined {
  const effective = getEffectiveOperationalContainers(containers);
  return effective.find((c) => c.id === activeContainerId) ?? effective[0];
}
