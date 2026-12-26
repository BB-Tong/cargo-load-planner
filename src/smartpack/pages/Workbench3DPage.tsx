import {
  displayRuleTrace,
  displayVetoReason,
  findVetoReasonEvent,
  isNoFeasibleTrace,
  type RuleTraceDisplayContext,
  type RuleTraceIppcSource,
} from '../ruleTraceDisplay';
import {
  AlertTriangle,
  Award,
  Ban,
  CheckCircle2,
  Columns3,
  Download,
  FileSpreadsheet,
  History,
  ListChecks,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  RotateCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getLocale, t, useI18n, type Locale, type MessageKey } from '../../i18n';
import {
  localizeBraceNote,
  localizeBraceSuggestion,
  localizeCheckActualText,
  localizeCheckLabel,
  localizeCheckThresholdText,
} from '../../i18n/smartpack';
import { Button } from '../../ui/common/Button';
import { Card } from '../../ui/common/Card';
import { SegmentedControl } from '../../ui/common/fields';
import { ApiError, plansApi, requestJson } from '../api/client';
import { exportContainerStepsCsv } from '../csvDownload';
import { PlanVersionsModal } from '../components/PlanVersionsModal';
import { SmartPackViewport } from '../components/SmartPackViewport';
import { loadDraftFromSession } from '../draftRecovery';
import {
  SUPPORT_CONTACT_TOL_MM,
  SUPPORT_FLOOR_TOL_MM,
  SUPPORT_MIN_OVERLAP_MM2,
  getHardConstraintFailures,
  qualifyPlanInputsAgainstCurrentMaster,
  resolveOceanDestRuleForContainer,
  sequencePlacementsWithSteps,
  validateUnitMove,
  type PlanContainerValidationContext,
} from '../engine';
import { getEffectiveOperationalContainers, isEffectiveOperationalContainer, resolveEffectiveActiveContainer } from '../operationalContainers';
import { readOperationalSnapshot } from '../plannerBridge';
import { isSelectBlockedByUnsavedDraft, useSmartPackStore, type Editor3DDraft } from '../store';
import type {
  KdOrder,
  LoadingPlanCandidate,
  LoadingUnit,
  SolvedContainer,
} from '../types';

export {
  OPERATIONAL_SNAPSHOT_KEY,
  readOperationalSnapshot,
  type OperationalSnapshot,
} from '../plannerBridge';

/**
 * Locatable frozen-source evidence for legacy BRACE IPPC tenant notices. Only notices
 * resolved from the same plan's frozen operational snapshot for a specific stored container
 * are eligible; missing/partial snapshots yield no whitelist evidence.
 */
export function resolveFrozenIppcTraceContext(
  plan: Pick<LoadingPlanCandidate, 'destCountry' | 'strategySnapshot' | 'containers'>,
): RuleTraceDisplayContext {
  const snapshot = readOperationalSnapshot(plan.strategySnapshot);
  if (!snapshot?.oceanRules?.length || !snapshot.orders?.length) return {};
  const orders = snapshot.orders;
  const fallbackOrder = orders.length === 1 ? orders[0] : null;
  const frozenIppcNotices: RuleTraceIppcSource[] = [];
  for (const container of plan.containers) {
    const destRule = resolveOceanDestRuleForContainer({
      containerCode: container.containerCode,
      destRules: snapshot.oceanRules,
      orders,
      placements: container.placements,
      fallbackOrderId: fallbackOrder?.id ?? null,
      fallbackDestCountry: fallbackOrder?.destCountry ?? plan.destCountry,
      fallbackShippingLine: fallbackOrder?.shippingLine,
    });
    const notice = destRule?.ippcWoodNotice?.trim();
    if (notice) {
      frozenIppcNotices.push({
        containerSeq: container.containerSeq,
        containerCode: container.containerCode,
        notice,
      });
    }
  }
  return frozenIppcNotices.length > 0 ? { frozenIppcNotices } : {};
}

export function selectMatchedWorkbenchDraft(params: {
  hydrated: boolean;
  activeScopeKey: string | null;
  hydratedScopeKey: string | null;
  currentPlan: LoadingPlanCandidate | undefined;
  editorDraft: Editor3DDraft | null;
}): Editor3DDraft | null {
  const { hydrated, activeScopeKey, hydratedScopeKey, currentPlan, editorDraft } = params;
  if (!hydrated || !activeScopeKey || hydratedScopeKey !== activeScopeKey) return null;
  if (!currentPlan || !editorDraft || editorDraft.planId !== currentPlan.id) return null;
  if (!editorDraft.containers.every((c) => c.planId === currentPlan.id)) return null;
  return editorDraft;
}

/**
 * Ordered placements for the print preview / step list (R4-P0-2, R6-P0-2).
 * Uses the same support-aware construction sequence and support-chain layer
 * numbers as the server and local CSV so a supporting pallet is never printed
 * after the pallet it carries and every entry shows the same layer.
 */
export function sequencedContainerPlacements(
  placements: SolvedContainer['placements'],
): SolvedContainer['placements'] {
  return sequencePlacementsWithSteps(placements);
}

/**
 * R8-P0-1: independent print container mounted outside `#root`.
 * The global print stylesheet hides `#root` (`@media print`), so formal construction sheets
 * must live in a sibling container and are portalled there instead of printing the dialog
 * rendered inside the app root.
 */
export const SMARTPACK_PRINT_HOST_ID = 'smartpack-print-root';
export const SMARTPACK_PRINT_HOST_CLASS = 'print-only smartpack-print-only';

export interface SmartPackPrintHostElement {
  id: string;
  className: string;
  setAttribute(name: string, value: string): void;
}

export interface SmartPackPrintHostDocument<T extends SmartPackPrintHostElement = SmartPackPrintHostElement> {
  getElementById(id: string): T | null;
  createElement(tagName: string): T;
  body: { appendChild(node: T): unknown };
}

/** Reuses the independent print host outside `#root`, creating it lazily if missing. */
export function ensureSmartPackPrintHost(doc: Document): HTMLElement;
export function ensureSmartPackPrintHost<T extends SmartPackPrintHostElement>(
  doc: SmartPackPrintHostDocument<T>,
): T;
export function ensureSmartPackPrintHost(
  doc: Document | SmartPackPrintHostDocument<SmartPackPrintHostElement>,
): SmartPackPrintHostElement {
  const target = doc as unknown as SmartPackPrintHostDocument<SmartPackPrintHostElement>;
  const existing = target.getElementById(SMARTPACK_PRINT_HOST_ID);
  if (existing) {
    if (!existing.className.split(/\s+/).includes('print-only')) {
      existing.className = SMARTPACK_PRINT_HOST_CLASS;
    }
    return existing;
  }
  const host = target.createElement('div');
  host.id = SMARTPACK_PRINT_HOST_ID;
  host.className = SMARTPACK_PRINT_HOST_CLASS;
  host.setAttribute('aria-hidden', 'true');
  target.body.appendChild(host);
  return host;
}

export interface ConstructionPrintSheetProps {
  container: SolvedContainer;
  orderNos: string[];
  draftPreview?: boolean;
  locale?: Locale;
}

/**
 * Formal SmartPack construction sheet shared by the on-screen preview and the independent
 * print host. Includes pallet step sequence, coordinates, orientation/layer, per-pallet
 * handling notes and container-level bracing recommendations.
 */
