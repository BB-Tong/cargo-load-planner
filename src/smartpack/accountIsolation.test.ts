import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../state/store';
import {
  areContainersMatchedToPlan,
  syncSmartPackPlanToNativeStore,
} from './components/SmartPackViewport';
import { selectMatchedWorkbenchDraft } from './pages/Workbench3DPage';
import { smartpackToPlannerPlan } from './plannerBridge';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import type { AuthUser, KdOrder, LoadingPlanCandidate, LoadingUnit, SolvedContainer } from './types';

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
  ordersUpdateUnit: vi.fn(),
  plansList: vi.fn(),
  plansSolve: vi.fn(),
  plansSaveDraft: vi.fn(),
  plansRepackContainer: vi.fn(),
  plansRepackOrder: vi.fn(),
  plansSelect: vi.fn(),
  plansVoidContainers: vi.fn(),
  plansListVersions: vi.fn(),
  plansRollbackVersion: vi.fn(),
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
      updateUnit: mockApiState.ordersUpdateUnit,
    },
    plansApi: {
      list: mockApiState.plansList,
      solve: mockApiState.plansSolve,
      saveDraft: mockApiState.plansSaveDraft,
      repackContainer: mockApiState.plansRepackContainer,
      repackOrder: mockApiState.plansRepackOrder,
      select: mockApiState.plansSelect,
      voidContainers: mockApiState.plansVoidContainers,
      listVersions: mockApiState.plansListVersions,
      rollbackVersion: mockApiState.plansRollbackVersion,
      stepsCsvUrl: (planId: string, containerId: string) =>
        `/api/v1/plans/${encodeURIComponent(planId)}/containers/${encodeURIComponent(containerId)}/steps.csv`,
      downloadStepsCsv: vi.fn(async () => undefined),
    },
    integrationApi: {
      overview: mockApiState.integrationOverview,
    },
    adminApi: {},
  };
});

import { t } from '../i18n';
import { ApiError } from './api/client';
import { useAuthStore } from './authStore';
import { loadDraftFromSession, saveDraftToSession } from './draftRecovery';
import {
  buildUserScopeKey,
  isSelectBlockedByPendingRecoveredDraft,
  isSelectBlockedByUnsavedDraft,
  useSmartPackStore,
} from './store';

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

