import { Forklift, Redo2, RotateCw, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { lineIdOfUnit } from '../../domain/geometry';
import type { Plan } from '../../domain/types';
import { t, useI18n } from '../../i18n';
import { Viewport } from '../../scene/Viewport';
import { useStore, type ViewMode } from '../../state/store';
import { Button, IconButton } from '../../ui/common/Button';
import { SegmentedControl } from '../../ui/common/fields';
import { PlanView } from '../../ui/shell/PlanView';
import { SimulationPanel } from '../../ui/shell/SimulationPanel';
import { useLoadSimulation } from '../../ui/shell/navigation';
import { reevaluateContainersWithOceanRules, validateUnitMove } from '../engine';
import { getEffectiveOperationalContainers } from '../operationalContainers';
import {
  extractDraftFromPlannerPlan,
  resolvePlanPlanningInputs,
  smartpackToPlannerPlan,
  type ResolvedPlanPlanningInputs,
} from '../plannerBridge';
import { useSmartPackStore } from '../store';
import type {
  ContainerTypeSpec,
  KdOrder,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingUnit,
  OceanDestRule,
  RepackConfig,
  SolvedContainer,
} from '../types';

export function areContainersMatchedToPlan(
  planId: string,
  containers: SolvedContainer[],
  draftPlanId?: string | null,
): boolean {
  if (!planId) return false;
  if (draftPlanId !== undefined && draftPlanId !== planId) return false;
  return containers.every((c) => c.planId === planId);
}

/**
 * R7-P0-8: preview mode and an explicit request edit lock both put the native 3D viewport into
 * read-only mode; only an editable draft without an in-flight lock may mutate placements.
 */
export function resolveSmartPackViewportReadOnly(
  mode: 'preview' | 'edit',
  readOnly?: boolean,
): boolean {
  return mode !== 'edit' || readOnly === true;
}

/**
 * R7-P0-8: a read-only viewport always re-pushes the authoritative SmartPack layout into the
 * native store (even when the SmartPack signature is unchanged) so a request lock or preview
 * cannot keep a diverged 3D layout instead of the frozen plan.
 */
export function shouldPushSmartPackPlanToNative(params: {
  draftMatchesPlan: boolean;
  isReadOnly: boolean;
  sourceSignature: string;
  lastPushedSignature: string;
  nativePlanId: string;
  planId: string;
}): boolean {
  if (!params.draftMatchesPlan) return false;
  if (params.isReadOnly) return true;
  return params.sourceSignature !== params.lastPushedSignature || params.nativePlanId !== params.planId;
}

export type SmartPackSignaturePlan = Pick<
  LoadingPlanCandidate,
  'id' | 'planStatus' | 'version' | 'strategySnapshot'
>;

export interface SmartPackSourceSignatureParams {
  plan: SmartPackSignaturePlan;
  containers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
}

/**
 * Single formatter for the SmartPack -> native signature. Both the render-side
 * `sourceSignature` and the native-edit write-back in the subscription callback must build
 * their signature through this helper (directly or via `buildSmartPackSourceSignature`);
 * hand-rolling a second shape makes the two sides never compare equal and triggers a
 * redundant `replacePlan` after every native 3D edit (review-13 P1 #13-1).
 */
export function formatSmartPackSourceSignature(params: {
  plan: SmartPackSignaturePlan;
  resolvedInputs: ResolvedPlanPlanningInputs;
  containers: SolvedContainer[];
}): string {
  const effectiveContainers = getEffectiveOperationalContainers(params.containers);
  return JSON.stringify({
    planId: params.plan.id,
    planStatus: params.plan.planStatus,
    planVersion: params.plan.version ?? null,
    frozenInput: params.resolvedInputs.frozen
      ? params.resolvedInputs.operationalSnapshot
        ? 'snapshot'
        : 'legacy-synthesized'
      : 'live',
    specs: params.resolvedInputs.containerSpecs.map((s) => [
      s.code,
      s.innerLengthMm,
      s.innerWidthMm,
      s.innerHeightMm,
      s.doorWidthMm,
      s.doorHeightMm,
    ]),
    units: params.resolvedInputs.allUnits.map((u) => [
      u.id,
      u.lengthMm,
      u.widthMm,
      u.heightMm,
      u.grossWeightKg,
    ]),
    ctns: effectiveContainers.map((c) => ({
      id: c.id,
      code: c.containerCode,
      pls: c.placements.map((p) => [p.unitId, p.posXMm, p.posYMm, p.posZMm, p.rotated90]),
    })),
  });
}

/**
 * Computes the canonical SmartPack -> native signature from raw plan inputs. Used by both
 * the render memo and the native-edit write-back so the two sides cannot drift apart.
 */
export function buildSmartPackSourceSignature(params: SmartPackSourceSignatureParams): string {
  const effectiveContainers = getEffectiveOperationalContainers(params.containers);
  const resolvedInputs = resolvePlanPlanningInputs({
    plan: params.plan,
    containers: effectiveContainers,
    containerSpecs: params.containerSpecs,
    allUnits: params.allUnits,
    loadingRule: params.loadingRule,
    repackConfig: params.repackConfig,
  });
  return formatSmartPackSourceSignature({
    plan: params.plan,
    resolvedInputs,
    containers: effectiveContainers,
  });
}

/**
 * Pushes the SmartPack layout into the native store only when the canonical signature (or
 * the native plan id, or the read-only lock) requires it. Returns the updated
 * `lastPushedSignature` so the caller can persist it without recomputing the signature.
 */
export function pushSmartPackPlanToNativeIfNeeded(params: {
  draftMatchesPlan: boolean;
  isReadOnly: boolean;
  mode: 'preview' | 'edit';
  plan: LoadingPlanCandidate;
  containers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  resolvedInputs?: ResolvedPlanPlanningInputs;
  sourceSignature?: string;
  lastPushedSignature: string;
  activeContainerId?: string;
  draftPlanId?: string | null;
}): { pushed: boolean; lastPushedSignature: string; sourceSignature: string } {
  const effectiveContainers = getEffectiveOperationalContainers(params.containers);
  const resolvedInputs =
    params.resolvedInputs ??
    resolvePlanPlanningInputs({
      plan: params.plan,
      containers: effectiveContainers,
      containerSpecs: params.containerSpecs,
      allUnits: params.allUnits,
      loadingRule: params.loadingRule,
      repackConfig: params.repackConfig,
    });
  const sourceSignature =
    params.sourceSignature ??
    formatSmartPackSourceSignature({
      plan: params.plan,
      resolvedInputs,
      containers: effectiveContainers,
    });
  if (
    !shouldPushSmartPackPlanToNative({
      draftMatchesPlan: params.draftMatchesPlan,
      isReadOnly: params.isReadOnly,
      sourceSignature,
      lastPushedSignature: params.lastPushedSignature,
      nativePlanId: useStore.getState().plan.id,
      planId: params.plan.id,
    })
  ) {
    return { pushed: false, lastPushedSignature: params.lastPushedSignature, sourceSignature };
  }
  const pushed = syncSmartPackPlanToNativeStore({
    mode: params.isReadOnly ? 'preview' : params.mode,
    plan: params.plan,
    containers: effectiveContainers,
    containerSpecs: resolvedInputs.containerSpecs,
    allUnits: resolvedInputs.allUnits,
    loadingRule: resolvedInputs.loadingRule,
    repackConfig: resolvedInputs.repackConfig,
    activeContainerId: params.activeContainerId,
    draftPlanId: params.draftPlanId ?? null,
  });
  return { pushed, lastPushedSignature: sourceSignature, sourceSignature };
}

export function syncSmartPackPlanToNativeStore(params: {
  mode: 'preview' | 'edit';
  plan: LoadingPlanCandidate;
  containers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  activeContainerId?: string;
  draftPlanId?: string | null;
}): boolean {
  if (!areContainersMatchedToPlan(params.plan.id, params.containers, params.draftPlanId)) {
    return false;
  }
  const nativeState = useStore.getState();
  const keepHistory = params.mode === 'edit' && nativeState.plan.id === params.plan.id;
  const plannerPlan = smartpackToPlannerPlan({
    plan: params.plan,
    containers: params.containers,
    containerSpecs: params.containerSpecs,
    allUnits: params.allUnits,
    loadingRule: params.loadingRule,
    repackConfig: params.repackConfig,
  });
  nativeState.replacePlan(plannerPlan, { keepHistory });
  if (params.activeContainerId) {
    nativeState.setActiveVehicle(params.activeContainerId);
  }
  return true;
}

/**
 * Attaches per-pallet physical validation findings to effective containers after a native
 * 3D edit (R5-P0-2). Container-level evaluateContainer checks alone cannot detect a pallet
 * left hanging after its supporting pallet moved away; keeping the same per-pallet
 * validateUnitMove verdict as the server makes print/step CSV gating read the same reason.
 */
export function annotatePhysicalValidation(
  containers: SolvedContainer[],
  containerSpecs: ContainerTypeSpec[],
  loadingRule: LoadingRuleConfig,
  repackConfig: RepackConfig,
  strategySnapshot: LoadingPlanCandidate['strategySnapshot'],
): SolvedContainer[] {
  return containers.map((container) => {
    if (container.status === 'VOIDED') return container;
    const spec = containerSpecs.find((cs) => cs.code === container.containerCode) ?? containerSpecs[0];
    if (!spec) return container;
    const reasons: string[] = [];
    for (const placement of container.placements) {
      const check = validateUnitMove(
        placement,
        container.placements,
        spec,
        loadingRule,
        repackConfig,
        strategySnapshot.crossPalletSupport,
      );
      if (!check.ok) {
        reasons.push(`${placement.unitCode}：${check.reasons.join('；')}`);
      }
    }
    const baseItems = container.checks.items.filter((item) => item.code !== 'PHYSICAL_VALIDATION');
    if (reasons.length === 0) {
      return { ...container, checks: { ...container.checks, items: baseItems } };
    }
    return {
      ...container,
      checks: {
        ...container.checks,
        items: [
          ...baseItems,
          {
            code: 'PHYSICAL_VALIDATION',
            label: t('sp.check.PHYSICAL_VALIDATION'),
            actualText: reasons.join('；'),
            thresholdText: t('sp.check.PHYSICAL_VALIDATION_THRESHOLD'),
            status: 'FAIL' as const,
          },
        ],
      },
    };
  });
}

/**
 * Applies a native 3D edit (drag, dock drop, rotate, Delete, Undo/Redo) back onto the
 * SmartPack draft and returns the canonical source signature of that write-back. The
 * signature is built with the same `buildSmartPackSourceSignature` the render memo uses,
 * so the follow-up push effect sees `sourceSignature === lastPushedSignature` and does not
 * issue a redundant `replacePlan` (which would duplicate an undo step and clear redo).
 */
export function resolveNativeEditWriteBack(params: {
  plan: LoadingPlanCandidate;
  plannerPlan: Plan;
  prevContainers: SolvedContainer[];
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  orders: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  oceanRules: OceanDestRule[];
}): {
  containers: SolvedContainer[];
  removedUnits: LoadingUnit[];
  sourceSignature: string;
} {
  const extracted = extractDraftFromPlannerPlan({
    plannerPlan: params.plannerPlan,
    prevContainers: getEffectiveOperationalContainers(params.prevContainers),
    containerSpecs: params.containerSpecs,
    allUnits: params.allUnits,
    loadingRule: params.loadingRule,
    repackConfig: params.repackConfig,
    strategySnapshot: params.plan.strategySnapshot,
  });
  const containers = annotatePhysicalValidation(
    reevaluateContainersWithOceanRules({
      containers: extracted.containers,
      containerSpecs: params.containerSpecs,
      orders: params.orders,
      oceanRules: params.oceanRules,
      loadingRule: params.loadingRule,
      repackConfig: params.repackConfig,
      fallbackDestCountry: params.plan.destCountry,
      strategySnapshot: params.plan.strategySnapshot,
    }),
    params.containerSpecs,
    params.loadingRule,
    params.repackConfig,
    params.plan.strategySnapshot,
  );
  const sourceSignature = buildSmartPackSourceSignature({
    plan: params.plan,
    containers,
    containerSpecs: params.containerSpecs,
    allUnits: params.allUnits,
    loadingRule: params.loadingRule,
    repackConfig: params.repackConfig,
  });
  return { containers, removedUnits: extracted.removedUnits, sourceSignature };
}

export interface NativeStoreSyncCursor {
  placements: Plan['placements'];
  selection: string[];
}

export interface NativeStoreSyncParams {
  state: { plan: Plan; ui: { selection: string[] } };
  cursor: NativeStoreSyncCursor;
  isPushingFromSmartPack: boolean;
  plan: LoadingPlanCandidate;
  containerSpecs: ContainerTypeSpec[];
  allUnits: LoadingUnit[];
  loadingRule: LoadingRuleConfig;
  repackConfig: RepackConfig;
  orders: Array<Pick<KdOrder, 'id' | 'destCountry' | 'shippingLine'>>;
  oceanRules: OceanDestRule[];
  onWriteBackSignature: (signature: string) => void;
}

/**
 * Applies a native store notification (3D drag, dock drop, rotate, Delete, Undo/Redo and
 * selection changes) onto the SmartPack draft (D-1).
 *
 * Two invariants:
 * - The write-back always starts from the latest `editorDraft.containers` rather than the
 *   viewport's render-closure containers: `DragController.onUp` calls `moveUnit` and then
 *   `select` synchronously in the same event, so a notification can run before React has
 *   re-rendered and handed the new containers to the effect. A stale closure used to clobber
 *   the freshly written-back geometry on the follow-up selection notification.
 * - A selection-only change never rewrites container geometry; it passes the current draft
 *   containers by reference so only `selectedUnitId` changes (dirty/revision untouched).
 */
export function applyNativeStoreChangeToSmartPackDraft(
  params: NativeStoreSyncParams,
): NativeStoreSyncCursor {
  const { state, cursor } = params;
  const nextCursor: NativeStoreSyncCursor = {
    placements: state.plan.placements,
    selection: state.ui.selection,
  };
  if (params.isPushingFromSmartPack || state.plan.id !== params.plan.id) {
    return nextCursor;
  }
  const sp = useSmartPackStore.getState();
  if (
    !sp.hydrated ||
    !sp.activeScopeKey ||
    sp.hydratedScopeKey !== sp.activeScopeKey ||
    sp.editorDraft?.planId !== params.plan.id
  ) {
    return nextCursor;
  }

  const selChanged = state.ui.selection !== cursor.selection;
  const placementsChanged = state.plan.placements !== cursor.placements;
  if (!selChanged && !placementsChanged) return nextCursor;

  const selectedId = state.ui.selection[0] ? lineIdOfUnit(state.ui.selection[0]) : null;
  const latestContainers = sp.editorDraft.containers;

  if (placementsChanged) {
    const writeBack = resolveNativeEditWriteBack({
      plan: params.plan,
      plannerPlan: state.plan,
      prevContainers: latestContainers,
      containerSpecs: params.containerSpecs,
      allUnits: params.allUnits,
      loadingRule: params.loadingRule,
      repackConfig: params.repackConfig,
      orders: params.orders,
      oceanRules: params.oceanRules,
    });
    // Update signature with the same canonical formatter the render memo uses so our
    // own write doesn't trigger a redundant replacePlan loop.
    params.onWriteBackSignature(writeBack.sourceSignature);
    useSmartPackStore
      .getState()
      .syncDraftFromPlanner(writeBack.containers, writeBack.removedUnits, selectedId, params.plan.id);
  } else if (selChanged) {
    useSmartPackStore.getState().syncDraftFromPlanner(latestContainers, null, selectedId, params.plan.id);
  }
  return nextCursor;
}

/**
 * Reuses the native cargo-load-planner 3D Viewport (realistic trucks/containers, warehouse dock,
 * procedural cargo archetypes, drag-and-drop ghosting, forklift loading animation & 2D PlanView).
 */
export function SmartPackViewport({
  mode,
  readOnly,
  kdMode = true,
  plan,
  containers,
  activeContainerId,
  selectedUnitId,
  heightClass = 'h-[480px]',
}: {
  mode: 'preview' | 'edit';
  readOnly?: boolean;
  kdMode?: boolean;
  plan: LoadingPlanCandidate;
  containers: SolvedContainer[];
  activeContainerId: string;
  selectedUnitId?: string | null;
  heightClass?: string;
}) {
  const { t } = useI18n();
  const isReadOnly = resolveSmartPackViewportReadOnly(mode, readOnly);
  const {
    hydrated,
    activeScopeKey,
    hydratedScopeKey,
    editorDraft,
    containers: containerSpecs,
    orders,
    units,
    loadingRule,
    repackConfig,
    oceanRules,
  } = useSmartPackStore();

  const nativePlanId = useStore((s) => s.plan.id);
  const nativeView = useStore((s) => s.ui.view);
  const setNativeView = useStore((s) => s.setView);
  const setNativeActiveVehicle = useStore((s) => s.setActiveVehicle);
  const nativeSelection = useStore((s) => s.ui.selection);
  const nativeSelect = useStore((s) => s.select);
  const nativeRotate = useStore((s) => s.rotateUnit);
  const nativeUnplace = useStore((s) => s.unplaceUnits);
  const nativeUndo = useStore((s) => s.undo);
  const nativeRedo = useStore((s) => s.redo);
  const pastLen = useStore((s) => s.past.length);
  const futureLen = useStore((s) => s.future.length);
  const animMode = useStore((s) => s.ui.animation.mode);
  const setAnimation = useStore((s) => s.setAnimation);
  const startLoadSim = useLoadSimulation();

  const effectiveContainers = useMemo(
    () => getEffectiveOperationalContainers(containers),
    [containers],
  );

  const pushingFromSmartPack = useRef(false);
  const lastPushedSignature = useRef('');
  // The native subscription effect is keyed on plan.id/plan.destCountry only; keep the
  // latest plan so the write-back signature always describes the same plan the render memo
  // will hash on the next render (including planStatus/version/frozen snapshot inputs).
  const latestPlanRef = useRef(plan);
  latestPlanRef.current = plan;

  const draftMatchesPlan =
    Boolean(hydrated && activeScopeKey && hydratedScopeKey === activeScopeKey) &&
    areContainersMatchedToPlan(plan.id, effectiveContainers, editorDraft?.planId ?? null);

  // R7-P0-3: selected operational plans must replay with the same frozen container specs
  // and pallet dimensions as print / step CSV; candidates keep the live master inputs.
  const resolvedInputs = useMemo(
    () =>
      resolvePlanPlanningInputs({
        plan,
        containers: effectiveContainers,
        containerSpecs,
        allUnits: units,
        loadingRule,
        repackConfig,
      }),
    [plan, effectiveContainers, containerSpecs, units, loadingRule, repackConfig],
  );

  // Signature of SmartPack state pushed into native store. The native-edit write-back
  // builds its signature through the same formatter (review-13 P1 #13-1).
  const sourceSignature = useMemo(
    () =>
      formatSmartPackSourceSignature({
        plan,
        resolvedInputs,
        containers: effectiveContainers,
      }),
    [plan.id, plan.planStatus, plan.version, resolvedInputs, effectiveContainers],
  );

  // Push SmartPack plan -> native cargo-load-planner store whenever SmartPack changes
  useEffect(() => {
    if (!draftMatchesPlan) {
      lastPushedSignature.current = '';
      return;
    }
    const outcome = pushSmartPackPlanToNativeIfNeeded({
      draftMatchesPlan,
      isReadOnly,
      mode,
      plan,
      containers: effectiveContainers,
      containerSpecs,
      allUnits: units,
      loadingRule,
      repackConfig,
      resolvedInputs,
      sourceSignature,
      lastPushedSignature: lastPushedSignature.current,
      activeContainerId,
      draftPlanId: editorDraft?.planId ?? null,
    });
    lastPushedSignature.current = outcome.lastPushedSignature;
    if (!outcome.pushed) return;
    pushingFromSmartPack.current = true;
    queueMicrotask(() => {
      pushingFromSmartPack.current = false;
    });
  }, [
    draftMatchesPlan,
    sourceSignature,
    plan,
    effectiveContainers,
    resolvedInputs,
    containerSpecs,
    units,
    loadingRule,
    repackConfig,
    mode,
    isReadOnly,
    activeContainerId,
    editorDraft?.planId,
  ]);

  // Keep active container synced when user switches container in left sidebar
  useEffect(() => {
    if (!draftMatchesPlan || useStore.getState().plan.id !== plan.id) return;
    if (activeContainerId && useStore.getState().ui.activeVehicleId !== activeContainerId) {
      setNativeActiveVehicle(activeContainerId);
    }
  }, [draftMatchesPlan, plan.id, activeContainerId, setNativeActiveVehicle]);

  // Sync SmartPack table selection -> native 3D selection
  useEffect(() => {
    if (isReadOnly || !draftMatchesPlan || useStore.getState().plan.id !== plan.id) return;
    const expected = selectedUnitId ? [`${selectedUnitId}#0`] : [];
    const cur = useStore.getState().ui.selection;
    if (cur[0] !== expected[0]) nativeSelect(expected);
  }, [selectedUnitId, isReadOnly, draftMatchesPlan, plan.id, nativeSelect]);

  // Subscribe to native store edits (3D drag, dock drop, R rotate, Delete, Undo/Redo) -> push back to SmartPack
  useEffect(() => {
    if (isReadOnly || !draftMatchesPlan) return;
    let cursor: NativeStoreSyncCursor = {
      placements: useStore.getState().plan.placements,
      selection: useStore.getState().ui.selection,
    };

    const unsub = useStore.subscribe((state) => {
      cursor = applyNativeStoreChangeToSmartPackDraft({
        state,
        cursor,
        isPushingFromSmartPack: pushingFromSmartPack.current,
        plan: latestPlanRef.current,
        containerSpecs,
        allUnits: units,
        loadingRule,
        repackConfig,
        orders,
        oceanRules,
        onWriteBackSignature: (signature) => {
          lastPushedSignature.current = signature;
        },
      });
    });

    return unsub;
  }, [isReadOnly, draftMatchesPlan, plan.id, plan.destCountry, containerSpecs, orders, units, loadingRule, repackConfig, oceanRules]);

  const viewOptions: { value: ViewMode; label: string }[] = [
    { value: '3d', label: t('sp.workbench.view3d') },
    { value: 'side', label: t('sp.workbench.viewSide') },
    { value: 'top', label: t('sp.workbench.viewTop') },
    { value: 'plan', label: t('sp.workbench.viewPlan') },
  ];

  const placedSel = nativeSelection.filter((id) => Boolean(useStore.getState().plan.placements[id]));

  return (
    <div className="flex flex-col gap-2">
      {/* Native-styled Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<ViewMode>
            size="sm"
            label={t('sp.workbench.viewSwitchLabel')}
            value={nativeView}
            onChange={setNativeView}
            options={viewOptions}
          />
          <Button
            size="sm"
            variant={animMode !== 'idle' ? 'primary' : 'secondary'}
            icon={<Forklift className="h-3.5 w-3.5" />}
            onClick={() => {
              if (animMode !== 'idle') setAnimation({ mode: 'idle', playing: false, step: 0 });
              else startLoadSim();
            }}
          >
            {animMode !== 'idle' ? t('sp.workbench.simExit') : t('sp.workbench.simStart')}
          </Button>
        </div>

        {!isReadOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            <IconButton label={t('sp.workbench.undoButton')} size="sm" variant="secondary" disabled={pastLen === 0} onClick={nativeUndo}>
              <Undo2 className="h-3.5 w-3.5" />
            </IconButton>
            <IconButton label={t('sp.workbench.redoButton')} size="sm" variant="secondary" disabled={futureLen === 0} onClick={nativeRedo}>
              <Redo2 className="h-3.5 w-3.5" />
            </IconButton>
            {placedSel.length > 0 && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RotateCw className="h-3.5 w-3.5" />}
                  onClick={() => nativeRotate(placedSel[0])}
                >
                  {t('sp.workbench.rotate90WithKey')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => nativeUnplace(placedSel)}
                >
                  {t('sp.workbench.moveToDockWithKey')}
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Native Viewport + Optional Simulation Panel */}
      <div className="flex flex-col gap-3 lg:flex-row">
        <div className={`relative w-full min-w-0 shrink-0 overflow-hidden rounded-card border border-line bg-card shadow-card lg:flex-1 ${heightClass}`}>
          {draftMatchesPlan && nativePlanId === plan.id ? (
            nativeView === 'plan' ? <PlanView /> : <Viewport kdMode={kdMode} readOnly={isReadOnly} />
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-muted">
              {t('sp.workbench.syncingViewport')}
            </div>
          )}
        </div>
        {animMode !== 'idle' && (
          <div className="w-full shrink-0 lg:w-80">
            <SimulationPanel />
          </div>
        )}
      </div>
    </div>
  );
}
