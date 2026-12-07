import { create } from 'zustand';
import {
  ApiError,
  adminApi,
  integrationApi,
  masterApi,
  ordersApi,
  plansApi,
} from './api/client';
import { evaluateContainer, repackSingleContainer, solveBatch3Candidates } from './engine';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import type {
  ActualLoadingRecord,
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
  PrecheckIssue,
  RepackConfig,
  RoleCode,
  SolvedContainer,
  SystemThresholds,
} from './types';

export interface Editor3DDraft {
  planId: string;
  activeContainerId: string;
  containers: SolvedContainer[];
  removedUnits: LoadingUnit[];
  selectedUnitId: string | null;
  dirty: boolean;
}

export interface SmartPackState {
  activePage: NavPageId;
  activeRole: RoleCode;
  brandFilter: BrandCode;
  toast: { id: number; text: string; kind: 'ok' | 'warn' | 'err' } | null;

  hydrated: boolean;
  loadingData: boolean;
  ruleConfigVersion: number;
  thresholds: SystemThresholds | null;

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
  selectPlan: (planId: string) => void;
  voidOrderPlans: (orderId: string) => Promise<void>;
  voidContainers: (planId: string, containerIds: string[]) => void;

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
  repackDraftSingleContainer: (containerId: string) => void;
  repackDraftOrder: () => void;
  saveEditorDraft: () => void;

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

function buildDraftForPlan(plan: LoadingPlanCandidate | undefined): Editor3DDraft | null {
  if (!plan) return null;
  const clonedContainers: SolvedContainer[] = JSON.parse(JSON.stringify(plan.containers));
  const activeContainerId = clonedContainers[0]?.id ?? '';
  const firstUnit = clonedContainers[0]?.placements[0]?.unitId ?? null;
  return {
    planId: plan.id,
    activeContainerId,
    containers: clonedContainers,
    removedUnits: [],
    selectedUnitId: firstUnit,
    dirty: false,
  };
}

export const useSmartPackStore = create<SmartPackState>((set, get) => ({
  activePage: 'orders',
  activeRole: 'LOAD_PLANNER',
  brandFilter: 'ALL',
  toast: null,

  hydrated: false,
  loadingData: false,
  ruleConfigVersion: 1,
  thresholds: null,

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
  setBrandFilter: (brand) => set({ brandFilter: brand }),
  showToast: (text, kind = 'ok') => set({ toast: { id: Date.now(), text, kind } }),
  clearToast: () => set({ toast: null }),

  resetBusinessData: () =>
    set({
      hydrated: false,
      loadingData: false,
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
    }),

  hydrateAll: async () => {
    const brand = get().brandFilter;
    set({ loadingData: true });
    try {
      const [masterRes, ordersRes, plansRes, intRes] = await Promise.all([
        masterApi.getAll(),
        ordersApi.list(brand),
        plansApi.list(brand),
        integrationApi.overview(brand),
      ]);

      set((s) => {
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
      set({ loadingData: false });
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
    });
  },

  selectPlan: (planId) => {
    const state = get();
    const target = state.plans.find((p) => p.id === planId);
    if (!target) return;

    const vPrefix = `VCTN-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`;
    const updatedContainers = target.containers.map((c, idx) => ({
      ...c,
      virtualCtnNo: c.virtualCtnNo ?? `${vPrefix}-${String(idx + 1).padStart(2, '0')}`,
      status: 'WAIT_OP' as const,
    }));

    const plannedUnitIds = new Set(updatedContainers.flatMap((c) => c.placements.map((p) => p.unitId)));
    const updatedPlan: LoadingPlanCandidate = { ...target, planStatus: 'SELECTED', containers: updatedContainers };

    set((s) => ({
      plans: s.plans.map((p) => {
        if (p.id === planId) return updatedPlan;
        if (p.taskNo === target.taskNo) return { ...p, planStatus: 'UNSELECTED' };
        return p;
      }),
      orders: s.orders.map((o) => (target.orderIds.includes(o.id) ? { ...o, planStatus: 'SELECTED' } : o)),
      units: s.units.map((u) => (plannedUnitIds.has(u.id) ? { ...u, planStatus: 'PLANNED', currentPlanId: planId } : u)),
      items: s.items.map((it) =>
        it.loadingUnitId && plannedUnitIds.has(it.loadingUnitId) ? { ...it, planStatus: 'PLANNED' } : it,
      ),
      activePlanId: planId,
      editorDraft: buildDraftForPlan(updatedPlan),
      activePage: 'workbench',
    }));
    get().showToast(`方案 ${target.planNo} 已中选`, 'ok');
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

  voidContainers: (planId, containerIds) => {
    const state = get();
    const plan = state.plans.find((p) => p.id === planId);
    if (!plan) return;
    const toVoid = plan.containers.filter((c) => containerIds.includes(c.id));
    if (toVoid.some((c) => c.status === 'OPERATED')) {
      get().showToast('选中的柜包含「已作业」状态，不可废止', 'err');
      return;
    }

    const releasedUnitIds = new Set(toVoid.flatMap((c) => c.placements.map((p) => p.unitId)));
    const nextContainers = plan.containers.map((c) =>
      containerIds.includes(c.id) ? { ...c, status: 'VOIDED' as const } : c,
    );
    const allVoided = nextContainers.every((c) => c.status === 'VOIDED');

    const syncedPlan = {
      ...plan,
      planStatus: allVoided ? ('VOIDED' as const) : ('PARTIAL_VOID' as const),
      containers: nextContainers,
    };
    set((s) => ({
      plans: s.plans.map((p) => (p.id === planId ? syncedPlan : p)),
      orders: s.orders.map((o) =>
        plan.orderIds.includes(o.id) ? { ...o, planStatus: allVoided ? 'VOIDED' : 'PARTIAL_VOID' } : o,
      ),
      units: s.units.map((u) =>
        releasedUnitIds.has(u.id) ? { ...u, planStatus: 'UNPLANNED', currentPlanId: undefined } : u,
      ),
      items: s.items.map((it) =>
        it.loadingUnitId && releasedUnitIds.has(it.loadingUnitId) ? { ...it, planStatus: 'UNPLANNED' } : it,
      ),
      editorDraft: s.editorDraft?.planId === planId ? buildDraftForPlan(syncedPlan) : s.editorDraft,
    }));
    get().showToast(`已取消 ${toVoid.length} 个柜并释放 ${releasedUnitIds.size} 个托盘回待排池`, 'warn');
  },

  openEditorForPlan: (planId, containerId) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan) return;
    set({
      activePlanId: planId,
      activeTaskNo: plan.taskNo,
      activePage: 'workbench',
      editorDraft: buildDraftForPlan(plan),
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
      return {
        editorDraft: {
          ...s.editorDraft,
          containers: nextContainers,
          removedUnits: nextRemovedUnits !== null ? nextRemovedUnits : s.editorDraft.removedUnits,
          selectedUnitId,
          dirty: nextRemovedUnits !== null ? true : s.editorDraft.dirty,
        },
      };
    }),

  updatePlacementInDraft: (containerId, unitId, nextPos) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);
    const destRule = plan ? state.oceanRules.find((r) => r.destCountry === plan.destCountry) : undefined;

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
      const evalRes = evaluateContainer(nextPlacements, spec, state.loadingRule, state.repackConfig, destRule);
      return {
        ...c,
        placements: nextPlacements,
        ...evalRes,
      };
    });

    set({ editorDraft: { ...draft, containers: nextContainers, dirty: true } });
  },

