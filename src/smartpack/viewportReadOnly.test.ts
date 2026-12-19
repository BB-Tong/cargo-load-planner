import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearNativeDragGhost, resolveNativeDragGate } from '../scene/DragController';
import { useStore } from '../state/store';
import { integrationApi, masterApi, ordersApi, plansApi } from './api/client';
import {
  applyNativeStoreChangeToSmartPackDraft,
  buildSmartPackSourceSignature,
  formatSmartPackSourceSignature,
  pushSmartPackPlanToNativeIfNeeded,
  resolveNativeEditWriteBack,
  resolveSmartPackViewportReadOnly,
  shouldPushSmartPackPlanToNative,
  syncSmartPackPlanToNativeStore,
  type NativeStoreSyncCursor,
} from './components/SmartPackViewport';
import { loadDraftFromSession } from './draftRecovery';
import { getEffectiveOperationalContainers } from './operationalContainers';
import {
  OPERATIONAL_SNAPSHOT_KEY,
  resolvePlanPlanningInputs,
} from './plannerBridge';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import { getDraftRevision, useSmartPackStore } from './store';
import type { LoadingPlanCandidate, LoadingUnit, SolvedContainer } from './types';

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

function makePlan(
  id: string,
  orderId: string,
  unitId: string,
  posXMm: number,
): LoadingPlanCandidate {
  return {
    id,
    planNo: `PLAN-${id}`,
    taskNo: `TASK-${id}`,
    brandCode: 'GAC_AION',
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
    createdAt: '2026-12-17T00:00:00Z',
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
            posXMm,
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
          cogXMm: posXMm + 600,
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

function makeContainers(plan: LoadingPlanCandidate): SolvedContainer[] {
  return plan.containers;
}

describe('native 3D viewport read-only propagation (R7-P0-8)', () => {
  beforeEach(() => {
    useStore.setState({ ui: { ...useStore.getState().ui, drag: null } });
  });

  it('maps preview mode and request edit locks to read-only while leaving editable drafts interactive', () => {
    expect(resolveSmartPackViewportReadOnly('preview')).toBe(true);
    expect(resolveSmartPackViewportReadOnly('preview', false)).toBe(true);
    expect(resolveSmartPackViewportReadOnly('edit', true)).toBe(true);
    expect(resolveSmartPackViewportReadOnly('edit')).toBe(false);
    expect(resolveSmartPackViewportReadOnly('edit', false)).toBe(false);
  });

  it('blocks native drag start, ghost updates and placement commits, and cancels an in-flight drag on lock', () => {
    // Editable idle press: may promote into a drag and commit on release.
    expect(resolveNativeDragGate({ readOnly: false, draggable: true, started: false })).toEqual({
      canStart: true,
      canUpdate: false,
      canCommit: true,
      cancelInFlight: false,
    });
    // Editable active drag: may keep publishing ghosts and commit.
    expect(resolveNativeDragGate({ readOnly: false, draggable: true, started: true })).toEqual({
      canStart: false,
      canUpdate: true,
      canCommit: true,
      cancelInFlight: false,
    });
    // Preview / request lock: no drag may start or commit.
    expect(resolveNativeDragGate({ readOnly: true, draggable: false, started: false })).toEqual({
      canStart: false,
      canUpdate: false,
      canCommit: false,
      cancelInFlight: false,
    });
    // Lock activated mid-drag: frames stop updating, release cannot commit, and the drag cancels.
    expect(resolveNativeDragGate({ readOnly: true, draggable: true, started: true })).toEqual({
      canStart: false,
      canUpdate: false,
      canCommit: false,
      cancelInFlight: true,
    });
  });

  it('clears a drag ghost held in the native store when the read-only lock activates', () => {
    const unit = makeUnit('unit-lock', 'ord-lock', 'ORD-LOCK');
    useStore.getState().setDrag({
      unitId: `${unit.id}#0`,
      ghost: { unitId: `${unit.id}#0`, vehicleId: 'veh', pos: { x: 1, y: 0, z: 0 }, orient: 0 },
      valid: true,
      reasons: [],
      origin: null,
    });
    expect(useStore.getState().ui.drag).not.toBeNull();
    expect(clearNativeDragGhost()).toBe(true);
    expect(useStore.getState().ui.drag).toBeNull();
    expect(clearNativeDragGhost()).toBe(false);
  });

  it('re-pushes the frozen plan into the native viewport even when the SmartPack signature is unchanged', () => {
    const base = {
      draftMatchesPlan: true,
      isReadOnly: false,
      sourceSignature: 'sig-1',
      lastPushedSignature: 'sig-1',
      nativePlanId: 'plan-lock',
      planId: 'plan-lock',
    };
    expect(shouldPushSmartPackPlanToNative(base)).toBe(false);
    // Read-only preview / request lock always resyncs the authoritative layout.
    expect(shouldPushSmartPackPlanToNative({ ...base, isReadOnly: true })).toBe(true);
    expect(shouldPushSmartPackPlanToNative({ ...base, sourceSignature: 'sig-2' })).toBe(true);
    expect(shouldPushSmartPackPlanToNative({ ...base, nativePlanId: 'plan-other' })).toBe(true);
    expect(shouldPushSmartPackPlanToNative({ ...base, draftMatchesPlan: false, isReadOnly: true })).toBe(false);
  });

  it('restores the frozen layout in the native store when entering preview after a diverged viewport', () => {
    const orderId = 'ord-lock';
    const unit = makeUnit('unit-lock', orderId, 'ORD-LOCK');
    const plan = makePlan('plan-lock', orderId, unit.id, 1000);
    const containers = makeContainers(plan);
    const nativeId = `${unit.id}#0`;

    const syncedEdit = syncSmartPackPlanToNativeStore({
      mode: 'edit',
      plan,
      containers,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unit],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      activeContainerId: plan.containers[0].id,
    });
    expect(syncedEdit).toBe(true);
    expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1, 3);

    // Simulate a diverged native placement (e.g. a stray drag before the lock took effect).
    useStore.getState().moveUnit(nativeId, { x: 2.5, y: 0.676, z: 0 });
    expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(2.5, 3);

    // Entering preview/read-only forces a re-push of the frozen SmartPack layout.
    expect(
      shouldPushSmartPackPlanToNative({
        draftMatchesPlan: true,
        isReadOnly: true,
        sourceSignature: 'sig-frozen',
        lastPushedSignature: 'sig-frozen',
        nativePlanId: useStore.getState().plan.id,
        planId: plan.id,
      }),
    ).toBe(true);
    const syncedPreview = syncSmartPackPlanToNativeStore({
      mode: 'preview',
      plan,
      containers,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unit],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      activeContainerId: plan.containers[0].id,
    });
    expect(syncedPreview).toBe(true);
    expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1, 3);
    expect(useStore.getState().past).toHaveLength(0);
  });
});