describe('R3-P0-1 native 3D store, late write responses, workbench guard, and draft recovery', () => {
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

  const origWindow = (globalThis as { window?: unknown }).window;

  function loadNativePlanWithHistory(
    plan: LoadingPlanCandidate,
    unit: LoadingUnit,
  ) {
    const plannerPlan = smartpackToPlannerPlan({
      plan,
      containers: plan.containers,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unit],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    });
    useStore.getState().replacePlan(plannerPlan, { keepHistory: false });
    useStore.getState().moveUnit(`${unit.id}#0`, { x: 1, y: 0.5, z: 0 });
    useStore.getState().moveUnit(`${unit.id}#0`, { x: 2, y: 0.5, z: 0 });
    useStore.getState().undo();
    expect(useStore.getState().plan.id).toBe(plan.id);
    expect(useStore.getState().past.length).toBeGreaterThan(0);
    expect(useStore.getState().future.length).toBeGreaterThan(0);
  }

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
    mockApiState.authLogout.mockResolvedValue({ ok: true });
    mockApiState.integrationOverview.mockResolvedValue({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });
  });

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('clears native 3D plan and undo/redo history on account switch, logout, session expiry, and authorization narrowing', async () => {
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    const orderB = makeOrder('ord-b', 'TC-001', 'GAC_TRUMPCHI');
    const unitB = makeUnit('unit-b', orderB.id, orderB.orderNo);
    const planB = makePlan('plan-b', 'PLAN-B-01', 'GAC_TRUMPCHI', orderB.id, unitB.id);

    // 1. Account switch: userA -> userB
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planA] });
    await useSmartPackStore.getState().hydrateAll();

    loadNativePlanWithHistory(planA, unitA);

    mockApiState.authLogin.mockResolvedValueOnce({ user: userB });
    await useAuthStore.getState().login('planner_trumpchi', 'pass');

    let native = useStore.getState();
    expect(native.plan.id).toBe('');
    expect(native.plan.lines).toEqual([]);
    expect(Object.keys(native.plan.placements)).toEqual([]);
    expect(native.past).toEqual([]);
    expect(native.future).toEqual([]);
    expect(native.ui.selection).toEqual([]);

    // 2. Logout
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderB], items: [], units: [unitB] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planB] });
    await useSmartPackStore.getState().hydrateAll();
    loadNativePlanWithHistory(planB, unitB);

    await useAuthStore.getState().logout();
    native = useStore.getState();
    expect(native.plan.id).toBe('');
    expect(native.plan.lines).toEqual([]);
    expect(Object.keys(native.plan.placements)).toEqual([]);
    expect(native.past).toEqual([]);
    expect(native.future).toEqual([]);

    // 3. Same-account authorization narrowing
    const dualUser: AuthUser = { ...userA, allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'] };
    const narrowedUser: AuthUser = { ...userA, allowedBrands: ['GAC_AION'] };
    const orderTC = makeOrder('ord-tc', 'TC-900', 'GAC_TRUMPCHI');
    const unitTC = makeUnit('unit-tc', orderTC.id, orderTC.orderNo);
    const planTC = makePlan('plan-tc', 'PLAN-TC-900', 'GAC_TRUMPCHI', orderTC.id, unitTC.id);

    mockApiState.authMe.mockResolvedValueOnce({ user: dualUser });
    await useAuthStore.getState().checkSession();
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderTC], items: [], units: [unitTC] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planTC] });
    await useSmartPackStore.getState().hydrateAll();
    loadNativePlanWithHistory(planTC, unitTC);

    mockApiState.authMe.mockResolvedValueOnce({ user: narrowedUser });
    await useAuthStore.getState().checkSession();

    // 4. Session expiry
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planA] });
    await useSmartPackStore.getState().hydrateAll();
    loadNativePlanWithHistory(planA, unitA);

    useAuthStore.getState().markSessionExpired('expired');
    native = useStore.getState();
    expect(native.plan.id).toBe('');
    expect(native.plan.lines).toEqual([]);
    expect(Object.keys(native.plan.placements)).toEqual([]);
    expect(native.past).toEqual([]);
    expect(native.future).toEqual([]);
  });

  it('ignores late write/read responses and late auth checkSession from a previous session or wider authorization', async () => {
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    const planAUpdated = { ...planA, version: 2, currentVersionNo: 2 };

    const orderB = makeOrder('ord-b', 'TC-001', 'GAC_TRUMPCHI');
    const unitB = makeUnit('unit-b', orderB.id, orderB.orderNo);
    const planB = makePlan('plan-b', 'PLAN-B-01', 'GAC_TRUMPCHI', orderB.id, unitB.id);

    // Login & hydrate userA
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planA] });
    await useSmartPackStore.getState().hydrateAll();

    // Start slow write & read requests under userA
    const deferredSolve = createDeferred<{ taskNo: string; plans: LoadingPlanCandidate[] }>();
    const deferredSave = createDeferred<{ plan: LoadingPlanCandidate }>();
    const deferredSaveConflict = createDeferred<{ plan: LoadingPlanCandidate }>();
    const deferredRepackCtn = createDeferred<{ plan: LoadingPlanCandidate }>();
    const deferredRepackOrder = createDeferred<{ plan: LoadingPlanCandidate }>();
    const deferredVersions = createDeferred<{ versions: Array<{ versionNo: number }> }>();
    const deferredSelect = createDeferred<{ plan: LoadingPlanCandidate }>();
    const deferredRollback = createDeferred<{ plan: LoadingPlanCandidate }>();
    const deferredVoidCtn = createDeferred<{ plan: LoadingPlanCandidate }>();
    const deferredUpdateUnit = createDeferred<{ unit: LoadingUnit }>();
    const deferredCheckMe = createDeferred<{ user: AuthUser }>();

    mockApiState.plansSolve.mockReturnValueOnce(deferredSolve.promise);
    mockApiState.plansSaveDraft
      .mockReturnValueOnce(deferredSave.promise)
      .mockReturnValueOnce(deferredSaveConflict.promise);
    mockApiState.plansRepackContainer.mockReturnValueOnce(deferredRepackCtn.promise);
    mockApiState.plansRepackOrder.mockReturnValueOnce(deferredRepackOrder.promise);
    mockApiState.plansListVersions.mockReturnValueOnce(deferredVersions.promise);
    mockApiState.plansSelect.mockReturnValueOnce(deferredSelect.promise);
    mockApiState.plansRollbackVersion.mockReturnValueOnce(deferredRollback.promise);
    mockApiState.plansVoidContainers.mockReturnValueOnce(deferredVoidCtn.promise);
    mockApiState.ordersUpdateUnit.mockReturnValueOnce(deferredUpdateUnit.promise);
    mockApiState.authMe.mockReturnValueOnce(deferredCheckMe.promise);

    const pSolve = useSmartPackStore.getState().solveOrders([orderA.id], [unitA.id], DEFAULT_STRATEGY);
    const pSave = useSmartPackStore.getState().saveEditorDraft();
    const pSaveConflict = useSmartPackStore.getState().saveEditorDraft();
    const pRepackCtn = useSmartPackStore.getState().repackDraftSingleContainer(planA.containers[0].id);
    const pRepackOrder = useSmartPackStore.getState().repackDraftOrder();
    const pVersions = useSmartPackStore.getState().fetchPlanVersions(planA.id);
    const pSelect = useSmartPackStore.getState().selectPlan(planA.id);
    const pRollback = useSmartPackStore.getState().rollbackPlanVersion(planA.id, 1);
    const pVoidCtn = useSmartPackStore.getState().voidContainers(planA.id, [planA.containers[0].id]);
    const pUpdateUnit = useSmartPackStore.getState().overrideUnitAttr(unitA.id, 'D', true, '9');
    const pCheckMe = useAuthStore.getState().checkSession();

    // Switch to userB and hydrate planB while all userA requests are still in flight
    mockApiState.authLogin.mockResolvedValueOnce({ user: userB });
    await useAuthStore.getState().login('planner_trumpchi', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderB], items: [], units: [unitB] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planB] });
    await useSmartPackStore.getState().hydrateAll();

    useSmartPackStore.getState().setPage('orders');

    // Now resolve/reject all late userA responses
    deferredSolve.resolve({ taskNo: planA.taskNo, plans: [planAUpdated] });
    deferredSave.resolve({ plan: planAUpdated });
    deferredSaveConflict.reject(new ApiError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'stale conflict'));
    deferredRepackCtn.resolve({ plan: planAUpdated });
    deferredRepackOrder.resolve({ plan: planAUpdated });
    deferredVersions.resolve({ versions: [{ versionNo: 99 }] });
    deferredSelect.resolve({ plan: planAUpdated });
    deferredRollback.resolve({ plan: planAUpdated });
    deferredVoidCtn.resolve({ plan: planAUpdated });
    deferredUpdateUnit.resolve({ unit: { ...unitA, bearingLevel: 'D', isHazmat: true } });
    deferredCheckMe.resolve({ user: userA });

    await Promise.all([
      pSolve,
      pSave,
      pSaveConflict,
      pRepackCtn,
      pRepackOrder,
      pVersions,
      pSelect,
      pRollback,
      pVoidCtn,
      pUpdateUnit,
      pCheckMe,
    ]);

    const authAfter = useAuthStore.getState();
    expect(authAfter.user?.userId).toBe('user-b');
    expect(authAfter.status).toBe('authenticated');

    const spAfter = useSmartPackStore.getState();
    expect(spAfter.activeScopeKey).toBe(buildUserScopeKey(userB));
    expect(spAfter.activePlanId).toBe('plan-b');
    expect(spAfter.activeTaskNo).toBe('TASK-plan-b');
    expect(spAfter.editorDraft?.planId).toBe('plan-b');
    expect(spAfter.plans.map((p) => p.id)).toEqual(['plan-b']);
    expect(spAfter.units.map((u) => u.id)).toEqual(['unit-b']);
    expect(spAfter.planVersions).toEqual([]);
    expect(spAfter.planConflictBanner).toBeNull();
    expect(spAfter.savingDraft).toBe(false);
    expect(spAfter.activePage).toBe('orders');

    // Also verify same-account authorization narrowing discards late solveOrders
    const dualUser: AuthUser = { ...userA, allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'] };
    const narrowedUser: AuthUser = { ...userA, allowedBrands: ['GAC_AION'] };
    const orderTC = makeOrder('ord-tc', 'TC-900', 'GAC_TRUMPCHI');
    const unitTC = makeUnit('unit-tc', orderTC.id, orderTC.orderNo);
    const planTC = makePlan('plan-tc', 'PLAN-TC-900', 'GAC_TRUMPCHI', orderTC.id, unitTC.id);

    mockApiState.authMe.mockResolvedValueOnce({ user: dualUser });
    await useAuthStore.getState().checkSession();
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderTC], items: [], units: [unitTC] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planTC] });
    await useSmartPackStore.getState().hydrateAll();

    const deferredDualSolve = createDeferred<{ taskNo: string; plans: LoadingPlanCandidate[] }>();
    mockApiState.plansSolve.mockReturnValueOnce(deferredDualSolve.promise);
    const pDualSolve = useSmartPackStore.getState().solveOrders([orderTC.id], [unitTC.id], DEFAULT_STRATEGY);

    mockApiState.authMe.mockResolvedValueOnce({ user: narrowedUser });
    await useAuthStore.getState().checkSession();
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planA] });
    await useSmartPackStore.getState().hydrateAll();

    deferredDualSolve.resolve({ taskNo: planTC.taskNo, plans: [planTC] });
    await pDualSolve;

    expect(useSmartPackStore.getState().activePlanId).toBe('plan-a');
    expect(useSmartPackStore.getState().editorDraft?.planId).toBe('plan-a');
  });

  it('refuses mismatched editorDraft in Workbench3DPage and SmartPackViewport guards and isolates native edit history across plan/user switch', () => {
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    const orderB = makeOrder('ord-b', 'TC-001', 'GAC_TRUMPCHI');
    const unitB = makeUnit('unit-b', orderB.id, orderB.orderNo);
    const planB = makePlan('plan-b', 'PLAN-B-01', 'GAC_TRUMPCHI', orderB.id, unitB.id);

    const scopeB = buildUserScopeKey(userB);
    const mismatchedDraft = {
      planId: planA.id,
      baseVersion: 1,
      activeContainerId: planA.containers[0].id,
      containers: planA.containers,
      removedUnits: [],
      selectedUnitId: unitA.id,
      dirty: true,
    };

    // Workbench draft guard rejects mismatched planId or mismatched container planId or unready scope
    expect(
      selectMatchedWorkbenchDraft({
        hydrated: true,
        activeScopeKey: scopeB,
        hydratedScopeKey: scopeB,
        currentPlan: planB,
        editorDraft: mismatchedDraft,
      }),
    ).toBeNull();

    expect(
      selectMatchedWorkbenchDraft({
        hydrated: true,
        activeScopeKey: scopeB,
        hydratedScopeKey: scopeB,
        currentPlan: planB,
        editorDraft: { ...mismatchedDraft, planId: planB.id, containers: planA.containers },
      }),
    ).toBeNull();

    const matchedDraftB = {
      planId: planB.id,
      baseVersion: 1,
      activeContainerId: planB.containers[0].id,
      containers: planB.containers,
      removedUnits: [],
      selectedUnitId: unitB.id,
      dirty: false,
    };
    expect(
      selectMatchedWorkbenchDraft({
        hydrated: true,
        activeScopeKey: scopeB,
        hydratedScopeKey: scopeB,
        currentPlan: planB,
        editorDraft: matchedDraftB,
      }),
    ).toEqual(matchedDraftB);

    // Viewport container match guard & native store sync guard
    expect(areContainersMatchedToPlan(planB.id, planA.containers, planB.id)).toBe(false);
    expect(areContainersMatchedToPlan(planB.id, planB.containers, planA.id)).toBe(false);
    expect(areContainersMatchedToPlan(planB.id, planB.containers, planB.id)).toBe(true);

    // Put planA with edit history into native store, then verify mismatched sync is rejected cleanly
    loadNativePlanWithHistory(planA, unitA);
    const rejected = syncSmartPackPlanToNativeStore({
      mode: 'edit',
      plan: planB,
      containers: planA.containers,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unitB],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      activeContainerId: planA.containers[0].id,
    });
    expect(rejected).toBe(false);
    expect(useStore.getState().plan.id).toBe(planA.id);

    // Now simulate switching to planB in edit mode: must NOT append planA into planB's undo history
    const syncedB = syncSmartPackPlanToNativeStore({
      mode: 'edit',
      plan: planB,
      containers: planB.containers,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unitB],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      activeContainerId: planB.containers[0].id,
    });
    expect(syncedB).toBe(true);
    expect(useStore.getState().plan.id).toBe(planB.id);
    expect(useStore.getState().past).toEqual([]);
    expect(useStore.getState().future).toEqual([]);
    useStore.getState().undo();
    expect(useStore.getState().plan.id).toBe(planB.id);

    // Same-plan edit in edit mode DOES keep undo/redo history within planB
    const movedContainersB = JSON.parse(JSON.stringify(planB.containers)) as typeof planB.containers;
    movedContainersB[0].placements[0].posXMm += 100;
    const syncedB2 = syncSmartPackPlanToNativeStore({
      mode: 'edit',
      plan: planB,
      containers: movedContainersB,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unitB],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      activeContainerId: planB.containers[0].id,
    });
    expect(syncedB2).toBe(true);
    expect(useStore.getState().past).toHaveLength(1);
    useStore.getState().undo();
    expect(useStore.getState().plan.placements[`${unitB.id}#0`].pos.x).toBeCloseTo(
      planB.containers[0].placements[0].posXMm / 1000,
      3,
    );
    useStore.getState().redo();
    expect(useStore.getState().plan.placements[`${unitB.id}#0`].pos.x).toBeCloseTo(
      (planB.containers[0].placements[0].posXMm + 100) / 1000,
      3,
    );
  });

  it('preserves original account uncommitted draft recovery across 401 expiry and cross-user isolation', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };

    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    const orderB = makeOrder('ord-b', 'TC-001', 'GAC_TRUMPCHI');
    const unitB = makeUnit('unit-b', orderB.id, orderB.orderNo);
    const planB = makePlan('plan-b', 'PLAN-B-01', 'GAC_TRUMPCHI', orderB.id, unitB.id);

    // Login as userA and edit planA
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planA] });
    await useSmartPackStore.getState().hydrateAll();

    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1234,
      y: 345,
      z: 0,
    });

    // Simulate save triggering 401 session expiry while request rejects
    mockApiState.plansSaveDraft.mockImplementationOnce(async () => {
      useAuthStore.getState().markSessionExpired('expired');
      throw new ApiError(401, 'TOKEN_INVALID', 'expired');
    });
    await useSmartPackStore.getState().saveEditorDraft();

    expect(useSmartPackStore.getState().editorDraft).toBeNull();
    expect(useStore.getState().plan.id).toBe('');

    // User B logs in: cannot load or restore User A's draft
    mockApiState.authLogin.mockResolvedValueOnce({ user: userB });
    await useAuthStore.getState().login('planner_trumpchi', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderB], items: [], units: [unitB] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planB] });
    await useSmartPackStore.getState().hydrateAll();

    expect(loadDraftFromSession(userB.userId, planA.id, storage)).toBeNull();
    const userADraftRecord = loadDraftFromSession(userA.userId, planA.id, storage);
    expect(userADraftRecord).not.toBeNull();
    useSmartPackStore.getState().restoreRecoveredDraft(userADraftRecord!);
    expect(useSmartPackStore.getState().editorDraft?.planId).toBe(planB.id);

    // User A logs back in and recovers their uncommitted draft intact
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [planA] });
    await useSmartPackStore.getState().hydrateAll();

    const recovered = loadDraftFromSession(userA.userId, planA.id, storage);
    expect(recovered).not.toBeNull();
    useSmartPackStore.getState().restoreRecoveredDraft(recovered!);

    const restoredDraft = useSmartPackStore.getState().editorDraft;
    expect(restoredDraft?.planId).toBe(planA.id);
    expect(restoredDraft?.dirty).toBe(true);
    expect(restoredDraft?.baseVersion).toBe(1);
    expect(restoredDraft?.containers[0].placements[0].posXMm).toBe(1234);
  });
});

