import { beforeEach, describe, expect, it } from 'vitest';
import { clearNativeDragGhost, resolveNativeDragGate } from '../scene/DragController';
import { useStore } from '../state/store';
import {
  resolveSmartPackViewportReadOnly,
  shouldPushSmartPackPlanToNative,
  syncSmartPackPlanToNativeStore,
} from './components/SmartPackViewport';
import {
  DEFAULT_STRATEGY,
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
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