function nextRenderSignature(params: {
  plan: LoadingPlanCandidate;
  containers: SolvedContainer[];
  unit: LoadingUnit;
  containerSpecs?: typeof SEED_CONTAINERS;
}) {
  const effectiveContainers = getEffectiveOperationalContainers(params.containers);
  const containerSpecs = params.containerSpecs ?? SEED_CONTAINERS;
  const resolvedInputs = resolvePlanPlanningInputs({
    plan: params.plan,
    containers: effectiveContainers,
    containerSpecs,
    allUnits: [params.unit],
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
  });
  return {
    resolvedInputs,
    sourceSignature: formatSmartPackSourceSignature({
      plan: params.plan,
      resolvedInputs,
      containers: effectiveContainers,
    }),
  };
}

function spyOnReplacePlan(): {
  calls: Array<{ keepHistory?: boolean }>;
  restore: () => void;
} {
  const original = useStore.getState().replacePlan;
  const calls: Array<{ keepHistory?: boolean }> = [];
  useStore.setState({
    replacePlan: (plan, opts) => {
      calls.push({ keepHistory: opts?.keepHistory });
      original(plan, opts);
    },
  });
  return {
    calls,
    restore: () => useStore.setState({ replacePlan: original }),
  };
}

describe('native edit write-back signature parity (review-13 P1 #13-1)', () => {
  beforeEach(() => {
    useStore.getState().resetSession();
  });

  it('keeps a single undo step, preserves redo and pushes no redundant replacePlan after a native 3D edit', () => {
    const orderId = 'ord-native-edit';
    const unit = makeUnit('unit-native-edit', orderId, 'ORD-NATIVE-EDIT');
    const plan = makePlan('plan-native-edit', orderId, unit.id, 1000);
    const nativeId = `${unit.id}#0`;
    const sourceInputs = {
      plan,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unit],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    };
    const containers = getEffectiveOperationalContainers(plan.containers);

    // Initial SmartPack -> native sync establishes the baseline signature.
    const initialPush = pushSmartPackPlanToNativeIfNeeded({
      draftMatchesPlan: true,
      isReadOnly: false,
      mode: 'edit',
      ...sourceInputs,
      containers,
      lastPushedSignature: '',
      activeContainerId: plan.containers[0].id,
      draftPlanId: plan.id,
    });
    expect(initialPush.pushed).toBe(true);
    expect(initialPush.sourceSignature).toBe(
      buildSmartPackSourceSignature({ ...sourceInputs, containers }),
    );
    expect(useStore.getState().plan.id).toBe(plan.id);
    expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1, 3);
    expect(useStore.getState().past).toHaveLength(0);
    expect(useStore.getState().future).toHaveLength(0);

    const replace = spyOnReplacePlan();
    try {
      // 1) A real native 3D edit: exactly one undo step; redo starts empty.
      useStore.getState().moveUnit(nativeId, { x: 1.5, y: 0.676, z: 0 });
      expect(useStore.getState().past).toHaveLength(1);
      expect(useStore.getState().future).toHaveLength(0);
      const editedPlan = useStore.getState().plan;

      // 2) Native subscription write-back (the same helper SmartPackViewport calls).
      const writeBack = resolveNativeEditWriteBack({
        ...sourceInputs,
        plannerPlan: editedPlan,
        prevContainers: containers,
        orders: [],
        oceanRules: SEED_OCEAN_RULES,
      });
      expect(writeBack.containers[0].placements[0].posXMm).toBe(1500);

      // 3) Next render: the viewport memo recomputes from the written-back containers.
      const editRender = nextRenderSignature({ plan, containers: writeBack.containers, unit });
      expect(writeBack.sourceSignature).toBe(editRender.sourceSignature);

      // 4) Push effect: no redundant replacePlan, so the single real undo step stays.
      const afterEdit = pushSmartPackPlanToNativeIfNeeded({
        draftMatchesPlan: true,
        isReadOnly: false,
        mode: 'edit',
        ...sourceInputs,
        containers: writeBack.containers,
        resolvedInputs: editRender.resolvedInputs,
        sourceSignature: editRender.sourceSignature,
        lastPushedSignature: writeBack.sourceSignature,
        activeContainerId: plan.containers[0].id,
        draftPlanId: plan.id,
      });
      expect(afterEdit.pushed).toBe(false);
      expect(replace.calls).toHaveLength(0);
      expect(useStore.getState().past).toHaveLength(1);
      expect(useStore.getState().past[0].placements[nativeId]?.pos.x).toBeCloseTo(1, 3);
      expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1.5, 3);
      expect(useStore.getState().future).toHaveLength(0);

      // 5) Native undo moves the edited plan onto redo and changes placements.
      useStore.getState().undo();
      expect(useStore.getState().past).toHaveLength(0);
      expect(useStore.getState().future).toHaveLength(1);
      expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1, 3);

      const undoWriteBack = resolveNativeEditWriteBack({
        ...sourceInputs,
        plannerPlan: useStore.getState().plan,
        prevContainers: writeBack.containers,
        orders: [],
        oceanRules: SEED_OCEAN_RULES,
      });
      expect(undoWriteBack.sourceSignature).toBe(initialPush.sourceSignature);
      const undoRender = nextRenderSignature({ plan, containers: undoWriteBack.containers, unit });
      expect(undoWriteBack.sourceSignature).toBe(undoRender.sourceSignature);

      // The post-undo write-back must not clear the redo stack via replacePlan.
      const afterUndo = pushSmartPackPlanToNativeIfNeeded({
        draftMatchesPlan: true,
        isReadOnly: false,
        mode: 'edit',
        ...sourceInputs,
        containers: undoWriteBack.containers,
        resolvedInputs: undoRender.resolvedInputs,
        sourceSignature: undoRender.sourceSignature,
        lastPushedSignature: undoWriteBack.sourceSignature,
        activeContainerId: plan.containers[0].id,
        draftPlanId: plan.id,
      });
      expect(afterUndo.pushed).toBe(false);
      expect(replace.calls).toHaveLength(0);
      expect(useStore.getState().past).toHaveLength(0);
      expect(useStore.getState().future).toHaveLength(1);
      expect(useStore.getState().future[0].placements[nativeId]?.pos.x).toBeCloseTo(1.5, 3);

      // 6) Redo still restores the edit, and its write-back is also push-free.
      useStore.getState().redo();
      expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1.5, 3);
      expect(useStore.getState().past).toHaveLength(1);
      expect(useStore.getState().future).toHaveLength(0);

      const redoWriteBack = resolveNativeEditWriteBack({
        ...sourceInputs,
        plannerPlan: useStore.getState().plan,
        prevContainers: undoWriteBack.containers,
        orders: [],
        oceanRules: SEED_OCEAN_RULES,
      });
      expect(redoWriteBack.sourceSignature).toBe(writeBack.sourceSignature);
      const redoRender = nextRenderSignature({ plan, containers: redoWriteBack.containers, unit });
      expect(redoWriteBack.sourceSignature).toBe(redoRender.sourceSignature);
      const afterRedo = pushSmartPackPlanToNativeIfNeeded({
        draftMatchesPlan: true,
        isReadOnly: false,
        mode: 'edit',
        ...sourceInputs,
        containers: redoWriteBack.containers,
        resolvedInputs: redoRender.resolvedInputs,
        sourceSignature: redoRender.sourceSignature,
        lastPushedSignature: redoWriteBack.sourceSignature,
        activeContainerId: plan.containers[0].id,
        draftPlanId: plan.id,
      });
      expect(afterRedo.pushed).toBe(false);
      expect(replace.calls).toHaveLength(0);
      expect(useStore.getState().past).toHaveLength(1);
    } finally {
      replace.restore();
    }
  });

  it('still pushes SmartPack-side edits to the native viewport and keeps R7-P0-3 signature fields sensitive', () => {
    const orderId = 'ord-sp-edit';
    const unit = makeUnit('unit-sp-edit', orderId, 'ORD-SP-EDIT');
    const plan = makePlan('plan-sp-edit', orderId, unit.id, 1000);
    const nativeId = `${unit.id}#0`;
    const base = {
      plan,
      containerSpecs: SEED_CONTAINERS,
      allUnits: [unit],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    };

    const initial = pushSmartPackPlanToNativeIfNeeded({
      draftMatchesPlan: true,
      isReadOnly: false,
      mode: 'edit',
      ...base,
      containers: plan.containers,
      lastPushedSignature: '',
      activeContainerId: plan.containers[0].id,
      draftPlanId: plan.id,
    });
    expect(initial.pushed).toBe(true);
    expect(useStore.getState().past).toHaveLength(0);

    // SmartPack-side drag: the draft moves, so the canonical signature changes and pushes.
    const movedContainers = JSON.parse(JSON.stringify(plan.containers)) as SolvedContainer[];
    movedContainers[0].placements[0].posXMm = 1300;
    const movedRender = nextRenderSignature({ plan, containers: movedContainers, unit });
    expect(movedRender.sourceSignature).not.toBe(initial.lastPushedSignature);

    const pushed = pushSmartPackPlanToNativeIfNeeded({
      draftMatchesPlan: true,
      isReadOnly: false,
      mode: 'edit',
      ...base,
      containers: movedContainers,
      resolvedInputs: movedRender.resolvedInputs,
      sourceSignature: movedRender.sourceSignature,
      lastPushedSignature: initial.lastPushedSignature,
      activeContainerId: plan.containers[0].id,
      draftPlanId: plan.id,
    });
    expect(pushed.pushed).toBe(true);
    expect(pushed.lastPushedSignature).toBe(movedRender.sourceSignature);
    expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1.3, 3);
    expect(useStore.getState().past).toHaveLength(1);

    // Re-running the push with the same SmartPack state is a no-op.
    const repeat = pushSmartPackPlanToNativeIfNeeded({
      draftMatchesPlan: true,
      isReadOnly: false,
      mode: 'edit',
      ...base,
      containers: movedContainers,
      resolvedInputs: movedRender.resolvedInputs,
      sourceSignature: movedRender.sourceSignature,
      lastPushedSignature: pushed.lastPushedSignature,
      activeContainerId: plan.containers[0].id,
      draftPlanId: plan.id,
    });
    expect(repeat.pushed).toBe(false);
    expect(useStore.getState().past).toHaveLength(1);

    // R7-P0-3 fields still participate in the signature (a plan version bump triggers a push).
    const versionBumpedSignature = buildSmartPackSourceSignature({
      ...base,
      plan: { ...plan, version: 2 },
      containers: movedContainers,
    });
    expect(versionBumpedSignature).not.toBe(movedRender.sourceSignature);
    expect(
      shouldPushSmartPackPlanToNative({
        draftMatchesPlan: true,
        isReadOnly: false,
        sourceSignature: versionBumpedSignature,
        lastPushedSignature: pushed.lastPushedSignature,
        nativePlanId: useStore.getState().plan.id,
        planId: plan.id,
      }),
    ).toBe(true);
  });

  it('produces identical signatures for a frozen operational plan on the write-back and next-render paths', () => {
    const orderId = 'ord-frozen-edit';
    const unit = makeUnit('unit-frozen-edit', orderId, 'ORD-FROZEN-EDIT');
    const basePlan = makePlan('plan-frozen-edit', orderId, unit.id, 1000);
    const frozenPlan: LoadingPlanCandidate = {
      ...basePlan,
      planStatus: 'SELECTED',
      version: 3,
      strategySnapshot: {
        ...(basePlan.strategySnapshot ?? DEFAULT_STRATEGY),
        [OPERATIONAL_SNAPSHOT_KEY]: {
          schemaVersion: 1,
          containerSpecs: SEED_CONTAINERS,
          loadingRule: SEED_LOADING_RULE,
          repackConfig: SEED_REPACK_CONFIG,
          units: [unit],
        },
      } as LoadingPlanCandidate['strategySnapshot'],
    };
    // Live master specs differ from the frozen snapshot; the frozen snapshot must win.
    const liveSpecs = SEED_CONTAINERS.map((spec) =>
      spec.code === '40HQ' ? { ...spec, innerLengthMm: spec.innerLengthMm - 500 } : spec,
    );
    const sourceInputs = {
      plan: frozenPlan,
      containerSpecs: liveSpecs,
      allUnits: [unit],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    };
    const containers = getEffectiveOperationalContainers(frozenPlan.containers);

    const initial = pushSmartPackPlanToNativeIfNeeded({
      draftMatchesPlan: true,
      isReadOnly: false,
      mode: 'edit',
      ...sourceInputs,
      containers,
      lastPushedSignature: '',
      activeContainerId: frozenPlan.containers[0].id,
      draftPlanId: frozenPlan.id,
    });
    expect(initial.pushed).toBe(true);
    expect(JSON.parse(initial.sourceSignature).frozenInput).toBe('snapshot');

    useStore.getState().moveUnit(`${unit.id}#0`, { x: 1.4, y: 0.676, z: 0 });
    const writeBack = resolveNativeEditWriteBack({
      ...sourceInputs,
      plannerPlan: useStore.getState().plan,
      prevContainers: containers,
      orders: [],
      oceanRules: SEED_OCEAN_RULES,
    });
    const renderResolved = resolvePlanPlanningInputs({
      plan: frozenPlan,
      containers: getEffectiveOperationalContainers(writeBack.containers),
      containerSpecs: liveSpecs,
      allUnits: [unit],
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
    });
    const renderSignature = formatSmartPackSourceSignature({
      plan: frozenPlan,
      resolvedInputs: renderResolved,
      containers: getEffectiveOperationalContainers(writeBack.containers),
    });
    expect(writeBack.sourceSignature).toBe(renderSignature);

    const replace = spyOnReplacePlan();
    try {
      const afterEdit = pushSmartPackPlanToNativeIfNeeded({
        draftMatchesPlan: true,
        isReadOnly: false,
        mode: 'edit',
        ...sourceInputs,
        containers: writeBack.containers,
        resolvedInputs: renderResolved,
        sourceSignature: renderSignature,
        lastPushedSignature: writeBack.sourceSignature,
        activeContainerId: frozenPlan.containers[0].id,
        draftPlanId: frozenPlan.id,
      });
      expect(afterEdit.pushed).toBe(false);
      expect(replace.calls).toHaveLength(0);
      expect(useStore.getState().past).toHaveLength(1);
    } finally {
      replace.restore();
    }
  });
});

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

