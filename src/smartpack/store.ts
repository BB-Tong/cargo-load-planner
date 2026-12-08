import { create } from 'zustand';
import {
  ApiError,
  adminApi,
  integrationApi,
  masterApi,
  ordersApi,
  plansApi,
} from './api/client';
import { evaluateContainer, repackSingleContainer, resolveOceanDestRuleForContainer } from './engine';
import {
  clearDraftFromSession,
  getPlanLockVersion,
  isDraftVersionStale,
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
import type {
  ActualLoadingRecord,
  AuthUser,
  BearingLevel,
  BrandCode,
  ConcreteBrandCode,
  ContainerTypeSpec,
  EsbOutboundLog,
  InboundLog,
  KdMode,
  KdOrder,
  KdOrderItem,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  NavPageId,
  OceanDestRule,
  PartLoadingAttr,
  PlanVersionSummary,
  PrecheckIssue,
  RepackConfig,
  RoleCode,
  SolvedContainer,
  SystemThresholds,
} from './types';

export interface Editor3DDraft {
  planId: string;
  baseVersion: number;
  activeContainerId: string;
  containers: SolvedContainer[];
  removedUnits: LoadingUnit[];
  selectedUnitId: string | null;
  dirty: boolean;
}

export interface SmartPackState {
  activePage: NavPageId;
  activeRole: RoleCode;
  currentUserId: string | null;
  brandFilter: BrandCode;
  toast: { id: number; text: string; kind: 'ok' | 'warn' | 'err' } | null;

  hydrated: boolean;
  loadingData: boolean;
  dataEpoch: number;
  activeScopeKey: string | null;
  hydratedScopeKey: string | null;
  hydrateError: string | null;
  ruleConfigVersion: number;
  thresholds: SystemThresholds | null;
  planVersions: PlanVersionSummary[];
  loadingVersions: boolean;
  planConflictBanner: { planId: string; message: string } | null;
  savingDraft: boolean;

  // Master Data
  containers: ContainerTypeSpec[];
  parts: PartLoadingAttr[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  oceanRules: OceanDestRule[];

  // Business Data
  orders: KdOrder[];
  items: KdOrderItem[];
  units: LoadingUnit[];
  plans: LoadingPlanCandidate[];
  activeTaskNo: string;
  activePlanId: string;
  lastPrecheckIssues: PrecheckIssue[];

  // 3D Editor Draft
  editorDraft: Editor3DDraft | null;

  // Integration & Actuals
  inboundLogs: InboundLog[];
  outboundLogs: EsbOutboundLog[];
  actualRecords: ActualLoadingRecord[];

  // Actions
  setPage: (page: NavPageId) => void;
  setRole: (role: RoleCode) => void;
  setBrandFilter: (brand: BrandCode) => void;
  showToast: (text: string, kind?: 'ok' | 'warn' | 'err') => void;
  clearToast: () => void;

  hydrateAll: () => Promise<void>;
  resetBusinessData: () => void;
  syncAuthScope: (user: AuthUser) => void;
  clearAuthScope: () => void;

  createOrder: (payload: {
    orderNo: string;
    orderBatchNo?: string;
    prodBatchNo?: string;
    shipBatchNo?: string;
    brandCode: ConcreteBrandCode;
    kdMode: KdMode;
    destCountry: string;
    destCountryName?: string;
    shippingLine?: string;
    vehicleModel: string;
    setQty: number;
    etdDate: string;
  }) => Promise<boolean>;
  updateOrder: (id: string, payload: Partial<KdOrder> & { expectedVersion: number }) => Promise<boolean>;
  createUnit: (
    orderId: string,
    payload: Omit<
      LoadingUnit,
      'id' | 'orderId' | 'orderNo' | 'planStatus' | 'version' | 'currentPlanId' | 'currentContainerId'
    >,
  ) => Promise<boolean>;
  importOrdersCsv: (
    file: File,
  ) => Promise<{ ok: boolean; error?: string; rowErrors?: string[] }>;
  seedDemoData: () => Promise<void>;

  overrideUnitAttr: (
    unitId: string,
    bearingLevel: BearingLevel,
    isHazmat: boolean,
    hazmatClass?: string,
  ) => Promise<void>;
  solveOrders: (
    orderIds: string[],
    unitIds: string[] | null,
    strategy: LoadingStrategy,
  ) => Promise<{ ok: boolean; issues?: PrecheckIssue[]; taskNo?: string }>;
  clearPrecheckIssues: () => void;
  setActivePlan: (planId: string) => void;
  selectPlan: (planId: string) => Promise<void>;
  voidOrderPlans: (orderId: string) => Promise<void>;
  voidContainers: (planId: string, containerIds: string[]) => Promise<void>;
  fetchPlanVersions: (planId: string) => Promise<void>;
  rollbackPlanVersion: (planId: string, versionNo: number) => Promise<void>;
  restoreRecoveredDraft: (record: RecoveredDraftRecord) => void;
  dismissRecoveredDraft: (planId: string) => void;
  dismissConflictAndReload: () => Promise<void>;

  // 3D Editor actions
  openEditorForPlan: (planId: string, containerId?: string) => void;
  setEditorActiveContainer: (containerId: string) => void;
  setEditorSelectedUnit: (unitId: string | null) => void;
  syncDraftFromPlanner: (
    nextContainers: SolvedContainer[],
    nextRemovedUnits: LoadingUnit[] | null,
    selectedUnitId: string | null,
  ) => void;
  updatePlacementInDraft: (
    containerId: string,
    unitId: string,
    nextPos: { x: number; y: number; z: number; rotated90?: boolean },
  ) => void;
  removeUnitFromDraft: (containerId: string, unitId: string) => void;
  addUnitToDraft: (containerId: string, unitId: string) => void;
  changeDraftContainerType: (containerId: string, nextCode: string) => void;
  repackDraftSingleContainer: (containerId: string) => Promise<void>;
  repackDraftOrder: () => Promise<void>;
  saveEditorDraft: () => Promise<void>;

  // Master data & Integration actions
  updateContainerSpec: (code: string, patch: Partial<ContainerTypeSpec>) => Promise<void>;
  updateLoadingRule: (patch: Partial<LoadingRuleConfig>) => Promise<void>;
  updateRepackConfig: (patch: Partial<RepackConfig>) => Promise<void>;
  injectMockOrder: () => Promise<void>;
  runActualRecalcMock: () => Promise<void>;
  createActualRecord: (payload: {
    brandCode: ConcreteBrandCode;
    virtualCtnNo: string;
    realCtnNo: string;
    containerCode: string;
    plannedLoadPct: number;
    actualLoadPct: number;
    diffReasonCode: ActualLoadingRecord['diffReasonCode'];
    diffNote: string;
  }) => Promise<boolean>;
}

function persistDraftSnapshot(
  userId: string | null,
  planId: string,
  baseVersion: number,
  containers: SolvedContainer[],
) {
  if (!userId || !planId) return;
  saveDraftToSession({
    planId,
    userId,
    baseVersion,
    savedAt: new Date().toISOString(),
    containers,
  });
}

function buildDraftForPlan(plan: LoadingPlanCandidate | undefined): Editor3DDraft | null {
  if (!plan) return null;
  const clonedContainers: SolvedContainer[] = JSON.parse(JSON.stringify(plan.containers));
  const activeContainerId = clonedContainers[0]?.id ?? '';
  const firstUnit = clonedContainers[0]?.placements[0]?.unitId ?? null;
  return {
    planId: plan.id,
    baseVersion: getPlanLockVersion(plan),
    activeContainerId,
    containers: clonedContainers,
    removedUnits: [],
    selectedUnitId: firstUnit,
    dirty: false,
  };
}

export function buildUserScopeKey(
  user: Pick<AuthUser, 'organizationId' | 'userId' | 'role' | 'allowedBrands'>,
): string {
  return `${user.organizationId}:${user.userId}:${user.role}:${[...user.allowedBrands].sort().join(',')}`;
}

const EMPTY_BUSINESS_SNAPSHOT = {
  hydrated: false,
  loadingData: false,
  hydratedScopeKey: null as string | null,
  hydrateError: null as string | null,
  planVersions: [] as PlanVersionSummary[],
  loadingVersions: false,
  planConflictBanner: null as { planId: string; message: string } | null,
  savingDraft: false,
  orders: [] as KdOrder[],
  items: [] as KdOrderItem[],
  units: [] as LoadingUnit[],
  plans: [] as LoadingPlanCandidate[],
  activeTaskNo: '',
  activePlanId: '',
  lastPrecheckIssues: [] as PrecheckIssue[],
  editorDraft: null as Editor3DDraft | null,
  inboundLogs: [] as InboundLog[],
  outboundLogs: [] as EsbOutboundLog[],
  actualRecords: [] as ActualLoadingRecord[],
};

export const useSmartPackStore = create<SmartPackState>((set, get) => ({
  activePage: 'orders',
  activeRole: 'LOAD_PLANNER',
  currentUserId: null,
  brandFilter: 'ALL',
  toast: null,

  hydrated: false,
  loadingData: false,
  dataEpoch: 0,
  activeScopeKey: null,
  hydratedScopeKey: null,
  hydrateError: null,
  ruleConfigVersion: 1,
  thresholds: null,
  planVersions: [],
  loadingVersions: false,
  planConflictBanner: null,
  savingDraft: false,

  containers: SEED_CONTAINERS,
  parts: [],
  loadingRule: SEED_LOADING_RULE,
  repackConfig: SEED_REPACK_CONFIG,
  oceanRules: SEED_OCEAN_RULES,

  orders: [],
  items: [],
  units: [],
  plans: [],
  activeTaskNo: '',
  activePlanId: '',
  lastPrecheckIssues: [],
  editorDraft: null,

  inboundLogs: [],
  outboundLogs: [],
  actualRecords: [],

  setPage: (page) => set({ activePage: page }),
  setRole: (role) => set({ activeRole: role }),
  setBrandFilter: (brand) =>
    set((s) =>
      s.brandFilter === brand
        ? {}
        : {
            ...EMPTY_BUSINESS_SNAPSHOT,
            dataEpoch: s.dataEpoch + 1,
            brandFilter: brand,
          },
    ),
  showToast: (text, kind = 'ok') => set({ toast: { id: Date.now(), text, kind } }),
  clearToast: () => set({ toast: null }),

  resetBusinessData: () =>
    set((s) => ({
      ...EMPTY_BUSINESS_SNAPSHOT,
      dataEpoch: s.dataEpoch + 1,
    })),

  syncAuthScope: (user) => {
    const nextScope = buildUserScopeKey(user);
    const defaultBrand: BrandCode =
      user.role === 'BIZ_ADMIN' || user.allowedBrands.length > 1
        ? 'ALL'
        : user.allowedBrands[0] ?? 'GAC_AION';
    set((s) => {
      const scopeChanged = s.activeScopeKey !== nextScope;
      return {
        ...(scopeChanged ? EMPTY_BUSINESS_SNAPSHOT : {}),
        dataEpoch: scopeChanged ? s.dataEpoch + 1 : s.dataEpoch,
        activeScopeKey: nextScope,
        currentUserId: user.userId,
        activeRole: user.role,
        brandFilter: defaultBrand,
        activePage: s.activePage === 'admin' && user.role !== 'BIZ_ADMIN' ? 'orders' : s.activePage,
      };
    });
  },

  clearAuthScope: () =>
    set((s) => ({
      ...EMPTY_BUSINESS_SNAPSHOT,
      dataEpoch: s.dataEpoch + 1,
      currentUserId: null,
      activeScopeKey: null,
    })),

  hydrateAll: async () => {
    const reqScope = get().activeScopeKey;
    const reqBrand = get().brandFilter;
    const reqEpoch = get().dataEpoch + 1;
    set({ dataEpoch: reqEpoch, loadingData: true, hydrateError: null });
    try {
      const [masterRes, ordersRes, plansRes, intRes] = await Promise.all([
        masterApi.getAll(),
        ordersApi.list(reqBrand),
        plansApi.list(reqBrand),
        integrationApi.overview(reqBrand),
      ]);

      if (
        get().dataEpoch !== reqEpoch ||
        get().activeScopeKey !== reqScope ||
        get().brandFilter !== reqBrand
      ) {
        return;
      }

      set((s) => {
        if (s.dataEpoch !== reqEpoch || s.activeScopeKey !== reqScope || s.brandFilter !== reqBrand) {
          return {};
        }
        const nextPlans = plansRes.plans;
        const stillHasActive = nextPlans.some((p) => p.id === s.activePlanId);
        const preferredPlan = stillHasActive
          ? nextPlans.find((p) => p.id === s.activePlanId)
          : nextPlans.find((p) => p.planStatus === 'SELECTED') ??
            nextPlans.find((p) => p.isRecommended) ??
            nextPlans[0];

        const keepDirtyDraft = s.editorDraft?.dirty && s.editorDraft.planId === preferredPlan?.id;

        return {
          hydrated: true,
          hydratedScopeKey: reqScope,
          hydrateError: null,
          loadingData: false,
          containers: masterRes.containers.length > 0 ? masterRes.containers : SEED_CONTAINERS,
          parts: masterRes.parts,
          oceanRules: masterRes.oceanRules,
          loadingRule: masterRes.loadingRule ?? SEED_LOADING_RULE,
          repackConfig: masterRes.repackConfig ?? SEED_REPACK_CONFIG,
          ruleConfigVersion: masterRes.ruleConfigVersion ?? 1,
          thresholds: masterRes.thresholds,
          orders: ordersRes.orders,
          items: ordersRes.items,
          units: ordersRes.units,
          plans: nextPlans,
          activePlanId: preferredPlan?.id ?? '',
          activeTaskNo: preferredPlan?.taskNo ?? '',
          editorDraft: keepDirtyDraft ? s.editorDraft : buildDraftForPlan(preferredPlan),
          inboundLogs: intRes.inboundLogs,
          outboundLogs: intRes.outboundLogs,
          actualRecords: intRes.actualRecords,
        };
      });
    } catch (err) {
      if (
        get().dataEpoch !== reqEpoch ||
        get().activeScopeKey !== reqScope ||
        get().brandFilter !== reqBrand
      ) {
        return;
      }
      const message = err instanceof ApiError || err instanceof Error ? err.message : '业务数据加载失败';
      set({
        ...EMPTY_BUSINESS_SNAPSHOT,
        loadingData: false,
        hydrateError: message,
      });
      if (err instanceof ApiError && err.status !== 401) {
        get().showToast(err.message, 'err');
      }
    }
  },

  createOrder: async (payload) => {
    try {
      const res = await ordersApi.create(payload);
      await get().hydrateAll();
      get().showToast(`已新建订单 ${res.order.orderNo}`, 'ok');
      return true;
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '新建订单失败', 'err');
      return false;
    }
  },

  updateOrder: async (id, payload) => {
    try {
      const res = await ordersApi.update(id, payload);
      await get().hydrateAll();
      get().showToast(`已更新订单 ${res.order.orderNo}`, 'ok');
      return true;
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '更新订单失败', 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
      return false;
    }
  },

  createUnit: async (orderId, payload) => {
    try {
      const res = await ordersApi.createUnit(orderId, payload);
      await get().hydrateAll();
      get().showToast(`已新增托盘 ${res.unit.unitCode}`, 'ok');
      return true;
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '新增托盘失败', 'err');
      return false;
    }
  },

  importOrdersCsv: async (file) => {
    try {
      const res = await ordersApi.importCsv(file);
      await get().hydrateAll();
      get().showToast(
        `CSV 导入成功：新增 ${res.importedOrders} 笔订单，共 ${res.importedUnits} 个托盘`,
        'ok',
      );
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiError) {
        const details = err.details as { rowErrors?: string[] } | undefined;
        return {
          ok: false,
          error: err.message,
          rowErrors: details?.rowErrors,
        };
      }
      return { ok: false, error: 'CSV 导入失败' };
    }
  },

  seedDemoData: async () => {
    try {
      const res = await adminApi.seedDemo();
      await get().hydrateAll();
      get().showToast(
        `演示数据加载成功：新增订单 ${res.summary.insertedOrders}、托盘 ${res.summary.insertedUnits}、方案 ${res.summary.insertedPlans}`,
        'ok',
      );
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '加载演示数据失败', 'err');
    }
  },

  overrideUnitAttr: async (unitId, bearingLevel, isHazmat, hazmatClass) => {
    const unit = get().units.find((u) => u.id === unitId);
    if (!unit) return;
    try {
      const res = await ordersApi.updateUnit(unitId, {
        bearingLevel,
        bearingSource: 'MANUAL',
        isHazmat,
        hazmatClass: isHazmat ? hazmatClass || '9' : undefined,
        expectedVersion: unit.version ?? 1,
      });
      set((s) => ({
        units: s.units.map((u) => (u.id === unitId ? res.unit : u)),
      }));
      get().showToast('已保存托盘承重等级与危险品手工覆写', 'ok');
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '更新托盘属性失败', 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  clearPrecheckIssues: () => set({ lastPrecheckIssues: [] }),

  solveOrders: async (orderIds, unitIds, strategy) => {
    try {
      const res = await plansApi.solve({
        orderIds,
        unitIds: unitIds && unitIds.length > 0 ? unitIds : undefined,
        strategy,
      });
      const recommended = res.plans.find((p) => p.isRecommended) ?? res.plans[0];
      await get().hydrateAll();
      if (recommended) {
        set({
          activeTaskNo: res.taskNo,
          activePlanId: recommended.id,
          editorDraft: buildDraftForPlan(recommended),
          lastPrecheckIssues: [],
          activePage: 'workbench',
        });
        get().showToast(`服务端算柜完成，已生成 ${res.plans.length} 套候选方案并推荐 ${recommended.planNo}`, 'ok');
      }
      return { ok: true, taskNo: res.taskNo };
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PRECHECK_FAILED') {
        const details = err.details as { issues?: PrecheckIssue[] } | undefined;
        const issues = details?.issues ?? [];
        set({ lastPrecheckIssues: issues });
        return { ok: false, issues };
      }
      get().showToast(err instanceof ApiError ? err.message : '算柜求解失败', 'err');
      return { ok: false };
    }
  },

  setActivePlan: (planId) => {
    const plan = get().plans.find((p) => p.id === planId);
    set({
      activePlanId: planId,
      activeTaskNo: plan?.taskNo ?? get().activeTaskNo,
      editorDraft: buildDraftForPlan(plan),
      planVersions: [],
      planConflictBanner: null,
    });
  },

  selectPlan: async (planId) => {
    const target = get().plans.find((p) => p.id === planId);
    if (!target) return;
    try {
      const res = await plansApi.select(planId, getPlanLockVersion(target));
      clearDraftFromSession(get().currentUserId ?? '', planId);
      set({ planConflictBanner: null, editorDraft: buildDraftForPlan(res.plan) });
      await get().hydrateAll();
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: buildDraftForPlan(res.plan),
        activePage: 'workbench',
      });
      get().showToast(`方案 ${res.plan.planNo} 已中选并生成待作业虚拟柜`, 'ok');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: { planId, message: err.message } });
        get().showToast('方案已被其他人更新，请刷新方案后重试选定', 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : '选定方案失败', 'err');
    }
  },

  voidOrderPlans: async (orderId) => {
    try {
      await plansApi.voidOrderPlans(orderId);
      await get().hydrateAll();
      get().showToast('订单装柜方案已作废，关联托盘已释放回未计划池', 'warn');
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '作废方案失败', 'err');
    }
  },

  voidContainers: async (planId, containerIds) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan) return;
    const toVoid = plan.containers.filter((c) => containerIds.includes(c.id));
    if (toVoid.some((c) => c.status === 'OPERATED')) {
      get().showToast('选中的柜包含「已作业」状态，不可废止', 'err');
      return;
    }

    try {
      const res = await plansApi.voidContainers(planId, containerIds, getPlanLockVersion(plan));
      clearDraftFromSession(get().currentUserId ?? '', planId);
      set({ planConflictBanner: null, editorDraft: buildDraftForPlan(res.plan) });
      await get().hydrateAll();
      set((s) => ({
        editorDraft: s.activePlanId === planId ? buildDraftForPlan(res.plan) : s.editorDraft,
      }));
      get().showToast(`已取消 ${toVoid.length} 个柜并释放关联托盘回待排池`, 'warn');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: { planId, message: err.message } });
        get().showToast('方案版本已更新，请刷新后重试部分废止', 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : '部分废止失败', 'err');
    }
  },

  fetchPlanVersions: async (planId) => {
    set({ loadingVersions: true });
    try {
      const res = await plansApi.listVersions(planId);
      set({ planVersions: res.versions, loadingVersions: false });
    } catch (err) {
      set({ loadingVersions: false });
      get().showToast(err instanceof ApiError ? err.message : '加载方案版本历史失败', 'err');
    }
  },

  rollbackPlanVersion: async (planId, versionNo) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan) return;
    set({ savingDraft: true });
    try {
      const res = await plansApi.rollbackVersion(planId, versionNo, getPlanLockVersion(plan));
      clearDraftFromSession(get().currentUserId ?? '', planId);
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: buildDraftForPlan(res.plan),
      });
      await get().hydrateAll();
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: buildDraftForPlan(res.plan),
      });
      await get().fetchPlanVersions(planId);
      get().showToast(
        `已回滚至版本 v${versionNo}（当前最新 v${res.plan.currentVersionNo ?? 1}）`,
        'ok',
      );
    } catch (err) {
      set({ savingDraft: false });
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: { planId, message: err.message } });
        get().showToast('回滚冲突：方案版本已被其他人修改，请先刷新方案', 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : '回滚方案版本失败', 'err');
    }
  },

  restoreRecoveredDraft: (record) => {
    const plan = get().plans.find((p) => p.id === record.planId);
    if (!plan) return;
    const prevDraft = get().editorDraft;
    const clonedContainers: SolvedContainer[] = JSON.parse(JSON.stringify(record.containers));
    const preferredCtn =
      clonedContainers.find((c) => c.id === prevDraft?.activeContainerId)?.id ??
      clonedContainers[0]?.id ??
      '';
    const firstUnit =
      clonedContainers.find((c) => c.id === preferredCtn)?.placements[0]?.unitId ?? null;
    const serverVersion = getPlanLockVersion(plan);
    const stale = isDraftVersionStale(record.baseVersion, serverVersion);
    set({
      activePlanId: plan.id,
      activeTaskNo: plan.taskNo,
      planConflictBanner: stale
        ? {
            planId: plan.id,
            message: `恢复的本地草稿基于 v${record.baseVersion}，服务端已更新至 v${serverVersion}；直接保存将触发冲突保护`,
          }
        : null,
      editorDraft: {
        planId: plan.id,
        baseVersion: record.baseVersion,
        activeContainerId: preferredCtn,
        containers: clonedContainers,
        removedUnits: [],
        selectedUnitId: firstUnit,
        dirty: true,
      },
    });
    get().showToast(
      stale
        ? `已恢复 v${record.baseVersion} 本地草稿（服务端当前 v${serverVersion}），请核对后再处理`
        : '已恢复未保存的 3D 本地草稿，请核对后点击「保存修改」提交服务端',
      'warn',
    );
  },

  dismissRecoveredDraft: (planId) => {
    clearDraftFromSession(get().currentUserId ?? '', planId);
  },

  dismissConflictAndReload: async () => {
    const conflictPlanId = get().planConflictBanner?.planId;
    set({ planConflictBanner: null, editorDraft: null });
    await get().hydrateAll();
    if (conflictPlanId) {
      const refreshed = get().plans.find((p) => p.id === conflictPlanId);
      if (refreshed) {
        set({
          activePlanId: refreshed.id,
          activeTaskNo: refreshed.taskNo,
          editorDraft: buildDraftForPlan(refreshed),
        });
      }
    }
    get().showToast('已刷新为服务端最新方案版本', 'ok');
  },

  openEditorForPlan: (planId, containerId) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan) return;
    set({
      activePlanId: planId,
      activeTaskNo: plan.taskNo,
      activePage: 'workbench',
      editorDraft: buildDraftForPlan(plan),
      planVersions: [],
      planConflictBanner: null,
    });
    if (containerId) {
      set((s) => (s.editorDraft ? { editorDraft: { ...s.editorDraft, activeContainerId: containerId } } : s));
    }
  },

  setEditorActiveContainer: (containerId) =>
    set((s) => {
      if (!s.editorDraft) return s;
      const ctn = s.editorDraft.containers.find((c) => c.id === containerId);
      return {
        editorDraft: {
          ...s.editorDraft,
          activeContainerId: containerId,
          selectedUnitId: ctn?.placements[0]?.unitId ?? null,
        },
      };
    }),

  setEditorSelectedUnit: (unitId) =>
    set((s) => (s.editorDraft ? { editorDraft: { ...s.editorDraft, selectedUnitId: unitId } } : s)),

  syncDraftFromPlanner: (nextContainers, nextRemovedUnits, selectedUnitId) =>
    set((s) => {
      if (!s.editorDraft) return s;
      const nextDirty = nextRemovedUnits !== null ? true : s.editorDraft.dirty;
      if (nextDirty) {
        persistDraftSnapshot(
          s.currentUserId,
          s.editorDraft.planId,
          s.editorDraft.baseVersion,
          nextContainers,
        );
      }
      return {
        editorDraft: {
          ...s.editorDraft,
          containers: nextContainers,
          removedUnits: nextRemovedUnits !== null ? nextRemovedUnits : s.editorDraft.removedUnits,
          selectedUnitId,
          dirty: nextDirty,
        },
      };
    }),

  updatePlacementInDraft: (containerId, unitId, nextPos) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);

    const nextContainers = draft.containers.map((c) => {
      if (c.id !== containerId) return c;
      const spec = state.containers.find((cs) => cs.code === c.containerCode) ?? state.containers[0];
      const nextPlacements = c.placements.map((p) => {
        if (p.unitId !== unitId) return p;
        const swapped = nextPos.rotated90 !== undefined && nextPos.rotated90 !== p.rotated90;
        return {
          ...p,
          posXMm: Math.round(nextPos.x),
          posYMm: Math.round(nextPos.y),
          posZMm: Math.round(nextPos.z),
          rotated90: nextPos.rotated90 ?? p.rotated90,
          sizeXMm: swapped ? p.sizeYMm : p.sizeXMm,
          sizeYMm: swapped ? p.sizeXMm : p.sizeYMm,
          layerNo: nextPos.z < 20 ? 1 : nextPos.z < 1150 ? 2 : 3,
        };
      });
      const destRule = resolveOceanDestRuleForContainer({
        containerCode: spec.code,
        destRules: state.oceanRules,
        orders: state.orders,
        placements: nextPlacements,
        fallbackOrderId: c.orderId,
        fallbackDestCountry: plan?.destCountry,
      });
      const evalRes = evaluateContainer(nextPlacements, spec, state.loadingRule, state.repackConfig, destRule);
      return {
        ...c,
        placements: nextPlacements,
        ...evalRes,
      };
    });

    set({ editorDraft: { ...draft, containers: nextContainers, dirty: true } });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
  },

  removeUnitFromDraft: (containerId, unitId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const unitObj = state.units.find((u) => u.id === unitId);
    const plan = state.plans.find((p) => p.id === draft.planId);

    const nextContainers = draft.containers.map((c) => {
      if (c.id !== containerId) return c;
      const spec = state.containers.find((cs) => cs.code === c.containerCode) ?? state.containers[0];
      const nextPlacements = c.placements
        .filter((p) => p.unitId !== unitId)
        .map((p, i) => ({ ...p, loadStepNo: i + 1 }));
      const destRule = resolveOceanDestRuleForContainer({
        containerCode: spec.code,
        destRules: state.oceanRules,
        orders: state.orders,
        placements: nextPlacements,
        fallbackOrderId: c.orderId,
        fallbackDestCountry: plan?.destCountry,
      });
      const evalRes = evaluateContainer(nextPlacements, spec, state.loadingRule, state.repackConfig, destRule);
      return { ...c, placements: nextPlacements, unitCount: nextPlacements.length, ...evalRes };
    });

    set({
      editorDraft: {
        ...draft,
        containers: nextContainers,
        removedUnits:
          unitObj && !draft.removedUnits.some((r) => r.id === unitObj.id)
            ? [unitObj, ...draft.removedUnits]
            : draft.removedUnits,
        selectedUnitId: null,
        dirty: true,
      },
    });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
    get().showToast(`已从当前柜移出 ${unitObj?.unitCode ?? unitId}`, 'warn');
  },

  addUnitToDraft: (containerId, unitId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const u = state.units.find((x) => x.id === unitId);
    const ctn = draft.containers.find((c) => c.id === containerId);
    if (!u || !ctn) return;

    const spec = state.containers.find((cs) => cs.code === ctn.containerCode) ?? state.containers[0];
    const plan = state.plans.find((p) => p.id === draft.planId);
    const destRule = resolveOceanDestRuleForContainer({
      containerCode: spec.code,
      destRules: state.oceanRules,
      orders: state.orders,
      placements: [...ctn.placements, { orderId: u.orderId }],
      fallbackOrderId: ctn.orderId ?? u.orderId,
      fallbackDestCountry: plan?.destCountry,
    });

    const currentUnitIds = new Set(ctn.placements.map((p) => p.unitId));
    const currentUnits = state.units.filter((x) => currentUnitIds.has(x.id));
    const res = repackSingleContainer(
      [...currentUnits, u],
      spec,
      state.loadingRule,
      state.repackConfig,
      plan?.strategySnapshot.crossPalletSupport ?? true,
      destRule,
    );

    if (res.unplaced.some((un) => un.id === u.id)) {
      get().showToast(`添加失败：${u.unitCode} 超出当前柜型(${spec.code})剩余空间或载重`, 'err');
      return;
    }

    const nextContainers = draft.containers.map((c) =>
      c.id === containerId
        ? {
            ...c,
            placements: res.placements,
            unitCount: res.placements.length,
            ...res.evalResult,
          }
        : c,
    );

    set({
      editorDraft: {
        ...draft,
        containers: nextContainers,
        removedUnits: draft.removedUnits.filter((r) => r.id !== unitId),
        selectedUnitId: unitId,
        dirty: true,
      },
    });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
    get().showToast(`已将 ${u.unitCode} 添加并自动排入 ${ctn.containerCode}`, 'ok');
  },

  changeDraftContainerType: (containerId, nextCode) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);
    const nextContainers = draft.containers.map((c) => {
      if (c.id !== containerId) return c;
      const spec = state.containers.find((cs) => cs.code === nextCode) ?? state.containers[0];
      const destRule = resolveOceanDestRuleForContainer({
        containerCode: nextCode,
        destRules: state.oceanRules,
        orders: state.orders,
        placements: c.placements,
        fallbackOrderId: c.orderId,
        fallbackDestCountry: plan?.destCountry,
      });
      const evalRes = evaluateContainer(c.placements, spec, state.loadingRule, state.repackConfig, destRule);
      return { ...c, containerCode: nextCode, ...evalRes };
    });
    set({ editorDraft: { ...draft, containers: nextContainers, dirty: true } });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
    get().showToast(`已切换柜型为 ${nextCode}，建议点击「单柜重算」或「保存修改」`, 'ok');
  },

  repackDraftSingleContainer: async (containerId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const ctn = draft.containers.find((c) => c.id === containerId);
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!ctn || !plan) return;
    const unitIds = ctn.placements.map((p) => p.unitId);

    set({ savingDraft: true });
    try {
      const res = await plansApi.repackContainer(plan.id, {
        containerId: ctn.id,
        containerCode: ctn.containerCode,
        unitIds,
        expectedVersion: draft.baseVersion,
      });
      clearDraftFromSession(get().currentUserId ?? '', plan.id);
      const nextDraft = buildDraftForPlan(res.plan);
      if (nextDraft) {
        const hasTarget = res.plan.containers.some((c) => c.id === containerId);
        nextDraft.activeContainerId = hasTarget ? containerId : nextDraft.activeContainerId;
        nextDraft.selectedUnitId =
          res.plan.containers.find((c) => c.id === nextDraft.activeContainerId)?.placements[0]?.unitId ?? null;
      }
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: nextDraft,
      });
      await get().hydrateAll();
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: nextDraft,
      });
      get().showToast(
        `单柜服务端重算完成（v${res.plan.currentVersionNo ?? 1}，加权装载率 ${res.plan.weightedLoadPct}%）`,
        'ok',
      );
    } catch (err) {
      set({ savingDraft: false });
      if (err instanceof ApiError && err.status === 409) {
        persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, draft.containers);
        set({ planConflictBanner: { planId: plan.id, message: err.message } });
        get().showToast('方案版本冲突，本地修改已保存在浏览器草稿中，请刷新后再试', 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : '单柜服务端重算失败', 'err');
    }
  },

  repackDraftOrder: async () => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!plan) return;

    set({ savingDraft: true });
    try {
      const res = await plansApi.repackOrder(plan.id, draft.baseVersion);
      clearDraftFromSession(get().currentUserId ?? '', plan.id);
      const nextDraft = buildDraftForPlan(res.plan);
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: nextDraft,
      });
      await get().hydrateAll();
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: nextDraft,
      });
      get().showToast(
        `订单级服务端重算完成（v${res.plan.currentVersionNo ?? 1}，新加权装载率 ${res.plan.weightedLoadPct}%）`,
        'ok',
      );
    } catch (err) {
      set({ savingDraft: false });
      if (err instanceof ApiError && err.status === 409) {
        persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, draft.containers);
        set({ planConflictBanner: { planId: plan.id, message: err.message } });
        get().showToast('方案版本冲突，本地修改已保存在浏览器草稿中，请刷新后再试', 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : '订单全量重算失败', 'err');
    }
  },

  saveEditorDraft: async () => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!plan) return;

    set({ savingDraft: true });
    try {
      const res = await plansApi.saveDraft(plan.id, {
        containers: draft.containers,
        changeSummary: '3D 工作台人工微调保存',
        expectedVersion: draft.baseVersion,
      });
      clearDraftFromSession(get().currentUserId ?? '', plan.id);
      const savedDraft: Editor3DDraft = {
        planId: res.plan.id,
        baseVersion: getPlanLockVersion(res.plan),
        activeContainerId:
          res.plan.containers.find((c) => c.id === draft.activeContainerId)?.id ??
          res.plan.containers[0]?.id ??
          '',
        containers: JSON.parse(JSON.stringify(res.plan.containers)) as SolvedContainer[],
        removedUnits: [],
        selectedUnitId: draft.selectedUnitId,
        dirty: false,
      };
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: savedDraft,
      });
      await get().hydrateAll();
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: savedDraft,
      });
      get().showToast(`已保存并校验 3D 方案（当前版本 v${res.plan.currentVersionNo ?? 1}）`, 'ok');
    } catch (err) {
      set({ savingDraft: false });
      persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, draft.containers);
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: { planId: plan.id, message: err.message } });
        get().showToast('保存冲突：他人已更新此方案，本地修改已备份至浏览器草稿', 'warn');
        return;
      }
      get().showToast(
        err instanceof ApiError ? err.message : '保存方案失败，修改已暂存浏览器草稿',
        'err',
      );
    }
  },

  updateContainerSpec: async (code, patch) => {
    const cur = get().containers.find((c) => c.code === code);
    if (!cur) return;
    try {
      const res = await masterApi.updateContainer(code, {
        ...patch,
        expectedVersion: cur.version ?? 1,
      });
      set((s) => ({
        containers: s.containers.map((c) => (c.code === code ? res.container : c)),
      }));
      get().showToast(`已保存柜型 ${code} 参数`, 'ok');
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '更新柜型失败', 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  updateLoadingRule: async (patch) => {
    try {
      const res = await masterApi.updateRules({
        loadingRule: patch,
        expectedVersion: get().ruleConfigVersion,
      });
      set({
        loadingRule: res.loadingRule,
        repackConfig: res.repackConfig,
        ruleConfigVersion: res.ruleConfigVersion,
      });
      get().showToast('装柜约束规则已持久化生效', 'ok');
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '更新装柜规则失败', 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  updateRepackConfig: async (patch) => {
    try {
      const res = await masterApi.updateRules({
        repackConfig: patch,
        expectedVersion: get().ruleConfigVersion,
      });
      set({
        loadingRule: res.loadingRule,
        repackConfig: res.repackConfig,
        ruleConfigVersion: res.ruleConfigVersion,
      });
      get().showToast('重排阈值已持久化生效', 'ok');
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '更新重排阈值失败', 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  injectMockOrder: async () => {
    const brand = get().brandFilter;
    const concreteBrand = brand === 'ALL' ? undefined : brand;
    try {
      const res = await integrationApi.mockOrder(concreteBrand);
      await get().hydrateAll();
      get().showToast(`已通过 Mock 报文注入新订单 ${res.orderNo}（${res.unitCount} 托齐套）`, 'ok');
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : 'Mock 注入订单失败', 'err');
    }
  },

  runActualRecalcMock: async () => {
    const brand = get().brandFilter;
    const concreteBrand = brand === 'ALL' ? undefined : brand;
    try {
      const res = await integrationApi.createActualRecord({
        mode: 'mock_recalc',
        brandCode: concreteBrand,
      });
      await get().hydrateAll();
      get().showToast(
        `实绩重算完成：计划 ${res.record.plannedLoadPct}% → 实绩 ${res.record.actualLoadPct}%`,
        'ok',
      );
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '实绩重算失败', 'err');
    }
  },

  createActualRecord: async (payload) => {
    try {
      const res = await integrationApi.createActualRecord({ mode: 'manual', ...payload });
      await get().hydrateAll();
      get().showToast(`已录入实绩复盘记录 ${res.record.realCtnNo}`, 'ok');
      return true;
    } catch (err) {
      get().showToast(err instanceof ApiError ? err.message : '录入实绩记录失败', 'err');
      return false;
    }
  },
}));

export { DEFAULT_STRATEGY };