  removeUnitFromDraft: (containerId, unitId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const unitObj = state.units.find((u) => u.id === unitId);
    const plan = state.plans.find((p) => p.id === draft.planId);
    const destRule = plan ? state.oceanRules.find((r) => r.destCountry === plan.destCountry) : undefined;

    const nextContainers = draft.containers.map((c) => {
      if (c.id !== containerId) return c;
      const spec = state.containers.find((cs) => cs.code === c.containerCode) ?? state.containers[0];
      const nextPlacements = c.placements
        .filter((p) => p.unitId !== unitId)
        .map((p, i) => ({ ...p, loadStepNo: i + 1 }));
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
    const destRule = plan ? state.oceanRules.find((r) => r.destCountry === plan.destCountry) : undefined;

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
    get().showToast(`已将 ${u.unitCode} 添加并自动排入 ${ctn.containerCode}`, 'ok');
  },

  changeDraftContainerType: (containerId, nextCode) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const nextContainers = draft.containers.map((c) => {
      if (c.id !== containerId) return c;
      const spec = state.containers.find((cs) => cs.code === nextCode) ?? state.containers[0];
      const evalRes = evaluateContainer(c.placements, spec, state.loadingRule, state.repackConfig);
      return { ...c, containerCode: nextCode, ...evalRes };
    });
    set({ editorDraft: { ...draft, containers: nextContainers, dirty: true } });
    get().showToast(`已切换柜型为 ${nextCode}，建议点击「单柜方案重算」优化排布`, 'ok');
  },

  repackDraftSingleContainer: (containerId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const ctn = draft.containers.find((c) => c.id === containerId);
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!ctn) return;
    const spec = state.containers.find((cs) => cs.code === ctn.containerCode) ?? state.containers[0];
    const destRule = plan ? state.oceanRules.find((r) => r.destCountry === plan.destCountry) : undefined;
    const currentUnitIds = new Set(ctn.placements.map((p) => p.unitId));
    const ctnUnits = state.units.filter((u) => currentUnitIds.has(u.id));

    const res = repackSingleContainer(
      ctnUnits,
      spec,
      state.loadingRule,
      state.repackConfig,
      plan?.strategySnapshot.crossPalletSupport ?? true,
      destRule,
    );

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
        removedUnits: [...res.unplaced, ...draft.removedUnits],
        dirty: true,
      },
    });
    get().showToast(
      res.unplaced.length > 0
        ? `单柜重算完成，${res.unplaced.length} 托无法装入已移至「移除明细」`
        : `单柜重算完成，满载率 ${res.evalResult.volumeLoadPct}%`,
      res.unplaced.length > 0 ? 'warn' : 'ok',
    );
  },

  repackDraftOrder: () => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!plan) return;
    const orders = state.orders.filter((o) => plan.orderIds.includes(o.id));
    const allOrderUnits = state.units.filter((u) => plan.orderIds.includes(u.orderId));
    const solved = solveBatch3Candidates({
      taskNo: `RESEED-${Date.now().toString().slice(-4)}`,
      orders,
      units: allOrderUnits,
      containers: state.containers,
      strategy: plan.strategySnapshot,
      rule: state.loadingRule,
      repack: state.repackConfig,
      destRules: state.oceanRules,
    });
    const best = solved.find((p) => p.isRecommended) ?? solved[0];
    set({
      editorDraft: {
        planId: draft.planId,
        activeContainerId: best.containers[0]?.id ?? '',
        containers: best.containers,
        removedUnits: [],
        selectedUnitId: best.containers[0]?.placements[0]?.unitId ?? null,
        dirty: true,
      },
    });
    get().showToast(`订单级全量重算完成，新加权装载率 ${best.weightedLoadPct}%`, 'ok');
  },

  saveEditorDraft: () => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const totalCtnVol = draft.containers.reduce(
      (s, c) => s + (state.containers.find((cs) => cs.code === c.containerCode)?.volumeM3 ?? 67.7),
      0,
    );
    const totalUsed = draft.containers.reduce((s, c) => s + c.usedVolumeM3, 0);
    const weightedLoadPct = totalCtnVol > 0 ? Number(((totalUsed / totalCtnVol) * 100).toFixed(2)) : 0;
    const minCtnLoadPct = draft.containers.length > 0 ? Math.min(...draft.containers.map((c) => c.volumeLoadPct)) : 0;
    const totalTeu = draft.containers.reduce(
      (s, c) => s + (state.containers.find((cs) => cs.code === c.containerCode)?.teuFactor ?? 2),
      0,
    );
    const totalCargoKg = draft.containers.reduce((s, c) => s + c.cargoWeightKg, 0);

    set((s) => ({
      plans: s.plans.map((p) =>
        p.id === draft.planId
          ? {
              ...p,
              containers: draft.containers,
              totalContainers: draft.containers.length,
              totalTeu,
              weightedLoadPct,
              minCtnLoadPct,
              totalCargoKg,
            }
          : p,
      ),
      editorDraft: { ...draft, dirty: false },
    }));
    get().showToast('已保存 3D 修改后的装柜方案与步骤序号', 'ok');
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
