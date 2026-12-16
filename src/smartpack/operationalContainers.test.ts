import { describe, expect, it } from 'vitest';
import {
  getEffectiveOperationalContainers,
  isEffectiveOperationalContainer,
  resolveEffectiveActiveContainer,
} from './operationalContainers';

interface TestContainer {
  id: string;
  status: 'WAIT_OP' | 'OPERATED' | 'VOIDED';
}

describe('effective operational container predicate (R3-P0-7)', () => {
  const containers: TestContainer[] = [
    { id: 'c1', status: 'VOIDED' },
    { id: 'c2', status: 'WAIT_OP' },
    { id: 'c3', status: 'OPERATED' },
  ];

  it('treats only non-voided containers as effective', () => {
    expect(isEffectiveOperationalContainer({ status: 'WAIT_OP' })).toBe(true);
    expect(isEffectiveOperationalContainer({ status: 'OPERATED' })).toBe(true);
    expect(isEffectiveOperationalContainer({ status: 'VOIDED' })).toBe(false);
    expect(getEffectiveOperationalContainers(containers).map((c) => c.id)).toEqual(['c2', 'c3']);
    const alreadyEffective = containers.filter((c) => c.status !== 'VOIDED');
    expect(getEffectiveOperationalContainers(alreadyEffective)).toBe(alreadyEffective);
  });

  it('falls back to the first effective container when the active one is voided', () => {
    expect(resolveEffectiveActiveContainer(containers, 'c1')?.id).toBe('c2');
    expect(resolveEffectiveActiveContainer(containers, 'c3')?.id).toBe('c3');
    expect(resolveEffectiveActiveContainer(containers, undefined)?.id).toBe('c2');
  });

  it('returns undefined when every container is voided', () => {
    const allVoided: TestContainer[] = [
      { id: 'c1', status: 'VOIDED' },
      { id: 'c2', status: 'VOIDED' },
    ];
    expect(resolveEffectiveActiveContainer(allVoided, 'c1')).toBeUndefined();
    expect(resolveEffectiveActiveContainer([], 'c1')).toBeUndefined();
  });
});