function addSecondUnit(
  plan: LoadingPlanCandidate,
  unit: LoadingUnit,
  posXMm: number,
  posYMm: number,
): LoadingPlanCandidate {
  const [ctn] = plan.containers;
  const template = ctn.placements[0];
  return {
    ...plan,
    containers: [
      {
        ...ctn,
        unitCount: 2,
        cargoWeightKg: ctn.cargoWeightKg + unit.grossWeightKg,
        placements: [
          ...ctn.placements,
          {
            ...template,
            unitId: unit.id,
            unitCode: unit.unitCode,
            unitName: unit.unitName,
            posXMm,
            posYMm,
          },
        ],
      },
    ],
  };
}

const D1_SCOPE_KEY = 'org-d1:user-d1:LOAD_PLANNER:GAC_AION';

function setupDraftSession(plan: LoadingPlanCandidate, units: LoadingUnit[]): void {
  useStore.getState().resetSession();
  useSmartPackStore.getState().resetBusinessData();
  useSmartPackStore.setState({
    hydrated: true,
    currentUserId: 'user-d1',
    activeScopeKey: D1_SCOPE_KEY,
    hydratedScopeKey: D1_SCOPE_KEY,
    containers: SEED_CONTAINERS,
    units,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    oceanRules: SEED_OCEAN_RULES,
    orders: [],
    plans: [plan],
    activePlanId: plan.id,
    activeTaskNo: plan.taskNo,
  });
  useSmartPackStore.getState().openEditorForPlan(plan.id);
}

