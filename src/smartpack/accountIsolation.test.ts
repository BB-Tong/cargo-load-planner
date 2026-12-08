import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import type { AuthUser, KdOrder, LoadingPlanCandidate, LoadingUnit } from './types';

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
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function createDeferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockApiState = vi.hoisted(() => ({
  authLogin: vi.fn(),
  authMe: vi.fn(),
  authLogout: vi.fn(),
  authChangePassword: vi.fn(),
  masterGetAll: vi.fn(),
  ordersList: vi.fn(),
  plansList: vi.fn(),
  integrationOverview: vi.fn(),
}));

vi.mock('./api/client', () => {
  class ApiError extends Error {
    status: number;
    code: string;
    details?: unknown;
    constructor(status: number, code: string, message: string, details?: unknown) {
      super(message);
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }
  return {
    ApiError,
    setSessionExpiredHandler: vi.fn(),
    authApi: {
      login: mockApiState.authLogin,
      me: mockApiState.authMe,
      logout: mockApiState.authLogout,
      changePassword: mockApiState.authChangePassword,
    },
    masterApi: {
      getAll: mockApiState.masterGetAll,
    },
    ordersApi: {
      list: mockApiState.ordersList,
    },
    plansApi: {
      list: mockApiState.plansList,
    },
    integrationApi: {
      overview: mockApiState.integrationOverview,
    },
    adminApi: {},
  };
});

import { useAuthStore } from './authStore';
import { loadDraftFromSession, saveDraftToSession } from './draftRecovery';
import { buildUserScopeKey, useSmartPackStore } from './store';

function makeOrder(id: string, orderNo: string, brandCode: 'GAC_AION' | 'GAC_TRUMPCHI'): KdOrder {
  return {
    id,
    orderNo,
    orderBatchNo: `OB-${id}`,
    prodBatchNo: `PB-${id}`,
    shipBatchNo: `SB-${id}`,
    brandCode,
    kdMode: 'SKD',
    destCountry: 'KH',
    destCountryName: '柬埔寨',
    shippingLine: '*',
    vehicleModel: 'Model X',
    setQty: 10,
    etdDate: '2026-12-30',
    planStatus: 'CANDIDATE',
    version: 1,
  };
}

function makeUnit(id: string, orderId: string, orderNo: string): LoadingUnit {
  return {
    id,
    orderId,
    orderNo,
    unitCode: `PLT-${id}`,
    unitName: `Pallet ${id}`,
    partSummary: 'Part',
    lengthMm: 1200,
    widthMm: 1000,
    heightMm: 900,
    grossWeightKg: 500,
    bearingLevel: 'A',
    bearingSource: 'MANUAL',
    allowYaw90: true,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat: false,
    isIrregular: false,
    planStatus: 'UNPLANNED',
  };
}

function makePlan(id: string, planNo: string, brandCode: 'GAC_AION' | 'GAC_TRUMPCHI', orderId: string, unitId: string): LoadingPlanCandidate {
  return {
    id,
    planNo,
    taskNo: `TASK-${id}`,
    brandCode,
    kdMode: 'SKD',
    destCountry: 'KH',
    orderIds: [orderId],
    orderNos: [`ORD-${id}`],
    candidateIdx: 1,
    strategyCode: 'MIN_TEU',
    strategyLabel: '最少柜数',
    isRecommended: true,
    vetoFlag: false,
    planStatus: 'CANDIDATE',
    totalContainers: 1,
    totalTeu: 2,
    weightedLoadPct: 50,
    minCtnLoadPct: 50,
    totalCargoKg: 500,
    unplacedCount: 0,
    unplacedUnitIds: [],
    version: 1,
    currentVersionNo: 1,
    strategySnapshot: DEFAULT_STRATEGY,
    ruleHits: [],
    createdAt: '2026-12-08T00:00:00Z',
    containers: [
      {
        id: `${id}-c1`,
        planId: id,
        orderId,
        orderNo: `ORD-${id}`,
        virtualCtnNo: null,
        containerSeq: 1,
        containerCode: '40HQ',
        status: 'WAIT_OP',
        hasHazmat: false,
        unitCount: 1,
        volumeLoadPct: 50,
        usedVolumeM3: 33.8,
        cargoWeightKg: 500,
        placements: [
          {
            unitId,
            unitCode: `PLT-${unitId}`,
            unitName: `Pallet ${unitId}`,
            partSummary: 'Part',
            orderId,
            orderNo: `ORD-${id}`,
            posXMm: 5416,
            posYMm: 676,
            posZMm: 0,
            sizeXMm: 1200,
            sizeYMm: 1000,
            sizeZMm: 900,
            grossWeightKg: 500,
            bearingLevel: 'A',
            isHazmat: false,
            rotated90: false,
            layerNo: 1,
            loadStepNo: 1,
            pinned: false,
          },
        ],
        checks: {
          triState: 'PASS',
          cogXMm: 6016,
          cogYMm: 1176,
          cogZMm: 450,
          cogXOffsetPct: 0,
          cogYOffsetPct: 0,
          segmentSharesPct: [33, 34, 33],
          maxEndSharePct: 34,
          floorPeakKgPerM: 416,
          dunnageEstKg: 10,
          vgmWeightKg: 4300,
          vgmLimitKg: 30480,
          highwayAxleRatioPct: 50,
          maxVoidGapMm: 0,
          braceSuggestions: [],
          items: [],
        },
      },
    ],
  };
}

describe('same-tab account isolation and stale response guards (R2-P0-8)', () => {
  const userA: AuthUser = {
    userId: 'user-a',
    organizationId: 'org-1',
    username: 'planner_aion',
    displayName: 'AION Plan',
    role: 'LOAD_PLANNER',
    allowedBrands: ['GAC_AION'],
    mustChangePassword: false,
  };
  const userB: AuthUser = {
    userId: 'user-b',
    organizationId: 'org-1',
    username: 'planner_trumpchi',
    displayName: 'Trumpchi Plan',
    role: 'LOAD_PLANNER',
    allowedBrands: ['GAC_TRUMPCHI'],
    mustChangePassword: false,
  };

  const masterPayload = {
    containers: SEED_CONTAINERS,
    parts: [],
    oceanRules: SEED_OCEAN_RULES,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    ruleConfigVersion: 1,
    thresholds: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useSmartPackStore.getState().clearAuthScope();
    useAuthStore.setState({
      status: 'unauthenticated',
      user: null,
      error: null,
      sessionExpiredNotice: null,
    });
    mockApiState.masterGetAll.mockResolvedValue(masterPayload);
  });

  it('clears in-memory business state on session expiry while preserving per-user offline sessionStorage drafts', async () => {
    const storage = createMemoryStorage();
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    mockApiState.authLogin.mockResolvedValue({ user: userA });
    mockApiState.ordersList.mockResolvedValue({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValue({ plans: [planA] });
    mockApiState.integrationOverview.mockResolvedValue({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });

    await useAuthStore.getState().login('planner_aion', 'pass');
    await useSmartPackStore.getState().hydrateAll();

    expect(useSmartPackStore.getState().hydrated).toBe(true);
    expect(useSmartPackStore.getState().plans.map((p) => p.id)).toEqual(['plan-a']);
    expect(useSmartPackStore.getState().editorDraft?.planId).toBe('plan-a');

    // Save User A's offline draft into sessionStorage before session expires
    saveDraftToSession(
      {
        planId: planA.id,
        userId: userA.userId,
        baseVersion: 1,
        savedAt: '2026-12-08T10:00:00Z',
        containers: planA.containers,
      },
      storage,
    );

    // Trigger session expiry -> in-memory state must be wiped immediately, while User A's draft stays recoverable
    useAuthStore.getState().markSessionExpired('登录态已过期');
    const afterExpiry = useSmartPackStore.getState();
    expect(afterExpiry.hydrated).toBe(false);
    expect(afterExpiry.hydratedScopeKey).toBeNull();
    expect(afterExpiry.activeScopeKey).toBeNull();
    expect(afterExpiry.currentUserId).toBeNull();
    expect(afterExpiry.orders).toEqual([]);
    expect(afterExpiry.units).toEqual([]);
    expect(afterExpiry.plans).toEqual([]);
    expect(afterExpiry.editorDraft).toBeNull();

    // User B cannot read User A's offline draft, whereas User A still can upon re-login
    expect(loadDraftFromSession(userB.userId, planA.id, storage)).toBeNull();
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.planId).toBe(planA.id);
  });

  it('discards slow in-flight responses from a previous user and leaves empty state when the new user load fails', async () => {
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    const orderB = makeOrder('ord-b', 'TC-001', 'GAC_TRUMPCHI');
    const unitB = makeUnit('unit-b', orderB.id, orderB.orderNo);
    const planB = makePlan('plan-b', 'PLAN-B-01', 'GAC_TRUMPCHI', orderB.id, unitB.id);

    // Start User A slow hydration
    const deferredOrdersA = createDeferred<{ orders: KdOrder[]; items: []; units: LoadingUnit[] }>();
    const deferredPlansA = createDeferred<{ plans: LoadingPlanCandidate[] }>();

    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');

    mockApiState.ordersList.mockReturnValueOnce(deferredOrdersA.promise);
    mockApiState.plansList.mockReturnValueOnce(deferredPlansA.promise);
    mockApiState.integrationOverview.mockResolvedValueOnce({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });
    const slowHydrateA = useSmartPackStore.getState().hydrateAll();

    // Session expires and User B logs in while User A's fetch is still pending
    useAuthStore.getState().markSessionExpired();
    mockApiState.authLogin.mockResolvedValueOnce({ user: userB });
    await useAuthStore.getState().login('planner_trumpchi', 'pass');

    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderB], items: [], units: [unitB] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planB] });
    mockApiState.integrationOverview.mockResolvedValueOnce({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });
    await useSmartPackStore.getState().hydrateAll();

    // Resolve User A's late response AFTER User B has already hydrated -> must be completely ignored
    deferredOrdersA.resolve({ orders: [orderA], items: [], units: [unitA] });
    deferredPlansA.resolve({ plans: [planA] });
    await slowHydrateA;

    const afterLateA = useSmartPackStore.getState();
    expect(afterLateA.hydrated).toBe(true);
    expect(afterLateA.hydratedScopeKey).toBe(buildUserScopeKey(userB));
    expect(afterLateA.orders.map((o) => o.id)).toEqual(['ord-b']);
    expect(afterLateA.units.map((u) => u.id)).toEqual(['unit-b']);
    expect(afterLateA.plans.map((p) => p.id)).toEqual(['plan-b']);
    expect(afterLateA.editorDraft?.planId).toBe('plan-b');

    // Now switch back to User A whose hydration FAILS -> must clear User B's data cleanly and never show User B's rows
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');

    mockApiState.ordersList.mockRejectedValueOnce(new Error('Network timeout for User A'));
    mockApiState.plansList.mockRejectedValueOnce(new Error('Network timeout for User A'));
    mockApiState.integrationOverview.mockRejectedValueOnce(new Error('Network timeout for User A'));
    await useSmartPackStore.getState().hydrateAll();

    const afterFailedA = useSmartPackStore.getState();
    expect(afterFailedA.hydrated).toBe(false);
    expect(afterFailedA.hydratedScopeKey).toBeNull();
    expect(afterFailedA.hydrateError).toContain('Network timeout');
    expect(afterFailedA.orders).toEqual([]);
    expect(afterFailedA.units).toEqual([]);
    expect(afterFailedA.plans).toEqual([]);
    expect(afterFailedA.editorDraft).toBeNull();
  });

  it('wipes cached business state when the same user authorization scope narrows', async () => {
    const dualUser: AuthUser = {
      ...userA,
      allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'],
    };
    const narrowedUser: AuthUser = {
      ...userA,
      allowedBrands: ['GAC_AION'],
    };
    const orderTC = makeOrder('ord-tc', 'TC-900', 'GAC_TRUMPCHI');
    const unitTC = makeUnit('unit-tc', orderTC.id, orderTC.orderNo);
    const planTC = makePlan('plan-tc', 'PLAN-TC-900', 'GAC_TRUMPCHI', orderTC.id, unitTC.id);

    mockApiState.authMe.mockResolvedValueOnce({ user: dualUser });
    await useAuthStore.getState().checkSession();
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderTC], items: [], units: [unitTC] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planTC] });
    mockApiState.integrationOverview.mockResolvedValueOnce({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });
    await useSmartPackStore.getState().hydrateAll();
    expect(useSmartPackStore.getState().plans.map((p) => p.id)).toEqual(['plan-tc']);

    // Same user re-validates session after admin removed GAC_TRUMPCHI -> stale TRUMPCHI data wiped immediately
    mockApiState.authMe.mockResolvedValueOnce({ user: narrowedUser });
    await useAuthStore.getState().checkSession();

    const state = useSmartPackStore.getState();
    expect(state.brandFilter).toBe('GAC_AION');
    expect(state.hydrated).toBe(false);
    expect(state.hydratedScopeKey).toBeNull();
    expect(state.plans).toEqual([]);
    expect(state.orders).toEqual([]);
    expect(state.editorDraft).toBeNull();
  });
});
