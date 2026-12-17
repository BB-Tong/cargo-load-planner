import { Forklift, Redo2, RotateCw, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { lineIdOfUnit } from '../../domain/geometry';
import { t } from '../../i18n';
import { Viewport } from '../../scene/Viewport';
import { useStore, type ViewMode } from '../../state/store';
import { Button, IconButton } from '../../ui/common/Button';
import { SegmentedControl } from '../../ui/common/fields';
import { PlanView } from '../../ui/shell/PlanView';
import { SimulationPanel } from '../../ui/shell/SimulationPanel';
import { useLoadSimulation } from '../../ui/shell/navigation';
import { reevaluateContainersWithOceanRules, validateUnitMove } from '../engine';
import { getEffectiveOperationalContainers } from '../operationalContainers';
import { extractDraftFromPlannerPlan, resolvePlanPlanningInputs, smartpackToPlannerPlan } from '../plannerBridge';
import { useSmartPackStore } from '../store';
import type {
  ContainerTypeSpec,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingUnit,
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
    syncDraftFromPlanner,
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

  // Signature of SmartPack state pushed into native store
  const sourceSignature = useMemo(
    () =>
      JSON.stringify({
        planId: plan.id,
        planStatus: plan.planStatus,
        planVersion: plan.version ?? null,
        frozenInput: resolvedInputs.frozen
          ? resolvedInputs.operationalSnapshot
            ? 'snapshot'
            : 'legacy-synthesized'
          : 'live',
        specs: resolvedInputs.containerSpecs.map((s) => [
          s.code,
          s.innerLengthMm,
          s.innerWidthMm,
          s.innerHeightMm,
          s.doorWidthMm,
          s.doorHeightMm,
        ]),
        units: resolvedInputs.allUnits.map((u) => [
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
      }),
    [plan.id, plan.planStatus, plan.version, resolvedInputs, effectiveContainers],
  );

  // Push SmartPack plan -> native cargo-load-planner store whenever SmartPack changes
  useEffect(() => {
    if (!draftMatchesPlan) {
      lastPushedSignature.current = '';
      return;
    }
    if (
      !shouldPushSmartPackPlanToNative({
        draftMatchesPlan,
        isReadOnly,
        sourceSignature,
        lastPushedSignature: lastPushedSignature.current,
        nativePlanId: useStore.getState().plan.id,
        planId: plan.id,
      })
    ) {
      return;
    }
    lastPushedSignature.current = sourceSignature;
    pushingFromSmartPack.current = true;

    syncSmartPackPlanToNativeStore({
      mode: isReadOnly ? 'preview' : mode,
      plan,
      containers: effectiveContainers,
      containerSpecs: resolvedInputs.containerSpecs,
      allUnits: resolvedInputs.allUnits,
      loadingRule: resolvedInputs.loadingRule,
      repackConfig: resolvedInputs.repackConfig,
      activeContainerId,
      draftPlanId: editorDraft?.planId ?? null,
    });

    queueMicrotask(() => {
      pushingFromSmartPack.current = false;
    });
  }, [
    draftMatchesPlan,
    sourceSignature,
    plan,
    effectiveContainers,
    resolvedInputs,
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
    let prevPlacements = useStore.getState().plan.placements;
    let prevSel = useStore.getState().ui.selection;

    const unsub = useStore.subscribe((state) => {
      if (pushingFromSmartPack.current || state.plan.id !== plan.id) {
        prevPlacements = state.plan.placements;
        prevSel = state.ui.selection;
        return;
      }
      const sp = useSmartPackStore.getState();
      if (
        !sp.hydrated ||
        !sp.activeScopeKey ||
        sp.hydratedScopeKey !== sp.activeScopeKey ||
        sp.editorDraft?.planId !== plan.id
      ) {
        prevPlacements = state.plan.placements;
        prevSel = state.ui.selection;
        return;
      }

      const selChanged = state.ui.selection !== prevSel;
      const placementsChanged = state.plan.placements !== prevPlacements;
      prevSel = state.ui.selection;
      prevPlacements = state.plan.placements;

      const selectedId = state.ui.selection[0] ? lineIdOfUnit(state.ui.selection[0]) : null;

      if (placementsChanged) {
        const extracted = extractDraftFromPlannerPlan({
          plannerPlan: state.plan,
          prevContainers: effectiveContainers,
          containerSpecs,
          allUnits: units,
          loadingRule,
          repackConfig,
          strategySnapshot: plan.strategySnapshot,
        });
        const reevaluatedContainers = annotatePhysicalValidation(
          reevaluateContainersWithOceanRules({
            containers: extracted.containers,
            containerSpecs,
            orders,
            oceanRules,
            loadingRule,
            repackConfig,
            fallbackDestCountry: plan.destCountry,
            strategySnapshot: plan.strategySnapshot,
          }),
          containerSpecs,
          loadingRule,
          repackConfig,
          plan.strategySnapshot,
        );
        // Update signature so our own write doesn't trigger a redundant replacePlan loop
        lastPushedSignature.current = JSON.stringify({
          planId: plan.id,
          ctns: reevaluatedContainers.map((c) => ({
            id: c.id,
            code: c.containerCode,
            pls: c.placements.map((p) => [p.unitId, p.posXMm, p.posYMm, p.posZMm, p.rotated90]),
          })),
        });
        syncDraftFromPlanner(reevaluatedContainers, extracted.removedUnits, selectedId, plan.id);
      } else if (selChanged) {
        syncDraftFromPlanner(effectiveContainers, null, selectedId, plan.id);
      }
    });

    return unsub;
  }, [isReadOnly, draftMatchesPlan, plan.id, plan.destCountry, effectiveContainers, containerSpecs, orders, units, loadingRule, repackConfig, oceanRules, syncDraftFromPlanner]);

  const viewOptions: { value: ViewMode; label: string }[] = [
    { value: '3d', label: '3D 视图' },
    { value: 'side', label: '侧视图' },
    { value: 'top', label: '俯视图' },
    { value: 'plan', label: '2D 平面图' },
  ];

  const placedSel = nativeSelection.filter((id) => Boolean(useStore.getState().plan.placements[id]));

  return (
    <div className="flex flex-col gap-2">
      {/* Native-styled Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<ViewMode>
            size="sm"
            label="视图切换"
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
            {animMode !== 'idle' ? '退出装柜仿真' : '叉车装柜仿真'}
          </Button>
        </div>

        {!isReadOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            <IconButton label="撤销 (Ctrl+Z)" size="sm" variant="secondary" disabled={pastLen === 0} onClick={nativeUndo}>
              <Undo2 className="h-3.5 w-3.5" />
            </IconButton>
            <IconButton label="重做 (Ctrl+Y)" size="sm" variant="secondary" disabled={futureLen === 0} onClick={nativeRedo}>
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
                  旋转 90° (R)
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => nativeUnplace(placedSel)}
                >
                  移至月台 (Del)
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
              正在同步当前方案 3D 视口…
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
