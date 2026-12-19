import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n';
import { en } from '../i18n/en';
import { zh } from '../i18n/zh';
import { ApiError, plansApi } from './api/client';
import { loadDraftFromSession } from './draftRecovery';
import {
  isPlanBlockedBySelectedOrder,
  resolveWorkbenchEditAccess,
} from './pages/Workbench3DPage';
import workbenchSource from './pages/Workbench3DPage.tsx?raw';
import { DEFAULT_STRATEGY, SEED_CONTAINERS, SEED_LOADING_RULE, SEED_OCEAN_RULES, SEED_REPACK_CONFIG } from './seedData';
import { useSmartPackStore } from './store';
import type { KdOrder, LoadingPlanCandidate, SolvedContainer } from './types';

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

function makePlan(version = 1): LoadingPlanCandidate {
  const container: SolvedContainer = {
    id: 'ctn-1',
    planId: 'plan-a',
    orderId: 'order-1',
    orderNo: 'KD-2026-001',
    virtualCtnNo: null,
    containerSeq: 1,
    containerCode: '40HQ',
    status: 'WAIT_OP',
    hasHazmat: false,
    unitCount: 1,
    cargoWeightKg: 12000,
    volumeLoadPct: 72.5,
    usedVolumeM3: 49.08,
    placements: [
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
    ],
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
  return {
    id: 'plan-a',
    planNo: 'SP-0001',
    taskNo: 'TASK-001',
    orderIds: ['order-1'],
    orderNos: ['KD-2026-001'],
    candidateIdx: 1,
    strategyCode: 'BALANCED',
    strategyLabel: 'Balanced',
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
    containers: [container],
    ruleHits: [],
    strategySnapshot: DEFAULT_STRATEGY,
    createdAt: '2026-12-08 10:00',
    version,
    currentVersionNo: version,
  };
}

function makeOrder(id: string, planStatus: KdOrder['planStatus']): KdOrder {
  return {
    id,
    orderNo: `ORD-${id}`,
    orderBatchNo: `OB-${id}`,
    prodBatchNo: `PB-${id}`,
    shipBatchNo: `SB-${id}`,
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'TH',
    destCountryName: 'Thailand',
    shippingLine: '*',
    vehicleModel: 'Model X',
    setQty: 1,
    etdDate: '2026-12-30',
    planStatus,
    version: 1,
  };
}

describe('F6 D-4 order-already-selected conflict handling', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  let memoryStorage: Storage;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: memoryStorage };
    useSmartPackStore.getState().resetBusinessData();
    useSmartPackStore.setState({
      currentUserId: 'user-1',
      activeRole: 'LOAD_PLANNER',
      containers: SEED_CONTAINERS,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      oceanRules: SEED_OCEAN_RULES,
      orders: [makeOrder('order-1', 'CANDIDATE')],
      units: [],
    });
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

  function openDirtyDraft(): LoadingPlanCandidate {
    const plan = makePlan(1);
    useSmartPackStore.setState({
      plans: [plan],
      activePlanId: plan.id,
      activeTaskNo: plan.taskNo,
    });
    useSmartPackStore.getState().openEditorForPlan(plan.id);
    useSmartPackStore.getState().updatePlacementInDraft('ctn-1', 'u-1', { x: 1500, y: 0, z: 0 });
    return plan;
  }

  it('maps 409 ORDER_ALREADY_SELECTED on saveEditorDraft to the dedicated copy, not the generic conflict toast', async () => {
    openDirtyDraft();
    const serverMessage = '订单 KD-2026-001 已选定装柜方案，请先作废原方案后再操作';
    vi.spyOn(plansApi, 'saveDraft').mockRejectedValueOnce(
      new ApiError(409, 'ORDER_ALREADY_SELECTED', serverMessage),
    );

    await useSmartPackStore.getState().saveEditorDraft();

    const state = useSmartPackStore.getState();
    const dedicated = t('sp.toast.orderAlreadySelected');
    const generic = t('sp.toast.saveDraftConflict');
    expect(dedicated).not.toBe(generic);
    expect(dedicated).toContain('void the existing plan first');
    expect(state.toast?.kind).toBe('warn');
    expect(state.toast?.text).toBe(dedicated);
    expect(state.toast?.text).not.toBe(generic);
    expect(state.planConflictBanner?.planId).toBe('plan-a');
    expect(state.planConflictBanner?.code).toBe('ORDER_ALREADY_SELECTED');
    expect(state.planConflictBanner?.message).toBe(serverMessage);
    // Draft edits and the browser backup stay intact for recovery.
    expect(state.editorDraft?.dirty).toBe(true);
    expect(state.editorDraft?.containers[0].placements[0].posXMm).toBe(1500);
    expect(loadDraftFromSession('user-1', 'plan-a', memoryStorage)?.containers[0].placements[0].posXMm).toBe(1500);
  });

  it('keeps the generic "another user updated this plan" copy for other 409 codes on saveEditorDraft', async () => {
    openDirtyDraft();
    vi.spyOn(plansApi, 'saveDraft').mockRejectedValueOnce(
      new ApiError(409, 'OPTIMISTIC_LOCK_CONFLICT', '方案已被他人更新，请刷新最新数据'),
    );

    await useSmartPackStore.getState().saveEditorDraft();

    const state = useSmartPackStore.getState();
    expect(state.toast?.kind).toBe('warn');
    expect(state.toast?.text).toBe(t('sp.toast.saveDraftConflict'));
    expect(state.toast?.text).not.toBe(t('sp.toast.orderAlreadySelected'));
    expect(state.planConflictBanner?.code).toBe('OPTIMISTIC_LOCK_CONFLICT');
    expect(state.editorDraft?.dirty).toBe(true);
  });

  it('uses the dedicated copy for ORDER_ALREADY_SELECTED on selectPlan, repack and rollback 409s', async () => {
    const plan = makePlan(1);
    useSmartPackStore.setState({
      plans: [plan],
      activePlanId: plan.id,
      activeTaskNo: plan.taskNo,
    });
    useSmartPackStore.getState().openEditorForPlan(plan.id);
    const dedicated = t('sp.toast.orderAlreadySelected');

    const locked = () =>
      new ApiError(409, 'ORDER_ALREADY_SELECTED', '订单 KD-2026-001 已选定装柜方案，请先作废原方案后再操作');

    vi.spyOn(plansApi, 'select').mockRejectedValueOnce(locked());
    await useSmartPackStore.getState().selectPlan(plan.id);
    expect(useSmartPackStore.getState().toast?.text).toBe(dedicated);
    expect(useSmartPackStore.getState().toast?.text).not.toBe(t('sp.toast.selectConflict'));

    vi.spyOn(plansApi, 'repackContainer').mockRejectedValueOnce(locked());
    await useSmartPackStore.getState().repackDraftSingleContainer('ctn-1');
    expect(useSmartPackStore.getState().toast?.text).toBe(dedicated);
    expect(useSmartPackStore.getState().toast?.text).not.toBe(t('sp.toast.repackConflict'));

    vi.spyOn(plansApi, 'rollbackVersion').mockRejectedValueOnce(locked());
    await useSmartPackStore.getState().rollbackPlanVersion(plan.id, 1);
    expect(useSmartPackStore.getState().toast?.text).toBe(dedicated);
    expect(useSmartPackStore.getState().toast?.text).not.toBe(t('sp.toast.rollbackConflict'));
  });

  it('detects candidates whose order is locked by a selected plan and disables buttons and 3D drag entry', () => {
    const candidate = { id: 'plan-c', orderIds: ['order-1'], planStatus: 'CANDIDATE' as const };
    const siblingSelected = { id: 'plan-s', orderIds: ['order-1'], planStatus: 'SELECTED' as const };
    const disjointSelected = { id: 'plan-x', orderIds: ['order-2'], planStatus: 'SELECTED' as const };

    // Order status already reconciled to SELECTED by the server.
    expect(
      isPlanBlockedBySelectedOrder({
        plan: candidate,
        orders: [makeOrder('order-1', 'SELECTED')],
        plans: [candidate, siblingSelected],
      }),
    ).toBe(true);
    // Even with a stale client order list, a sibling SELECTED plan sharing the order blocks edits.
    expect(
      isPlanBlockedBySelectedOrder({
        plan: candidate,
        orders: [makeOrder('order-1', 'CANDIDATE')],
        plans: [candidate, siblingSelected],
      }),
    ).toBe(true);
    // Disjoint orders or non-selected sibling plans do not lock the candidate.
    expect(
      isPlanBlockedBySelectedOrder({
        plan: candidate,
        orders: [makeOrder('order-1', 'CANDIDATE')],
        plans: [candidate, disjointSelected],
      }),
    ).toBe(false);
    // Status-locked plans are handled by the status lock, not the order lock.
    expect(
      isPlanBlockedBySelectedOrder({
        plan: { ...candidate, planStatus: 'SELECTED' },
        orders: [makeOrder('order-1', 'SELECTED')],
        plans: [candidate, siblingSelected],
      }),
    ).toBe(false);

    const blocked = resolveWorkbenchEditAccess({
      canWriteRole: true,
      plan: candidate,
      orders: [makeOrder('order-1', 'SELECTED')],
      plans: [candidate, siblingSelected],
      draftEditLocked: false,
    });
    expect(blocked).toEqual({
      lockedStatus: false,
      lockedBySelectedOrder: true,
      canEditPlan: false,
      canEditDraft: false,
    });

    const editable = resolveWorkbenchEditAccess({
      canWriteRole: true,
      plan: candidate,
      orders: [makeOrder('order-1', 'CANDIDATE')],
      plans: [candidate],
      draftEditLocked: false,
    });
    expect(editable).toEqual({
      lockedStatus: false,
      lockedBySelectedOrder: false,
      canEditPlan: true,
      canEditDraft: true,
    });

    // Read-only role keeps the pre-existing role lock without mislabelling it as an order lock.
    expect(
      resolveWorkbenchEditAccess({
        canWriteRole: false,
        plan: candidate,
        orders: [makeOrder('order-1', 'SELECTED')],
        plans: [candidate, siblingSelected],
        draftEditLocked: false,
      }),
    ).toEqual({
      lockedStatus: false,
      lockedBySelectedOrder: false,
      canEditPlan: false,
      canEditDraft: false,
    });

    // An in-flight select/save lock disables the draft without changing the plan-level grant.
    expect(
      resolveWorkbenchEditAccess({
        canWriteRole: true,
        plan: candidate,
        orders: [makeOrder('order-1', 'CANDIDATE')],
        plans: [candidate],
        draftEditLocked: true,
      }),
    ).toMatchObject({ canEditPlan: true, canEditDraft: false });

    // Wiring: the page feeds the resolved access into button gates and the viewport readOnly/mode.
    expect(workbenchSource).toContain('const editAccess = resolveWorkbenchEditAccess({');
    expect(workbenchSource).toContain('const canEditDraft = editAccess.canEditDraft;');
    expect(workbenchSource).toContain('readOnly={!canEditDraft}');
    expect(workbenchSource).toContain("mode={canEditDraft ? 'edit' : 'preview'}");
    expect(workbenchSource).toContain("t('sp.workbench.orderSelectedLockedBanner'");
    expect(workbenchSource).toContain("t('sp.workbench.orderSelectedLockedHint')");
    expect(workbenchSource).toContain("activeConflict.code === 'ORDER_ALREADY_SELECTED'");
    expect(workbenchSource).toContain("'sp.workbench.orderSelectedConflict'");
  });

  it('defines the new conflict copy in both dictionaries with matching placeholders and no CJK in English', () => {
    const keys = [
      'sp.toast.orderAlreadySelected',
      'sp.workbench.orderSelectedConflict',
      'sp.workbench.orderSelectedLockedBanner',
      'sp.workbench.orderSelectedLockedHint',
    ] as const;
    const cjkPattern = /[\u4e00-\u9fff]/;
    for (const key of keys) {
      expect(en, `${key} missing from en`).toHaveProperty(key);
      expect(zh, `${key} missing from zh`).toHaveProperty(key);
      expect(t(key, undefined, 'en')).toBe(en[key]);
      expect(t(key, undefined, 'zh')).toBe(zh[key]);
      expect(en[key]).not.toMatch(cjkPattern);
      expect(zh[key]).toMatch(cjkPattern);
    }
    expect(t('sp.workbench.orderSelectedConflict', { message: 'X' }, 'en')).toBe(
      'Cannot save this candidate: X',
    );
    expect(t('sp.workbench.orderSelectedConflict', { message: 'X' }, 'zh')).toBe(
      '无法保存当前候选：X',
    );
    expect(
      t('sp.workbench.orderSelectedLockedBanner', { orderNos: 'ORD-1' }, 'zh'),
    ).toContain('请先作废原方案');
    expect(t('sp.toast.orderAlreadySelected', undefined, 'zh')).toContain('请先作废原方案');
  });
});
