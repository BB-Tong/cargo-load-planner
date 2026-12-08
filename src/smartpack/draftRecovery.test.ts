import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, integrationApi, masterApi, ordersApi, plansApi } from './api/client';
import {
  clearDraftFromSession,
  getDraftStorageKey,
  getPlanLockVersion,
  isDraftVersionStale,
  loadDraftFromSession,
  saveDraftToSession,
  type RecoveredDraftRecord,
} from './draftRecovery';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import { useSmartPackStore } from './store';
import type { LoadingPlanCandidate, SolvedContainer } from './types';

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

  it('validates baseVersion integers and compares lock versions via helpers', () => {
    const storage = createMemoryStorage();
    for (const badVersion of [0, -1, Number.NaN, 1.5]) {
      storage.setItem(
        getDraftStorageKey('user-1', 'plan-a'),
        JSON.stringify({
          userId: 'user-1',
          planId: 'plan-a',
          baseVersion: badVersion,
          savedAt: '2026-12-07T08:00:00.000Z',
          containers: [],
        }),
      );
      expect(loadDraftFromSession('user-1', 'plan-a', storage)).toBeNull();
    }

    expect(getPlanLockVersion({ version: 4, currentVersionNo: 2 })).toBe(4);
    expect(getPlanLockVersion({ currentVersionNo: 3 })).toBe(3);
    expect(getPlanLockVersion(undefined)).toBe(1);

    expect(isDraftVersionStale(1, 2)).toBe(true);
    expect(isDraftVersionStale(2, 2)).toBe(false);
  });
});

function makeCandidatePlan(version: number, currentVersionNo = version): LoadingPlanCandidate {
  const ctn = makeContainer();
  ctn.placements = [
    {
      unitId: 'u-1',
      unitCode: 'PLT-001',
      unitName: 'Test Unit',
      partSummary: 'Part A',
      orderId: 'order-1',
      orderNo: 'KD-2026-001',
      loadStepNo: 1,
      posXMm: 0,
      posYMm: 0,
      posZMm: 0,
      sizeXMm: 1400,
      sizeYMm: 1100,
      sizeZMm: 950,
      rotated90: false,
      layerNo: 1,
      grossWeightKg: 800,
      bearingLevel: 'A',
      isHazmat: false,
    },
  ];
  return {
    id: 'plan-a',
    planNo: 'SP-0001',
    taskNo: 'TASK-001',
    orderIds: ['order-1'],
    orderNos: ['KD-2026-001'],
    candidateIdx: 1,
    strategyCode: 'BALANCED',
    strategyLabel: '均衡',
    isRecommended: true,
    vetoFlag: false,
    planStatus: 'CANDIDATE',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'TH',
    totalContainers: 1,
    totalTeu: 2,
    weightedLoadPct: 72.5,
    minCtnLoadPct: 72.5,
    totalCargoKg: 800,
    unplacedCount: 0,
    unplacedUnitIds: [],
    containers: [ctn],
    ruleHits: [],
    strategySnapshot: DEFAULT_STRATEGY,
    createdAt: '2026-12-08 10:00',
    version,
    currentVersionNo,
  };
}