describe('R4-P0-5 select blocked while unsaved 3D draft exists', () => {
  const userA: AuthUser = {
    userId: 'user-a',
    organizationId: 'org-1',
    username: 'planner_aion',
    displayName: 'AION Plan',
    role: 'LOAD_PLANNER',
    allowedBrands: ['GAC_AION'],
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

  const origWindow = (globalThis as { window?: unknown }).window;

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
    mockApiState.integrationOverview.mockResolvedValue({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });
  });

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  async function loginAndHydrate(
    plan: LoadingPlanCandidate,
    order: KdOrder,
    unit: LoadingUnit,
  ) {
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [order], items: [], units: [unit] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [plan] });
    await useSmartPackStore.getState().hydrateAll();
  }

  it('blocks direct selectPlan while the draft is dirty and keeps the edited layout plus session backup', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    await loginAndHydrate(planA, orderA, unitA);
    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1234,
      y: 345,
      z: 0,
    });

    expect(isSelectBlockedByUnsavedDraft(useSmartPackStore.getState().editorDraft)).toBe(true);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(1234);

    await useSmartPackStore.getState().selectPlan(planA.id);

    expect(mockApiState.plansSelect).not.toHaveBeenCalled();
    const after = useSmartPackStore.getState();
    expect(after.activePlanId).toBe(planA.id);
    expect(after.editorDraft?.dirty).toBe(true);
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(1234);
    expect(after.planConflictBanner).toBeNull();
    expect(after.toast?.kind).toBe('warn');
    expect(after.toast?.text).toBe(t('sp.toast.selectBlockedUnsavedDraft'));
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(1234);
  });

  it('keeps the dirty draft when saving fails or hits 409 and still blocks select', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    await loginAndHydrate(planA, orderA, unitA);
    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1234,
      y: 345,
      z: 0,
    });

    // Network / server failure while saving: draft and backup stay intact
    mockApiState.plansSaveDraft.mockRejectedValueOnce(new Error('offline'));
    await useSmartPackStore.getState().saveEditorDraft();
    let state = useSmartPackStore.getState();
    expect(state.savingDraft).toBe(false);
    expect(state.editorDraft?.dirty).toBe(true);
    expect(state.editorDraft?.containers[0].placements[0].posXMm).toBe(1234);
    expect(state.planConflictBanner).toBeNull();
    expect(state.toast?.kind).toBe('err');
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(1234);
    await state.selectPlan(planA.id);
    expect(mockApiState.plansSelect).not.toHaveBeenCalled();

    // 409 optimistic-lock conflict while saving: banner is shown, draft and backup stay intact
    mockApiState.plansSaveDraft.mockRejectedValueOnce(
      new ApiError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'stale save'),
    );
    await useSmartPackStore.getState().saveEditorDraft();
    state = useSmartPackStore.getState();
    expect(state.savingDraft).toBe(false);
    expect(state.planConflictBanner?.planId).toBe(planA.id);
    expect(state.editorDraft?.dirty).toBe(true);
    expect(state.editorDraft?.containers[0].placements[0].posXMm).toBe(1234);
    expect(state.toast?.kind).toBe('warn');
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(1234);
    await state.selectPlan(planA.id);
    expect(mockApiState.plansSelect).not.toHaveBeenCalled();
    expect(useSmartPackStore.getState().editorDraft?.dirty).toBe(true);
  });

  it('requires saving first; save then select succeeds, clears the session draft and uses the new server version', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    await loginAndHydrate(planA, orderA, unitA);
    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1234,
      y: 345,
      z: 0,
    });
    const editedContainers = JSON.parse(
      JSON.stringify(useSmartPackStore.getState().editorDraft!.containers),
    ) as LoadingPlanCandidate['containers'];
    const savedPlan: LoadingPlanCandidate = {
      ...planA,
      version: 2,
      currentVersionNo: 2,
      containers: editedContainers,
    };
    const selectedPlan: LoadingPlanCandidate = {
      ...savedPlan,
      planStatus: 'SELECTED',
      version: 3,
      currentVersionNo: 3,
    };

    // Save succeeds -> dirty cleared, baseVersion advances, session backup cleared
    mockApiState.plansSaveDraft.mockResolvedValueOnce({ plan: savedPlan });
    mockApiState.ordersList.mockResolvedValue({ orders: [orderA], items: [], units: [unitA] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [savedPlan] });
    await useSmartPackStore.getState().saveEditorDraft();

    let state = useSmartPackStore.getState();
    expect(state.savingDraft).toBe(false);
    expect(state.editorDraft?.dirty).toBe(false);
    expect(state.editorDraft?.baseVersion).toBe(2);
    expect(state.editorDraft?.containers[0].placements[0].posXMm).toBe(1234);
    expect(isSelectBlockedByUnsavedDraft(state.editorDraft)).toBe(false);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).toBeNull();

    // Select 409 conflict: banner is set but the clean draft based on v2 is not wiped
    mockApiState.plansSelect.mockRejectedValueOnce(
      new ApiError(409, 'OPTIMISTIC_LOCK_CONFLICT', 'stale select'),
    );
    await useSmartPackStore.getState().selectPlan(planA.id);
    expect(mockApiState.plansSelect).toHaveBeenLastCalledWith(planA.id, 2);
    state = useSmartPackStore.getState();
    expect(state.planConflictBanner?.planId).toBe(planA.id);
    expect(state.editorDraft?.planId).toBe(planA.id);
    expect(state.editorDraft?.dirty).toBe(false);
    expect(state.editorDraft?.containers[0].placements[0].posXMm).toBe(1234);
    expect(state.toast?.kind).toBe('warn');
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).toBeNull();

    // Select success: uses the saved version, resets the draft from the returned plan
    mockApiState.plansSelect.mockResolvedValueOnce({ plan: selectedPlan });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [selectedPlan] });
    await useSmartPackStore.getState().selectPlan(planA.id);

    expect(mockApiState.plansSaveDraft.mock.invocationCallOrder[0]).toBeLessThan(
      mockApiState.plansSelect.mock.invocationCallOrder[0],
    );
    state = useSmartPackStore.getState();
    expect(state.planConflictBanner).toBeNull();
    expect(state.activePlanId).toBe(planA.id);
    expect(state.editorDraft?.planId).toBe(planA.id);
    expect(state.editorDraft?.dirty).toBe(false);
    expect(state.editorDraft?.baseVersion).toBe(3);
    expect(state.editorDraft?.containers[0].placements[0].posXMm).toBe(1234);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).toBeNull();
    expect(state.toast?.kind).toBe('ok');
  });
});

