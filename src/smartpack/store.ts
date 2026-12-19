import { create } from 'zustand';
import { t, type MessageKey } from '../i18n';
import { useStore } from '../state/store';
import * as apiClient from './api/client';
import {
  ApiError,
  adminApi,
  integrationApi,
  masterApi,
  ordersApi,
  plansApi,
} from './api/client';
import { evaluateContainer, repackSingleContainer, resolveOceanDestRuleForContainer } from './engine';
import { getEffectiveOperationalContainers } from './operationalContainers';
import {
  clearDraftFromSession,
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
  /**
   * Monotonic revision of local draft content (R5-P0-3). Every local edit bumps it so an
   * in-flight select/save response can tell whether the draft it was submitted for is still
   * the current one before overwriting the draft or clearing its session backup.
   */
  revision?: number;
}

export type DraftEditLockKind =
  | 'select'
  | 'save'
  | 'repackContainer'
  | 'repackOrder'
  | 'rollback';

export interface DraftEditLock {
  planId: string;
  kind: DraftEditLockKind;
  /** R6-P0-4: identifies the exact in-flight request holding this lock. */
  requestId: string;
}

export interface DraftRequestSnapshot {
  planId: string;
  baseVersion: number;
  revision: number;
  containers: SolvedContainer[];
}

export interface SmartPackState {
  activePage: NavPageId;
  activeRole: RoleCode;
  currentUserId: string | null;
  brandFilter: BrandCode;
  toast: { id: number; text: string; kind: 'ok' | 'warn' | 'err' } | null;