export function ConstructionPrintSheet({
  container,
  orderNos,
  draftPreview = false,
  locale = getLocale(),
}: ConstructionPrintSheetProps) {
  const tr = (key: MessageKey, params?: Record<string, string | number>) =>
    t(key, params, locale);
  const placements = sequencedContainerPlacements(container.placements);
  const braceSuggestions = container.checks.braceSuggestions ?? [];
  return (
    <article className="smartpack-print-sheet">
      <header className="smartpack-print-sheet-heading border-b border-line pb-2">
        <h3 className="text-base font-semibold text-ink">
          {tr('sp.print.heading')}
          {draftPreview ? tr('sp.print.headingDraftSuffix') : tr('sp.print.headingPrintSuffix')}
        </h3>
      </header>
      {draftPreview && (
        <div className="mt-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-[11px] font-medium text-warn">
          {tr('sp.print.draftWarning')}
        </div>
      )}
      <div className="smartpack-print-kpi mt-3 grid grid-cols-4 gap-3 rounded-lg border border-line bg-canvas p-3">
        <div>
          {tr('sp.print.virtualCtnNo')}
          <b>
            {container.virtualCtnNo ??
              tr('sp.print.draftContainerNo', { seq: container.containerSeq })}
          </b>
        </div>
        <div>
          {tr('sp.print.containerType')}
          <b>{container.containerCode}</b>
        </div>
        <div>
          {tr('sp.print.volumeLoad')}
          <b>{container.volumeLoadPct}%</b>
        </div>
        <div>
          {tr('sp.print.vgmWeight')}
          <b>{container.checks.vgmWeightKg} kg</b>
        </div>
      </div>
      {orderNos.length > 0 && (
        <div className="mt-2 text-[11px] text-muted">
          {tr('sp.print.relatedOrders')}
          <b className="text-ink">{orderNos.join(' / ')}</b>
        </div>
      )}
      <table className="mt-3 w-full border-collapse border border-line-strong text-left">
        <thead>
          <tr className="bg-canvas">
            <th className="border border-line-strong px-2 py-1.5">{tr('sp.print.col.step')}</th>
            <th className="border border-line-strong px-2 py-1.5">{tr('sp.print.col.palletNo')}</th>
            <th className="border border-line-strong px-2 py-1.5">{tr('sp.print.col.cargoName')}</th>
            <th className="border border-line-strong px-2 py-1.5">{tr('sp.print.col.positionMm')}</th>
            <th className="border border-line-strong px-2 py-1.5">
              {tr('sp.print.col.orientationLayer')}
            </th>
            <th className="border border-line-strong px-2 py-1.5">
              {tr('sp.print.col.bracingNotes')}
            </th>
            <th className="border border-line-strong px-2 py-1.5">{tr('sp.print.col.onsiteCheck')}</th>
          </tr>
        </thead>
        <tbody>
          {placements.map((p) => (
            <tr key={p.unitId}>
              <td className="num border border-line-strong px-2 py-1.5 font-mono font-bold">{p.loadStepNo}</td>
              <td className="num border border-line-strong px-2 py-1.5 font-mono">{p.unitCode}</td>
              <td className="border border-line-strong px-2 py-1.5">{p.unitName}</td>
              <td className="num border border-line-strong px-2 py-1.5 font-mono">
                X:{p.posXMm} Y:{p.posYMm} Z:{p.posZMm}
              </td>
              <td className="border border-line-strong px-2 py-1.5">
                {tr(p.rotated90 ? 'sp.print.orientationRotated' : 'sp.print.orientationUpright')} ·{' '}
                {tr('sp.print.layerNo', { layer: p.layerNo })}
              </td>
              <td className="border border-line-strong px-2 py-1.5">
                {localizeBraceNote(p.braceNote, locale) ??
                  tr(
                    p.layerNo === 1 ? 'sp.print.noteBottomLayer' : 'sp.print.noteUpperLayer',
                  )}
              </td>
              <td className="border border-line-strong px-2 py-1.5">{tr('sp.print.onsiteChecked')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {braceSuggestions.length > 0 && (
        <section className="smartpack-print-brace mt-4 rounded-lg border border-warn/40 bg-warn-soft p-3">
          <h4 className="text-xs font-semibold text-warn">{tr('sp.print.braceHeading')}</h4>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-[11px] text-ink-soft">
            {braceSuggestions.map((suggestion, index) => (
              <li key={index}>{localizeBraceSuggestion(suggestion, locale)}</li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

export interface PlanHardConstraintBlocker {
  containerId: string;
  containerSeq: number;
  containerCode: string;
  failures: SolvedContainer['checks']['items'];
}

const PHYSICAL_VALIDATION_CODE = 'PHYSICAL_VALIDATION';

function makePhysicalFailure(
  actualText: string,
  locale: Locale = getLocale(),
): SolvedContainer['checks']['items'][number] {
  return {
    code: PHYSICAL_VALIDATION_CODE,
    label: t('sp.check.PHYSICAL_VALIDATION', undefined, locale),
    actualText,
    thresholdText: t('sp.check.PHYSICAL_VALIDATION_THRESHOLD', undefined, locale),
    status: 'FAIL',
  };
}

function overlapAreaMm2(
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number },
): number {
  const ox = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
  const oy = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
  return ox * oy;
}

/** Context-free structural support check used when no container spec/rule context is available. */
function structuralSupportReasons(
  placements: SolvedContainer['placements'],
  locale: Locale = getLocale(),
): string[] {
  const reasons: string[] = [];
  for (const p of placements) {
    if (p.posZMm <= SUPPORT_FLOOR_TOL_MM) continue;
    let supported = false;
    for (const other of placements) {
      if (other.unitId === p.unitId) continue;
      if (Math.abs(other.posZMm + other.sizeZMm - p.posZMm) > SUPPORT_CONTACT_TOL_MM) continue;
      const area = overlapAreaMm2(
        { minX: p.posXMm, maxX: p.posXMm + p.sizeXMm, minY: p.posYMm, maxY: p.posYMm + p.sizeYMm },
        {
          minX: other.posXMm,
          maxX: other.posXMm + other.sizeXMm,
          minY: other.posYMm,
          maxY: other.posYMm + other.sizeYMm,
        },
      );
      if (area > SUPPORT_MIN_OVERLAP_MM2) {
        supported = true;
        break;
      }
    }
    if (!supported) {
      reasons.push(t('sp.print.physical.hanging', { unitCode: p.unitCode }, locale));
    }
  }
  return reasons;
}

/**
 * Per-pallet physical validation using the same `validateUnitMove` verdict as the server
 * draft revalidation (R5-P0-2). Falls back to checking structural support when no
 * container spec/loading rule context is supplied, and preserves an already annotated
 * PHYSICAL_VALIDATION failure from the 3D draft bridge.
 */
export function getContainerPhysicalFailures(
  container: SolvedContainer,
  context?: PlanContainerValidationContext,
  locale: Locale = getLocale(),
): SolvedContainer['checks']['items'] {
  const unitSeparator = locale === 'zh' ? '：' : ': ';
  const reasonSeparator = locale === 'zh' ? '；' : '; ';
  if (context) {
    const spec =
      context.containerSpecs.find((s) => s.code === container.containerCode) ??
      context.containerSpecs[0];
    if (spec) {
      const reasons: string[] = [];
      for (const placement of container.placements) {
        const check = validateUnitMove(
          placement,
          container.placements,
          spec,
          context.loadingRule,
          context.repackConfig,
          context.strategySnapshot?.crossPalletSupport ?? true,
        );
        if (!check.ok) {
          reasons.push(
            `${placement.unitCode}${unitSeparator}${check.reasons.join(reasonSeparator)}`,
          );
        }
      }
      return reasons.length > 0
        ? [makePhysicalFailure(reasons.join(reasonSeparator), locale)]
        : [];
    }
  }
  const annotated = container.checks.items.filter(
    (item) => item.code === PHYSICAL_VALIDATION_CODE && item.status === 'FAIL',
  );
  if (annotated.length > 0) return annotated;
  const structural = structuralSupportReasons(container.placements, locale);
  return structural.length > 0
    ? [makePhysicalFailure(structural.join(reasonSeparator), locale)]
    : [];
}

/**
 * Hard-constraint and per-pallet physical blockers for a candidate plan (R4-P0-3 / R5-P0-2).
 * A candidate with any hard-constraint failure (e.g. FLOOR_LOAD=FAIL) or a per-pallet physical
 * violation (e.g. a pallet left hanging after its supporter was removed) is excluded from
 * recommendation, printing and step CSV export; voided containers are ignored.
 */
export function getPlanHardConstraintBlockers(
  containers: SolvedContainer[],
  context?: PlanContainerValidationContext,
  options: { includeCurrentInputs?: boolean; locale?: Locale } = {},
): PlanHardConstraintBlocker[] {
  const effective = getEffectiveOperationalContainers(containers);
  const locale = options.locale ?? getLocale();
  const includeCurrentInputs = options.includeCurrentInputs ?? Boolean(context);
  const inputQualification =
    context && includeCurrentInputs
      ? qualifyPlanInputsAgainstCurrentMaster({ containers: effective, context })
      : null;
  const inputFailuresByContainer = new Map(
    (inputQualification?.blockers ?? []).map((blocker) => [blocker.containerId, blocker.failures]),
  );
  return effective
    .map((container) => {
      const hard = inputQualification
        ? inputFailuresByContainer.get(container.id) ?? []
        : getHardConstraintFailures(container.checks);
      const physical = getContainerPhysicalFailures(container, context, locale);
      const failures = [...hard, ...physical];
      return {
        containerId: container.id,
        containerSeq: container.containerSeq,
        containerCode: container.containerCode,
        failures,
      };
    })
    .filter((entry) => entry.failures.length > 0);
}

export interface PlanJobOutputQualification {
  blockers: PlanHardConstraintBlocker[];
  unplacedUnitIds: string[];
  unplacedCount: number;
  blocked: boolean;
}

export const SELECTION_SNAPSHOT_MISSING_CODE = 'SELECTION_SNAPSHOT_MISSING';

function resolveOperationalValidationContext(params: {
  strategySnapshot?: LoadingPlanCandidate['strategySnapshot'] | null;
  fallbackContext?: PlanContainerValidationContext;
  operationalSelected: boolean;
}): PlanContainerValidationContext | undefined {
  if (!params.operationalSelected) return params.fallbackContext;
  const frozen = readOperationalSnapshot(params.strategySnapshot);
  if (!frozen) return params.fallbackContext;
  return {
    containerSpecs: frozen.containerSpecs,
    loadingRule: frozen.loadingRule,
    repackConfig: frozen.repackConfig,
    strategySnapshot:
      params.strategySnapshot ?? params.fallbackContext?.strategySnapshot ?? null,
    oceanRules: frozen.oceanRules ?? params.fallbackContext?.oceanRules,
    orders: frozen.orders ?? params.fallbackContext?.orders,
    fallbackDestCountry: params.fallbackContext?.fallbackDestCountry,
    weightedLoadPct: params.fallbackContext?.weightedLoadPct,
  };
}

/**
 * Complete browser-side job-output qualification shared by print preview and local step CSV
 * (R5-P0-2): effective container status, container hard constraints, per-pallet physical
 * validation, and participating-pallet completeness (no unplaced pallets). A selected plan
 * that was partially voided keeps permission for its remaining effective containers, because
 * units released by voided containers are no longer participating.
 */
export function isOperationalSelectedPlan(
  plan: Pick<LoadingPlanCandidate, 'id' | 'planStatus'>,
  units: Array<Pick<LoadingUnit, 'currentPlanId'>> = [],
): boolean {
  if (plan.planStatus === 'SELECTED') return true;
  if (plan.planStatus !== 'PARTIAL_VOID') return false;
  return units.some((unit) => unit.currentPlanId === plan.id);
}

export function getPlanJobOutputQualification(params: {
  plan: Pick<
    LoadingPlanCandidate,
    'planStatus' | 'containers' | 'unplacedCount' | 'unplacedUnitIds'
  > &
    Partial<Pick<LoadingPlanCandidate, 'id' | 'strategySnapshot'>>;
  containers: SolvedContainer[];
  removedUnits?: Array<Pick<LoadingUnit, 'id'>>;
  context?: PlanContainerValidationContext;
  operationalSelected?: boolean;
  units?: Array<Pick<LoadingUnit, 'currentPlanId'>>;
  locale?: Locale;
}): PlanJobOutputQualification {
  const effectiveContainers = getEffectiveOperationalContainers(params.containers);
  const locale = params.locale ?? getLocale();
  const operationalSelected =
    params.operationalSelected ??
    isOperationalSelectedPlan(
      { id: params.plan.id ?? '', planStatus: params.plan.planStatus },
      params.units ?? [],
    );
  // R7-P0-3: legacy selected/partially-voided records without a frozen operational
  // snapshot must never silently fall back to current master data. They are blocked
  // with an explicit revalidation-required blocker, matching the server verdict.
  if (operationalSelected && !readOperationalSnapshot(params.plan.strategySnapshot)) {
    const primary = effectiveContainers[0];
    return {
      blockers: [
        {
          containerId: primary?.id ?? '',
          containerSeq: primary?.containerSeq ?? 0,
          containerCode: primary?.containerCode ?? '',
          failures: [
            {
              code: SELECTION_SNAPSHOT_MISSING_CODE,
              label: t('sp.check.SELECTION_SNAPSHOT_MISSING', undefined, locale),
              actualText: t('sp.check.SELECTION_SNAPSHOT_MISSING_ACTUAL', undefined, locale),
              thresholdText: t('sp.check.SELECTION_SNAPSHOT_MISSING_THRESHOLD', undefined, locale),
              status: 'FAIL',
            },
          ],
        },
      ],
      unplacedUnitIds: [],
      unplacedCount: 0,
      blocked: true,
    };
  }
  const effectiveContext = resolveOperationalValidationContext({
    strategySnapshot: params.plan.strategySnapshot,
    fallbackContext: params.context,
    operationalSelected,
  });
  // R6-P0-1: unselected candidates must be re-evaluated against current master inputs so a
  // stale snapshot (rule notes/thresholds) or a current hard-constraint failure (FLOOR_LOAD
  // after lowering the spec limit) blocks print and step-card output. Selected operational
  // plans keep using their stored layout/checks and the frozen selection snapshot.
  const blockers = getPlanHardConstraintBlockers(effectiveContainers, effectiveContext, {
    includeCurrentInputs: !operationalSelected,
    locale,
  });
  const placed = new Set(
    effectiveContainers.flatMap((container) =>
      container.placements.map((placement) => placement.unitId),
    ),
  );
  const participating = new Set<string>();
  if (operationalSelected) {
    for (const container of effectiveContainers) {
      for (const placement of container.placements) participating.add(placement.unitId);
    }
    for (const unit of params.removedUnits ?? []) participating.add(unit.id);
  } else {
    for (const container of params.containers) {
      for (const placement of container.placements) participating.add(placement.unitId);
    }
    for (const container of params.plan.containers) {
      for (const placement of container.placements) participating.add(placement.unitId);
    }
    for (const unit of params.removedUnits ?? []) participating.add(unit.id);
    for (const unitId of params.plan.unplacedUnitIds ?? []) participating.add(unitId);
  }
  const unplacedUnitIds = Array.from(participating).filter((unitId) => !placed.has(unitId));
  const countOnlyUnplaced =
    !operationalSelected &&
    params.plan.unplacedCount > 0 &&
    unplacedUnitIds.length === 0;
  const unplacedCount =
    unplacedUnitIds.length > 0
      ? unplacedUnitIds.length
      : countOnlyUnplaced
        ? params.plan.unplacedCount
        : 0;
  return {
    blockers,
    unplacedUnitIds,
    unplacedCount,
    blocked: blockers.length > 0 || unplacedCount > 0,
  };
}

/**
 * R11-P1-5: current eligibility of a candidate plan, shared by the no-feasible banner,
 * batch default selection and recommendation badge. Persisted `isRecommended` is only a
 * tie-breaker among plans that still pass current qualification; stale flags never win.
 */
export function isPlanCurrentlyEligible(params: {
  plan: LoadingPlanCandidate;
  currentPlan: LoadingPlanCandidate;
  currentContainers: SolvedContainer[];
  currentRemovedUnits?: Array<Pick<LoadingUnit, 'id'>>;
  context: PlanContainerValidationContext;
  units?: Array<Pick<LoadingUnit, 'currentPlanId'>>;
  locale?: Locale;
}): boolean {
  const { plan, currentPlan, context } = params;
  const isCurrent = plan.id === currentPlan.id;
  return !getPlanJobOutputQualification({
    plan,
    containers: isCurrent ? params.currentContainers : plan.containers,
    removedUnits: isCurrent ? params.currentRemovedUnits ?? [] : [],
    context: {
      containerSpecs: context.containerSpecs,
      loadingRule: context.loadingRule,
      repackConfig: context.repackConfig,
      strategySnapshot: plan.strategySnapshot ?? currentPlan.strategySnapshot,
      oceanRules: context.oceanRules,
      orders: context.orders,
      fallbackDestCountry: plan.destCountry,
      weightedLoadPct: plan.weightedLoadPct,
    },
    operationalSelected: isOperationalSelectedPlan(plan, params.units),
    locale: params.locale,
  }).blocked;
}

/**
 * R11-P1-5: resolve the batch default plan and recommendation badge target from current
 * qualification. When the persisted recommended plan is no longer eligible the effective
 * recommendation (and therefore the default selection and badge) moves to the first
 * currently eligible plan; when none is eligible, only the structural fallback remains
 * and no plan is marked recommended.
 */
export function resolveWorkbenchRecommendedSelection<
  T extends Pick<LoadingPlanCandidate, 'id' | 'isRecommended'>,
>(
  plans: T[],
  isEligible: (plan: T) => boolean,
): { recommendedPlan: T | undefined; defaultPlan: T | undefined } {
  const eligible = plans.filter(isEligible);
  const recommendedPlan = eligible.find((plan) => plan.isRecommended) ?? eligible[0];
  return { recommendedPlan, defaultPlan: recommendedPlan ?? plans[0] };
}

/**
 * F6 D-4: mirrors the server's `assertOrdersNotSelected` guard (server/routes/plans.ts).
 * When any order of a candidate plan is already locked by a selected plan, saving,
 * repacking, rolling back or selecting that candidate fails with 409
 * ORDER_ALREADY_SELECTED, so the workbench disables every edit entry (buttons and the 3D
 * drag viewport) with an explicit reason instead of allowing edits that cannot be saved.
 * Plans that are themselves SELECTED/PARTIAL_VOID/VOIDED are handled as status locks.
 */
export function isPlanBlockedBySelectedOrder(params: {
  plan: Pick<LoadingPlanCandidate, 'id' | 'orderIds' | 'planStatus'>;
  orders: ReadonlyArray<Pick<KdOrder, 'id' | 'planStatus'>>;
  plans?: ReadonlyArray<Pick<LoadingPlanCandidate, 'id' | 'orderIds' | 'planStatus'>>;
}): boolean {
  const { plan, orders, plans = [] } = params;
  if (
    plan.planStatus === 'SELECTED' ||
    plan.planStatus === 'PARTIAL_VOID' ||
    plan.planStatus === 'VOIDED'
  ) {
    return false;
  }
  const orderIds = new Set(plan.orderIds);
  if (orders.some((o) => orderIds.has(o.id) && o.planStatus === 'SELECTED')) return true;
  return plans.some(
    (p) =>
      p.id !== plan.id &&
      p.planStatus === 'SELECTED' &&
      p.orderIds.some((id) => orderIds.has(id)),
  );
}

export interface WorkbenchEditAccess {
  lockedStatus: boolean;
  lockedBySelectedOrder: boolean;
  canEditPlan: boolean;
  canEditDraft: boolean;
}

/**
 * F6 D-4: single edit-access decision for the workbench. `canEditDraft` drives the 3D
 * viewport `mode`/`readOnly` props (drag, rotate and unplace entries) and `canEditPlan`
 * gates every edit/repack/select/rollback button, so an order already locked by a selected
 * plan keeps both entries disabled with a reason banner.
 */
export function resolveWorkbenchEditAccess(params: {
  canWriteRole: boolean;
  plan: Pick<LoadingPlanCandidate, 'id' | 'orderIds' | 'planStatus'>;
  orders: ReadonlyArray<Pick<KdOrder, 'id' | 'planStatus'>>;
  plans?: ReadonlyArray<Pick<LoadingPlanCandidate, 'id' | 'orderIds' | 'planStatus'>>;
  draftEditLocked: boolean;
}): WorkbenchEditAccess {
  const lockedStatus =
    params.plan.planStatus === 'SELECTED' ||
    params.plan.planStatus === 'PARTIAL_VOID' ||
    params.plan.planStatus === 'VOIDED';
  const lockedBySelectedOrder =
    params.canWriteRole && !lockedStatus && isPlanBlockedBySelectedOrder(params);
  const canEditPlan = params.canWriteRole && !lockedStatus && !lockedBySelectedOrder;
  return {
    lockedStatus,
    lockedBySelectedOrder,
    canEditPlan,
    // R5-P0-3: while a select/save request is in flight for this plan, same-plan 3D edits are locked.
    canEditDraft: canEditPlan && !params.draftEditLocked,
  };
}

export interface PlanOutputServerBlocker {
  statusCode?: number;
  code: string;
  message: string;
  details?: unknown;
}

export interface PlanOutputServerEligibility {
  eligible: boolean;
  planId: string;
  planNo?: string;
  planStatus?: string;
  containerId?: string;
  containerCode?: string | null;
  planVersion: number;
  currentVersionNo?: number;
  requestedVersion?: number | null;
  versionMatch?: boolean;
  operationalSelected?: boolean;
  blockers: PlanOutputServerBlocker[];
}

export interface PlanPrintGateResult {
  allowed: boolean;
  draftPreview: boolean;
  requiresServerQualification: boolean;
  reasons: string;
}

/**
 * R7-P0-1: browser formal print gate backed by the server eligibility verdict for the
 * same plan version. Unsaved 3D drafts stay an offline preview with an explicit draft
 * marker, while clean candidate/selected plans require an eligible server verdict whose
 * plan identity and version match the plan currently shown in the workbench.
 */
export function evaluatePlanPrintGate(params: {
  planId: string;
  containerId: string;
  expectedVersion: number;
  draftDirty: boolean;
  localBlocked: boolean;
  localBlockedReasons?: string;
  serverEligibility?: PlanOutputServerEligibility | null;
  locale?: Locale;
}): PlanPrintGateResult {
  const locale = params.locale ?? getLocale();
  if (params.localBlocked) {
    return {
      allowed: false,
      draftPreview: false,
      requiresServerQualification: false,
      reasons: params.localBlockedReasons ?? '',
    };
  }
  if (params.draftDirty) {
    return {
      allowed: true,
      draftPreview: true,
      requiresServerQualification: false,
      reasons: '',
    };
  }
  const eligibility = params.serverEligibility ?? null;
  if (!eligibility) {
    return {
      allowed: false,
      draftPreview: false,
      requiresServerQualification: true,
      reasons: t('sp.print.gate.noServerVerdict', undefined, locale),
    };
  }
  const versionMismatch =
    eligibility.versionMatch === false || eligibility.planVersion !== params.expectedVersion;
  const identityMismatch =
    eligibility.planId !== params.planId ||
    (eligibility.containerId !== undefined && eligibility.containerId !== params.containerId);
  const separator = locale === 'zh' ? '；' : '; ';
  const reasons = eligibility.blockers
    .map((blocker) => blocker.message)
    .filter(Boolean)
    .join(separator);
  if (!eligibility.eligible || versionMismatch || identityMismatch) {
    return {
      allowed: false,
      draftPreview: false,
      requiresServerQualification: true,
      reasons:
        reasons ||
        (versionMismatch
          ? t('sp.print.gate.versionChanged', undefined, locale)
          : t('sp.print.gate.notEligible', undefined, locale)),
    };
  }
  return {
    allowed: true,
    draftPreview: false,
    requiresServerQualification: true,
    reasons: '',
  };
}

/**
 * R9-P0-1: an on-screen preview session must never reach the print host by itself.
 * Only an explicitly triggered, already-qualified print authorization with the exact same
 * plan/container/version identity may temporarily mount a sheet into the print-only host.
 * A browser-menu or Ctrl/Cmd+P print while the preview is open therefore sees an empty
 * host and cannot bypass the button's same-version, same-container server re-check.
 */
export function resolvePrintableHostSession(params: {
  previewSession: FormalPrintSession | null;
  authorizedSession: FormalPrintSession | null;
  printing: boolean;
  jobOutputBlocked: boolean;
}): FormalPrintSession | null {
  const { previewSession, authorizedSession, printing, jobOutputBlocked } = params;
  if (jobOutputBlocked || !printing || !authorizedSession || !previewSession) return null;
  const matchesPreview =
    previewSession.planId === authorizedSession.planId &&
    previewSession.containerId === authorizedSession.containerId &&
    previewSession.planVersion === authorizedSession.planVersion &&
    previewSession.draftPreview === authorizedSession.draftPreview;
  return matchesPreview ? authorizedSession : null;
}

export interface PlanOutputPrintData {
  planId: string;
  planNo?: string;
  planVersion: number;
  orderNos: string[];
  containerId: string;
  container: SolvedContainer;
}

export interface PlanOutputQualificationPackage {
  eligibility: PlanOutputServerEligibility;
  printData: PlanOutputPrintData | null;
}

/**
 * R8-P0-2: server-qualified construction sheet snapshot used for both preview and the
 * actual print host. Formal sheets always render this snapshot instead of re-reading the
 * mutable draft container by id.
 */
export interface FormalPrintSession {
  planId: string;
  containerId: string;
  planVersion: number;
  orderNos: string[];
  container: SolvedContainer;
  draftPreview: boolean;
}

export interface PrintRequestContext {
  token: number;
  planId: string;
  containerId: string;
  expectedVersion: number;
}

export interface CurrentPrintViewSnapshot {
  planId: string;
  planVersion: number;
  draftDirty: boolean;
  containers: SolvedContainer[];
}

export interface PrintResponseReconciliation {
  accepted: boolean;
  allowed: boolean;
  reasons: string;
  session: FormalPrintSession | null;
}

function planOutputEligibilityPath(
  planId: string,
  containerId: string,
  expectedVersion: number,
): string {
  return `/plans/${encodeURIComponent(planId)}/containers/${encodeURIComponent(
    containerId,
  )}/job-output-qualification?version=${encodeURIComponent(String(expectedVersion))}`;
}

export async function fetchPlanOutputEligibility(params: {
  planId: string;
  containerId: string;
  expectedVersion: number;
  requester?: typeof requestJson;
}): Promise<PlanOutputServerEligibility> {
  const requester = params.requester ?? requestJson;
  const res = await requester<{
    eligibility: PlanOutputServerEligibility;
    printData?: PlanOutputPrintData | null;
  }>(
    planOutputEligibilityPath(params.planId, params.containerId, params.expectedVersion),
  );
  return res.eligibility;
}

/**
 * R8-P0-2: fetch the same-version, same-container eligibility verdict together with the
 * exact print payload qualified by the server. Used both when opening the preview and when
 * the user actually triggers formal printing.
 */
export async function fetchPlanOutputPrintPackage(params: {
  planId: string;
  containerId: string;
  expectedVersion: number;
  requester?: typeof requestJson;
}): Promise<PlanOutputQualificationPackage> {
  const requester = params.requester ?? requestJson;
  const res = await requester<{
    eligibility: PlanOutputServerEligibility;
    printData?: PlanOutputPrintData | null;
  }>(
    planOutputEligibilityPath(params.planId, params.containerId, params.expectedVersion),
  );
  return { eligibility: res.eligibility, printData: res.printData ?? null };
}

/**
 * R8-P0-2: validate that a formal print response carries eligible verdict and printable
 * container data for the exact plan, version and container that were requested.
 */
export function buildFormalPrintSession(params: {
  planId: string;
  containerId: string;
  expectedVersion: number;
  eligibility: PlanOutputServerEligibility | null;
  printData: PlanOutputPrintData | null | undefined;
  locale?: Locale;
}): { allowed: boolean; reasons: string; session: FormalPrintSession | null } {
  const locale = params.locale ?? getLocale();
  const gate = evaluatePlanPrintGate({
    planId: params.planId,
    containerId: params.containerId,
    expectedVersion: params.expectedVersion,
    draftDirty: false,
    localBlocked: false,
    serverEligibility: params.eligibility,
    locale,
  });
  if (!gate.allowed) {
    return { allowed: false, reasons: gate.reasons, session: null };
  }
  const printData = params.printData ?? null;
  if (!printData || !printData.container) {
    return {
      allowed: false,
      reasons: t('sp.print.gate.missingPrintData', undefined, locale),
      session: null,
    };
  }
  const identityMismatch =
    printData.planId !== params.planId ||
    printData.containerId !== params.containerId ||
    printData.planVersion !== params.expectedVersion ||
    printData.container.id !== params.containerId ||
    printData.container.planId !== params.planId ||
    !Array.isArray(printData.orderNos);
  if (identityMismatch) {
    return {
      allowed: false,
      reasons: t('sp.print.gate.printDataMismatch', undefined, locale),
      session: null,
    };
  }
  return {
    allowed: true,
    reasons: '',
    session: {
      planId: params.planId,
      containerId: params.containerId,
      planVersion: params.expectedVersion,
      orderNos: [...printData.orderNos],
      container: printData.container,
      draftPreview: false,
    },
  };
}

/**
 * R8-P0-2: intercept late print responses by re-checking the request token and the
 * current workbench view (plan id, plan version, dirty state and effective container)
 * before accepting a verdict or print payload.
 */
export function reconcilePrintResponseForCurrentView(params: {
  request: PrintRequestContext;
  latestToken: number;
  current: CurrentPrintViewSnapshot;
  eligibility: PlanOutputServerEligibility | null;
  printData: PlanOutputPrintData | null | undefined;
  locale?: Locale;
}): PrintResponseReconciliation {
  const { request, latestToken, current } = params;
  const locale = params.locale ?? getLocale();
  const currentContainer =
    getEffectiveOperationalContainers(current.containers).find(
      (c) => c.id === request.containerId && c.planId === request.planId,
    ) ?? null;
  const tokenStale = request.token !== latestToken;
  const planStale = current.planId !== request.planId;
  const versionStale = current.planVersion !== request.expectedVersion;
  const draftDirty = current.draftDirty;
  const containerStale = !currentContainer;
  if (tokenStale || planStale || versionStale || draftDirty || containerStale) {
    return {
      accepted: false,
      allowed: false,
      reasons: tokenStale
        ? t('sp.print.gate.responseSuperseded', undefined, locale)
        : t('sp.print.gate.viewChanged', undefined, locale),
      session: null,
    };
  }
  const evaluation = buildFormalPrintSession({
    planId: request.planId,
    containerId: request.containerId,
    expectedVersion: request.expectedVersion,
    eligibility: params.eligibility,
    printData: params.printData,
    locale,
  });
  return {
    accepted: true,
    allowed: evaluation.allowed,
    reasons: evaluation.reasons,
    session: evaluation.session,
  };
}

const HARD_CHECK_LABEL_KEYS: Record<string, MessageKey> = {
  [PHYSICAL_VALIDATION_CODE]: 'sp.check.PHYSICAL_VALIDATION',
  VGM: 'sp.check.VGM',
  PAYLOAD: 'sp.check.PAYLOAD',
  FLOOR_LOAD: 'sp.check.FLOOR_LOAD',
  COG_ECCENTRIC: 'sp.check.COG_ECCENTRIC',
  CO_LOAD: 'sp.check.CO_LOAD',
  HAZMAT: 'sp.check.HAZMAT',
  AXLE: 'sp.check.AXLE',
  [SELECTION_SNAPSHOT_MISSING_CODE]: 'sp.check.SELECTION_SNAPSHOT_MISSING',
};

function labelAlreadyContainsCode(label: string, code: string): boolean {
  if (!code) return true;
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}(?=$|[^A-Za-z0-9_])`).test(label);
}

/**
 * Formats one banner blocker failure. The stable code is kept for locating the check,
 * but is not repeated when the localized label already contains it (for example VGM).
 * Chinese keeps the engine label and threshold wording; English localizes check text.
 */
export function formatBlockerFailureText(
  failure: SolvedContainer['checks']['items'][number],
  locale: Locale,
): string {
  const label =
    locale === 'zh'
      ? failure.label || t(HARD_CHECK_LABEL_KEYS[failure.code] ?? 'sp.check.UNKNOWN', undefined, locale)
      : localizeCheckLabel(failure, locale);
  const head = labelAlreadyContainsCode(label, failure.code) ? label : `${failure.code} ${label}`;
  return `${head}(${localizeCheckActualText(failure, locale)} / ${localizeCheckThresholdText(failure, locale)})`;
}

export function formatPlanBlockerReasons(params: {
  blockers: PlanHardConstraintBlocker[];
  unplacedCount: number;
  locale?: Locale;
}): string {
  const locale = params.locale ?? getLocale();
  const listSeparator = locale === 'zh' ? '、' : ', ';
  const entrySeparator = locale === 'zh' ? '；' : '; ';
  return [
    ...params.blockers.map((blocker) =>
      t(
        'sp.workbench.blockerItem',
        {
          seq: blocker.containerSeq,
          containerCode: blocker.containerCode,
          reasons: blocker.failures
            .map((failure) => formatBlockerFailureText(failure, locale))
            .join(listSeparator),
        },
        locale,
      ),
    ),
    ...(params.unplacedCount > 0
      ? [
          t(
            'sp.workbench.unplacedBlockers',
            {
              count: params.unplacedCount,
              plural: params.unplacedCount === 1 ? '' : 's',
            },
            locale,
          ),
        ]
      : []),
  ].join(entrySeparator);
}

/** English compare cards use the localized strategy title; Chinese keeps the record label. */
export function strategyLabelForDisplay(
  plan: Pick<LoadingPlanCandidate, 'strategyCode' | 'strategyLabel'>,
  locale: Locale,
): string {
  if (locale !== 'en') return plan.strategyLabel;
  if (plan.strategyCode === 'MAX_UTIL') return t('sp.workbench.strategyMaxUtil', undefined, locale);
  if (plan.strategyCode === 'MIN_TEU') return t('sp.workbench.strategyMinTeu', undefined, locale);
  if (plan.strategyCode === 'BALANCED') return t('sp.workbench.strategyBalanced', undefined, locale);
  return plan.strategyLabel;
}

export function Workbench3DPage() {
  const { t, locale } = useI18n();
  const {
    activeRole,
    currentUserId,
    hydrated,
    activeScopeKey,
    hydratedScopeKey,
    plans,
    activeTaskNo,
    activePlanId,
    units,
    containers,
    loadingRule,
    repackConfig,
    oceanRules,
    orders,
    editorDraft,
    planVersions,
    loadingVersions,
    planConflictBanner,
    savingDraft,
    draftEditLock,
    setActivePlan,
    selectPlan,
    voidOrderPlans,
    voidContainers,
    fetchPlanVersions,
    rollbackPlanVersion,
    restoreRecoveredDraft,
    dismissRecoveredDraft,
    dismissConflictAndReload,
    setEditorActiveContainer,
    setEditorSelectedUnit,
    updatePlacementInDraft,
    removeUnitFromDraft,
    addUnitToDraft,
    changeDraftContainerType,
    repackDraftSingleContainer,
    repackDraftOrder,
    saveEditorDraft,
    setPage,
    showToast,
    hydrateAll,
  } = useSmartPackStore();

  const [bottomTab, setBottomTab] = useState<'inside' | 'removed' | 'unplanned'>('inside');
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [summaryModalOpen, setSummaryModalOpen] = useState(false);
  const [versionsModalOpen, setVersionsModalOpen] = useState(false);
  const [printSession, setPrintSession] = useState<FormalPrintSession | null>(null);
  const [printCheckPending, setPrintCheckPending] = useState(false);
  const [printTriggerPending, setPrintTriggerPending] = useState(false);
  // R9-P0-1: the print host is populated only for an explicitly authorized print trigger
  // (after the same-version/same-container server re-check for formal sheets) and cleared
  // as soon as printing finishes. Merely opening the preview leaves the host empty.
  const [printHostSession, setPrintHostSession] = useState<FormalPrintSession | null>(null);
  const [printTriggerNonce, setPrintTriggerNonce] = useState(0);
  const printedNonceRef = useRef(0);
  const printableHostMountedRef = useRef<{ session: FormalPrintSession; nonce: number } | null>(
    null,
  );
  const printRequestTokenRef = useRef(0);
  const printViewRef = useRef<CurrentPrintViewSnapshot>({
    planId: '',
    planVersion: 0,
    draftDirty: false,
    containers: [],
  });
  const [voidSelectionIds, setVoidSelectionIds] = useState<string[]>([]);
  const [dismissedDraftPlanIds, setDismissedDraftPlanIds] = useState<string[]>([]);
  const [revalidatingSelection, setRevalidatingSelection] = useState(false);

  const canWriteRole = activeRole === 'BIZ_ADMIN' || activeRole === 'LOAD_PLANNER';

  const taskPlans = plans.filter((p) => p.taskNo === activeTaskNo);
  const displayPlans = taskPlans.length > 0 ? taskPlans : plans.slice(0, 3);
  const currentPlan = displayPlans.find((p) => p.id === activePlanId) ?? displayPlans[0];
  const scopeReady = Boolean(hydrated && activeScopeKey && hydratedScopeKey === activeScopeKey);
  const matchedDraft = selectMatchedWorkbenchDraft({
    hydrated,
    activeScopeKey,
    hydratedScopeKey,
    currentPlan,
    editorDraft,
  });
  const currentPlanId = currentPlan?.id ?? '';
  const draftEditLocked = Boolean(
    draftEditLock &&
      (draftEditLock.planId === matchedDraft?.planId ||
        draftEditLock.planId === currentPlan.id),
  );

  useEffect(() => {
    if (scopeReady && currentPlanId && !matchedDraft) {
      setActivePlan(currentPlanId);
    }
  }, [scopeReady, currentPlanId, matchedDraft, setActivePlan]);

  // R8-P0-2: snapshot the current workbench view for late print-response reconciliation.
  printViewRef.current = {
    planId: currentPlan?.id ?? '',
    planVersion: currentPlan ? currentPlan.version ?? currentPlan.currentVersionNo ?? 1 : 0,
    draftDirty: matchedDraft?.dirty ?? false,
    containers: matchedDraft?.containers ?? [],
  };

  // Reset on every render; the main render body below sets it only when the transient
  // authorized sheet has actually been committed into the print host.
  printableHostMountedRef.current = null;

  // R9-P0-1: print only after the explicitly authorized snapshot has rendered into the
  // independent print host, then immediately unmount it (also on the browser's afterprint).
  useEffect(() => {
    if (!printHostSession || printTriggerNonce === 0) return;
    const mounted = printableHostMountedRef.current;
    if (
      !mounted ||
      mounted.session !== printHostSession ||
      mounted.nonce !== printTriggerNonce
    ) {
      // Preview closed, blocked or superseded before the host mounted: never print stale content.
      setPrintHostSession(null);
      return;
    }
    if (printedNonceRef.current === printTriggerNonce) return;
    printedNonceRef.current = printTriggerNonce;
    const cleanup = () => {
      setPrintHostSession((current) => (current === printHostSession ? null : current));
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    cleanup();
    return () => {
      window.removeEventListener('afterprint', cleanup);
    };
  }, [printHostSession, printTriggerNonce]);

  if (!scopeReady) {
    return (
      <Card className="p-8 text-center">
        <div className="text-sm font-semibold text-ink">{t('sp.workbench.syncingTitle')}</div>
        <p className="mt-1 text-xs text-muted">{t('sp.workbench.syncingHint')}</p>
      </Card>
    );
  }

  if (!currentPlan) {
    return (
      <Card className="p-8 text-center">
        <div className="text-sm font-semibold text-ink">{t('sp.workbench.noPlanTitle')}</div>
        <p className="mt-1 text-xs text-muted">{t('sp.workbench.noPlanHint')}</p>
        <Button className="mt-4" variant="primary" onClick={() => setPage('orders')}>
          {t('sp.workbench.goToOrders')}
        </Button>
      </Card>
    );
  }

  if (!matchedDraft) {
    return (
      <Card className="p-8 text-center">
        <div className="text-sm font-semibold text-ink">{t('sp.workbench.switchingPlanTitle')}</div>
        <p className="mt-1 text-xs text-muted">{t('sp.workbench.switchingPlanHint')}</p>
      </Card>
    );
  }

  const editAccess = resolveWorkbenchEditAccess({
    canWriteRole,
    plan: currentPlan,
    orders,
    plans,
    draftEditLocked,
  });
  const isLockedStatus = editAccess.lockedStatus;
  const lockedBySelectedOrder = editAccess.lockedBySelectedOrder;
  const canEditPlan = editAccess.canEditPlan;
  const canEditDraft = editAccess.canEditDraft;
  const effectiveContainers = getEffectiveOperationalContainers(matchedDraft.containers);
  const currentValidationContext: PlanContainerValidationContext = {
    containerSpecs: containers,
    loadingRule,
    repackConfig,
    strategySnapshot: currentPlan.strategySnapshot,
    oceanRules,
    orders,
    fallbackDestCountry: currentPlan.destCountry,
    weightedLoadPct: currentPlan.weightedLoadPct,
  };
  // R11-P1-5: shared current-eligibility check for default selection, badges and the
  // no-feasible-plan banner; cached per plan id for this render.
  const planEligibilityCache = new Map<string, boolean>();
  const isPlanEligible = (p: LoadingPlanCandidate): boolean => {
    const cached = planEligibilityCache.get(p.id);
    if (cached !== undefined) return cached;
    const eligible = isPlanCurrentlyEligible({
      plan: p,
      currentPlan,
      currentContainers: matchedDraft.containers,
      currentRemovedUnits: matchedDraft.removedUnits,
      context: currentValidationContext,
      units,
      locale,
    });
    planEligibilityCache.set(p.id, eligible);
    return eligible;
  };
  // Group plans by task batches for quick order/batch switching
  const taskGroups = Array.from(new Set(plans.map((p) => p.taskNo))).map((tNo) => {
    const groupPlans = plans.filter((p) => p.taskNo === tNo);
    const selection = resolveWorkbenchRecommendedSelection(groupPlans, isPlanEligible);
    const rep = selection.defaultPlan ?? groupPlans[0];
    return {
      taskNo: tNo,
      label: `${rep.orderNos.join('+')} (${rep.planStatus})`,
      plans: groupPlans,
      defaultPlan: selection.defaultPlan ?? groupPlans[0],
    };
  });
  const displaySelection = resolveWorkbenchRecommendedSelection(displayPlans, isPlanEligible);
  const effectiveRecommendedPlan = displaySelection.recommendedPlan;
  const operationalSelected = isOperationalSelectedPlan(currentPlan, units);
  // R7-P0-3: legacy selected records without a frozen snapshot require explicit revalidation.
  const operationalSnapshotMissing =
    operationalSelected && !readOperationalSnapshot(currentPlan.strategySnapshot);
  const planQualification = getPlanJobOutputQualification({
    plan: currentPlan,
    containers: matchedDraft.containers,
    removedUnits: matchedDraft.removedUnits,
    context: currentValidationContext,
    operationalSelected,
    locale,
  });
  const jobOutputBlocked = planQualification.blocked;
  const listSeparator = locale === 'zh' ? '、' : ', ';
  const blockerReasons = formatPlanBlockerReasons({
    blockers: planQualification.blockers,
    unplacedCount: planQualification.unplacedCount,
    locale,
  });
  const traceDisplayContext = resolveFrozenIppcTraceContext(currentPlan);
  const hasRecommendedCandidate = Boolean(effectiveRecommendedPlan);
  // Domain rule-hit text is emitted by the pure engine layer in zh; this prefix is a
  // machine-matched token used to pick the no-feasible-plan diagnostics, not UI copy.
  const noFeasibleDiagnostics = currentPlan.ruleHits
    .filter(isNoFeasibleTrace)
    .map((h) => displayRuleTrace(h, locale, traceDisplayContext).action);
  const currentVersionNo = currentPlan.currentVersionNo ?? 1;
  const plannedVersion = currentPlan.version ?? currentVersionNo;
  const activeConflict =
    planConflictBanner && planConflictBanner.planId === currentPlan.id ? planConflictBanner : null;
  const recoveredDraft =
    canEditPlan &&
    currentUserId &&
    !matchedDraft.dirty &&
    !dismissedDraftPlanIds.includes(currentPlan.id)
      ? loadDraftFromSession(currentUserId, currentPlan.id)
      : null;

  const pendingRecoveredDraftBlockingSelect = Boolean(recoveredDraft);
  const selectBlockedByDraft =
    isSelectBlockedByUnsavedDraft(matchedDraft) || pendingRecoveredDraftBlockingSelect;

  const activeCtn = resolveEffectiveActiveContainer(
    matchedDraft.containers,
    matchedDraft.activeContainerId,
  );
  const containerSpec = containers.find((c) => c.code === activeCtn?.containerCode) ?? containers[0];
  const sequencedActivePlacements = activeCtn ? sequencedContainerPlacements(activeCtn.placements) : [];
  const selectedPlacement =
    sequencedActivePlacements.find((p) => p.unitId === matchedDraft.selectedUnitId) ?? null;

  const placedInDraftIds = new Set(effectiveContainers.flatMap((c) => c.placements.map((p) => p.unitId)));
  const unplannedUnits = units.filter((u) => currentPlan.orderIds.includes(u.orderId) && !placedInDraftIds.has(u.id));
  const activePrintSession =
    printSession &&
    printSession.planId === currentPlan.id &&
    (printSession.draftPreview ||
      (printSession.planVersion === plannedVersion &&
        effectiveContainers.some(
          (c) => c.id === printSession.containerId && c.planId === currentPlan.id,
        )))
      ? printSession
      : null;
  const activePrintCtn = activePrintSession?.container ?? null;
  // R9-P0-1: only a button-triggered, server-re-qualified print may populate the
  // independent print host; an open preview stays inside the hidden #root dialog.
  const printableHostSession = resolvePrintableHostSession({
    previewSession: activePrintSession,
    authorizedSession: printHostSession,
    printing: printTriggerNonce > 0,
    jobOutputBlocked,
  });
  printableHostMountedRef.current =
    printableHostSession && printHostSession
      ? { session: printableHostSession, nonce: printTriggerNonce }
      : null;
  const printHostTarget = printableHostSession ? ensureSmartPackPrintHost(document) : null;

  const handleRevalidateSelection = async () => {
    if (!currentPlan || revalidatingSelection) return;
    setRevalidatingSelection(true);
    try {
      await requestJson<{ plan: LoadingPlanCandidate }>(
        `/plans/${encodeURIComponent(currentPlan.id)}/revalidate-selection`,
        { method: 'POST', body: { expectedVersion: plannedVersion } },
      );
      await hydrateAll();
      showToast(t('sp.toast.revalidateSelectionOk'), 'ok');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        showToast(t('sp.toast.revalidateSelectionConflict'), 'warn');
      } else {
        showToast(
          err instanceof ApiError ? err.message : t('sp.toast.revalidateSelectionFailed'),
          'err',
        );
      }
    } finally {
      setRevalidatingSelection(false);
    }
  };

  const handleExportSteps = async () => {
    if (!activeCtn || !isEffectiveOperationalContainer(activeCtn)) return;
    if (jobOutputBlocked) {
      showToast(t('sp.toast.jobOutputBlocked', { reasons: blockerReasons }), 'err');
      return;
    }
    if (matchedDraft.dirty) {
      // R6-P0-1: unsaved 3D drafts are offline previews only and must carry an explicit
      // draft marker rather than masquerade as a formal construction instruction.
      exportContainerStepsCsv(activeCtn, currentPlan.orderNos, locale, { draftPreview: true });
      showToast(t('sp.toast.draftCsvExported'), 'warn');
      return;
    }
    try {
      await plansApi.downloadStepsCsv(currentPlan.id, activeCtn.id, locale);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : t('sp.toast.exportStepsFailed'), 'err');
    }
  };

  const handleOpenPrint = async (ctn: SolvedContainer) => {
    if (jobOutputBlocked) {
      showToast(t('sp.toast.jobOutputBlocked', { reasons: blockerReasons }), 'err');
      return;
    }
    // A new preview must never inherit a previously authorized print-host mount.
    setPrintHostSession(null);
    const baseGateParams = {
      planId: currentPlan.id,
      containerId: ctn.id,
      expectedVersion: plannedVersion,
      localBlocked: false,
    };
    // R7-P0-1: unsaved 3D drafts remain an offline preview with an explicit draft marker.
    if (matchedDraft.dirty) {
      const draftGate = evaluatePlanPrintGate({
        ...baseGateParams,
        draftDirty: true,
        locale,
      });
      if (draftGate.allowed) {
        setPrintSession({
          planId: currentPlan.id,
          containerId: ctn.id,
          planVersion: plannedVersion,
          orderNos: [...currentPlan.orderNos],
          container: ctn,
          draftPreview: true,
        });
      }
      return;
    }
    if (printCheckPending) return;
    const token = ++printRequestTokenRef.current;
    const request: PrintRequestContext = {
      token,
      planId: currentPlan.id,
      containerId: ctn.id,
      expectedVersion: plannedVersion,
    };
    setPrintCheckPending(true);
    try {
      // R7-P0-1 / R8-P0-2: formal printing consumes the same server eligibility verdict
      // and server-qualified print payload as the step CSV export for this plan version.
      const { eligibility, printData } = await fetchPlanOutputPrintPackage({
        planId: request.planId,
        containerId: request.containerId,
        expectedVersion: request.expectedVersion,
      });
      const result = reconcilePrintResponseForCurrentView({
        request,
        latestToken: printRequestTokenRef.current,
        current: printViewRef.current,
        eligibility,
        printData,
        locale,
      });
      if (request.token !== printRequestTokenRef.current) return;
      if (!result.accepted) {
        showToast(t('sp.toast.printResponseSuperseded'), 'warn');
        return;
      }
      if (!result.allowed || !result.session) {
        showToast(t('sp.toast.jobOutputBlocked', { reasons: result.reasons }), 'err');
        return;
      }
      setPrintSession(result.session);
    } catch (err) {
      if (request.token !== printRequestTokenRef.current) return;
      showToast(
        err instanceof ApiError
          ? err.message
          : t('sp.toast.printQualificationUnavailable'),
        'err',
      );
    } finally {
      setPrintCheckPending(false);
    }
  };

  const handlePrintFormalSheet = async () => {
    const session = activePrintSession;
    if (!session) return;
    if (session.draftPreview) {
      // Draft previews are explicitly marked offline drafts; mount them transiently for
      // printing and clear them once printing completes (R9-P0-1).
      setPrintHostSession(session);
      setPrintTriggerNonce((nonce) => nonce + 1);
      return;
    }
    if (printTriggerPending) return;
    const token = ++printRequestTokenRef.current;
    const request: PrintRequestContext = {
      token,
      planId: session.planId,
      containerId: session.containerId,
      expectedVersion: session.planVersion,
    };
    setPrintTriggerPending(true);
    try {
      // R8-P0-2: re-verify the same plan version and container with the server right
      // before printing; a preview invalidated by concurrent void/edit is never printed.
      const { eligibility, printData } = await fetchPlanOutputPrintPackage({
        planId: request.planId,
        containerId: request.containerId,
        expectedVersion: request.expectedVersion,
      });
      const result = reconcilePrintResponseForCurrentView({
        request,
        latestToken: printRequestTokenRef.current,
        current: printViewRef.current,
        eligibility,
        printData,
        locale,
      });
      if (request.token !== printRequestTokenRef.current) return;
      if (!result.accepted) {
        setPrintSession(null);
        showToast(t('sp.toast.printResponseSuperseded'), 'warn');
        return;
      }
      if (!result.allowed || !result.session) {
        setPrintSession(null);
        showToast(t('sp.toast.jobOutputBlocked', { reasons: result.reasons }), 'err');
        return;
      }
      // R9-P0-1: mount the server-re-qualified snapshot briefly; the print effect unmounts
      // it once the browser print dialog finishes, so no formal sheet lingers in print media.
      setPrintHostSession(result.session);
      setPrintTriggerNonce((nonce) => nonce + 1);
    } catch (err) {
      if (request.token !== printRequestTokenRef.current) return;
      showToast(
        err instanceof ApiError
          ? err.message
          : t('sp.toast.printQualificationUnavailable'),
        'err',
      );
    } finally {
      setPrintTriggerPending(false);
    }
  };

  const handleRotateSelected = () => {
    if (!canEditDraft || !activeCtn || !selectedPlacement) return;
    const cand = {
      ...selectedPlacement,
      sizeXMm: selectedPlacement.sizeYMm,
      sizeYMm: selectedPlacement.sizeXMm,
      rotated90: !selectedPlacement.rotated90,
    };
    const chk = validateUnitMove(
      cand,
      activeCtn.placements,
      containerSpec,
      loadingRule,
      repackConfig,
      currentPlan.strategySnapshot.crossPalletSupport,
      currentPlan.strategySnapshot,
    );
    if (chk.ok) {
      updatePlacementInDraft(activeCtn.id, selectedPlacement.unitId, {
        x: selectedPlacement.posXMm,
        y: selectedPlacement.posYMm,
        z: selectedPlacement.posZMm,
        rotated90: !selectedPlacement.rotated90,
      });
    } else {
      showToast(t('sp.toast.rotateBlocked', { reason: chk.reasons[0] }), 'err');
    }
  };

  return (
    <div className="space-y-3">
      {/* Top Plan Context & 3-Candidate Switcher Bar */}
      <Card className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('sp.workbench.taskSwitcherAriaLabel')}
            value={currentPlan.taskNo}
            onChange={(e) => {
              const grp = taskGroups.find((g) => g.taskNo === e.target.value);
              if (grp?.defaultPlan) setActivePlan(grp.defaultPlan.id);
            }}
            className="h-8 rounded-lg border border-line bg-canvas px-2.5 font-mono text-xs font-semibold text-ink"
          >
            {taskGroups.map((g) => (
              <option key={g.taskNo} value={g.taskNo}>
                {g.label}
              </option>
            ))}
          </select>

          {/* 3 Candidate Capsules */}
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-canvas p-0.5">
            {displayPlans.map((p) => {
              const active = p.id === currentPlan.id;
              const shortTitle =
                p.strategyCode === 'MAX_UTIL'
                  ? t('sp.workbench.strategyMaxUtil')
                  : p.strategyCode === 'MIN_TEU'
                    ? t('sp.workbench.strategyMinTeu')
                    : t('sp.workbench.strategyBalanced');
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActivePlan(p.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    active ? 'bg-card text-ink shadow-xs ring-1 ring-accent/50' : 'text-ink-soft hover:bg-black/5'
                  }`}
                >
                  {effectiveRecommendedPlan?.id === p.id && <Award className="h-3.5 w-3.5 text-accent-strong" />}
                  <span>{shortTitle}</span>
                  <span className="num font-mono font-semibold text-ok">{p.weightedLoadPct}%</span>
                  <span className="num text-[10px] text-muted">({p.totalTeu}T)</span>
                </button>
              );
            })}
          </div>

          <Button size="sm" variant="ghost" icon={<Columns3 className="h-3.5 w-3.5" />} onClick={() => setCompareModalOpen(true)}>
            {t('sp.workbench.compareButton')}
          </Button>
          <Button size="sm" variant="ghost" icon={<ListChecks className="h-3.5 w-3.5" />} onClick={() => setRulesModalOpen(true)}>
            {t('sp.workbench.ruleTraceButton', { count: currentPlan.ruleHits.length })}
          </Button>
          <Button size="sm" variant="ghost" icon={<FileSpreadsheet className="h-3.5 w-3.5" />} onClick={() => setSummaryModalOpen(true)}>
            {t('sp.workbench.containerSummaryButton', { count: effectiveContainers.length })}
          </Button>
        </div>

        {/* Status-driven Action Cluster */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="num rounded bg-ink px-2 py-1 font-mono text-[11px] font-semibold text-white">
            v{currentVersionNo}
          </span>
          <span className="rounded bg-canvas px-2 py-1 text-[11px] font-semibold text-ink-soft">
            {t('sp.workbench.statusLabel', { status: currentPlan.planStatus })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={<History className="h-3.5 w-3.5" />}
            onClick={() => {
              setVersionsModalOpen(true);
              void fetchPlanVersions(currentPlan.id);
            }}
          >
            {t('sp.workbench.historyButton')}
          </Button>
          {canEditPlan && currentPlan.planStatus === 'CANDIDATE' && (
            <>
              {isSelectBlockedByUnsavedDraft(matchedDraft) && (
                <span className="text-[11px] font-medium text-warn">
                  {t('sp.workbench.saveBeforeSelect')}
                </span>
              )}
              {pendingRecoveredDraftBlockingSelect && (
                <span className="text-[11px] font-medium text-warn">
                  {t('sp.toast.selectBlockedPendingDraft')}
                </span>
              )}
              <Button
                size="sm"
                variant="primary"
                icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                disabled={savingDraft || draftEditLocked || selectBlockedByDraft}
                title={
                  isSelectBlockedByUnsavedDraft(matchedDraft)
                    ? t('sp.toast.selectBlockedUnsavedDraft')
                    : pendingRecoveredDraftBlockingSelect
                      ? t('sp.toast.selectBlockedPendingDraft')
                      : undefined
                }
                onClick={() => selectPlan(currentPlan.id)}
              >
                {t('sp.workbench.selectPlan')}
              </Button>
            </>
          )}
          {activeCtn && (
            <>
              <Button
                size="sm"
                variant="secondary"
                icon={<Download className="h-3.5 w-3.5" />}
                disabled={jobOutputBlocked}
                title={jobOutputBlocked ? blockerReasons : undefined}
                onClick={() => void handleExportSteps()}
              >
                {t('sp.print.exportStepsButton')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={<Printer className="h-3.5 w-3.5" />}
                disabled={jobOutputBlocked || printCheckPending}
                title={jobOutputBlocked ? blockerReasons : undefined}
                onClick={() => void handleOpenPrint(activeCtn)}
              >
                {t('sp.print.printButton')}
              </Button>
            </>
          )}
          {canWriteRole && currentPlan.planStatus === 'SELECTED' && currentPlan.orderIds[0] && (
            <Button size="sm" variant="danger" icon={<Ban className="h-3.5 w-3.5" />} onClick={() => voidOrderPlans(currentPlan.orderIds[0])}>
              {t('sp.workbench.voidOrderPlans')}
            </Button>
          )}
        </div>
      </Card>

      {/* Optimistic Lock Conflict Banner */}
      {activeConflict && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bad/40 bg-bad-soft px-4 py-2.5 text-xs text-bad">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {activeConflict.code === 'ORDER_ALREADY_SELECTED'
                ? t('sp.workbench.orderSelectedConflict', { message: activeConflict.message })
                : t('sp.workbench.versionConflict', { message: activeConflict.message })}
              {matchedDraft.dirty ? t('sp.workbench.versionConflictLocalBackup') : ''}
            </span>
          </div>
          <Button size="sm" variant="danger" onClick={() => dismissConflictAndReload()}>
            {t('sp.workbench.refreshToLatest')}
          </Button>
        </div>
      )}

      {/* Local Session Draft Recovery Banner */}
      {recoveredDraft && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/40 bg-warn-soft px-4 py-2.5 text-xs text-warn">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {t('sp.workbench.draftRecoveryDetected', {
                savedAt: new Date(recoveredDraft.savedAt).toLocaleString(),
                versionDetail:
                  recoveredDraft.baseVersion !== currentVersionNo
                    ? t('sp.workbench.draftRecoveryVersionStale', {
                        baseVersion: recoveredDraft.baseVersion,
                        currentVersionNo,
                      })
                    : t('sp.workbench.draftRecoveryVersionCurrent', {
                        baseVersion: recoveredDraft.baseVersion,
                      }),
              })}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                dismissRecoveredDraft(currentPlan.id);
                setDismissedDraftPlanIds((prev) => [...prev, currentPlan.id]);
              }}
            >
              {t('sp.workbench.draftRecoveryDiscard')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                restoreRecoveredDraft(recoveredDraft);
                setDismissedDraftPlanIds((prev) => [...prev, currentPlan.id]);
              }}
            >
              {t('sp.workbench.draftRecoveryRestore')}
            </Button>
          </div>
        </div>
      )}

      {/* Legacy selected-plan snapshot missing banner (R7-P0-3) */}
      {operationalSnapshotMissing && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/40 bg-warn-soft px-4 py-2.5 text-xs text-warn">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-medium">{t('sp.workbench.selectionSnapshotMissing')}</div>
              <div className="mt-0.5">{t('sp.workbench.revalidateSelectionHint')}</div>
            </div>
          </div>
          {canWriteRole && (
            <Button
              size="sm"
              variant="primary"
              disabled={revalidatingSelection || savingDraft || draftEditLocked}
              onClick={() => void handleRevalidateSelection()}
            >
              {revalidatingSelection
                ? t('sp.workbench.revalidatingSelection')
                : t('sp.workbench.revalidateSelection')}
            </Button>
          )}
        </div>
      )}

      {/* Hard-constraint failure / no-feasible-plan Banner (R4-P0-3) */}
      {(jobOutputBlocked || !hasRecommendedCandidate) && !operationalSnapshotMissing && (
        <div className="flex items-start gap-2 rounded-xl border border-bad/40 bg-bad-soft px-4 py-2.5 text-xs text-bad">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <div className="font-medium">
              {!hasRecommendedCandidate
                ? t('sp.workbench.noFeasiblePlanBanner')
                : t('sp.workbench.hardFailBanner', { reasons: blockerReasons })}
            </div>
            {!hasRecommendedCandidate && (blockerReasons || noFeasibleDiagnostics[0]) && (
              <div>
                {blockerReasons ||
                  (noFeasibleDiagnostics[0] || t('sp.workbench.noFeasiblePlanDetail'))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Role / Status Read-only Lock Banner */}
      {!canEditPlan && (
        <div className="flex items-center gap-2 rounded-xl border border-line bg-canvas px-4 py-2 text-xs text-ink-soft">
          <Lock className="h-3.5 w-3.5 shrink-0 text-muted" />
          <span>
            {isLockedStatus
              ? t('sp.workbench.lockedStatusBanner', {
                  status: currentPlan.planStatus,
                  replanHint:
                    canWriteRole && currentPlan.planStatus === 'SELECTED'
                      ? t('sp.workbench.lockedStatusReplanHint')
                      : '',
                })
              : lockedBySelectedOrder
                ? t('sp.workbench.orderSelectedLockedBanner', {
                    orderNos: currentPlan.orderNos.join(listSeparator),
                  })
                : t('sp.workbench.readOnlyRoleBanner')}
          </span>
        </div>
      )}

      {/* Main 3-Column LoadPlanner Layout: Left Containers (w-60) + Center 3D Viewport (flex-1) + Right Maritime Physics (w-72) */}
      <div className="flex flex-col gap-3 lg:flex-row">
        {/* Left Sidebar: Container Fleet & Bearing Legend */}
        <Card className="flex w-full shrink-0 flex-col gap-3 p-3.5 lg:w-60">
          <div className="flex items-center justify-between border-b border-line pb-2">
            <div>
              <div className="text-xs font-semibold text-ink">{t('sp.workbench.containerListTitle')}</div>
              <div className="num font-mono text-[10.5px] text-muted">{currentPlan.planNo}</div>
            </div>
            {matchedDraft.dirty && <span className="rounded bg-warn-soft px-1.5 py-0.5 text-[10px] font-semibold text-warn">{t('sp.workbench.unsavedBadge')}</span>}
          </div>

          {canEditPlan && (
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              disabled={savingDraft || draftEditLocked}
              onClick={repackDraftOrder}
              className="w-full"
            >
              {savingDraft ? t('sp.workbench.repackOrderBusy') : t('sp.workbench.repackOrderButton')}
            </Button>
          )}

          <div className="space-y-1.5 overflow-y-auto">
            {effectiveContainers.map((c) => {
              const active = c.id === activeCtn?.id;
              return (
                <div
                  key={c.id}
                  onClick={() => setEditorActiveContainer(c.id)}
                  className={`cursor-pointer rounded-lg border p-2.5 text-xs transition-colors ${
                    active ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/40' : 'border-line bg-card hover:bg-canvas'
                  }`}
                >
                  <div className="flex items-center justify-between font-semibold text-ink">
                    <span className="flex items-center gap-1.5">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          c.checks.triState === 'PASS' ? 'bg-ok' : c.checks.triState === 'TOLERATE' ? 'bg-accent' : 'bg-bad'
                        }`}
                      />
                      #{c.containerSeq} · {c.containerCode}
                    </span>
                    <span className="num font-mono font-semibold text-ok">{c.volumeLoadPct}%</span>
                  </div>
                  <div className="num mt-1 flex items-center justify-between font-mono text-[10.5px] text-muted">
                    <span>
                      {t('sp.workbench.containerUnitsMeta', {
                        unitCount: c.unitCount,
                        cargoWeightKg: c.cargoWeightKg,
                        plural: c.unitCount === 1 ? '' : 's',
                      })}
                    </span>
                    <span>{c.virtualCtnNo ? c.virtualCtnNo.slice(-5) : t('sp.workbench.draftLabel')}</span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-auto border-t border-line pt-2.5 text-[11px] text-muted">
            <div className="mb-1.5 font-semibold uppercase tracking-wider text-[10px]">{t('sp.workbench.bearingLegendTitle')}</div>
            <div className="grid grid-cols-2 gap-1">
              <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-[#1e40af]" /> {t('sp.workbench.bearingLegendA')}</span>
              <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-[#0284c7]" /> {t('sp.workbench.bearingLegendB')}</span>
              <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-[#15803d]" /> {t('sp.workbench.bearingLegendC')}</span>
              <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-[#f59e0b]" /> {t('sp.workbench.bearingLegendD')}</span>
            </div>
          </div>
        </Card>

        {/* Center C-Position: Native Realistic 3D Viewport */}
        <Card className="min-w-0 flex-1 p-3.5">
          {activeCtn && (
            <>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                <div className="text-xs text-muted">
                  {canEditDraft ? (
                    <>
                      {t('sp.workbench.editHintDrag')}
                      <kbd className="rounded border border-line px-1 font-mono">R</kbd>
                      {t('sp.workbench.editHintAfterRotateKey')}
                      <kbd className="rounded border border-line px-1 font-mono">Del</kbd>
                      {t('sp.workbench.editHintAfterDelKey')}
                    </>
                  ) : (
                    <span>
                      {draftEditLocked
                        ? t('sp.workbench.draftEditLocked')
                        : lockedBySelectedOrder
                          ? t('sp.workbench.orderSelectedLockedHint')
                          : t('sp.workbench.readOnlyViewportHint')}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <div className="flex items-center gap-1">
                    <span className="text-muted">{t('sp.workbench.containerTypeLabel')}</span>
                    <select
                      disabled={!canEditDraft || savingDraft}
                      value={activeCtn.containerCode}
                      onChange={(e) => changeDraftContainerType(activeCtn.id, e.target.value)}
                      className="h-8 rounded-lg border border-line bg-card px-2 font-mono font-semibold text-ink disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {containers.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code}
                        </option>
                      ))}
                    </select>
                  </div>
                  {canEditPlan && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                        disabled={savingDraft || draftEditLocked}
                        onClick={() => repackDraftSingleContainer(activeCtn.id)}
                      >
                        {t('sp.workbench.repackContainerButton')}
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<Save className="h-3.5 w-3.5" />}
                        disabled={savingDraft || draftEditLocked}
                        onClick={saveEditorDraft}
                      >
                        {savingDraft ? t('sp.workbench.savingButton') : t('sp.workbench.saveButton')}
                      </Button>
                    </>
                  )}
                </div>
              </div>

              <SmartPackViewport
                mode={canEditDraft ? 'edit' : 'preview'}
                readOnly={!canEditDraft}
                kdMode={true}
                plan={currentPlan}
                containers={effectiveContainers}
                activeContainerId={activeCtn.id}
                selectedUnitId={matchedDraft.selectedUnitId}
                heightClass="h-[490px]"
              />
            </>
          )}
        </Card>

        {/* Right Sidebar: Selected Unit + Maritime Physics & CTU Segment Balance (single source of truth) */}
        {activeCtn && (
          <Card className="flex w-full shrink-0 flex-col gap-3 p-3.5 lg:w-72">
            {selectedPlacement ? (
              <div className="rounded-lg border border-accent/40 bg-accent-soft/45 p-3 text-xs">
                <div className="flex items-center justify-between font-semibold text-ink">
                  <span className="truncate">{selectedPlacement.unitName}</span>
                  <span className="num rounded bg-ink px-1.5 py-0.5 font-mono text-[10px] text-white">
                    {t('sp.workbench.stepBadge', { step: selectedPlacement.loadStepNo })}
                  </span>
                </div>
                <div className="num mt-1 font-mono text-[11px] text-ink-soft">
                  {t('sp.workbench.unitMetaLine', {
                    unitCode: selectedPlacement.unitCode,
                    bearingLevel: selectedPlacement.bearingLevel,
                    grossWeightKg: selectedPlacement.grossWeightKg,
                  })}
                </div>
                <div className="num mt-0.5 font-mono text-[11px] text-muted">
                  {t('sp.workbench.unitSizeLine', {
                    x: selectedPlacement.sizeXMm,
                    y: selectedPlacement.sizeYMm,
                    z: selectedPlacement.sizeZMm,
                  })}
                </div>
                <div className="num mt-0.5 font-mono text-[11px] text-accent-strong">
                  {t('sp.workbench.unitPositionLine', {
                    x: selectedPlacement.posXMm,
                    y: selectedPlacement.posYMm,
                    z: selectedPlacement.posZMm,
                  })}
                </div>
                {canEditPlan && (
                  <div className="mt-2 flex gap-1.5">
                    <Button size="sm" variant="secondary" icon={<RotateCw className="h-3 w-3" />} onClick={handleRotateSelected} disabled={draftEditLocked} className="flex-1">
                      {t('sp.workbench.rotate90Button')}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      icon={<Trash2 className="h-3 w-3" />}
                      onClick={() => removeUnitFromDraft(activeCtn.id, selectedPlacement.unitId)}
                      disabled={draftEditLocked}
                      className="flex-1"
                    >
                      {t('sp.workbench.removeButton')}
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-line bg-canvas p-3 text-xs text-muted">
                {t('sp.workbench.selectUnitHint')}
              </div>
            )}

            {/* CTU 3-Segment Axial Balance Bar */}
            <div className="rounded-lg border border-line bg-canvas/50 p-3 text-xs">
              <div className="flex items-center justify-between font-semibold text-ink">
                <span>{t('sp.workbench.ctuBalanceTitle')}</span>
                <span className="num font-mono text-[10.5px] text-muted">{t('sp.workbench.ctuBalanceLimit')}</span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                {activeCtn.checks.segmentSharesPct.map((pct, i) => {
                  const isEnd = i === 0 || i === activeCtn.checks.segmentSharesPct.length - 1;
                  const over = isEnd && pct > 45;
                  return (
                    <div key={i} className="rounded border border-line bg-card p-1.5">
                      <div className="text-[10px] text-muted">
                        {i === 0
                          ? t('sp.workbench.segmentFront')
                          : i === 1
                            ? t('sp.workbench.segmentMiddle')
                            : t('sp.workbench.segmentDoor')}
                      </div>
                      <div className={`num font-semibold ${over ? 'text-bad' : 'text-ink'}`}>{pct}%</div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-canvas">
                        <div className={`h-full ${over ? 'bg-bad' : 'bg-accent'}`} style={{ width: `${Math.min(100, pct * 1.6)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Maritime Tri-State Checks */}
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between font-semibold text-ink">
                <span>{t('sp.workbench.triStateTitle')}</span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                    activeCtn.checks.triState === 'PASS'
                      ? 'bg-ok-soft text-ok'
                      : activeCtn.checks.triState === 'TOLERATE'
                        ? 'bg-warn-soft text-warn'
                        : 'bg-bad-soft text-bad'
                  }`}
                >
                  {activeCtn.checks.triState}
                </span>
              </div>
              <div className="space-y-1 rounded-lg border border-line bg-card p-2.5 text-[11px]">
                {activeCtn.checks.items.map((item) => (
                  <div key={item.code} className="flex items-center justify-between gap-2 border-b border-line/40 py-1 last:border-0">
                    <span className="text-muted">{localizeCheckLabel(item, locale)}</span>
                    <span
                      className={`num font-mono font-semibold ${
                        item.status === 'PASS' ? 'text-ok' : item.status === 'TOLERATE' ? 'text-warn' : 'text-bad'
                      }`}
                    >
                      {localizeCheckActualText(item, locale)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Maritime Sway Bracing Suggestions */}
            {activeCtn.checks.braceSuggestions.length > 0 && (
              <div className="mt-auto rounded-lg border border-warn/30 bg-warn-soft p-2.5 text-[11px] text-warn">
                <div className="font-semibold">{t('sp.workbench.braceSuggestionsTitle')}</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {activeCtn.checks.braceSuggestions.map((s, i) => (
                    <li key={i}>{localizeBraceSuggestion(s, locale)}</li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
        )}
      </div>

      {/* Bottom 3-Tab Table (matching LoadPlanner ItemTable) */}
      {activeCtn && (
        <Card className="p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl<'inside' | 'removed' | 'unplanned'>
              size="sm"
              label={t('sp.workbench.detailSwitchLabel')}
              value={bottomTab}
              onChange={setBottomTab}
              options={[
                { value: 'inside', label: t('sp.workbench.detailTabInside', { count: activeCtn.placements.length }) },
                { value: 'removed', label: t('sp.workbench.detailTabRemoved', { count: matchedDraft.removedUnits.length }) },
                { value: 'unplanned', label: t('sp.workbench.detailTabUnplanned', { count: unplannedUnits.length }) },
              ]}
            />
            <span className="num font-mono text-xs text-muted">
              {t('sp.workbench.currentVgmPrefix')}
              <b className="text-ink">{activeCtn.checks.vgmWeightKg.toLocaleString()} kg</b>
              {t('sp.workbench.currentVgmSeparator')}
              <b className="text-ok">{activeCtn.volumeLoadPct}%</b>
            </span>
          </div>

          <div className="max-h-56 overflow-y-auto">
            {bottomTab === 'inside' && (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-canvas/70 text-muted">
                  <tr>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colLoadingStep')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colPalletNo')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colPartName')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colDimensionsMm')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colPositionXyz')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colBearingHazmat')}</th>
                    <th className="px-2 py-2 text-right font-medium">{t('sp.workbench.colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sequencedActivePlacements.map((p) => (
                    <tr
                      key={p.unitId}
                      onClick={() => setEditorSelectedUnit(p.unitId)}
                      className={`cursor-pointer border-b border-line/60 ${
                        p.unitId === matchedDraft.selectedUnitId ? 'bg-accent-soft/60' : 'hover:bg-black/[0.02]'
                      }`}
                    >
                      <td className="num px-2 py-1.5 font-mono font-semibold text-accent-strong">{t('sp.workbench.stepCell', { step: p.loadStepNo })}</td>
                      <td className="num px-2 py-1.5 font-mono">{p.unitCode}</td>
                      <td className="px-2 py-1.5 text-ink">{p.unitName}</td>
                      <td className="num px-2 py-1.5 font-mono text-ink-soft">
                        {p.sizeXMm}×{p.sizeYMm}×{p.sizeZMm}
                      </td>
                      <td className="num px-2 py-1.5 font-mono text-muted">
                        ({p.posXMm}, {p.posYMm}, {p.posZMm})
                      </td>
                      <td className="px-2 py-1.5 font-mono">
                        {p.bearingLevel} · {p.isHazmat ? <span className="text-bad">{t('sp.workbench.hazmatTag')}</span> : t('sp.workbench.generalCargoTag')}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        {canEditPlan ? (
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={draftEditLocked}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeUnitFromDraft(activeCtn.id, p.unitId);
                            }}
                          >
                            {t('sp.workbench.removeButton')}
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted">{t('sp.workbench.readOnlyTag')}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {(bottomTab === 'removed' || bottomTab === 'unplanned') && (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-canvas/70 text-muted">
                  <tr>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colPalletNo')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colPartName')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colDimensionsMm')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colGrossWeightKg')}</th>
                    <th className="px-2 py-2 font-medium">{t('sp.workbench.colBearingLevel')}</th>
                    <th className="px-2 py-2 text-right font-medium">{t('sp.workbench.colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(bottomTab === 'removed' ? matchedDraft.removedUnits : unplannedUnits).map((u) => (
                    <tr key={u.id} className="border-b border-line/60 hover:bg-black/[0.02]">
                      <td className="num px-2 py-2 font-mono font-semibold text-ink">{u.unitCode}</td>
                      <td className="px-2 py-2">{u.unitName}</td>
                      <td className="num px-2 py-2 font-mono text-ink-soft">
                        {u.lengthMm}×{u.widthMm}×{u.heightMm}
                      </td>
                      <td className="num px-2 py-2 font-mono">{u.grossWeightKg}</td>
                      <td className="px-2 py-2 font-mono">{u.bearingLevel}</td>
                      <td className="px-2 py-2 text-right">
                        {canEditPlan ? (
                          <Button
                            size="sm"
                            variant="primary"
                            icon={<Plus className="h-3 w-3" />}
                            disabled={draftEditLocked}
                            onClick={() => addUnitToDraft(activeCtn.id, u.id)}
                          >
                            {t('sp.workbench.loadIntoContainer')}
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted">{t('sp.workbench.readOnlyTag')}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {(bottomTab === 'removed' ? matchedDraft.removedUnits : unplannedUnits).length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-muted">
                        {t('sp.workbench.emptyList')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      )}

      {/* Modal 1: Side-by-side 3 Candidate Comparison */}
      {compareModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-5xl p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-base font-semibold text-ink">{t('sp.workbench.compareModalTitle')}</h3>
              <button onClick={() => setCompareModalOpen(false)} className="rounded p-1 text-muted hover:bg-black/5">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
              {displayPlans.map((p) => (
                <Card key={p.id} className={`p-4 text-xs ${p.id === currentPlan.id ? '!border-accent ring-2 ring-accent/25' : ''}`}>
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-ink">{p.planNo}</span>
                    {effectiveRecommendedPlan?.id === p.id && <span className="rounded bg-ok-soft px-2 py-0.5 text-[10px] font-semibold text-ok">{t('sp.workbench.badgeSystemRecommended')}</span>}
                    {p.vetoFlag && <span className="rounded bg-bad-soft px-2 py-0.5 text-[10px] font-semibold text-bad">{t('sp.workbench.badgeVetoTriggered')}</span>}
                  </div>
                  <div className="mt-1 font-medium text-ink-soft">{strategyLabelForDisplay(p, locale)}</div>
                  <div className="mt-3 space-y-1.5 rounded-lg bg-canvas p-3 font-mono">
                    <div className="flex justify-between"><span>{t('sp.workbench.compareWeightedLoad')}</span><b className="text-ok">{p.weightedLoadPct}%</b></div>
                    <div className="flex justify-between"><span>{t('sp.workbench.compareMinContainerLoad')}</span><b>{p.minCtnLoadPct}%</b></div>
                    <div className="flex justify-between"><span>{t('sp.workbench.compareTotalContainers')}</span><b>{t('sp.workbench.compareTotalContainersValue', { containers: p.totalContainers, teu: p.totalTeu, plural: p.totalContainers === 1 ? '' : 's' })}</b></div>
                    <div className="flex justify-between"><span>{t('sp.workbench.compareTotalCargoWeight')}</span><b>{p.totalCargoKg.toLocaleString()} kg</b></div>
                    <div className="flex justify-between"><span>{t('sp.workbench.compareContainerMix')}</span><b>{p.containers.map((c) => c.containerCode).join('+')}</b></div>
                  </div>
                  {p.vetoReason && <div className="mt-2 rounded bg-bad-soft p-2 text-[11px] text-bad">{displayVetoReason(p.vetoReason, locale, findVetoReasonEvent(p.ruleHits, p.vetoReason))}</div>}
                  <div className="mt-3 flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setActivePlan(p.id);
                        setCompareModalOpen(false);
                      }}
                    >
                      {t('sp.workbench.viewIn3d')}
                    </Button>
                    {canWriteRole && p.planStatus === 'CANDIDATE' && (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={savingDraft || isSelectBlockedByUnsavedDraft(matchedDraft)}
                        title={
                          isSelectBlockedByUnsavedDraft(matchedDraft)
                            ? t('sp.toast.selectBlockedUnsavedDraft')
                            : undefined
                        }
                        onClick={() => {
                          selectPlan(p.id);
                          setCompareModalOpen(false);
                        }}
                      >
                        {t('sp.workbench.selectPlan')}
                      </Button>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* Modal 2: Rule Hit Trace Log */}
      {rulesModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-2xl p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-sm font-semibold text-ink">{t('sp.workbench.rulesModalTitle', { planNo: currentPlan.planNo })}</h3>
              <button onClick={() => setRulesModalOpen(false)} className="rounded p-1 text-muted hover:bg-black/5">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 max-h-[60vh] space-y-2 overflow-y-auto text-xs">
              {currentPlan.ruleHits.map((r) => (
                <div key={r.seq} className="rounded-lg border border-line bg-canvas/50 p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink">
                      {t('sp.workbench.ruleStepLine', { step: r.stepNo, ruleName: displayRuleTrace(r, locale, traceDisplayContext).name })}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        r.result === 'OK' ? 'bg-ok-soft text-ok' : r.result === 'WARN' ? 'bg-warn-soft text-warn' : 'bg-info-soft text-info'
                      }`}
                    >
                      {r.result}
                    </span>
                  </div>
                  <div className="mt-1 text-ink-soft">{displayRuleTrace(r, locale, traceDisplayContext).action}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* Modal 3: Container-level Summary Table & Batch Partial Void */}
      {summaryModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-4xl p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-sm font-semibold text-ink">{t('sp.workbench.summaryModalTitle', { planNo: currentPlan.planNo })}</h3>
              <button onClick={() => setSummaryModalOpen(false)} className="rounded p-1 text-muted hover:bg-black/5">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 max-h-[60vh] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-canvas/70 text-muted">
                  <tr>
                    <th className="px-2 py-2">{t('sp.workbench.colSelect')}</th>
                    <th className="px-2 py-2">{t('sp.workbench.colVirtualCtnNo')}</th>
                    <th className="px-2 py-2">{t('sp.workbench.containerTypeLabel')}</th>
                    <th className="px-2 py-2">{t('sp.workbench.colCargoWeightVgm')}</th>
                    <th className="px-2 py-2">{t('sp.workbench.colVolumeLoad')}</th>
                    <th className="px-2 py-2">{t('sp.workbench.colSegmentBalance')}</th>
                    <th className="px-2 py-2">{t('sp.workbench.colStatus')}</th>
                    <th className="px-2 py-2 text-right">{t('sp.workbench.colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {effectiveContainers.map((c) => (
                    <tr key={c.id} className="border-b border-line/60">
                      <td className="px-2 py-2">
                        <input
                          type="checkbox"
                          disabled={!canWriteRole || c.status !== 'WAIT_OP'}
                          checked={voidSelectionIds.includes(c.id)}
                          onChange={() =>
                            setVoidSelectionIds((prev) => (prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id]))
                          }
                          className="accent-accent"
                        />
                      </td>
                      <td className="num px-2 py-2 font-mono font-semibold">{c.virtualCtnNo ?? t('sp.workbench.draftContainerNo', { seq: c.containerSeq })}</td>
                      <td className="px-2 py-2 font-semibold">{c.containerCode}</td>
                      <td className="num px-2 py-2 font-mono">{c.cargoWeightKg} / {c.checks.vgmWeightKg}kg</td>
                      <td className="num px-2 py-2 font-mono font-semibold text-ok">{c.volumeLoadPct}%</td>
                      <td className="num px-2 py-2 font-mono">{c.checks.segmentSharesPct.join(' / ')}%</td>
                      <td className="px-2 py-2">
                        {c.status === 'WAIT_OP'
                          ? t('sp.workbench.containerStatusWaitOp')
                          : c.status === 'OPERATED'
                            ? t('sp.workbench.containerStatusOperated')
                            : t('sp.workbench.containerStatusVoided')}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setEditorActiveContainer(c.id);
                            setSummaryModalOpen(false);
                          }}
                        >
                          {t('sp.workbench.switchToContainer')}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canWriteRole && (
              <div className="mt-4 flex justify-end gap-2 border-t border-line pt-3">
                <Button
                  size="sm"
                  variant="danger"
                  disabled={voidSelectionIds.length === 0}
                  onClick={() => {
                    voidContainers(currentPlan.id, voidSelectionIds);
                    setVoidSelectionIds([]);
                    setSummaryModalOpen(false);
                  }}
                >
                  {t('sp.workbench.voidSelectedContainers')}
                </Button>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Modal 4: Printable Instructions (on-screen preview only; isolated from print media) */}
      {activePrintSession && activePrintCtn && !jobOutputBlocked && (
        <div className="smartpack-print-preview fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="w-full max-w-4xl p-6">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h3 className="text-base font-semibold text-ink">
                {t('sp.print.heading')}
                {activePrintSession.draftPreview
                  ? t('sp.print.headingDraftSuffix')
                  : t('sp.print.headingPrintSuffix')}
              </h3>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Printer className="h-3.5 w-3.5" />}
                  disabled={printTriggerPending}
                  onClick={() => void handlePrintFormalSheet()}
                >
                  {t('sp.print.triggerButton')}
                </Button>
                <button
                  onClick={() => {
                    setPrintSession(null);
                    setPrintHostSession(null);
                  }}
                  className="rounded p-1 text-muted hover:bg-black/5"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="mt-4 max-h-[70vh] space-y-4 overflow-y-auto text-xs">
              <ConstructionPrintSheet
                container={activePrintSession.container}
                orderNos={activePrintSession.orderNos}
                draftPreview={activePrintSession.draftPreview}
                locale={locale}
              />
            </div>
          </Card>
        </div>
      )}

      {/* R8-P0-1 / R9-P0-1: only the transient, explicitly authorized print snapshot is
          portalled to the independent host outside #root, and only while printing. */}
      {printableHostSession && printHostTarget
        ? createPortal(
            <ConstructionPrintSheet
              container={printableHostSession.container}
              orderNos={printableHostSession.orderNos}
              draftPreview={printableHostSession.draftPreview}
              locale={locale}
            />,
            printHostTarget,
          )
        : null}

      <PlanVersionsModal
        open={versionsModalOpen}
        onClose={() => setVersionsModalOpen(false)}
        plan={currentPlan}
        versions={planVersions}
        loading={loadingVersions}
        canEditPlan={canEditPlan}
        saving={savingDraft || draftEditLocked}
        onRollback={(versionNo) => void rollbackPlanVersion(currentPlan.id, versionNo)}
      />
    </div>
  );
}