function pushPlanWithDraft(plan: LoadingPlanCandidate, units: LoadingUnit[]) {
  const draft = useSmartPackStore.getState().editorDraft;
  if (!draft) throw new Error('draft missing');
  return pushSmartPackPlanToNativeIfNeeded({
    draftMatchesPlan: true,
    isReadOnly: false,
    mode: 'edit',
    plan,
    containers: draft.containers,
    containerSpecs: SEED_CONTAINERS,
    allUnits: units,
    loadingRule: SEED_LOADING_RULE,
    repackConfig: SEED_REPACK_CONFIG,
    lastPushedSignature: '',
    activeContainerId: plan.containers[0].id,
    draftPlanId: plan.id,
  });
}

/**
 * Registers the same native-store subscription the SmartPackViewport effect builds, driving
 * the exported handler with the real native and SmartPack stores.
 */
function subscribeNativeEditSync(plan: LoadingPlanCandidate, units: LoadingUnit[]) {
  let cursor: NativeStoreSyncCursor = {
    placements: useStore.getState().plan.placements,
    selection: useStore.getState().ui.selection,
  };
  const writeBackSignatures: string[] = [];
  const unsub = useStore.subscribe((state) => {
    cursor = applyNativeStoreChangeToSmartPackDraft({
      state,
      cursor,
      isPushingFromSmartPack: false,
      plan,
      containerSpecs: SEED_CONTAINERS,
      allUnits: units,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      orders: [],
      oceanRules: SEED_OCEAN_RULES,
      onWriteBackSignature: (signature) => {
        writeBackSignatures.push(signature);
      },
    });
  });
  return { unsub, writeBackSignatures, getCursor: () => cursor };
}

