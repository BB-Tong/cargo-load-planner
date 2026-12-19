import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from '../i18n';
import { solveBatch3Candidates, getHardConstraintFailures } from './engine';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import type { AuthUser, KdOrder, LoadingStrategy, LoadingUnit } from './types';

const mockApiState = vi.hoisted(() => ({
  authLogin: vi.fn(),
  authMe: vi.fn(),
  authLogout: vi.fn(),
  authChangePassword: vi.fn(),
  masterGetAll: vi.fn(),
  ordersList: vi.fn(),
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

import { useAuthStore } from './authStore';
import { useSmartPackStore } from './store';

const user: AuthUser = {
  userId: 'user-solve-rec',
  organizationId: 'org-1',
  username: 'planner_solve',
  displayName: 'Solve Planner',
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

function makeOrder(id: string, setQty: number): KdOrder {
  return {
    id,
    orderNo: id,
    orderBatchNo: `OB-${id}`,
    prodBatchNo: `PB-${id}`,
    shipBatchNo: `SB-${id}`,
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'TH',
    destCountryName: '泰国',
    shippingLine: '东南亚线',
    vehicleModel: 'AION Y Plus',
    setQty,
    etdDate: '2026-12-30',
    planStatus: 'UNPLANNED',
    version: 1,
  };
}

function makeUnit(order: KdOrder, index: number, grossWeightKg: number): LoadingUnit {
  return {
    id: `u-${index}`,
    orderId: order.id,
    orderNo: order.orderNo,
    unitCode: `PLT-${index}`,
    unitName: `Pallet ${index}`,
    partSummary: `Part ${index}`,
    lengthMm: 1150 + (index % 3) * 50,
    widthMm: 1000,
    heightMm: 950,
    grossWeightKg,
    bearingLevel: index % 2 === 0 ? 'B' : 'C',
    bearingSource: 'MANUAL',
    allowYaw90: true,
    allowSideLying: false,
    loadPriority: 1,
    isHazmat: false,
    isIrregular: false,
    planStatus: 'UNPLANNED',
    version: 1,
  };
}

function solveWithEngine(order: KdOrder, units: LoadingUnit[], strategy: LoadingStrategy) {
  return solveBatch3Candidates({
    taskNo: 'TASK-REC-0001',
    orders: [order],
    units,
    containers: SEED_CONTAINERS,
    strategy,
    rule: SEED_LOADING_RULE,
    repack: SEED_REPACK_CONFIG,
    destRules: SEED_OCEAN_RULES,
  });
}

async function signInAndMockBackend(order: KdOrder, units: LoadingUnit[], plans: ReturnType<typeof solveWithEngine>) {
  mockApiState.authLogin.mockResolvedValue({ user });
  await useAuthStore.getState().login('planner_solve', 'pass');
  mockApiState.ordersList.mockResolvedValue({ orders: [order], items: [], units });
  mockApiState.plansList.mockResolvedValue({ plans });
  mockApiState.plansSolve.mockResolvedValue({ taskNo: plans[0]?.taskNo ?? 'TASK-REC-0001', plans });
}

describe('solve recommendation toast agrees with isRecommended (F6 D-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLocale('zh');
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
    setLocale('en');
  });

  it('never announces a recommendation when every default-strategy candidate fails hard constraints', async () => {
    const order = makeOrder('ord-all-infeasible', 1);
    // A single 4800 kg pallet breaches the 4500 kg/m floor limit under the default strategy.
    const heavyUnit: LoadingUnit = { ...makeUnit(order, 1, 4800), lengthMm: 1000, widthMm: 1000, heightMm: 1000 };
    const plans = solveWithEngine(order, [heavyUnit], DEFAULT_STRATEGY);

    expect(plans).toHaveLength(3);
    expect(plans.every((p) => p.isRecommended === false)).toBe(true);
    for (const plan of plans) {
      expect(
        plan.containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks).map((i) => i.code)),
      ).toContain('FLOOR_LOAD');
    }

    await signInAndMockBackend(order, [heavyUnit], plans);
    const res = await useSmartPackStore.getState().solveOrders([order.id], [heavyUnit.id], DEFAULT_STRATEGY);
    expect(res.ok).toBe(true);

    const state = useSmartPackStore.getState();
    expect(state.plans.every((p) => !p.isRecommended)).toBe(true);
    expect(state.toast?.kind).toBe('warn');
    expect(state.toast?.text).toBe(t('sp.toast.solveCompleteNoFeasible', { count: plans.length }));
    expect(state.toast?.text).not.toContain('推荐');
    expect(state.toast?.text).not.toContain(plans[0].planNo);
    // The first candidate is still opened for inspection, but it is not presented as recommended.
    expect(state.activePlanId).toBe(plans[0].id);
  });

  it('names the single isRecommended candidate for a feasible default-strategy solve and forwards the strategy', async () => {
    const order = makeOrder('ord-feasible-12', 12);
    const units = Array.from({ length: 12 }, (_, i) => makeUnit(order, i + 1, 700 + ((i + 1) % 4) * 40));
    const strategy: LoadingStrategy = { ...DEFAULT_STRATEGY, containerMode: 'SINGLE' };
    const plans = solveWithEngine(order, units, strategy);

    const recommended = plans.filter((p) => p.isRecommended);
    expect(recommended).toHaveLength(1);
    expect(
      recommended[0].containers.flatMap((ctn) => getHardConstraintFailures(ctn.checks)),
    ).toHaveLength(0);
    expect(recommended[0].containers.every((ctn) => ctn.containerCode === '40HQ')).toBe(true);

    await signInAndMockBackend(order, units, plans);
    await useSmartPackStore.getState().solveOrders([order.id], units.map((u) => u.id), strategy);

    // The full strategy object (including containerMode/allowTailDowngrade) is sent to the backend.
    expect(mockApiState.plansSolve).toHaveBeenCalledWith({
      orderIds: [order.id],
      unitIds: units.map((u) => u.id),
      strategy,
    });

    const state = useSmartPackStore.getState();
    expect(state.toast?.kind).toBe('ok');
    expect(state.toast?.text).toBe(
      t('sp.toast.solveComplete', { count: plans.length, planNo: recommended[0].planNo }),
    );
    expect(state.toast?.text).toContain('推荐');
    expect(state.toast?.text).toContain(recommended[0].planNo);
    expect(state.activePlanId).toBe(recommended[0].id);
  });
});
