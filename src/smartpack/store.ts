import { create } from 'zustand';
import { evaluateContainer, repackSingleContainer, runPrecheck, solveBatch3Candidates } from './engine';
import {
  createInitialSeedState,
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_PARTS,
  SEED_REPACK_CONFIG,
} from './seedData';
import type {
  ActualLoadingRecord,
  BearingLevel,
  BrandCode,
  ContainerTypeSpec,
  EsbOutboundLog,
  InboundLog,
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

  overrideUnitAttr: (unitId: string, bearingLevel: BearingLevel, isHazmat: boolean, hazmatClass?: string) => void;
  solveOrders: (orderIds: string[], unitIds: string[] | null, strategy: LoadingStrategy) => { ok: boolean; issues?: PrecheckIssue[]; taskNo?: string };
  clearPrecheckIssues: () => void;
  setActivePlan: (planId: string) => void;
  selectPlan: (planId: string) => void;
  voidOrderPlans: (orderId: string) => void;
  voidContainers: (planId: string, containerIds: string[]) => void;

  // 3D Editor actions
  openEditorForPlan: (planId: string, containerId?: string) => void;
  setEditorActiveContainer: (containerId: string) => void;
  setEditorSelectedUnit: (unitId: string | null) => void;
  syncDraftFromPlanner: (nextContainers: SolvedContainer[], nextRemovedUnits: LoadingUnit[] | null, selectedUnitId: string | null) => void;
  updatePlacementInDraft: (containerId: string, unitId: string, nextPos: { x: number; y: number; z: number; rotated90?: boolean }) => void;
  removeUnitFromDraft: (containerId: string, unitId: string) => void;
  addUnitToDraft: (containerId: string, unitId: string) => void;
  changeDraftContainerType: (containerId: string, nextCode: string) => void;
  repackDraftSingleContainer: (containerId: string) => void;
  repackDraftOrder: () => void;
  saveEditorDraft: () => void;

  // Master data & Integration Mock actions
  updateContainerSpec: (code: string, patch: Partial<ContainerTypeSpec>) => void;
  updateLoadingRule: (patch: Partial<LoadingRuleConfig>) => void;
  updateRepackConfig: (patch: Partial<RepackConfig>) => void;
  injectMockOrder: () => void;
  runActualRecalcMock: () => void;
}

const seed = createInitialSeedState();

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

const initialActivePlan = seed.plans.find((p) => p.isRecommended) ?? seed.plans[0];