describe('native 3D drag write-back into the SmartPack draft (D-1)', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  let memoryStorage: Storage;

  beforeEach(() => {
    memoryStorage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: memoryStorage };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useStore.getState().resetSession();
    useSmartPackStore.getState().resetBusinessData();
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('keeps the moved geometry when DragController fires moveUnit and select in the same event', () => {
    const orderId = 'ord-d1-drag';
    const unit = makeUnit('unit-d1-drag', orderId, 'ORD-D1-DRAG');
    const plan = makePlan('plan-d1-drag', orderId, unit.id, 1000);
    const nativeId = `${unit.id}#0`;
    setupDraftSession(plan, [unit]);
    pushPlanWithDraft(plan, [unit]);

    // The viewport's render closure still holds the pre-drag containers: React has not
    // re-rendered between moveUnit and select (both run synchronously in DragController.onUp).
    const staleRenderClosureContainers = useSmartPackStore.getState().editorDraft!.containers;
    expect(staleRenderClosureContainers[0].placements[0].posXMm).toBe(1000);
    expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1, 3);

    const sync = subscribeNativeEditSync(plan, [unit]);
    const replace = spyOnReplacePlan();
    try {
      // DragController.onUp: store.moveUnit(...) then store.select([unitId], 'replace').
      useStore.getState().moveUnit(nativeId, { x: 1.5, y: 0.676, z: 0 });
      useStore.getState().select([nativeId], 'replace');

      const draft = useSmartPackStore.getState().editorDraft!;
      // Core invariant: the selection follow-up must not clobber the moved geometry.
      expect(draft.containers[0].placements[0].posXMm).toBe(1500);
      expect(draft.containers[0].placements[0].posYMm).toBe(676);
      expect(draft.containers).not.toBe(staleRenderClosureContainers);
      expect(staleRenderClosureContainers[0].placements[0].posXMm).toBe(1000);
      expect(draft.dirty).toBe(true);
      expect(draft.selectedUnitId).toBe(unit.id);
      expect(getDraftRevision(draft)).toBe(1);
      expect(loadDraftFromSession('user-d1', plan.id, memoryStorage)?.containers[0].placements[0].posXMm).toBe(1500);

      // One real native edit -> one undo step; selection does not add history.
      expect(useStore.getState().past).toHaveLength(1);
      expect(useStore.getState().future).toHaveLength(0);
      expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1.5, 3);

      // The write-back produced the canonical render signature; the push effect is a no-op,
      // so no redundant replacePlan clears the undo/redo stacks.
      expect(sync.writeBackSignatures).toHaveLength(1);
      const editRender = nextRenderSignature({ plan, containers: draft.containers, unit });
      expect(sync.writeBackSignatures[0]).toBe(editRender.sourceSignature);
      const followUpPush = pushSmartPackPlanToNativeIfNeeded({
        draftMatchesPlan: true,
        isReadOnly: false,
        mode: 'edit',
        plan,
        containers: draft.containers,
        containerSpecs: SEED_CONTAINERS,
        allUnits: [unit],
        loadingRule: SEED_LOADING_RULE,
        repackConfig: SEED_REPACK_CONFIG,
        resolvedInputs: editRender.resolvedInputs,
        sourceSignature: editRender.sourceSignature,
        lastPushedSignature: sync.writeBackSignatures[0],
        activeContainerId: plan.containers[0].id,
        draftPlanId: plan.id,
      });
      expect(followUpPush.pushed).toBe(false);
      expect(replace.calls).toHaveLength(0);
      expect(useStore.getState().past).toHaveLength(1);
      expect(useStore.getState().future).toHaveLength(0);
    } finally {
      sync.unsub();
      replace.restore();
    }
  });

  it('saves a v2 whose layout differs from v1 after a native drag and preserves undo/redo', async () => {
    const orderId = 'ord-d1-save';
    const unit = makeUnit('unit-d1-save', orderId, 'ORD-D1-SAVE');
    const plan = makePlan('plan-d1-save', orderId, unit.id, 1000);
    const nativeId = `${unit.id}#0`;
    const unitIdOnly = unit.id;
    setupDraftSession(plan, [unit]);
    pushPlanWithDraft(plan, [unit]);

    const sync = subscribeNativeEditSync(plan, [unit]);
    try {
      useStore.getState().moveUnit(nativeId, { x: 1.5, y: 0.676, z: 0 });
      useStore.getState().select([nativeId], 'replace');
      expect(useSmartPackStore.getState().editorDraft!.dirty).toBe(true);

      const saveSpy = vi.spyOn(plansApi, 'saveDraft').mockImplementation(async (_planId, payload) => ({
        plan: {
          ...plan,
          version: 2,
          currentVersionNo: 2,
          containers: payload.containers,
        },
      }));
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
          updatedAt: '2026-12-19T00:00:00Z',
        },
      });
      vi.spyOn(ordersApi, 'list').mockResolvedValue({ orders: [], items: [], units: [] });
      vi.spyOn(plansApi, 'list').mockImplementation(async () => ({
        plans: [
          {
            ...plan,
            version: 2,
            currentVersionNo: 2,
            containers: useSmartPackStore.getState().editorDraft?.containers ?? plan.containers,
          },
        ],
      }));
      vi.spyOn(integrationApi, 'overview').mockResolvedValue({
        inboundLogs: [],
        outboundLogs: [],
        actualRecords: [],
      });

      await useSmartPackStore.getState().saveEditorDraft();

      expect(saveSpy).toHaveBeenCalledTimes(1);
      const [savedPlanId, payload] = saveSpy.mock.calls[0];
      expect(savedPlanId).toBe(plan.id);
      expect(payload.expectedVersion).toBe(1);
      // The saved payload carries the dragged layout, not the stale pre-drag containers.
      expect(payload.containers[0].placements[0].posXMm).toBe(1500);
      const v1Layout = plan.containers.map((c) =>
        c.placements.map((p) => [p.unitId, p.posXMm, p.posYMm, p.posZMm, p.rotated90]),
      );
      const v2Layout = payload.containers.map((c) =>
        c.placements.map((p) => [p.unitId, p.posXMm, p.posYMm, p.posZMm, p.rotated90]),
      );
      expect(v2Layout).toEqual([[[unitIdOnly, 1500, 676, 0, false]]]);
      expect(v2Layout).not.toEqual(v1Layout);
      expect(JSON.stringify(payload.containers)).not.toBe(JSON.stringify(plan.containers));

      const afterSave = useSmartPackStore.getState();
      expect(afterSave.editorDraft?.dirty).toBe(false);
      expect(afterSave.editorDraft?.baseVersion).toBe(2);
      expect(afterSave.editorDraft?.containers[0].placements[0].posXMm).toBe(1500);
      expect(afterSave.plans[0]?.version).toBe(2);
      expect(afterSave.plans[0]?.currentVersionNo).toBe(2);
      expect(loadDraftFromSession('user-d1', plan.id, memoryStorage)).toBeNull();

      // Native history stays intact: one edit -> past=1, future=0.
      expect(useStore.getState().past).toHaveLength(1);
      expect(useStore.getState().future).toHaveLength(0);

      // Undo restores the original position and keeps redo; the write-back does not push a
      // redundant replacePlan (which would clear the redo stack).
      const replace = spyOnReplacePlan();
      try {
        useStore.getState().undo();
        expect(useStore.getState().past).toHaveLength(0);
        expect(useStore.getState().future).toHaveLength(1);
        expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1, 3);
        expect(useSmartPackStore.getState().editorDraft?.containers[0].placements[0].posXMm).toBe(1000);

        const undoneRender = nextRenderSignature({
          plan,
          containers: useSmartPackStore.getState().editorDraft!.containers,
          unit,
        });
        const latestSignature =
          sync.writeBackSignatures[sync.writeBackSignatures.length - 1];
        expect(latestSignature).toBe(undoneRender.sourceSignature);
        const afterUndoPush = pushSmartPackPlanToNativeIfNeeded({
          draftMatchesPlan: true,
          isReadOnly: false,
          mode: 'edit',
          plan,
          containers: useSmartPackStore.getState().editorDraft!.containers,
          containerSpecs: SEED_CONTAINERS,
          allUnits: [unit],
          loadingRule: SEED_LOADING_RULE,
          repackConfig: SEED_REPACK_CONFIG,
          resolvedInputs: undoneRender.resolvedInputs,
          sourceSignature: undoneRender.sourceSignature,
          lastPushedSignature: latestSignature,
          activeContainerId: plan.containers[0].id,
          draftPlanId: plan.id,
        });
        expect(afterUndoPush.pushed).toBe(false);
        expect(replace.calls).toHaveLength(0);
        expect(useStore.getState().future).toHaveLength(1);

        // Redo still replays the dragged position.
        useStore.getState().redo();
        expect(useStore.getState().plan.placements[nativeId]?.pos.x).toBeCloseTo(1.5, 3);
        expect(useStore.getState().past).toHaveLength(1);
        expect(useStore.getState().future).toHaveLength(0);
        expect(useSmartPackStore.getState().editorDraft?.containers[0].placements[0].posXMm).toBe(1500);
      } finally {
        replace.restore();
      }
    } finally {
      sync.unsub();
    }
  });

  it('selection-only changes never rewrite draft containers, dirty state or revision', () => {
    const orderId = 'ord-d1-select';
    const unit1 = makeUnit('unit-d1-sel-1', orderId, 'ORD-D1-SEL');
    const unit2 = makeUnit('unit-d1-sel-2', orderId, 'ORD-D1-SEL');
    const plan = addSecondUnit(makePlan('plan-d1-select', orderId, unit1.id, 1000), unit2, 2000, 676);
    setupDraftSession(plan, [unit1, unit2]);
    pushPlanWithDraft(plan, [unit1, unit2]);

    const draftBefore = useSmartPackStore.getState().editorDraft!;
    const containersBefore = draftBefore.containers;
    const snapshotBefore = JSON.stringify(containersBefore);
    expect(draftBefore.dirty).toBe(false);
    expect(getDraftRevision(draftBefore)).toBe(0);
    expect(draftBefore.selectedUnitId).toBe(unit1.id);

    const sync = subscribeNativeEditSync(plan, [unit1, unit2]);
    try {
      useStore.getState().select([`${unit2.id}#0`], 'replace');

      const draftAfter = useSmartPackStore.getState().editorDraft!;
      // Same container reference and bytes: selection must not touch geometry.
      expect(draftAfter.containers).toBe(containersBefore);
      expect(JSON.stringify(draftAfter.containers)).toBe(snapshotBefore);
      expect(draftAfter.containers[0].placements.map((p) => p.posXMm)).toEqual([1000, 2000]);
      expect(draftAfter.dirty).toBe(false);
      expect(getDraftRevision(draftAfter)).toBe(0);
      expect(draftAfter.selectedUnitId).toBe(unit2.id);
      expect(useStore.getState().past).toHaveLength(0);
      expect(useStore.getState().future).toHaveLength(0);
      expect(sync.writeBackSignatures).toHaveLength(0);
      expect(loadDraftFromSession('user-d1', plan.id, memoryStorage)).toBeNull();
    } finally {
      sync.unsub();
    }
  });
});

