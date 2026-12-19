import { beforeEach, describe, expect, it } from 'vitest';
import { clearNativeDragGhost, resolveNativeDragGate } from '../scene/DragController';
import { useStore } from '../state/store';
import {
  buildSmartPackSourceSignature,
  formatSmartPackSourceSignature,
  pushSmartPackPlanToNativeIfNeeded,
  resolveNativeEditWriteBack,
  resolveSmartPackViewportReadOnly,
  shouldPushSmartPackPlanToNative,
  syncSmartPackPlanToNativeStore,
} from './components/SmartPackViewport';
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

