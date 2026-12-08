import { Forklift, Redo2, RotateCw, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { lineIdOfUnit } from '../../domain/geometry';
import { Viewport } from '../../scene/Viewport';
import { useStore, type ViewMode } from '../../state/store';
import { Button, IconButton } from '../../ui/common/Button';
import { SegmentedControl } from '../../ui/common/fields';
import { PlanView } from '../../ui/shell/PlanView';
import { SimulationPanel } from '../../ui/shell/SimulationPanel';
import { useLoadSimulation } from '../../ui/shell/navigation';
import { reevaluateContainersWithOceanRules } from '../engine';
import { extractDraftFromPlannerPlan, smartpackToPlannerPlan } from '../plannerBridge';
import { useSmartPackStore } from '../store';
import type { LoadingPlanCandidate, SolvedContainer } from '../types';

/**
 * Reuses the native cargo-load-planner 3D Viewport (realistic trucks/containers, warehouse dock,
 * procedural cargo archetypes, drag-and-drop ghosting, forklift loading animation & 2D PlanView).
 */
export function SmartPackViewport({
  mode,
  kdMode = true,
  plan,
  containers,
  activeContainerId,
  selectedUnitId,
  heightClass = 'h-[480px]',
}: {
  mode: 'preview' | 'edit';
  kdMode?: boolean;
  plan: LoadingPlanCandidate;
  containers: SolvedContainer[];
  activeContainerId: string;
  selectedUnitId?: string | null;
  heightClass?: string;
}) {
  const {
    containers: containerSpecs,
    orders,
    units,
    loadingRule,
    repackConfig,
    oceanRules,
    syncDraftFromPlanner,
  } = useSmartPackStore();

  const nativeView = useStore((s) => s.ui.view);
  const setNativeView = useStore((s) => s.setView);
  const setNativeActiveVehicle = useStore((s) => s.setActiveVehicle);
  const replaceNativePlan = useStore((s) => s.replacePlan);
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

  const pushingFromSmartPack = useRef(false);
  const lastPushedSignature = useRef('');

  // Signature of SmartPack state pushed into native store
  const sourceSignature = useMemo(
    () =>
      JSON.stringify({
        planId: plan.id,
        ctns: containers.map((c) => ({
          id: c.id,
          code: c.containerCode,
          pls: c.placements.map((p) => [p.unitId, p.posXMm, p.posYMm, p.posZMm, p.rotated90]),
        })),
      }),
    [plan.id, containers],
  );

  // Push SmartPack plan -> native cargo-load-planner store whenever SmartPack changes
  useEffect(() => {
    if (sourceSignature === lastPushedSignature.current) return;
    lastPushedSignature.current = sourceSignature;
    pushingFromSmartPack.current = true;

    const plannerPlan = smartpackToPlannerPlan({
      plan,
      containers,
      containerSpecs,
      allUnits: units,
      loadingRule,
      repackConfig,
    });
    replaceNativePlan(plannerPlan, { keepHistory: mode === 'edit' });
    if (activeContainerId) setNativeActiveVehicle(activeContainerId);

    queueMicrotask(() => {
      pushingFromSmartPack.current = false;
    });
  }, [sourceSignature, plan, containers, containerSpecs, units, loadingRule, repackConfig, mode, activeContainerId, replaceNativePlan, setNativeActiveVehicle]);

  // Keep active container synced when user switches container in left sidebar
  useEffect(() => {
    if (activeContainerId && useStore.getState().ui.activeVehicleId !== activeContainerId) {
      setNativeActiveVehicle(activeContainerId);
    }
  }, [activeContainerId, setNativeActiveVehicle]);

  // Sync SmartPack table selection -> native 3D selection
  useEffect(() => {
    if (mode !== 'edit') return;
    const expected = selectedUnitId ? [`${selectedUnitId}#0`] : [];
    const cur = useStore.getState().ui.selection;
    if (cur[0] !== expected[0]) nativeSelect(expected);
  }, [selectedUnitId, mode, nativeSelect]);

  // Subscribe to native store edits (3D drag, dock drop, R rotate, Delete, Undo/Redo) -> push back to SmartPack
  useEffect(() => {
    if (mode !== 'edit') return;
    let prevPlacements = useStore.getState().plan.placements;
    let prevSel = useStore.getState().ui.selection;

    const unsub = useStore.subscribe((state) => {
      if (pushingFromSmartPack.current) {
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
          prevContainers: containers,
          containerSpecs,
          allUnits: units,
          loadingRule,
          repackConfig,
        });
        const reevaluatedContainers = reevaluateContainersWithOceanRules({
          containers: extracted.containers,
          containerSpecs,
          orders,
          oceanRules,
          loadingRule,
          repackConfig,
          fallbackDestCountry: plan.destCountry,
        });
        // Update signature so our own write doesn't trigger a redundant replacePlan loop
        lastPushedSignature.current = JSON.stringify({
          planId: plan.id,
          ctns: reevaluatedContainers.map((c) => ({
            id: c.id,
            code: c.containerCode,
            pls: c.placements.map((p) => [p.unitId, p.posXMm, p.posYMm, p.posZMm, p.rotated90]),
          })),
        });
        syncDraftFromPlanner(reevaluatedContainers, extracted.removedUnits, selectedId);
      } else if (selChanged) {
        syncDraftFromPlanner(containers, null, selectedId);
      }
    });

    return unsub;
  }, [mode, plan.id, plan.destCountry, containers, containerSpecs, orders, units, loadingRule, repackConfig, oceanRules, syncDraftFromPlanner]);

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

        {mode === 'edit' && (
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
          {nativeView === 'plan' ? <PlanView /> : <Viewport kdMode={kdMode} />}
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
