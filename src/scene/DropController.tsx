import { useFrame, useThree } from '@react-three/fiber';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Raycaster, Vector2, Vector3, type Group, type Mesh } from 'three';
import { templateById } from '../data/templates';
import { withMaterialVolume } from '../domain/materials';
import { allowedOrientations, expandUnits, isBulk, orientedSize, placementBox, type Box } from '../domain/geometry';
import type { Id, ItemSpec, ItemTemplate, Placement, Plan, Vehicle } from '../domain/types';
import { getLocale, t } from '../i18n';
import { validateMove } from '../rules';
import { useStore } from '../state/store';
import { CARGO_TEMPLATE_MIME, CARGO_UNIT_MIME, isCargoDrag, type TemplateDragData } from '../ui/common/dragTypes';
import { addCargoToVehicle } from '../ui/data/placement';
import { boxToThree, setThree, toThree } from './coords';
import { DynamicSceneLabel, ghostMaterials, pointerToCargoPlane } from './DragController';
import { dragCandidate, dragContext } from './dragMath';
import { markNextPlacement } from './dropIn';
import { UNIT_BOX } from './materials';
import { compartmentAtX } from './tankMath';
import { UnitMesh } from './UnitMesh';

type DragPayload = { kind: 'unit'; unitId: Id } | ({ kind: 'template' } & TemplateDragData);

function readPayload(dt: DataTransfer): DragPayload | null {
  const unitId = dt.getData(CARGO_UNIT_MIME);
  if (unitId) return { kind: 'unit', unitId };
  const raw = dt.getData(CARGO_TEMPLATE_MIME);
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    const { templateId, quantity, stopId, volumeL } = data as Record<string, unknown>;
    if (typeof templateId !== 'string') return null;
    const litres = Number(volumeL);
    return {
      kind: 'template',
      templateId,
      quantity: Math.max(1, Math.round(Number(quantity) || 1)),
      stopId: typeof stopId === 'string' ? stopId : '',
      volumeL: Number.isFinite(litres) && litres > 0 ? litres : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Payload of the HTML5 drag in progress. Browsers hide drag data during dragover, so it is captured
 * at dragstart (the window listener runs after the source's own handler has set the data).
 */
let activePayload: DragPayload | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('dragstart', (ev) => {
    activePayload = ev.dataTransfer ? readPayload(ev.dataTransfer) : null;
  });
  window.addEventListener('dragend', () => {
    activePayload = null;
  });
}

const accepts = (ev: DragEvent): boolean => isCargoDrag(ev.dataTransfer);

/** What is being dropped: its spec, the plan to validate against and its unit id there. */
interface DropSubject {
  spec: ItemSpec;
  plan: Plan;
  unitId: Id;
}

const TEMP_LINE = '__palette-drop';

/** For templates, a plan with a temporary line so validateMove can check unit #0 (with the palette's volume per unit). */
function subjectOf(p: DragPayload, plan: Plan, library: ItemTemplate[]): DropSubject | null {
  if (p.kind === 'unit') {
    const unit = expandUnits(plan).find((u) => u.id === p.unitId);
    return unit ? { spec: unit.spec, plan, unitId: unit.id } : null;
  }
  const template = templateById(p.templateId, library)?.spec;
  if (!template) return null;
  const spec = p.volumeL !== undefined && template.material ? withMaterialVolume(template, p.volumeL) : template;
  const stopId = plan.stops.some((s) => s.id === p.stopId) ? p.stopId : plan.stops[0]?.id;
  if (!stopId) return null;
  return { spec, unitId: `${TEMP_LINE}#0`, plan: { ...plan, lines: [...plan.lines, { id: TEMP_LINE, spec, quantity: 1, stopId, priority: 'normal' }] } };
}

type Candidate = { error: string } | { candidate: Placement; box: Box; ok: boolean; reason: string; label: string };

/** Candidate placement of the dragged subject under the pointer, validated against hard constraints. */
function candidateAt(subject: DropSubject, v: Vehicle, point: { x: number; y: number } | null): Candidate {
  const locale = getLocale();
  const { spec, plan, unitId } = subject;
  const bulk = isBulk(spec);
  if (bulk !== !!v.bulk) {
    return {
      error: bulk
        ? t(spec.material?.state === 'solid' ? 'scene.dropMismatchBulkSolid' : 'scene.dropMismatchBulkLiquid', undefined, locale)
        : t(v.bulk?.kind === 'tipper' ? 'scene.dropMismatchTipper' : 'scene.dropMismatchTanker', undefined, locale),
    };
  }
  if (!point || point.x < -1 || point.x > v.cargo.l + 1 || point.y < -1 || point.y > v.cargo.w + 1) {
    return {
      error: t(bulk ? (v.bulk?.kind === 'tipper' ? 'scene.dropOnBody' : 'scene.dropOnTank') : 'scene.dropOnFloor', undefined, locale),
    };
  }
  if (bulk) {
    const c = compartmentAtX(v, point.x);
    if (!c) return { error: t('scene.dropNoComp', undefined, locale) };
    const candidate: Placement = { unitId, vehicleId: v.id, compartmentId: c.id, pos: { x: c.fromX, y: 0, z: 0 }, orient: 0 };
    const check = validateMove(plan, candidate, locale);
    return { candidate, box: { min: { x: c.fromX, y: 0, z: 0 }, max: { x: c.toX, y: v.cargo.w, z: v.cargo.h } }, ok: check.ok, reason: check.reasons[0] ?? '', label: c.label };
  }
  const ctx = dragContext(plan, v.id, unitId);
  if (!ctx) return { error: t('scene.dropUnknownVeh', undefined, locale) };
  const orient = allowedOrientations(spec)[0];
  const candidate: Placement = { unitId, vehicleId: v.id, pos: dragCandidate(ctx, point, orientedSize(spec.dims, orient)), orient };
  const check = validateMove(plan, candidate, locale);
  return { candidate, box: placementBox(candidate, spec), ok: check.ok, reason: check.reasons[0] ?? '', label: '' };
}

/** Ghost shown while an HTML5 drag hovers the vehicle. */
export interface DropPreview {
  spec: ItemSpec;
  candidate: Placement;
  box: Box;
  ok: boolean;
  reason: string;
}

export interface DropPreviewController {
  readonly current: DropPreview | null;
  subscribeFrame(listener: (preview: DropPreview | null) => void): () => void;
  subscribeDiscrete(listener: () => void): () => void;
  getDiscrete(): DropPreview | null;
  publish(preview: DropPreview | null): void;
}

/**
 * R11-P1-1: discrete drop-preview fields rendered by React (`spec`, `ok`, rejection reason and
 * target compartment / orientation). The pointer-following box position stays transient.
 */
export function sameDiscreteDropPreview(prev: DropPreview | null, next: DropPreview | null): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.spec === next.spec &&
    prev.ok === next.ok &&
    prev.reason === next.reason &&
    prev.candidate.unitId === next.candidate.unitId &&
    prev.candidate.vehicleId === next.candidate.vehicleId &&
    prev.candidate.orient === next.candidate.orient &&
    prev.candidate.compartmentId === next.candidate.compartmentId
  );
}