describe('R5-P0-3 in-flight select/save draft lock, revision guard and pending backup interception', () => {
  const userA: AuthUser = {
    userId: 'user-a',
    organizationId: 'org-1',
    username: 'planner_aion',
    displayName: 'AION Plan',
    role: 'LOAD_PLANNER',
    allowedBrands: ['GAC_AION'],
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

  const origWindow = (globalThis as { window?: unknown }).window;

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
    mockApiState.integrationOverview.mockResolvedValue({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });
  });

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  async function loginAndHydrate(
    plan: LoadingPlanCandidate,
    order: KdOrder,
    unit: LoadingUnit,
  ) {
    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({ orders: [order], items: [], units: [unit] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [plan] });
    await useSmartPackStore.getState().hydrateAll();
  }

  function hydrateMocks(plan: LoadingPlanCandidate, order: KdOrder, unit: LoadingUnit) {
    mockApiState.ordersList.mockResolvedValue({ orders: [order], items: [], units: [unit] });
    mockApiState.plansList.mockResolvedValue({ plans: [plan] });
  }

  it('locks same-plan edits while select is in flight and applies the response without losing it', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    await loginAndHydrate(planA, orderA, unitA);
    const deferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansSelect.mockReturnValueOnce(deferred.promise);

    const selectPromise = useSmartPackStore.getState().selectPlan(planA.id);
    expect(useSmartPackStore.getState().draftEditLock).toMatchObject({ planId: planA.id, kind: 'select' });
    expect(typeof useSmartPackStore.getState().draftEditLock?.requestId).toBe('string');
    expect(useSmartPackStore.getState().draftEditLock?.requestId.length).toBeGreaterThan(0);

    // Same-plan edits (drag, remove, add, container type, viewport sync, plan switch) are locked.
    const draftBefore = useSmartPackStore.getState().editorDraft!;
    useSmartPackStore
      .getState()
      .updatePlacementInDraft(planA.containers[0].id, unitA.id, { x: 2520, y: 345, z: 0 });
    useSmartPackStore.getState().removeUnitFromDraft(planA.containers[0].id, unitA.id);
    useSmartPackStore.getState().addUnitToDraft(planA.containers[0].id, unitA.id);
    useSmartPackStore.getState().changeDraftContainerType(planA.containers[0].id, '20GP');
    useSmartPackStore
      .getState()
      .syncDraftFromPlanner(planA.containers, [], unitA.id, planA.id);
    useSmartPackStore.getState().setActivePlan(planA.id);
    expect(useSmartPackStore.getState().editorDraft).toEqual(draftBefore);
    expect(useSmartPackStore.getState().editorDraft?.dirty).toBe(false);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).toBeNull();

    const selectedPlan: LoadingPlanCandidate = {
      ...planA,
      planStatus: 'SELECTED',
      version: 2,
      currentVersionNo: 2,
    };
    hydrateMocks(selectedPlan, orderA, unitA);
    deferred.resolve({ plan: selectedPlan });
    await selectPromise;

    const after = useSmartPackStore.getState();
    expect(after.draftEditLock).toBeNull();
    expect(after.activePlanId).toBe(planA.id);
    expect(after.editorDraft?.dirty).toBe(false);
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(
      planA.containers[0].placements[0].posXMm,
    );
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).toBeNull();
    expect(after.toast?.text).toBe(t('sp.toast.planSelected', { planNo: planA.planNo }));
  });

  it('locks same-plan edits while save is in flight and keeps a newer draft/backup untouched by the response', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);

    await loginAndHydrate(planA, orderA, unitA);
    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1000,
      y: 345,
      z: 0,
    });
    const submittedDraft = useSmartPackStore.getState().editorDraft!;
    expect(submittedDraft.revision).toBe(1);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(1000);

    const deferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansSaveDraft.mockReturnValueOnce(deferred.promise);
    const savePromise = useSmartPackStore.getState().saveEditorDraft();
    expect(useSmartPackStore.getState().draftEditLock).toMatchObject({ planId: planA.id, kind: 'save' });
    expect(typeof useSmartPackStore.getState().draftEditLock?.requestId).toBe('string');
    expect(useSmartPackStore.getState().savingDraft).toBe(true);

    // Same-plan edits during the save request are locked and must not touch draft or backup.
    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 2520,
      y: 345,
      z: 0,
    });
    expect(useSmartPackStore.getState().editorDraft?.containers[0].placements[0].posXMm).toBe(1000);
    expect(useSmartPackStore.getState().editorDraft?.revision).toBe(1);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(1000);

    // Simulate a newer edit that slipped in during the in-flight window (bypassing the store lock).
    const newerContainers = JSON.parse(JSON.stringify(submittedDraft.containers)) as SolvedContainer[];
    newerContainers[0].placements[0].posXMm = 2520;
    const newerDraft = { ...submittedDraft, containers: newerContainers, revision: 2, dirty: true };
    useSmartPackStore.setState({ editorDraft: newerDraft });
    saveDraftToSession({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: 1,
      savedAt: '2026-12-17T11:00:00.000Z',
      containers: newerContainers,
    });

    const savedPlan: LoadingPlanCandidate = {
      ...planA,
      version: 2,
      currentVersionNo: 2,
      containers: submittedDraft.containers,
    };
    hydrateMocks(savedPlan, orderA, unitA);
    deferred.resolve({ plan: savedPlan });
    await savePromise;

    const after = useSmartPackStore.getState();
    expect(after.draftEditLock).toBeNull();
    expect(after.savingDraft).toBe(false);
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(2520);
    expect(after.editorDraft?.dirty).toBe(true);
    expect(after.editorDraft?.revision).toBe(2);
    expect(after.editorDraft?.baseVersion).toBe(2);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(2520);
    expect(after.toast?.text).toBe(t('sp.toast.draftChangedDuringRequest'));
    expect(after.toast?.kind).toBe('warn');
  });

  it('does not overwrite newer edits or clear their backup when a delayed select response resolves', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    await loginAndHydrate(planA, orderA, unitA);

    const deferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansSelect.mockReturnValueOnce(deferred.promise);
    const selectPromise = useSmartPackStore.getState().selectPlan(planA.id);

    const cleanDraft = useSmartPackStore.getState().editorDraft!;
    const newerContainers = JSON.parse(JSON.stringify(cleanDraft.containers)) as SolvedContainer[];
    newerContainers[0].placements[0].posXMm = 2520;
    const newerDraft = { ...cleanDraft, containers: newerContainers, revision: 1, dirty: true };
    useSmartPackStore.setState({ editorDraft: newerDraft });
    saveDraftToSession({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: 1,
      savedAt: '2026-12-17T11:00:00.000Z',
      containers: newerContainers,
    });

    const selectedPlan: LoadingPlanCandidate = {
      ...planA,
      planStatus: 'SELECTED',
      version: 2,
      currentVersionNo: 2,
    };
    hydrateMocks(selectedPlan, orderA, unitA);
    deferred.resolve({ plan: selectedPlan });
    await selectPromise;

    const after = useSmartPackStore.getState();
    expect(after.draftEditLock).toBeNull();
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(2520);
    expect(after.editorDraft?.dirty).toBe(true);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(2520);
    expect(after.toast?.text).toBe(t('sp.toast.draftChangedDuringRequest'));
  });

  it('blocks direct select while an unhandled recovered backup exists until it is discarded or restored', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    await loginAndHydrate(planA, orderA, unitA);

    const backupContainers = JSON.parse(JSON.stringify(planA.containers)) as SolvedContainer[];
    backupContainers[0].placements[0].posXMm = 2520;
    saveDraftToSession({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: 1,
      savedAt: '2026-12-17T11:00:00.000Z',
      containers: backupContainers,
    });
    expect(isSelectBlockedByPendingRecoveredDraft(userA.userId, planA.id)).toBe(true);

    await useSmartPackStore.getState().selectPlan(planA.id);
    expect(mockApiState.plansSelect).not.toHaveBeenCalled();
    let state = useSmartPackStore.getState();
    expect(state.toast?.text).toBe(t('sp.toast.selectBlockedPendingDraft'));
    expect(state.toast?.kind).toBe('warn');
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).not.toBeNull();

    // Restoring the backup marks the draft dirty, which keeps select blocked until it is saved.
    useSmartPackStore.getState().restoreRecoveredDraft({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: 1,
      savedAt: '2026-12-17T11:00:00.000Z',
      containers: backupContainers,
    });
    expect(useSmartPackStore.getState().editorDraft?.dirty).toBe(true);
    await useSmartPackStore.getState().selectPlan(planA.id);
    expect(mockApiState.plansSelect).not.toHaveBeenCalled();
    expect(useSmartPackStore.getState().toast?.text).toBe(t('sp.toast.selectBlockedUnsavedDraft'));

    // Explicitly discarding the backup (fresh session) unblocks select.
    useSmartPackStore.getState().clearAuthScope();
    await loginAndHydrate(planA, orderA, unitA);
    saveDraftToSession({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: 1,
      savedAt: '2026-12-17T11:00:00.000Z',
      containers: backupContainers,
    });
    useSmartPackStore.getState().dismissRecoveredDraft(planA.id);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).toBeNull();
    const selectedPlan: LoadingPlanCandidate = {
      ...planA,
      planStatus: 'SELECTED',
      version: 2,
      currentVersionNo: 2,
    };
    hydrateMocks(selectedPlan, orderA, unitA);
    mockApiState.plansSelect.mockResolvedValueOnce({ plan: selectedPlan });
    await useSmartPackStore.getState().selectPlan(planA.id);
    expect(mockApiState.plansSelect).toHaveBeenCalledTimes(1);
    state = useSmartPackStore.getState();
    expect(state.activePlanId).toBe(planA.id);
    expect(state.planConflictBanner).toBeNull();
  });

  it('locks edits during order repack and preserves newer draft/backup when a delayed response resolves', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    await loginAndHydrate(planA, orderA, unitA);

    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1000,
      y: 676,
      z: 0,
    });
    const submittedDraft = useSmartPackStore.getState().editorDraft!;
    expect(submittedDraft.revision).toBe(1);

    const deferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansRepackOrder.mockReturnValueOnce(deferred.promise);
    const repackPromise = useSmartPackStore.getState().repackDraftOrder();
    const lock = useSmartPackStore.getState().draftEditLock;
    expect(lock).toMatchObject({ planId: planA.id, kind: 'repackOrder' });
    expect(typeof lock?.requestId).toBe('string');
    expect(lock?.requestId.length).toBeGreaterThan(0);
    expect(useSmartPackStore.getState().savingDraft).toBe(true);

    // Normal Store edit entry is locked while the order repack is in flight.
    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1350,
      y: 676,
      z: 0,
    });
    expect(useSmartPackStore.getState().editorDraft?.containers[0].placements[0].posXMm).toBe(1000);
    expect(useSmartPackStore.getState().editorDraft?.revision).toBe(1);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm).toBe(1000);

    // Simulate a newer edit that arrived while the request was in flight (bypassing the lock).
    const newerContainers = JSON.parse(JSON.stringify(submittedDraft.containers)) as SolvedContainer[];
    newerContainers[0].placements[0].posXMm = 1350;
    const newerDraft = { ...submittedDraft, containers: newerContainers, revision: 2, dirty: true };
    useSmartPackStore.setState({ editorDraft: newerDraft });
    saveDraftToSession({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: submittedDraft.baseVersion,
      savedAt: '2026-12-17T13:30:00.000Z',
      containers: newerContainers,
    });

    const repackedPlan: LoadingPlanCandidate = {
      ...planA,
      version: 2,
      currentVersionNo: 2,
      containers: submittedDraft.containers,
    };
    hydrateMocks(repackedPlan, orderA, unitA);
    deferred.resolve({ plan: repackedPlan });
    await repackPromise;

    const after = useSmartPackStore.getState();
    expect(after.draftEditLock).toBeNull();
    expect(after.savingDraft).toBe(false);
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(1350);
    expect(after.editorDraft?.revision).toBe(2);
    expect(after.editorDraft?.baseVersion).toBe(2);
    expect(after.editorDraft?.dirty).toBe(true);
    expect(
      loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm,
    ).toBe(1350);
    expect(after.toast?.text).toBe(t('sp.toast.draftChangedDuringRequest'));
    expect(after.toast?.kind).toBe('warn');
  });

  it('locks edits during single-container repack and preserves newer draft/backup when a delayed response resolves', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    await loginAndHydrate(planA, orderA, unitA);

    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1000,
      y: 676,
      z: 0,
    });
    const submittedDraft = useSmartPackStore.getState().editorDraft!;

    const deferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansRepackContainer.mockReturnValueOnce(deferred.promise);
    const repackPromise = useSmartPackStore
      .getState()
      .repackDraftSingleContainer(planA.containers[0].id);
    const lock = useSmartPackStore.getState().draftEditLock;
    expect(lock).toMatchObject({ planId: planA.id, kind: 'repackContainer' });
    expect(typeof lock?.requestId).toBe('string');

    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1350,
      y: 676,
      z: 0,
    });
    expect(useSmartPackStore.getState().editorDraft?.containers[0].placements[0].posXMm).toBe(1000);

    const newerContainers = JSON.parse(JSON.stringify(submittedDraft.containers)) as SolvedContainer[];
    newerContainers[0].placements[0].posXMm = 1350;
    const newerDraft = { ...submittedDraft, containers: newerContainers, revision: 2, dirty: true };
    useSmartPackStore.setState({ editorDraft: newerDraft });
    saveDraftToSession({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: submittedDraft.baseVersion,
      savedAt: '2026-12-17T13:30:00.000Z',
      containers: newerContainers,
    });

    const repackedPlan: LoadingPlanCandidate = {
      ...planA,
      version: 2,
      currentVersionNo: 2,
      containers: submittedDraft.containers,
    };
    hydrateMocks(repackedPlan, orderA, unitA);
    deferred.resolve({ plan: repackedPlan });
    await repackPromise;

    const after = useSmartPackStore.getState();
    expect(after.draftEditLock).toBeNull();
    expect(after.savingDraft).toBe(false);
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(1350);
    expect(after.editorDraft?.revision).toBe(2);
    expect(after.editorDraft?.dirty).toBe(true);
    expect(
      loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm,
    ).toBe(1350);
    expect(after.toast?.text).toBe(t('sp.toast.draftChangedDuringRequest'));
  });

  it('locks edits during version rollback and preserves newer draft/backup when a delayed response resolves', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    await loginAndHydrate(planA, orderA, unitA);

    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1000,
      y: 676,
      z: 0,
    });
    const submittedDraft = useSmartPackStore.getState().editorDraft!;

    const deferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansRollbackVersion.mockReturnValueOnce(deferred.promise);
    mockApiState.plansListVersions.mockResolvedValue({ versions: [] });
    const rollbackPromise = useSmartPackStore.getState().rollbackPlanVersion(planA.id, 1);
    const lock = useSmartPackStore.getState().draftEditLock;
    expect(lock).toMatchObject({ planId: planA.id, kind: 'rollback' });
    expect(typeof lock?.requestId).toBe('string');
    expect(useSmartPackStore.getState().savingDraft).toBe(true);

    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1350,
      y: 676,
      z: 0,
    });
    expect(useSmartPackStore.getState().editorDraft?.containers[0].placements[0].posXMm).toBe(1000);

    const newerContainers = JSON.parse(JSON.stringify(submittedDraft.containers)) as SolvedContainer[];
    newerContainers[0].placements[0].posXMm = 1350;
    const newerDraft = { ...submittedDraft, containers: newerContainers, revision: 2, dirty: true };
    useSmartPackStore.setState({ editorDraft: newerDraft });
    saveDraftToSession({
      planId: planA.id,
      userId: userA.userId,
      baseVersion: submittedDraft.baseVersion,
      savedAt: '2026-12-17T13:30:00.000Z',
      containers: newerContainers,
    });

    const rolledPlan: LoadingPlanCandidate = {
      ...planA,
      version: 3,
      currentVersionNo: 3,
      containers: submittedDraft.containers,
    };
    hydrateMocks(rolledPlan, orderA, unitA);
    deferred.resolve({ plan: rolledPlan });
    await rollbackPromise;

    const after = useSmartPackStore.getState();
    expect(after.draftEditLock).toBeNull();
    expect(after.savingDraft).toBe(false);
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(1350);
    expect(after.editorDraft?.revision).toBe(2);
    expect(after.editorDraft?.baseVersion).toBe(3);
    expect(after.editorDraft?.dirty).toBe(true);
    expect(
      loadDraftFromSession(userA.userId, planA.id, storage)?.containers[0].placements[0].posXMm,
    ).toBe(1350);
    expect(after.toast?.text).toBe(t('sp.toast.draftChangedDuringRequest'));
    expect(after.toast?.kind).toBe('warn');
  });

  it('carries a per-request identifier on the edit lock and clears only confirmed backups on repack success', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const planA = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    await loginAndHydrate(planA, orderA, unitA);

    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1000,
      y: 676,
      z: 0,
    });
    const deferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansRepackOrder.mockReturnValueOnce(deferred.promise);
    const repackPromise = useSmartPackStore.getState().repackDraftOrder();
    const firstLock = useSmartPackStore.getState().draftEditLock;
    expect(firstLock).toMatchObject({ planId: planA.id, kind: 'repackOrder' });
    expect(typeof firstLock?.requestId).toBe('string');

    const serverContainers = JSON.parse(JSON.stringify(planA.containers)) as SolvedContainer[];
    serverContainers[0].placements[0].posXMm = 2520;
    const repackedPlan: LoadingPlanCandidate = {
      ...planA,
      version: 2,
      currentVersionNo: 2,
      containers: serverContainers,
    };
    hydrateMocks(repackedPlan, orderA, unitA);
    deferred.resolve({ plan: repackedPlan });
    await repackPromise;

    const after = useSmartPackStore.getState();
    expect(after.draftEditLock).toBeNull();
    expect(after.savingDraft).toBe(false);
    expect(after.editorDraft?.dirty).toBe(false);
    expect(after.editorDraft?.containers[0].placements[0].posXMm).toBe(2520);
    expect(loadDraftFromSession(userA.userId, planA.id, storage)).toBeNull();
    expect(after.toast?.text).toBe(
      t('sp.toast.repackOrderOk', { version: 2, pct: repackedPlan.weightedLoadPct }),
    );

    // The next layout-replacing request acquires a fresh request identifier.
    useSmartPackStore.getState().updatePlacementInDraft(planA.containers[0].id, unitA.id, {
      x: 1600,
      y: 676,
      z: 0,
    });
    const secondDeferred = createDeferred<{ plan: LoadingPlanCandidate }>();
    mockApiState.plansRepackOrder.mockReturnValueOnce(secondDeferred.promise);
    const secondPromise = useSmartPackStore.getState().repackDraftOrder();
    const secondLock = useSmartPackStore.getState().draftEditLock;
    expect(secondLock).toMatchObject({ planId: planA.id, kind: 'repackOrder' });
    expect(secondLock?.requestId).not.toBe(firstLock?.requestId);
    secondDeferred.resolve({ plan: repackedPlan });
    await secondPromise;
  });

  it('blocks single-container repack while another container has unsaved draft edits, then preserves them after save', async () => {
    const storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    const orderA = makeOrder('ord-a', 'AION-001', 'GAC_AION');
    const unitA = makeUnit('unit-a', orderA.id, orderA.orderNo);
    const unitB = makeUnit('unit-b', orderA.id, orderA.orderNo);
    const basePlan = makePlan('plan-a', 'PLAN-A-01', 'GAC_AION', orderA.id, unitA.id);
    const containerB: SolvedContainer = {
      ...(JSON.parse(JSON.stringify(basePlan.containers[0])) as SolvedContainer),
      id: 'plan-a-c2',
      containerSeq: 2,
      placements: [
        {
          ...basePlan.containers[0].placements[0],
          unitId: unitB.id,
          unitCode: unitB.unitCode,
          unitName: unitB.unitName,
          posXMm: 2400,
        },
      ],
      unitCount: 1,
    };
    const plan: LoadingPlanCandidate = {
      ...basePlan,
      totalContainers: 2,
      containers: [basePlan.containers[0], containerB],
    };
    const containerAId = plan.containers[0].id;

    mockApiState.authLogin.mockResolvedValueOnce({ user: userA });
    await useAuthStore.getState().login('planner_aion', 'pass');
    mockApiState.ordersList.mockResolvedValueOnce({
      orders: [orderA],
      items: [],
      units: [unitA, unitB],
    });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [plan] });
    await useSmartPackStore.getState().hydrateAll();

    // Unsaved edit on container B (2,400 mm -> 2,500 mm) writes a session backup.
    useSmartPackStore.getState().updatePlacementInDraft(containerB.id, unitB.id, {
      x: 2500,
      y: 676,
      z: 0,
    });
    expect(loadDraftFromSession(userA.userId, plan.id, storage)?.containers[1].placements[0].posXMm).toBe(2500);

    // Repacking A must not send a request that would revert B from the persisted plan.
    await useSmartPackStore.getState().repackDraftSingleContainer(containerAId);
    expect(mockApiState.plansRepackContainer).not.toHaveBeenCalled();
    let state = useSmartPackStore.getState();
    expect(state.draftEditLock).toBeNull();
    expect(state.savingDraft).toBe(false);
    expect(state.editorDraft?.dirty).toBe(true);
    expect(
      state.editorDraft?.containers.find((c) => c.id === containerB.id)?.placements[0].posXMm,
    ).toBe(2500);
    expect(state.toast?.kind).toBe('warn');
    expect(state.toast?.text).toBe(t('sp.toast.repackBlockedUnsavedOtherContainers'));
    expect(loadDraftFromSession(userA.userId, plan.id, storage)?.containers[1].placements[0].posXMm).toBe(2500);

    // Saving first persists B's edit, then repacking A keeps B at 2,500 mm.
    const savedContainers = JSON.parse(
      JSON.stringify(useSmartPackStore.getState().editorDraft!.containers),
    ) as SolvedContainer[];
    const savedPlan: LoadingPlanCandidate = {
      ...plan,
      version: 2,
      currentVersionNo: 2,
      containers: savedContainers,
    };
    mockApiState.plansSaveDraft.mockResolvedValueOnce({ plan: savedPlan });
    mockApiState.ordersList.mockResolvedValue({ orders: [orderA], items: [], units: [unitA, unitB] });
    mockApiState.plansList.mockResolvedValueOnce({ plans: [savedPlan] });
    await useSmartPackStore.getState().saveEditorDraft();
    state = useSmartPackStore.getState();
    expect(state.editorDraft?.baseVersion).toBe(2);
    expect(state.editorDraft?.dirty).toBe(false);

    const repackedContainers = JSON.parse(JSON.stringify(savedContainers)) as SolvedContainer[];
    repackedContainers[0].placements[0].posXMm = 4000;
    const repackedPlan: LoadingPlanCandidate = {
      ...savedPlan,
      version: 3,
      currentVersionNo: 3,
      containers: repackedContainers,
    };
    mockApiState.plansRepackContainer.mockResolvedValueOnce({ plan: repackedPlan });
    mockApiState.ordersList.mockResolvedValue({ orders: [orderA], items: [], units: [unitA, unitB] });
    mockApiState.plansList.mockResolvedValue({ plans: [repackedPlan] });
    await useSmartPackStore.getState().repackDraftSingleContainer(containerAId);

    expect(mockApiState.plansRepackContainer).toHaveBeenCalledWith(
      plan.id,
      expect.objectContaining({ containerId: containerAId, expectedVersion: 2 }),
    );
    state = useSmartPackStore.getState();
    expect(state.draftEditLock).toBeNull();
    expect(state.savingDraft).toBe(false);
    expect(state.editorDraft?.baseVersion).toBe(3);
    expect(state.editorDraft?.dirty).toBe(false);
    expect(state.editorDraft?.containers[0].placements[0].posXMm).toBe(4000);
    expect(
      state.editorDraft?.containers.find((c) => c.id === containerB.id)?.placements[0].posXMm,
    ).toBe(2500);
    expect(loadDraftFromSession(userA.userId, plan.id, storage)).toBeNull();
    expect(state.toast?.text).toBe(
      t('sp.toast.repackContainerOk', { version: 3, pct: repackedPlan.weightedLoadPct }),
    );
  });
});