describe('SmartPackStore 3D draft baseVersion optimistic lock (P0 #7)', () => {
  let memoryStorage: Storage;
  const origWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: memoryStorage };
    useSmartPackStore.getState().resetBusinessData();
    useSmartPackStore.setState({ currentUserId: 'user-1' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useSmartPackStore.getState().resetBusinessData();
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('preserves draft baseVersion across hydrateAll, edits, recovered draft restoration and 409 conflict', async () => {
    const planV1 = makeCandidatePlan(1, 1);
    const planV2 = makeCandidatePlan(2, 2);

    useSmartPackStore.setState({
      plans: [planV1],
      activePlanId: planV1.id,
      activeTaskNo: planV1.taskNo,
    });
    useSmartPackStore.getState().openEditorForPlan(planV1.id);
    const initialDraft = useSmartPackStore.getState().editorDraft as { baseVersion?: number } | null;
    expect(initialDraft?.baseVersion).toBe(1);

    // Mark dirty and verify hydrateAll to v2 preserves dirty draft's baseVersion = 1
    useSmartPackStore.getState().updatePlacementInDraft('ctn-1', 'u-1', { x: 100, y: 0, z: 0 });
    vi.spyOn(masterApi, 'getAll').mockResolvedValue({
      containers: SEED_CONTAINERS,
      parts: [],
      oceanRules: SEED_OCEAN_RULES,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      ruleConfigVersion: 1,
      thresholds: {
        maxPalletsPerSolve: 300,
        solveTimeoutSec: 30,
        maxCsvFileMb: 5,
        maxCsvRows: 1000,
        maxPlanVersions: 20,
        version: 1,
        updatedAt: '2026-12-08T00:00:00Z',
      },
    });
    vi.spyOn(ordersApi, 'list').mockResolvedValue({ orders: [], items: [], units: [] });
    vi.spyOn(plansApi, 'list').mockResolvedValue({ plans: [planV2] });
    vi.spyOn(integrationApi, 'overview').mockResolvedValue({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });

    await useSmartPackStore.getState().hydrateAll();
    const afterHydrateDraft = useSmartPackStore.getState().editorDraft as { baseVersion?: number; dirty: boolean } | null;
    expect(afterHydrateDraft?.dirty).toBe(true);
    expect(afterHydrateDraft?.baseVersion).toBe(1);

    // Simulate restoring an older v1 session draft while server plan is already at v2
    const staleContainers = makeCandidatePlan(1, 1).containers;
    staleContainers[0].placements[0].posXMm = 250;
    useSmartPackStore.getState().restoreRecoveredDraft({
      userId: 'user-1',
      planId: 'plan-a',
      baseVersion: 1,
      savedAt: '2026-12-08T10:05:00.000Z',
      containers: staleContainers,
    });

    const restoredDraft = useSmartPackStore.getState().editorDraft as { baseVersion?: number; dirty: boolean } | null;
    expect(restoredDraft?.baseVersion).toBe(1);
    expect(restoredDraft?.dirty).toBe(true);
    expect(useSmartPackStore.getState().planConflictBanner?.planId).toBe('plan-a');

    // Further edits on the restored draft must keep baseVersion: 1 in both store and sessionStorage
    useSmartPackStore.getState().changeDraftContainerType('ctn-1', '40GP');
    const editedDraft = useSmartPackStore.getState().editorDraft as { baseVersion?: number } | null;
    expect(editedDraft?.baseVersion).toBe(1);
    const persistedAfterEdit = loadDraftFromSession('user-1', 'plan-a', memoryStorage);
    expect(persistedAfterEdit?.baseVersion).toBe(1);

    // saveEditorDraft must submit expectedVersion = 1 (never 2), and 409 must retain the dirty draft intact
    const saveSpy = vi
      .spyOn(plansApi, 'saveDraft')
      .mockRejectedValueOnce(new ApiError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新'));

    await useSmartPackStore.getState().saveEditorDraft();
    expect(saveSpy).toHaveBeenCalledWith(
      'plan-a',
      expect.objectContaining({ expectedVersion: 1 }),
    );
    const draftAfterConflict = useSmartPackStore.getState().editorDraft as {
      baseVersion?: number;
      dirty: boolean;
      containers: SolvedContainer[];
    } | null;
    expect(draftAfterConflict).not.toBeNull();
    expect(draftAfterConflict?.dirty).toBe(true);
    expect(draftAfterConflict?.baseVersion).toBe(1);
    expect(draftAfterConflict?.containers[0].containerCode).toBe('40GP');
    expect(useSmartPackStore.getState().planConflictBanner?.planId).toBe('plan-a');
    expect(loadDraftFromSession('user-1', 'plan-a', memoryStorage)?.baseVersion).toBe(1);

    // repackDraftSingleContainer and repackDraftOrder must also submit draft.baseVersion = 1 and preserve draft on 409
    const repackCtnSpy = vi
      .spyOn(plansApi, 'repackContainer')
      .mockRejectedValueOnce(new ApiError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案版本冲突'));
    await useSmartPackStore.getState().repackDraftSingleContainer('ctn-1');
    expect(repackCtnSpy).toHaveBeenCalledWith(
      'plan-a',
      expect.objectContaining({ expectedVersion: 1 }),
    );
    expect((useSmartPackStore.getState().editorDraft as { baseVersion?: number } | null)?.baseVersion).toBe(1);
    expect(loadDraftFromSession('user-1', 'plan-a', memoryStorage)?.baseVersion).toBe(1);

    const repackOrderSpy = vi
      .spyOn(plansApi, 'repackOrder')
      .mockRejectedValueOnce(new ApiError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案版本冲突'));
    await useSmartPackStore.getState().repackDraftOrder();
    expect(repackOrderSpy).toHaveBeenCalledWith('plan-a', 1);
    expect((useSmartPackStore.getState().editorDraft as { baseVersion?: number } | null)?.baseVersion).toBe(1);
  });
});