function sameDropPreviewFrame(a: DropPreview, b: DropPreview): boolean {
  return (
    sameDiscreteDropPreview(a, b) &&
    a.candidate.pos.x === b.candidate.pos.x &&
    a.candidate.pos.y === b.candidate.pos.y &&
    a.candidate.pos.z === b.candidate.pos.z
  );
}

/**
 * Transient preview channel: every frame reaches imperative Three.js subscribers, while React
 * structure subscribers only hear about discrete changes (never per pointer frame).
 */
export function createDropPreviewController(): DropPreviewController {
  let current: DropPreview | null = null;
  let discrete: DropPreview | null = null;
  const frameListeners = new Set<(preview: DropPreview | null) => void>();
  const discreteListeners = new Set<() => void>();
  return {
    get current() {
      return current;
    },
    subscribeFrame(listener) {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },
    subscribeDiscrete(listener) {
      discreteListeners.add(listener);
      return () => {
        discreteListeners.delete(listener);
      };
    },
    getDiscrete: () => discrete,
    publish(next) {
      if (current === next) return;
      current = next;
      for (const listener of frameListeners) listener(next);
      if (sameDiscreteDropPreview(discrete, next)) return;
      discrete = next;
      for (const listener of discreteListeners) listener();
    },
  };
}

/**
 * HTML5 drops onto the viewport: unplaced units from the item table and templates from the cargo
 * palette. While dragging, publishes the candidate ghost (snapped, stacked, validated) into the
 * transient preview channel; on drop places the unit, or adds the template's line via
 * addCargoToVehicle with the dropped spot for unit #0.
 */