  hydrated: boolean;
  loadingData: boolean;
  sessionEpoch: number;
  dataEpoch: number;
  activeScopeKey: string | null;
  hydratedScopeKey: string | null;
  hydrateError: string | null;
  ruleConfigVersion: number;
  thresholds: SystemThresholds | null;
  planVersions: PlanVersionSummary[];
  loadingVersions: boolean;
  planConflictBanner: { planId: string; message: string; code?: string } | null;
  savingDraft: boolean;
  /** Same-plan edit lock held while a select or save request is in flight (R5-P0-3). */
  draftEditLock: DraftEditLock | null;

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
    expectedPlanId?: string,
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

function notifyApiSessionChanged(): void {
  if (
    Object.keys(apiClient).includes('bumpApiSessionEpoch') &&
    typeof apiClient.bumpApiSessionEpoch === 'function'
  ) {
    apiClient.bumpApiSessionEpoch();
  }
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

/**
 * R5-P0-3 / R6-P0-4: Only clear the session draft backup when it still matches the snapshot
 * that the successful response was confirmed against. A newer backup (written by edits that
 * arrived while the request was in flight) is left untouched.
 */
function clearConfirmedDraftBackup(userId: string | null, snapshot: DraftRequestSnapshot): void {
  if (!userId || !snapshot.planId) return;
  const backup = loadDraftFromSession(userId, snapshot.planId);
  if (
    backup &&
    (backup.planId !== snapshot.planId ||
      backup.baseVersion !== snapshot.baseVersion ||
      JSON.stringify(backup.containers) !== JSON.stringify(snapshot.containers))
  ) {
    return;
  }
  clearDraftFromSession(userId, snapshot.planId);
}

let draftEditLockSequence = 0;

function nextDraftEditLockRequestId(): string {
  draftEditLockSequence += 1;
  return `draft-lock-${draftEditLockSequence}`;
}

/**
 * R6-P0-4: Capture the draft identity a layout-replacing request was submitted against so the
 * response can be rejected if the plan, optimistic-lock base version or local revision moved.
 */
function captureDraftRequestSnapshot(draft: Editor3DDraft): DraftRequestSnapshot {
  return {
    planId: draft.planId,
    baseVersion: draft.baseVersion,
    revision: getDraftRevision(draft),
    containers: draft.containers,
  };
}

function isDraftSnapshotCurrent(
  draft: Editor3DDraft | null | undefined,
  snapshot: DraftRequestSnapshot,
): boolean {
  return Boolean(
    draft &&
      draft.planId === snapshot.planId &&
      draft.baseVersion === snapshot.baseVersion &&
      getDraftRevision(draft) === snapshot.revision,
  );
}

function isSameDraftEditRequest(
  lock: DraftEditLock | null | undefined,
  expected: DraftEditLock,
): boolean {
  return Boolean(
    lock &&
      lock.planId === expected.planId &&
      lock.kind === expected.kind &&
      lock.requestId === expected.requestId,
  );
}

/**
 * R4-P0-5: A plan must not be selected while the current 3D draft still has
 * unsaved edits, otherwise the server would select the last saved layout and
 * silently discard what the planner is looking at. Save the draft first to
 * obtain a new server version, then select.
 */
export function isSelectBlockedByUnsavedDraft(
  draft: Editor3DDraft | null | undefined,
): boolean {
  return Boolean(draft?.dirty);
}

export function getDraftRevision(draft: Editor3DDraft | null | undefined): number {
  return typeof draft?.revision === 'number' ? draft.revision : 0;
}

export function isDraftEditLocked(
  lock: DraftEditLock | null | undefined,
  planId: string | null | undefined,
): boolean {
  return Boolean(lock && planId && lock.planId === planId);
}

/**
 * R5-P0-3: A pending session draft backup for the target plan means the planner has not yet
 * restored or explicitly discarded the recovered backup, so selecting directly would silently
 * bypass it. The backup must be restored (which marks the draft dirty) or dismissed first.
 */
export function isSelectBlockedByPendingRecoveredDraft(
  userId: string | null | undefined,
  planId: string,
): boolean {
  if (!userId || !planId) return false;
  return loadDraftFromSession(userId, planId) !== null;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(obj[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * R7-P0-4: A single-container repack only sends the target container to the server; every
 * other container in the response comes from the persisted plan. If the local draft has
 * unsaved edits on any other container, applying that response would silently revert those
 * edits and clear their session backup, so the planner must save first.
 */
export function hasUnsavedEditsOnOtherContainers(
  draft: Editor3DDraft,
  plan: LoadingPlanCandidate,
  targetContainerId: string,
): boolean {
  const baseline = getEffectiveOperationalContainers(plan.containers);
  const baselineById = new Map(baseline.map((container) => [container.id, container]));
  const otherBaseline = baseline.filter((container) => container.id !== targetContainerId);
  const otherDraft = draft.containers.filter((container) => container.id !== targetContainerId);
  if (otherDraft.length !== otherBaseline.length) return true;
  return otherDraft.some((container) => {
    const base = baselineById.get(container.id);
    return !base || canonicalJson(container) !== canonicalJson(base);
  });
}

export function buildDraftForPlan(plan: LoadingPlanCandidate | undefined): Editor3DDraft | null {
  if (!plan) return null;
  const clonedContainers: SolvedContainer[] = getEffectiveOperationalContainers(
    JSON.parse(JSON.stringify(plan.containers)) as SolvedContainer[],
  );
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
    revision: 0,
  };
}

export function buildUserScopeKey(
  user: Pick<AuthUser, 'organizationId' | 'userId' | 'role' | 'allowedBrands'>,
): string {
  return `${user.organizationId}:${user.userId}:${user.role}:${[...user.allowedBrands].sort().join(',')}`;
}

/**
 * F6 D-4: a 409 response carries distinct meanings. ORDER_ALREADY_SELECTED comes from the
 * server's assertOrdersNotSelected guard (another selected plan already locks the order),
 * not from a concurrent edit of this plan, so it gets its own actionable copy instead of
 * the generic "another user updated this plan" conflict message.
 */
export function resolveConflictToastKey(err: ApiError, genericKey: MessageKey): MessageKey {
  return err.code === 'ORDER_ALREADY_SELECTED' ? 'sp.toast.orderAlreadySelected' : genericKey;
}

export function buildConflictBanner(
  planId: string,
  err: ApiError,
): { planId: string; message: string; code: string } {
  return { planId, message: err.message, code: err.code };
}

const EMPTY_BUSINESS_SNAPSHOT = {
  hydrated: false,
  loadingData: false,
  hydratedScopeKey: null as string | null,
  hydrateError: null as string | null,
  planVersions: [] as PlanVersionSummary[],
  loadingVersions: false,
  planConflictBanner: null as { planId: string; message: string; code?: string } | null,
  savingDraft: false,
  draftEditLock: null as DraftEditLock | null,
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

export const useSmartPackStore = create<SmartPackState>((set, get) => {
  type SessionRequestContext = {
    sessionEpoch: number;
    scopeKey: string | null;
    userId: string | null;
    brandFilter: BrandCode;
  };

  const captureSessionContext = (): SessionRequestContext => {
    const s = get();
    return {
      sessionEpoch: s.sessionEpoch,
      scopeKey: s.activeScopeKey,
      userId: s.currentUserId,
      brandFilter: s.brandFilter,
    };
  };

  const isSameSessionContext = (ctx: SessionRequestContext): boolean => {
    const s = get();
    return (
      s.sessionEpoch === ctx.sessionEpoch &&
      s.activeScopeKey === ctx.scopeKey &&
      s.currentUserId === ctx.userId &&
      s.brandFilter === ctx.brandFilter
    );
  };

  const beginDraftEditLock = (planId: string, kind: DraftEditLockKind): DraftEditLock => {
    const lock: DraftEditLock = {
      planId,
      kind,
      requestId: nextDraftEditLockRequestId(),
    };
    set({ draftEditLock: lock });
    return lock;
  };

  const releaseDraftEditLock = (lock: DraftEditLock): void => {
    if (isSameDraftEditRequest(get().draftEditLock, lock)) {
      set({ draftEditLock: null });
    }
  };

  return {
  activePage: 'orders',
  activeRole: 'LOAD_PLANNER',
  currentUserId: null,
  brandFilter: 'ALL',
  toast: null,

  hydrated: false,
  loadingData: false,
  sessionEpoch: 0,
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
  draftEditLock: null as DraftEditLock | null,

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
  setBrandFilter: (brand) => {
    if (get().brandFilter === brand) return;
    useStore.getState().resetSession();
    set((s) =>
      s.brandFilter === brand
        ? {}
        : {
            ...EMPTY_BUSINESS_SNAPSHOT,
            sessionEpoch: s.sessionEpoch + 1,
            dataEpoch: s.dataEpoch + 1,
            brandFilter: brand,
          },
    );
  },
  showToast: (text, kind = 'ok') => set({ toast: { id: Date.now(), text, kind } }),
  clearToast: () => set({ toast: null }),

  resetBusinessData: () => {
    useStore.getState().resetSession();
    set((s) => ({
      ...EMPTY_BUSINESS_SNAPSHOT,
      sessionEpoch: s.sessionEpoch + 1,
      dataEpoch: s.dataEpoch + 1,
    }));
  },

  syncAuthScope: (user) => {
    const nextScope = buildUserScopeKey(user);
    const defaultBrand: BrandCode =
      user.role === 'BIZ_ADMIN' || user.allowedBrands.length > 1
        ? 'ALL'
        : user.allowedBrands[0] ?? 'GAC_AION';
    const scopeChanged = get().activeScopeKey !== nextScope;
    if (scopeChanged) {
      notifyApiSessionChanged();
      useStore.getState().resetSession();
    }
    set((s) => {
      const changed = s.activeScopeKey !== nextScope;
      return {
        ...(changed ? EMPTY_BUSINESS_SNAPSHOT : {}),
        sessionEpoch: changed ? s.sessionEpoch + 1 : s.sessionEpoch,
        dataEpoch: changed ? s.dataEpoch + 1 : s.dataEpoch,
        activeScopeKey: nextScope,
        currentUserId: user.userId,
        activeRole: user.role,
        brandFilter: defaultBrand,
        activePage: s.activePage === 'admin' && user.role !== 'BIZ_ADMIN' ? 'orders' : s.activePage,
      };
    });
  },

  clearAuthScope: () => {
    notifyApiSessionChanged();
    useStore.getState().resetSession();
    set((s) => ({
      ...EMPTY_BUSINESS_SNAPSHOT,
      sessionEpoch: s.sessionEpoch + 1,
      dataEpoch: s.dataEpoch + 1,
      currentUserId: null,
      activeScopeKey: null,
    }));
  },

  hydrateAll: async () => {
    const ctx = captureSessionContext();
    const reqEpoch = get().dataEpoch + 1;
    set({ dataEpoch: reqEpoch, loadingData: true, hydrateError: null });
    try {
      const [masterRes, ordersRes, plansRes, intRes] = await Promise.all([
        masterApi.getAll(),
        ordersApi.list(ctx.brandFilter),
        plansApi.list(ctx.brandFilter),
        integrationApi.overview(ctx.brandFilter),
      ]);

      if (!isSameSessionContext(ctx) || get().dataEpoch !== reqEpoch) {
        return;
      }

      let nextActivePlanId = '';
      set((s) => {
        if (!isSameSessionContext(ctx) || s.dataEpoch !== reqEpoch) {
          return {};
        }
        const nextPlans = plansRes.plans;
        const stillHasActive = nextPlans.some((p) => p.id === s.activePlanId);
        const preferredPlan = stillHasActive
          ? nextPlans.find((p) => p.id === s.activePlanId)
          : nextPlans.find((p) => p.planStatus === 'SELECTED') ??
            nextPlans.find((p) => p.isRecommended) ??
            nextPlans[0];

        nextActivePlanId = preferredPlan?.id ?? '';

        const keepDirtyDraft = Boolean(
          s.editorDraft?.dirty &&
            preferredPlan &&
            s.editorDraft.planId === preferredPlan.id &&
            s.editorDraft.containers.every((c) => c.planId === preferredPlan.id),
        );

        return {
          hydrated: true,
          hydratedScopeKey: ctx.scopeKey,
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

      if (isSameSessionContext(ctx) && get().dataEpoch === reqEpoch) {
        const nativePlanId = useStore.getState().plan.id;
        if (!nextActivePlanId || (nativePlanId && nativePlanId !== nextActivePlanId)) {
          useStore.getState().resetSession();
        }
      }
    } catch (err) {
      if (!isSameSessionContext(ctx) || get().dataEpoch !== reqEpoch) {
        return;
      }
      useStore.getState().resetSession();
      const message = err instanceof ApiError || err instanceof Error ? err.message : t('sp.toast.loadFailed');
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
    const ctx = captureSessionContext();
    try {
      const res = await ordersApi.create(payload);
      if (!isSameSessionContext(ctx)) return false;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(t('sp.toast.createOrderOk', { orderNo: res.order.orderNo }), 'ok');
      return true;
    } catch (err) {
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.createOrderFailed'), 'err');
      return false;
    }
  },

  updateOrder: async (id, payload) => {
    const ctx = captureSessionContext();
    try {
      const res = await ordersApi.update(id, payload);
      if (!isSameSessionContext(ctx)) return false;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(t('sp.toast.updateOrderOk', { orderNo: res.order.orderNo }), 'ok');
      return true;
    } catch (err) {
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.updateOrderFailed'), 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
      return false;
    }
  },

  createUnit: async (orderId, payload) => {
    const ctx = captureSessionContext();
    try {
      const res = await ordersApi.createUnit(orderId, payload);
      if (!isSameSessionContext(ctx)) return false;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(t('sp.toast.createUnitOk', { unitCode: res.unit.unitCode }), 'ok');
      return true;
    } catch (err) {
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.createUnitFailed'), 'err');
      return false;
    }
  },

  importOrdersCsv: async (file) => {
    const ctx = captureSessionContext();
    try {
      const res = await ordersApi.importCsv(file);
      if (!isSameSessionContext(ctx)) return { ok: false };
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return { ok: false };
      get().showToast(
        t('sp.toast.csvImportOk', { orders: res.importedOrders, units: res.importedUnits }),
        'ok',
      );
      return { ok: true };
    } catch (err) {
      if (!isSameSessionContext(ctx)) return { ok: false };
      if (err instanceof ApiError) {
        const details = err.details as { rowErrors?: string[] } | undefined;
        return {
          ok: false,
          error: err.message,
          rowErrors: details?.rowErrors,
        };
      }
      return { ok: false, error: t('sp.toast.csvImportFailed') };
    }
  },

  seedDemoData: async () => {
    const ctx = captureSessionContext();
    try {
      const res = await adminApi.seedDemo();
      if (!isSameSessionContext(ctx)) return;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return;
      get().showToast(
        t('sp.toast.seedDemoOk', {
          orders: res.summary.insertedOrders,
          units: res.summary.insertedUnits,
          plans: res.summary.insertedPlans,
        }),
        'ok',
      );
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.seedDemoFailed'), 'err');
    }
  },

  overrideUnitAttr: async (unitId, bearingLevel, isHazmat, hazmatClass) => {
    const unit = get().units.find((u) => u.id === unitId);
    if (!unit) return;
    const ctx = captureSessionContext();
    try {
      const res = await ordersApi.updateUnit(unitId, {
        bearingLevel,
        bearingSource: 'MANUAL',
        isHazmat,
        hazmatClass: isHazmat ? hazmatClass || '9' : undefined,
        expectedVersion: unit.version ?? 1,
      });
      if (!isSameSessionContext(ctx)) return;
      set((s) =>
        isSameSessionContext(ctx)
          ? { units: s.units.map((u) => (u.id === unitId ? res.unit : u)) }
          : {},
      );
      get().showToast(t('sp.toast.unitOverrideSaved'), 'ok');
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.unitOverrideFailed'), 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  clearPrecheckIssues: () => set({ lastPrecheckIssues: [] }),

  solveOrders: async (orderIds, unitIds, strategy) => {
    const ctx = captureSessionContext();
    try {
      const res = await plansApi.solve({
        orderIds,
        unitIds: unitIds && unitIds.length > 0 ? unitIds : undefined,
        strategy,
      });
      if (!isSameSessionContext(ctx)) return { ok: false };
      const recommended = res.plans.find((p) => p.isRecommended);
      // F6 D-3: only an isRecommended candidate may be announced as recommended. When every
      // candidate is infeasible, open the first one for inspection and report the honest
      // no-feasible outcome instead of falling back to plans[0] as a recommendation.
      const displayPlan = recommended ?? res.plans[0];
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return { ok: false };
      if (displayPlan) {
        set({
          activeTaskNo: res.taskNo,
          activePlanId: displayPlan.id,
          editorDraft: buildDraftForPlan(displayPlan),
          lastPrecheckIssues: [],
          activePage: 'workbench',
        });
        get().showToast(
          recommended
            ? t('sp.toast.solveComplete', { count: res.plans.length, planNo: recommended.planNo })
            : t('sp.toast.solveCompleteNoFeasible', { count: res.plans.length }),
          recommended ? 'ok' : 'warn',
        );
      }
      return { ok: true, taskNo: res.taskNo };
    } catch (err) {
      if (!isSameSessionContext(ctx)) return { ok: false };
      if (err instanceof ApiError && err.code === 'PRECHECK_FAILED') {
        const details = err.details as { issues?: PrecheckIssue[] } | undefined;
        const issues = details?.issues ?? [];
        set({ lastPrecheckIssues: issues });
        return { ok: false, issues };
      }
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.solveFailed'), 'err');
      return { ok: false };
    }
  },

  setActivePlan: (planId) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan) return;
    if (get().draftEditLock) return;
    set({
      activePlanId: plan.id,
      activeTaskNo: plan.taskNo,
      editorDraft: buildDraftForPlan(plan),
      planVersions: [],
      planConflictBanner: null,
    });
  },

  selectPlan: async (planId) => {
    const target = get().plans.find((p) => p.id === planId);
    if (!target) return;
    const current = get();
    if (isSelectBlockedByUnsavedDraft(current.editorDraft)) {
      current.showToast(t('sp.toast.selectBlockedUnsavedDraft'), 'warn');
      return;
    }
    if (isSelectBlockedByPendingRecoveredDraft(current.currentUserId, planId)) {
      current.showToast(t('sp.toast.selectBlockedPendingDraft'), 'warn');
      return;
    }
    const ctx = captureSessionContext();
    const submittedDraft = current.editorDraft;
    const snapshot = submittedDraft ? captureDraftRequestSnapshot(submittedDraft) : null;
    // Lock edits on the draft that the select response would replace.
    const lockPlanId = snapshot?.planId ?? planId;
    const lock = beginDraftEditLock(lockPlanId, 'select');
    try {
      const res = await plansApi.select(planId, getPlanLockVersion(target));
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      const latestDraft = get().editorDraft;
      const draftChangedDuringRequest =
        !isSameDraftEditRequest(get().draftEditLock, lock) ||
        (snapshot ? !isDraftSnapshotCurrent(latestDraft, snapshot) : Boolean(latestDraft));
      if (draftChangedDuringRequest) {
        // Newer local edits arrived while the request was in flight: keep both the draft and
        // its session backup, and never overwrite with the selection response snapshot.
        await get().hydrateAll();
        if (!isSameSessionContext(ctx)) {
          releaseDraftEditLock(lock);
          return;
        }
        set({
          activePlanId: res.plan.id,
          activeTaskNo: res.plan.taskNo,
          activePage: 'workbench',
        });
        releaseDraftEditLock(lock);
        get().showToast(t('sp.toast.draftChangedDuringRequest'), 'warn');
        return;
      }
      if (snapshot) {
        clearConfirmedDraftBackup(ctx.userId, snapshot);
      } else {
        clearDraftFromSession(ctx.userId ?? '', planId);
      }
      const selectedDraft = buildDraftForPlan(res.plan);
      set({ planConflictBanner: null, editorDraft: selectedDraft });
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: selectedDraft,
        activePage: 'workbench',
      });
      releaseDraftEditLock(lock);
      get().showToast(t('sp.toast.planSelected', { planNo: res.plan.planNo }), 'ok');
    } catch (err) {
      releaseDraftEditLock(lock);
      if (!isSameSessionContext(ctx)) return;
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: buildConflictBanner(planId, err) });
        get().showToast(t(resolveConflictToastKey(err, 'sp.toast.selectConflict')), 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.selectFailed'), 'err');
    }
  },

  voidOrderPlans: async (orderId) => {
    const ctx = captureSessionContext();
    try {
      await plansApi.voidOrderPlans(orderId);
      if (!isSameSessionContext(ctx)) return;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return;
      get().showToast(t('sp.toast.voidOrderPlansOk'), 'warn');
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.voidOrderPlansFailed'), 'err');
    }
  },

  voidContainers: async (planId, containerIds) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan) return;
    const toVoid = plan.containers.filter((c) => containerIds.includes(c.id));
    if (toVoid.some((c) => c.status === 'OPERATED')) {
      get().showToast(t('sp.toast.voidContainersOperatedErr'), 'err');
      return;
    }

    const ctx = captureSessionContext();
    try {
      const res = await plansApi.voidContainers(planId, containerIds, getPlanLockVersion(plan));
      if (!isSameSessionContext(ctx)) return;
      clearDraftFromSession(ctx.userId ?? '', planId);
      set({ planConflictBanner: null, editorDraft: buildDraftForPlan(res.plan) });
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return;
      set((s) => ({
        editorDraft: s.activePlanId === planId ? buildDraftForPlan(res.plan) : s.editorDraft,
      }));
      get().showToast(t('sp.toast.voidContainersOk', { count: toVoid.length }), 'warn');
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: { planId, message: err.message } });
        get().showToast(t('sp.toast.voidContainersConflict'), 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.voidContainersFailed'), 'err');
    }
  },

  fetchPlanVersions: async (planId) => {
    const ctx = captureSessionContext();
    set({ loadingVersions: true });
    try {
      const res = await plansApi.listVersions(planId);
      if (!isSameSessionContext(ctx)) return;
      set({ planVersions: res.versions, loadingVersions: false });
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      set({ loadingVersions: false });
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.fetchVersionsFailed'), 'err');
    }
  },

  rollbackPlanVersion: async (planId, versionNo) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan) return;
    const current = get();
    const snapshot = current.editorDraft ? captureDraftRequestSnapshot(current.editorDraft) : null;
    const ctx = captureSessionContext();
    const lock = beginDraftEditLock(planId, 'rollback');
    set({ savingDraft: true });
    try {
      const res = await plansApi.rollbackVersion(planId, versionNo, getPlanLockVersion(plan));
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      const latestDraft = get().editorDraft;
      const draftChangedDuringRequest =
        !isSameDraftEditRequest(get().draftEditLock, lock) ||
        (snapshot ? !isDraftSnapshotCurrent(latestDraft, snapshot) : Boolean(latestDraft));
      if (draftChangedDuringRequest) {
        // Newer local edits arrived while the rollback was in flight: keep the newer draft and
        // its backup, and only advance the draft's optimistic-lock base to the produced version.
        if (latestDraft && latestDraft.planId === planId) {
          set({
            savingDraft: false,
            editorDraft: { ...latestDraft, baseVersion: getPlanLockVersion(res.plan) },
          });
        } else {
          set({ savingDraft: false });
        }
        await get().hydrateAll();
        releaseDraftEditLock(lock);
        if (!isSameSessionContext(ctx)) return;
        set({
          activePlanId: res.plan.id,
          activeTaskNo: res.plan.taskNo,
        });
        await get().fetchPlanVersions(planId);
        get().showToast(t('sp.toast.draftChangedDuringRequest'), 'warn');
        return;
      }
      if (snapshot) {
        clearConfirmedDraftBackup(ctx.userId, snapshot);
      } else {
        clearDraftFromSession(ctx.userId ?? '', planId);
      }
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: buildDraftForPlan(res.plan),
      });
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: buildDraftForPlan(res.plan),
      });
      releaseDraftEditLock(lock);
      await get().fetchPlanVersions(planId);
      if (!isSameSessionContext(ctx)) return;
      get().showToast(
        t('sp.toast.rollbackOk', { versionNo, currentVersionNo: res.plan.currentVersionNo ?? 1 }),
        'ok',
      );
    } catch (err) {
      releaseDraftEditLock(lock);
      if (!isSameSessionContext(ctx)) return;
      set({ savingDraft: false });
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: buildConflictBanner(planId, err) });
        get().showToast(t(resolveConflictToastKey(err, 'sp.toast.rollbackConflict')), 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.rollbackFailed'), 'err');
    }
  },

  restoreRecoveredDraft: (record) => {
    const state = get();
    if (!state.currentUserId || record.userId !== state.currentUserId) return;
    const plan = state.plans.find((p) => p.id === record.planId);
    if (!plan) return;
    if (isDraftEditLocked(state.draftEditLock, plan.id)) return;
    if (record.containers.some((c) => c.planId !== plan.id)) return;
    const prevDraft = state.editorDraft;
    const clonedContainers: SolvedContainer[] = getEffectiveOperationalContainers(
      JSON.parse(JSON.stringify(record.containers)) as SolvedContainer[],
    );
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
            message: t('sp.draft.staleBanner', { baseVersion: record.baseVersion, serverVersion }),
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
        revision: 1,
      },
    });
    get().showToast(
      stale
        ? t('sp.draft.restoredStaleToast', { baseVersion: record.baseVersion, serverVersion })
        : t('sp.draft.restoredToast'),
      'warn',
    );
  },

  dismissRecoveredDraft: (planId) => {
    clearDraftFromSession(get().currentUserId ?? '', planId);
  },

  dismissConflictAndReload: async () => {
    const ctx = captureSessionContext();
    const conflictPlanId = get().planConflictBanner?.planId;
    set({ planConflictBanner: null, editorDraft: null });
    await get().hydrateAll();
    if (!isSameSessionContext(ctx)) return;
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
    get().showToast(t('sp.draft.reloadedLatest'), 'ok');
  },

  openEditorForPlan: (planId, containerId) => {
    const plan = get().plans.find((p) => p.id === planId);
    if (!plan || get().draftEditLock) return;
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

  syncDraftFromPlanner: (nextContainers, nextRemovedUnits, selectedUnitId, expectedPlanId) =>
    set((s) => {
      if (!s.editorDraft) return s;
      if (isDraftEditLocked(s.draftEditLock, s.editorDraft.planId)) return s;
      if (expectedPlanId && s.editorDraft.planId !== expectedPlanId) return s;
      if (nextContainers.some((c) => c.planId !== s.editorDraft!.planId)) return s;
      const nextDirty = nextRemovedUnits !== null ? true : s.editorDraft.dirty;
      const contentChanged = nextRemovedUnits !== null || nextContainers !== s.editorDraft.containers;
      const nextRevision =
        nextDirty && contentChanged
          ? getDraftRevision(s.editorDraft) + 1
          : getDraftRevision(s.editorDraft);
      if (nextDirty && contentChanged) {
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
          revision: nextRevision,
        },
      };
    }),

  updatePlacementInDraft: (containerId, unitId, nextPos) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    if (isDraftEditLocked(state.draftEditLock, draft.planId)) return;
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
      const evalRes = evaluateContainer(
        nextPlacements,
        spec,
        state.loadingRule,
        state.repackConfig,
        destRule,
        undefined,
        plan?.strategySnapshot,
      );
      return {
        ...c,
        placements: nextPlacements,
        ...evalRes,
      };
    });

    set({
      editorDraft: {
        ...draft,
        containers: nextContainers,
        dirty: true,
        revision: getDraftRevision(draft) + 1,
      },
    });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
  },

  removeUnitFromDraft: (containerId, unitId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    if (isDraftEditLocked(state.draftEditLock, draft.planId)) return;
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
      const evalRes = evaluateContainer(
        nextPlacements,
        spec,
        state.loadingRule,
        state.repackConfig,
        destRule,
        undefined,
        plan?.strategySnapshot,
      );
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
        revision: getDraftRevision(draft) + 1,
      },
    });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
    get().showToast(t('sp.toast.unitRemoved', { unitCode: unitObj?.unitCode ?? unitId }), 'warn');
  },

  addUnitToDraft: (containerId, unitId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    if (isDraftEditLocked(state.draftEditLock, draft.planId)) return;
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
      plan?.strategySnapshot,
    );

    if (res.unplaced.some((un) => un.id === u.id)) {
      get().showToast(t('sp.toast.unitAddExceeded', { unitCode: u.unitCode, containerCode: spec.code }), 'err');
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
        revision: getDraftRevision(draft) + 1,
      },
    });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
    get().showToast(t('sp.toast.unitAdded', { unitCode: u.unitCode, containerCode: ctn.containerCode }), 'ok');
  },

  changeDraftContainerType: (containerId, nextCode) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    if (isDraftEditLocked(state.draftEditLock, draft.planId)) return;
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
      const evalRes = evaluateContainer(
        c.placements,
        spec,
        state.loadingRule,
        state.repackConfig,
        destRule,
        undefined,
        plan?.strategySnapshot,
      );
      return { ...c, containerCode: nextCode, ...evalRes };
    });
    set({
      editorDraft: {
        ...draft,
        containers: nextContainers,
        dirty: true,
        revision: getDraftRevision(draft) + 1,
      },
    });
    persistDraftSnapshot(state.currentUserId, draft.planId, draft.baseVersion, nextContainers);
    get().showToast(t('sp.toast.containerTypeChanged', { code: nextCode }), 'ok');
  },

  repackDraftSingleContainer: async (containerId) => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const ctn = draft.containers.find((c) => c.id === containerId);
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!ctn || !plan) return;
    if (hasUnsavedEditsOnOtherContainers(draft, plan, containerId)) {
      get().showToast(t('sp.toast.repackBlockedUnsavedOtherContainers'), 'warn');
      return;
    }
    const unitIds = ctn.placements.map((p) => p.unitId);
    const ctx = captureSessionContext();
    const snapshot = captureDraftRequestSnapshot(draft);
    const lock = beginDraftEditLock(plan.id, 'repackContainer');

    set({ savingDraft: true });
    try {
      const res = await plansApi.repackContainer(plan.id, {
        containerId: ctn.id,
        containerCode: ctn.containerCode,
        unitIds,
        expectedVersion: draft.baseVersion,
      });
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      const latestDraft = get().editorDraft;
      const draftChangedDuringRequest =
        !isSameDraftEditRequest(get().draftEditLock, lock) ||
        !isDraftSnapshotCurrent(latestDraft, snapshot);
      if (draftChangedDuringRequest) {
        // Newer local edits arrived while the repack was in flight: keep the newer draft and
        // its backup, and only advance the draft's optimistic-lock base to the produced version.
        if (latestDraft && latestDraft.planId === snapshot.planId) {
          set({
            savingDraft: false,
            editorDraft: { ...latestDraft, baseVersion: getPlanLockVersion(res.plan) },
          });
        } else {
          set({ savingDraft: false });
        }
        await get().hydrateAll();
        releaseDraftEditLock(lock);
        if (!isSameSessionContext(ctx)) return;
        set({
          activePlanId: res.plan.id,
          activeTaskNo: res.plan.taskNo,
        });
        get().showToast(t('sp.toast.draftChangedDuringRequest'), 'warn');
        return;
      }
      clearConfirmedDraftBackup(ctx.userId, snapshot);
      const nextDraft = buildDraftForPlan(res.plan);
      if (nextDraft) {
        const effectivePlanContainers = getEffectiveOperationalContainers(res.plan.containers);
        const hasTarget = effectivePlanContainers.some((c) => c.id === containerId);
        nextDraft.activeContainerId = hasTarget ? containerId : nextDraft.activeContainerId;
        nextDraft.selectedUnitId =
          effectivePlanContainers.find((c) => c.id === nextDraft.activeContainerId)?.placements[0]?.unitId ??
          null;
      }
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: nextDraft,
      });
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: nextDraft,
      });
      releaseDraftEditLock(lock);
      get().showToast(
        t('sp.toast.repackContainerOk', {
          version: res.plan.currentVersionNo ?? 1,
          pct: res.plan.weightedLoadPct,
        }),
        'ok',
      );
    } catch (err) {
      const latest = get().editorDraft;
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        (!latest || isDraftSnapshotCurrent(latest, snapshot))
      ) {
        persistDraftSnapshot(ctx.userId, snapshot.planId, snapshot.baseVersion, snapshot.containers);
      }
      releaseDraftEditLock(lock);
      if (!isSameSessionContext(ctx)) return;
      set({ savingDraft: false });
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: buildConflictBanner(plan.id, err) });
        get().showToast(t(resolveConflictToastKey(err, 'sp.toast.repackConflict')), 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.repackContainerFailed'), 'err');
    }
  },

  repackDraftOrder: async () => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!plan) return;
    const ctx = captureSessionContext();
    const snapshot = captureDraftRequestSnapshot(draft);
    const lock = beginDraftEditLock(plan.id, 'repackOrder');

    set({ savingDraft: true });
    try {
      const res = await plansApi.repackOrder(plan.id, draft.baseVersion);
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      const latestDraft = get().editorDraft;
      const draftChangedDuringRequest =
        !isSameDraftEditRequest(get().draftEditLock, lock) ||
        !isDraftSnapshotCurrent(latestDraft, snapshot);
      if (draftChangedDuringRequest) {
        // Newer local edits arrived while the order repack was in flight: keep the newer draft
        // and its backup, and only advance the draft's optimistic-lock base to the produced version.
        if (latestDraft && latestDraft.planId === snapshot.planId) {
          set({
            savingDraft: false,
            editorDraft: { ...latestDraft, baseVersion: getPlanLockVersion(res.plan) },
          });
        } else {
          set({ savingDraft: false });
        }
        await get().hydrateAll();
        releaseDraftEditLock(lock);
        if (!isSameSessionContext(ctx)) return;
        set({
          activePlanId: res.plan.id,
          activeTaskNo: res.plan.taskNo,
        });
        get().showToast(t('sp.toast.draftChangedDuringRequest'), 'warn');
        return;
      }
      clearConfirmedDraftBackup(ctx.userId, snapshot);
      const nextDraft = buildDraftForPlan(res.plan);
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: nextDraft,
      });
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: nextDraft,
      });
      releaseDraftEditLock(lock);
      get().showToast(
        t('sp.toast.repackOrderOk', {
          version: res.plan.currentVersionNo ?? 1,
          pct: res.plan.weightedLoadPct,
        }),
        'ok',
      );
    } catch (err) {
      const latest = get().editorDraft;
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        (!latest || isDraftSnapshotCurrent(latest, snapshot))
      ) {
        persistDraftSnapshot(ctx.userId, snapshot.planId, snapshot.baseVersion, snapshot.containers);
      }
      releaseDraftEditLock(lock);
      if (!isSameSessionContext(ctx)) return;
      set({ savingDraft: false });
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: buildConflictBanner(plan.id, err) });
        get().showToast(t(resolveConflictToastKey(err, 'sp.toast.repackConflict')), 'warn');
        return;
      }
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.repackOrderFailed'), 'err');
    }
  },

  saveEditorDraft: async () => {
    const state = get();
    const draft = state.editorDraft;
    if (!draft) return;
    const plan = state.plans.find((p) => p.id === draft.planId);
    if (!plan) return;
    const ctx = captureSessionContext();
    const snapshot = captureDraftRequestSnapshot(draft);

    const lock = beginDraftEditLock(draft.planId, 'save');
    set({ savingDraft: true });
    try {
      const res = await plansApi.saveDraft(plan.id, {
        containers: draft.containers,
        changeSummary: t('sp.draft.manualSaveSummary'),
        expectedVersion: draft.baseVersion,
      });
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      const latestDraft = get().editorDraft;
      const draftChangedDuringRequest =
        !isSameDraftEditRequest(get().draftEditLock, lock) ||
        !isDraftSnapshotCurrent(latestDraft, snapshot);
      if (draftChangedDuringRequest) {
        // Newer local edits arrived while saving: keep the newer draft and its backup, only
        // advance the draft's optimistic-lock base to the version the server just produced.
        if (latestDraft && latestDraft.planId === snapshot.planId) {
          set({
            savingDraft: false,
            editorDraft: { ...latestDraft, baseVersion: getPlanLockVersion(res.plan) },
          });
        } else {
          set({ savingDraft: false });
        }
        await get().hydrateAll();
        releaseDraftEditLock(lock);
        if (!isSameSessionContext(ctx)) return;
        get().showToast(t('sp.toast.draftChangedDuringRequest'), 'warn');
        return;
      }
      clearConfirmedDraftBackup(ctx.userId, snapshot);
      const savedDraft: Editor3DDraft = {
        planId: res.plan.id,
        baseVersion: getPlanLockVersion(res.plan),
        activeContainerId:
          res.plan.containers.find((c) => c.id === draft.activeContainerId)?.id ??
          getEffectiveOperationalContainers(res.plan.containers)[0]?.id ??
          '',
        containers: getEffectiveOperationalContainers(
          JSON.parse(JSON.stringify(res.plan.containers)) as SolvedContainer[],
        ),
        removedUnits: [],
        selectedUnitId: draft.selectedUnitId,
        dirty: false,
        revision: 0,
      };
      set({
        savingDraft: false,
        planConflictBanner: null,
        editorDraft: savedDraft,
      });
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) {
        releaseDraftEditLock(lock);
        return;
      }
      set({
        activePlanId: res.plan.id,
        activeTaskNo: res.plan.taskNo,
        editorDraft: savedDraft,
      });
      releaseDraftEditLock(lock);
      get().showToast(t('sp.toast.saveDraftOk', { version: res.plan.currentVersionNo ?? 1 }), 'ok');
    } catch (err) {
      const latest = get().editorDraft;
      if (!latest || isDraftSnapshotCurrent(latest, snapshot)) {
        persistDraftSnapshot(ctx.userId, snapshot.planId, snapshot.baseVersion, snapshot.containers);
      }
      releaseDraftEditLock(lock);
      if (!isSameSessionContext(ctx)) return;
      set({ savingDraft: false });
      if (err instanceof ApiError && err.status === 409) {
        set({ planConflictBanner: buildConflictBanner(plan.id, err) });
        get().showToast(t(resolveConflictToastKey(err, 'sp.toast.saveDraftConflict')), 'warn');
        return;
      }
      get().showToast(
        err instanceof ApiError ? err.message : t('sp.toast.saveDraftFailed'),
        'err',
      );
    }
  },

  updateContainerSpec: async (code, patch) => {
    const cur = get().containers.find((c) => c.code === code);
    if (!cur) return;
    const ctx = captureSessionContext();
    try {
      const res = await masterApi.updateContainer(code, {
        ...patch,
        expectedVersion: cur.version ?? 1,
      });
      if (!isSameSessionContext(ctx)) return;
      set((s) =>
        isSameSessionContext(ctx)
          ? { containers: s.containers.map((c) => (c.code === code ? res.container : c)) }
          : {},
      );
      get().showToast(t('sp.toast.saveContainerSpecOk', { code }), 'ok');
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.saveContainerSpecFailed'), 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  updateLoadingRule: async (patch) => {
    const ctx = captureSessionContext();
    try {
      const res = await masterApi.updateRules({
        loadingRule: patch,
        expectedVersion: get().ruleConfigVersion,
      });
      if (!isSameSessionContext(ctx)) return;
      set({
        loadingRule: res.loadingRule,
        repackConfig: res.repackConfig,
        ruleConfigVersion: res.ruleConfigVersion,
      });
      get().showToast(t('sp.toast.saveRulesOk'), 'ok');
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.saveRulesFailed'), 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  updateRepackConfig: async (patch) => {
    const ctx = captureSessionContext();
    try {
      const res = await masterApi.updateRules({
        repackConfig: patch,
        expectedVersion: get().ruleConfigVersion,
      });
      if (!isSameSessionContext(ctx)) return;
      set({
        loadingRule: res.loadingRule,
        repackConfig: res.repackConfig,
        ruleConfigVersion: res.ruleConfigVersion,
      });
      get().showToast(t('sp.toast.saveRepackOk'), 'ok');
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.saveRepackFailed'), 'err');
      if (err instanceof ApiError && err.status === 409) {
        await get().hydrateAll();
      }
    }
  },

  injectMockOrder: async () => {
    const ctx = captureSessionContext();
    const concreteBrand = ctx.brandFilter === 'ALL' ? undefined : ctx.brandFilter;
    try {
      const res = await integrationApi.mockOrder(concreteBrand);
      if (!isSameSessionContext(ctx)) return;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return;
      get().showToast(t('sp.toast.mockOrderOk', { orderNo: res.orderNo, unitCount: res.unitCount }), 'ok');
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.mockOrderFailed'), 'err');
    }
  },

  runActualRecalcMock: async () => {
    const ctx = captureSessionContext();
    const concreteBrand = ctx.brandFilter === 'ALL' ? undefined : ctx.brandFilter;
    try {
      const res = await integrationApi.createActualRecord({
        mode: 'mock_recalc',
        brandCode: concreteBrand,
      });
      if (!isSameSessionContext(ctx)) return;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return;
      get().showToast(
        t('sp.toast.actualRecalcOk', {
          planned: res.record.plannedLoadPct,
          actual: res.record.actualLoadPct,
        }),
        'ok',
      );
    } catch (err) {
      if (!isSameSessionContext(ctx)) return;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.actualRecalcFailed'), 'err');
    }
  },

  createActualRecord: async (payload) => {
    const ctx = captureSessionContext();
    try {
      const res = await integrationApi.createActualRecord({ mode: 'manual', ...payload });
      if (!isSameSessionContext(ctx)) return false;
      await get().hydrateAll();
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(t('sp.toast.actualAddOk', { ctnNo: res.record.realCtnNo }), 'ok');
      return true;
    } catch (err) {
      if (!isSameSessionContext(ctx)) return false;
      get().showToast(err instanceof ApiError ? err.message : t('sp.toast.actualAddFailed'), 'err');
      return false;
    }
  },
};
});

export { DEFAULT_STRATEGY };