export const useSmartPackStore = create<SmartPackState>((set, get) => ({
  activePage: 'workbench',
  activeRole: 'LOAD_PLANNER',
  brandFilter: 'ALL',
  toast: null,

  containers: SEED_CONTAINERS,
  parts: SEED_PARTS,
  loadingRule: SEED_LOADING_RULE,
  repackConfig: SEED_REPACK_CONFIG,
  oceanRules: SEED_OCEAN_RULES,

  orders: seed.orders,
  items: seed.items,
  units: seed.units,
  plans: seed.plans,
  activeTaskNo: seed.plans[0]?.taskNo ?? '',
  activePlanId: initialActivePlan?.id ?? '',
  lastPrecheckIssues: [],
  editorDraft: buildDraftForPlan(initialActivePlan),

  inboundLogs: seed.inboundLogs,
  outboundLogs: seed.outboundLogs,
  actualRecords: seed.actualRecords,

  setPage: (page) => set({ activePage: page }),
  setRole: (role) => {
    set({ activeRole: role });
    get().showToast(`已切换体验角色为：${role}`, 'ok');
  },
  setBrandFilter: (brand) => set({ brandFilter: brand }),
  showToast: (text, kind = 'ok') => set({ toast: { id: Date.now(), text, kind } }),
  clearToast: () => set({ toast: null }),

  overrideUnitAttr: (unitId, bearingLevel, isHazmat, hazmatClass) => {
    set((s) => ({
      units: s.units.map((u) =>
        u.id === unitId
          ? {
              ...u,
              bearingLevel,
              bearingSource: 'MANUAL',
              isHazmat,
              hazmatClass: isHazmat ? hazmatClass || '9' : undefined,
            }
          : u,
      ),
    }));
    get().showToast('已更新托盘承重等级与危险品手工覆写', 'ok');
  },

  clearPrecheckIssues: () => set({ lastPrecheckIssues: [] }),

  solveOrders: (orderIds, unitIds, strategy) => {
    const state = get();
    const targetOrders = state.orders.filter((o) => orderIds.includes(o.id));
    if (targetOrders.length === 0) return { ok: false };

    const targetUnits = state.units.filter((u) => {
      if (unitIds && unitIds.length > 0) return unitIds.includes(u.id);
      return orderIds.includes(u.orderId) && u.planStatus === 'UNPLANNED';
    });

    const unitsForCalc =
      targetUnits.length > 0 ? targetUnits : state.units.filter((u) => orderIds.includes(u.orderId));

    const pre = runPrecheck(targetOrders, state.items, unitsForCalc, state.containers, strategy);
    if (!pre.ok) {
      set({ lastPrecheckIssues: pre.issues });
      return { ok: false, issues: pre.issues };
    }

    const taskNo = `TASK-${Date.now().toString().slice(-6)}`;
    const newPlans = solveBatch3Candidates({
      taskNo,
      orders: targetOrders,
      units: unitsForCalc,
      containers: state.containers,
      strategy,
      rule: state.loadingRule,
      repack: state.repackConfig,
      destRules: state.oceanRules,
    });

    const recommended = newPlans.find((p) => p.isRecommended) ?? newPlans[0];
    set((s) => ({
      plans: [...newPlans, ...s.plans],
      activeTaskNo: taskNo,
      activePlanId: recommended.id,
      editorDraft: buildDraftForPlan(recommended),
      lastPrecheckIssues: [],
      orders: s.orders.map((o) => (orderIds.includes(o.id) ? { ...o, planStatus: 'CANDIDATE' } : o)),
      activePage: 'workbench',
    }));
    get().showToast(`10 步引擎求解完成，已生成 3 套候选方案并推荐 ${recommended.planNo}`, 'ok');
    return { ok: true, taskNo };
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
    const newEsb: EsbOutboundLog = {
      id: `out-${Date.now()}`,
      traceId: `ESB-OUT-${Date.now().toString().slice(-6)}`,
      bizType: 'PLAN_SELECTED',
      bizRefNo: target.planNo,
      sendStatus: 'SUCCESS',
      summary: `选定方案 ${target.planNo}，生成 ${updatedContainers.length} 个虚拟柜并推送至 KDMS`,
      createTime: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };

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
      outboundLogs: [newEsb, ...s.outboundLogs],
      activePlanId: planId,
      editorDraft: buildDraftForPlan(updatedPlan),
      activePage: 'workbench',
    }));
    get().showToast(`方案 ${target.planNo} 已中选，虚拟柜号已生成并推送 ESB`, 'ok');
  },

  voidOrderPlans: (orderId) => {
    const state = get();
    const orderPlans = state.plans.filter((p) => p.orderIds.includes(orderId) && p.planStatus !== 'VOIDED');
    const hasOperated = orderPlans.some((p) => p.containers.some((c) => c.status === 'OPERATED'));
    if (hasOperated) {
      get().showToast('该订单存在已作业柜，禁止整单废止', 'err');
      return;
    }

    set((s) => ({
      plans: s.plans.map((p) =>
        p.orderIds.includes(orderId)
          ? {
              ...p,
              planStatus: 'VOIDED',
              containers: p.containers.map((c) => ({ ...c, status: 'VOIDED' })),
            }
          : p,
      ),
      orders: s.orders.map((o) => (o.id === orderId ? { ...o, planStatus: 'VOIDED' } : o)),
      units: s.units.map((u) => (u.orderId === orderId ? { ...u, planStatus: 'UNPLANNED', currentPlanId: undefined } : u)),
      items: s.items.map((it) => (it.orderId === orderId ? { ...it, planStatus: 'UNPLANNED' } : it)),
    }));
    get().showToast('订单装柜方案已废止，关联托盘已释放回未计划池', 'warn');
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
    const nextContainers = plan.containers.map((c) => (containerIds.includes(c.id) ? { ...c, status: 'VOIDED' as const } : c));
    const allVoided = nextContainers.every((c) => c.status === 'VOIDED');

    const updatedPlan = state.plans.find((p) => p.id === planId);
    const syncedPlan = updatedPlan ? { ...updatedPlan, planStatus: allVoided ? ('VOIDED' as const) : ('PARTIAL_VOID' as const), containers: nextContainers } : undefined;
    set((s) => ({
      plans: s.plans.map((p) =>
        p.id === planId ? { ...p, planStatus: allVoided ? 'VOIDED' : 'PARTIAL_VOID', containers: nextContainers } : p,
      ),
      orders: s.orders.map((o) =>
        plan.orderIds.includes(o.id) ? { ...o, planStatus: allVoided ? 'VOIDED' : 'PARTIAL_VOID' } : o,
      ),
      units: s.units.map((u) =>
        releasedUnitIds.has(u.id) ? { ...u, planStatus: 'UNPLANNED', currentPlanId: undefined } : u,
      ),
      items: s.items.map((it) =>
        it.loadingUnitId && releasedUnitIds.has(it.loadingUnitId) ? { ...it, planStatus: 'UNPLANNED' } : it,
      ),
      editorDraft: s.editorDraft?.planId === planId && syncedPlan ? buildDraftForPlan(syncedPlan) : s.editorDraft,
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
        removedUnits: unitObj && !draft.removedUnits.some((r) => r.id === unitObj.id) ? [unitObj, ...draft.removedUnits] : draft.removedUnits,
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

    // Combine current container units + new unit and repack cleanly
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

  updateContainerSpec: (code, patch) =>
    set((s) => ({ containers: s.containers.map((c) => (c.code === code ? { ...c, ...patch } : c)) })),
  updateLoadingRule: (patch) => set((s) => ({ loadingRule: { ...s.loadingRule, ...patch } })),
  updateRepackConfig: (patch) => set((s) => ({ repackConfig: { ...s.repackConfig, ...patch } })),

  injectMockOrder: () => {
    const suffix = String(get().orders.length + 1).padStart(3, '0');
    const orderId = `ord-mock-${Date.now()}`;
    const orderNo = `KD-202611-MOCK-${suffix}`;
    const newOrder: KdOrder = {
      id: orderId,
      orderNo,
      orderBatchNo: `OB-202611-MY${suffix}`,
      prodBatchNo: `PB-MOCK-${suffix}`,
      shipBatchNo: `SB-MY-${suffix}`,
      brandCode: 'GAC_AION',
      kdMode: 'SKD',
      destCountry: 'TH',
      destCountryName: '泰国',
      shippingLine: 'COSCO',
      vehicleModel: 'AION ES',
      setQty: 30,
      etdDate: '2026-12-28',
      planStatus: 'UNPLANNED',
    };
    const newUnits: LoadingUnit[] = Array.from({ length: 10 }, (_, i) => ({
      id: `u-${orderId}-${i + 1}`,
      orderId,
      orderNo,
      unitCode: `PLT-M${suffix}-${String(i + 1).padStart(2, '0')}`,
      unitName: i < 4 ? 'AION ES 电驱与底盘托' : i < 8 ? 'AION ES 四门冲压件箱' : 'AION ES 内饰顶层箱',
      partSummary: `Mock 同步零件 ×10套`,
      lengthMm: 1450,
      widthMm: 1100,
      heightMm: 1000,
      grossWeightKg: i < 4 ? 1080 : i < 8 ? 610 : 280,
      bearingLevel: i < 4 ? 'A' : i < 8 ? 'C' : 'D',
      bearingSource: 'DERIVED',
      allowYaw90: true,
      allowSideLying: false,
      loadPriority: (i + 1) * 10,
      isHazmat: false,
      isIrregular: false,
      planStatus: 'UNPLANNED',
    }));
    const newItems: KdOrderItem[] = newUnits.map((u, i) => ({
      id: `it-${orderId}-${i + 1}`,
      orderId,
      lineNo: String((i + 1) * 10),
      partNo: `ES-PT-${100 + i}`,
      partName: u.unitName,
      reqQty: 10,
      packedQty: 10,
      palletNo: u.unitCode,
      loadingUnitId: u.id,
      withRackFlag: false,
      bearingLevel: u.bearingLevel,
      isHazmat: false,
      planStatus: 'UNPLANNED',
    }));

    const log: InboundLog = {
      id: `in-${Date.now()}`,
      traceId: `MOCK-ESB-${Date.now().toString().slice(-6)}`,
      sourceSys: 'MOCK',
      bizType: 'KD_ORDER',
      orderNo,
      processStatus: 'PARSED',
      summary: `Mock 注入新订单 ${orderNo}（AION ES 30台 · 10 托齐套）`,
      receivedTime: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };

    set((s) => ({
      orders: [newOrder, ...s.orders],
      units: [...newUnits, ...s.units],
      items: [...newItems, ...s.items],
      inboundLogs: [log, ...s.inboundLogs],
    }));
    get().showToast(`已通过 Mock 报文注入新订单 ${orderNo}（10 托已齐套）`, 'ok');
  },

  runActualRecalcMock: () => {
    const state = get();
    const targetPlan = state.plans.find((p) => p.planStatus === 'SELECTED') ?? state.plans[0];
    const targetCtn = targetPlan?.containers[0];
    if (!targetCtn) return;
    const spec = state.containers.find((c) => c.code === targetCtn.containerCode) ?? state.containers[0];
    // Simulate 1 unit short-loaded in field scan
    const scannedPlacements = targetCtn.placements.slice(0, Math.max(1, targetCtn.placements.length - 1));
    const recalc = evaluateContainer(scannedPlacements, spec, state.loadingRule, state.repackConfig);

    const rec: ActualLoadingRecord = {
      id: `act-${Date.now()}`,
      virtualCtnNo: targetCtn.virtualCtnNo ?? `VCTN-MOCK-${Date.now().toString().slice(-3)}`,
      realCtnNo: `CSLU${Math.floor(1000000 + Math.random() * 8999999)}`,
      containerCode: targetCtn.containerCode,
      plannedLoadPct: targetCtn.volumeLoadPct,
      actualLoadPct: recalc.volumeLoadPct,
      diffReasonCode: 'SHORT_LOAD',
      diffNote: `XXL-JOB 同口径重算：实扫 ${scannedPlacements.length}/${targetCtn.placements.length} 托，少装 1 托`,
      recalcTime: new Date().toISOString().slice(0, 19).replace('T', ' '),
    };

    set((s) => ({
      actualRecords: [rec, ...s.actualRecords],
      outboundLogs: [
        {
          id: `out-${Date.now()}`,
          traceId: `ESB-ACT-${Date.now().toString().slice(-5)}`,
          bizType: 'ACTUAL_RECALC',
          bizRefNo: rec.virtualCtnNo,
          sendStatus: 'SUCCESS',
          summary: `实绩满载率重算 ${rec.actualLoadPct}% (计划 ${rec.plannedLoadPct}%) 已回推`,
          createTime: rec.recalcTime,
        },
        ...s.outboundLogs,
      ],
    }));
    get().showToast(`XXL-JOB 同口径实绩重算完成：计划 ${rec.plannedLoadPct}% → 实绩 ${rec.actualLoadPct}%`, 'ok');
  },
}));

export { DEFAULT_STRATEGY };
