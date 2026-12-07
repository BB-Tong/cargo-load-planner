import { describe, expect, it } from 'vitest';
import {
  clearDraftFromSession,
  getDraftStorageKey,
  loadDraftFromSession,
  saveDraftToSession,
  type RecoveredDraftRecord,
} from './draftRecovery';
import type { SolvedContainer } from './types';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function makeContainer(): SolvedContainer {
  return {
    id: 'ctn-1',
    planId: 'plan-a',
    orderId: 'order-1',
    orderNo: 'KD-2026-001',
    virtualCtnNo: null,
    containerSeq: 1,
    containerCode: '40HQ',
    status: 'WAIT_OP',
    hasHazmat: false,
    unitCount: 0,
    cargoWeightKg: 12000,
    volumeLoadPct: 72.5,
    usedVolumeM3: 49.08,
    placements: [],
    checks: {
      triState: 'PASS',
      cogXMm: 6000,
      cogYMm: 1175,
      cogZMm: 1100,
      cogXOffsetPct: 1.5,
      cogYOffsetPct: 0.8,
      segmentSharesPct: [33, 34, 33],
      maxEndSharePct: 33,
      floorPeakKgPerM: 1200,
      dunnageEstKg: 80,
      vgmWeightKg: 15800,
      vgmLimitKg: 30480,
      highwayAxleRatioPct: 68,
      maxVoidGapMm: 45,
      braceSuggestions: [],
      items: [],
    },
  };
}

describe('draftRecovery', () => {
  it('saves, loads, and clears per-user per-plan drafts', () => {
    const storage = createMemoryStorage();
    const record: RecoveredDraftRecord = {
      userId: 'user-1',
      planId: 'plan-a',
      baseVersion: 3,
      savedAt: '2026-12-07T08:00:00.000Z',
      containers: [makeContainer()],
    };

    expect(saveDraftToSession(record, storage)).toBe(true);
    expect(storage.getItem(getDraftStorageKey('user-1', 'plan-a'))).toBeTruthy();

    const loaded = loadDraftFromSession('user-1', 'plan-a', storage);
    expect(loaded).toEqual(record);

    // Isolated across users and plans
    expect(loadDraftFromSession('user-2', 'plan-a', storage)).toBeNull();
    expect(loadDraftFromSession('user-1', 'plan-b', storage)).toBeNull();

    clearDraftFromSession('user-1', 'plan-a', storage);
    expect(loadDraftFromSession('user-1', 'plan-a', storage)).toBeNull();
  });

  it('ignores malformed json or mismatched ownership', () => {
    const storage = createMemoryStorage();
    storage.setItem(getDraftStorageKey('user-1', 'plan-a'), '{not-json');
    expect(loadDraftFromSession('user-1', 'plan-a', storage)).toBeNull();

    storage.setItem(
      getDraftStorageKey('user-1', 'plan-a'),
      JSON.stringify({
        userId: 'other-user',
        planId: 'plan-a',
        baseVersion: 1,
        savedAt: '2026-12-07T08:00:00.000Z',
        containers: [],
      }),
    );
    expect(loadDraftFromSession('user-1', 'plan-a', storage)).toBeNull();
  });

  it('fails gracefully when storage throws', () => {
    const brokenStorage: Storage = {
      length: 0,
      clear: () => {},
      key: () => null,
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };

    expect(
      saveDraftToSession(
        {
          userId: 'user-1',
          planId: 'plan-a',
          baseVersion: 1,
          savedAt: '2026-12-07T08:00:00.000Z',
          containers: [],
        },
        brokenStorage,
      ),
    ).toBe(false);
    expect(loadDraftFromSession('user-1', 'plan-a', brokenStorage)).toBeNull();
    expect(() => clearDraftFromSession('user-1', 'plan-a', brokenStorage)).not.toThrow();
  });
});