export function useCargoDrops(vehicle: Vehicle, enabled: boolean): DropPreviewController {
  const get = useThree((s) => s.get);
  const gl = useThree((s) => s.gl);
  const connected = useThree((s) => s.events.connected) as HTMLElement | undefined;
  const raycaster = useMemo(() => new Raycaster(), []);
  const controllerRef = useRef<DropPreviewController | null>(null);
  if (!controllerRef.current) controllerRef.current = createDropPreviewController();
  const controller = controllerRef.current;
  const pending = useRef<{ ndc: Vector2; dirty: boolean }>({ ndc: new Vector2(), dirty: false });
  const subjectCache = useRef<{ payload: DragPayload; plan: Plan; subject: DropSubject | null } | null>(null);
  const vehicleRef = useRef(vehicle);
  vehicleRef.current = vehicle;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const pointAt = (ndc: Vector2, bulk: boolean) => {
    const v = vehicleRef.current;
    return pointerToCargoPlane(raycaster, get().camera, ndc, bulk ? v.cargo.h / 2 : 0, v.cargo.w / 2);
  };
  const subjectFor = (payload: DragPayload): DropSubject | null => {
    const { plan, library } = useStore.getState();
    const c = subjectCache.current;
    if (c && c.payload === payload && c.plan === plan) return c.subject;
    const subject = subjectOf(payload, plan, library);
    subjectCache.current = { payload, plan, subject };
    return subject;
  };

  useFrame(() => {
    const p = pending.current;
    if (!p.dirty) return;
    p.dirty = false;
    const payload = activePayload;
    const subject = payload && enabledRef.current ? subjectFor(payload) : null;
    if (!subject) {
      if (controller.current) controller.publish(null);
      return;
    }
    const c = candidateAt(subject, vehicleRef.current, pointAt(p.ndc, isBulk(subject.spec)));
    if ('error' in c) {
      if (controller.current) controller.publish(null);
      return;
    }
    const next: DropPreview = { spec: subject.spec, candidate: c.candidate, box: c.box, ok: c.ok, reason: c.reason };
    if (controller.current && sameDropPreviewFrame(controller.current, next)) return;
    controller.publish(next);
  });

  useEffect(() => {
    const target = connected ?? gl.domElement;
    const toNdc = (ev: DragEvent, out: Vector2) => {
      const r = gl.domElement.getBoundingClientRect();
      return out.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    };
    const onDragOver = (ev: DragEvent) => {
      if (!accepts(ev)) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = ev.dataTransfer.types.includes(CARGO_TEMPLATE_MIME) ? 'copy' : 'move';
      toNdc(ev, pending.current.ndc);
      pending.current.dirty = true;
    };
    const onDragLeave = (ev: DragEvent) => {
      if (ev.relatedTarget instanceof Node && target.contains(ev.relatedTarget)) return;
      pending.current.dirty = false;
      if (controller.current) controller.publish(null);
    };
    const onDrop = (ev: DragEvent) => {
      if (!accepts(ev) || !ev.dataTransfer) return;
      ev.preventDefault();
      pending.current.dirty = false;
      if (controller.current) controller.publish(null);
      const store = useStore.getState();
      const payload = readPayload(ev.dataTransfer) ?? activePayload;
      if (!payload) return;
      const locale = getLocale();
      if (!enabledRef.current) {
        store.toast(t('scene.dropBusy', undefined, locale), 'error');
        return;
      }
      const subject = subjectOf(payload, store.plan, store.library);
      if (!subject) {
        store.toast(t(payload.kind === 'template' ? 'scene.dropMissingTpl' : 'scene.dropMissingUnit', undefined, locale), 'error');
        return;
      }
      const v = vehicleRef.current;
      const name = subject.spec.name;
      const c = candidateAt(subject, v, pointAt(toNdc(ev, new Vector2()), isBulk(subject.spec)));
      if ('error' in c) {
        store.toast(t('scene.dragCantPlace', { name, reason: c.error }, locale), 'error');
        return;
      }
      if (!c.ok) {
        const blocked = t('scene.dragBlocked', undefined, locale);
        store.toast(
          c.label
            ? t('scene.dragCantFillComp', { label: c.label, name, reason: c.reason || blocked }, locale)
            : t('scene.dragCantPlace', { name, reason: c.reason || blocked }, locale),
          'error',
        );
        return;
      }
      // Dropped at the cursor: a short drop-in, not a forklift delivery.
      markNextPlacement('drop');
      if (payload.kind === 'unit') {
        if (c.candidate.compartmentId) store.assignCompartment(payload.unitId, v.id, c.candidate.compartmentId);
        else store.placeUnits([c.candidate], 'Place unit');
        store.select([payload.unitId], 'replace');
        return;
      }
      const stopId = subject.plan.lines[subject.plan.lines.length - 1].stopId;
      const result = addCargoToVehicle(subject.spec, payload.quantity, stopId, v.id, { first: { ...c.candidate, unitId: '' } });
      const after = useStore.getState();
      after.setHighlightLines([result.lineId]);
      if (result.placed.length) after.select([result.placed[0]], 'replace');
      after.toast(
        result.unplaced.length === 0
          ? t('palette.toastAdded', { qty: payload.quantity, what: name, name: v.name }, locale)
          : t('palette.toastPartial', { placed: result.placed.length, unplaced: result.unplaced.length }, locale),
        result.unplaced.length === 0 ? 'success' : 'info',
      );
    };
    target.addEventListener('dragover', onDragOver);
    target.addEventListener('dragleave', onDragLeave);
    target.addEventListener('drop', onDrop);
    return () => {
      target.removeEventListener('dragover', onDragOver);
      target.removeEventListener('dragleave', onDragLeave);
      target.removeEventListener('drop', onDrop);
    };
    // pointAt / subjectFor only read refs and stable objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, gl]);

  return controller;
}

const hullCentre = new Vector3();
const hullSize = new Vector3();

/** Green / red ghost of a dragged unit or bulk fill, with the rejection reason. */
export function DropGhostView({ preview: controller, color }: { preview: DropPreviewController; color: string }) {
  const active = useSyncExternalStore(controller.subscribeDiscrete, controller.getDiscrete);
  const bodyRef = useRef<Group>(null);
  const hullRef = useRef<Mesh>(null);

  const applyFrame = useCallback((frame: DropPreview | null) => {
    const body = bodyRef.current;
    const hull = hullRef.current;
    if (!hull) return;
    if (!frame) {
      hull.visible = false;
      if (body) body.visible = false;
      return;
    }
    boxToThree(frame.box, hullCentre, hullSize);
    hull.visible = true;
    hull.position.copy(hullCentre);
    hull.scale.set(hullSize.x + 0.06, hullSize.y + 0.06, hullSize.z + 0.06);
    if (body) {
      const bx = (frame.box.min.x + frame.box.max.x) / 2;
      const by = (frame.box.min.y + frame.box.max.y) / 2;
      body.visible = true;
      setThree(body.position, bx, by, frame.box.min.z);
    }
  }, []);

  // R11-P1-1: position-only frames update Three.js objects directly; React re-renders on discrete changes.
  useEffect(() => {
    applyFrame(controller.current);
    return controller.subscribeFrame(applyFrame);
  }, [controller, applyFrame, active]);

  const labelPositionOf = useCallback((): [number, number, number] => {
    const frame = controller.current;
    if (!frame) return [0, 0, 0];
    const bx = (frame.box.min.x + frame.box.max.x) / 2;
    const by = (frame.box.min.y + frame.box.max.y) / 2;
    return toThree(bx, by, frame.box.max.z + 0.15);
  }, [controller]);

  if (!active) return null;
  const { box, spec, candidate, ok, reason } = active;
  const bulk = candidate.compartmentId !== undefined;
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const s = orientedSize(spec.dims, candidate.orient);
  const hullPosition: [number, number, number] = toThree(cx, cy, (box.min.z + box.max.z) / 2);
  const hullScaleValue: [number, number, number] = [box.max.x - box.min.x + 0.06, box.max.z - box.min.z + 0.06, box.max.y - box.min.y + 0.06];
  return (
    <group>
      {!bulk && (
        <group ref={bodyRef} position={toThree(cx, cy, box.min.z)}>
          <UnitMesh spec={spec} orient={candidate.orient} box={{ min: { x: -s.x / 2, y: -s.y / 2, z: 0 }, max: { x: s.x / 2, y: s.y / 2, z: s.z } }} color={color} />
        </group>
      )}
      <mesh ref={hullRef} geometry={UNIT_BOX} material={ok ? ghostMaterials.valid : ghostMaterials.invalid} position={hullPosition} scale={hullScaleValue} />
      {!ok && reason && (
        <DynamicSceneLabel positionOf={labelPositionOf} zIndex={45}>
          <div className="w-max max-w-72 -translate-x-1/2 -translate-y-full rounded-md bg-bad px-2 py-1 text-xs font-medium text-white shadow-card">{reason}</div>
        </DynamicSceneLabel>
      )}
    </group>
  );
}
