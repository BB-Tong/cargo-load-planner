import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { MeshBasicMaterial, Plane, Raycaster, Vector2, Vector3, type Camera, type Group, type Mesh } from 'three';
import { allowedOrientations, boxCenter, expandUnits, isBulk, orientedSize, placementBox, type Box } from '../domain/geometry';
import type { Id, ItemSpec, Orientation, Placement, Vehicle } from '../domain/types';
import { getLocale, t, useI18n } from '../i18n';
import { validateMove } from '../rules';
import { useStore, type DragState } from '../state/store';
import { boxToThree, setThree, threeToCargo, toThree } from './coords';
import { dragCandidate, dragContext, type DragContext } from './dragMath';
import { markNextPlacement } from './dropIn';
import { interaction, syncControls } from './interaction';
import { LabelContext } from './labels';
import { UNIT_BOX } from './materials';
import { boxEdgePoints, CLines } from './prims';
import { UnitMesh } from './UnitMesh';

const DRAG_THRESHOLD_PX = 5;

interface Session {
  unitId: Id;
  pointerId: number;
  startX: number;
  startY: number;
  additive: boolean;
  /** Dragging is allowed (unit placed in the active vehicle, no animation / optimiser preview). */
  draggable: boolean;
  started: boolean;
  ctx: DragContext | null;
  origin: Placement | null;
  /** Waiting unit dragged from its staging lane (not placed yet). */
  fromLane: boolean;
  /** The candidate's footprint centre is over the cargo floor (lane drags released elsewhere stay in the lane). */
  inside: boolean;
  spec: ItemSpec | null;
  orient: Orientation;
  /** Offset from the pointer's floor hit to the unit's footprint centre (cargo x / y). */
  grab: { x: number; y: number };
  /** Current footprint centre y (kept in the side view, where the pointer cannot move across). */
  centreY: number;
  ndc: Vector2;
  dirty: boolean;
}

const floorPlane = new Plane(new Vector3(0, 1, 0), 0);
const sidePlane = new Plane(new Vector3(0, 0, 1), 0);
const hit = new Vector3();

/**
 * Cargo x / y under the pointer: on the horizontal plane at cargo height `planeZ`, or, in
 * near-horizontal views (side view), on the vertical plane through cargo y = `centreY`.
 */
export function pointerToCargoPlane(raycaster: Raycaster, camera: Camera, ndc: Vector2, planeZ: number, centreY: number): { x: number; y: number } | null {
  raycaster.setFromCamera(ndc, camera);
  if (Math.abs(raycaster.ray.direction.y) > 0.2) {
    floorPlane.constant = -planeZ;
    if (!raycaster.ray.intersectPlane(floorPlane, hit)) return null;
    const c = threeToCargo(hit);
    return { x: c.x, y: c.y };
  }
  sidePlane.constant = -toThree(0, centreY, 0)[2];
  if (!raycaster.ray.intersectPlane(sidePlane, hit)) return null;
  return { x: threeToCargo(hit).x, y: centreY };
}

export interface NativeDragGateState {
  readOnly: boolean;
  draggable: boolean;
  started: boolean;
}

export interface NativeDragGate {
  /** Pointer movement may promote a pending press into an active drag. */
  canStart: boolean;
  /** Active drag frames may publish a candidate ghost into the native store. */
  canUpdate: boolean;
  /** Releasing the pointer may commit placements into the native store. */
  canCommit: boolean;
  /** Entering a locked state must cancel and clear a drag already in progress. */
  cancelInFlight: boolean;
}

/**
 * R7-P0-8: SmartPack preview mode and the request edit lock must reach the native 3D drag/drop
 * lifecycle. A read-only viewport never starts, updates or commits a drag, and an in-flight drag
 * is cancelled as soon as the lock activates so the 3D layout cannot diverge from the frozen plan.
 */
export function resolveNativeDragGate(state: NativeDragGateState): NativeDragGate {
  const locked = state.readOnly;
  return {
    canStart: !locked && state.draggable && !state.started,
    canUpdate: !locked && state.draggable && state.started,
    canCommit: !locked,
    cancelInFlight: locked && state.started,
  };
}

/**
 * R11-P1-1: transient preview of the drag under the pointer. It lives in render refs and is delivered
 * to Three.js subscribers directly, never through React state or Zustand. Only discrete drag state
 * (drag start/end, orientation, validity/rejection reasons, origin) is committed to the store.
 */
export interface DragPreviewFrame {
  unitId: Id;
  ghost: Placement;
  valid: boolean;
  reasons: string[];
  origin: Placement | null;
}

let activeDragFrame: DragPreviewFrame | null = null;
const dragFrameListeners = new Set<(frame: DragPreviewFrame | null) => void>();

/** Latest transient drag preview (null when nothing is being previewed). */
export function currentDragFrame(): DragPreviewFrame | null {
  return activeDragFrame;
}

/** Delivers a transient drag preview to render subscribers only (no Zustand write, no React render). */
export function publishDragFrame(frame: DragPreviewFrame | null): void {
  activeDragFrame = frame;
  for (const listener of dragFrameListeners) listener(frame);
}

/** Subscribes to transient drag preview frames for imperative Three.js updates. */
export function subscribeDragFrame(listener: (frame: DragPreviewFrame | null) => void): () => void {
  dragFrameListeners.add(listener);
  return () => {
    dragFrameListeners.delete(listener);
  };
}

function sameReasons(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function samePlacement(a: Placement | null, b: Placement | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.unitId === b.unitId &&
    a.vehicleId === b.vehicleId &&
    a.orient === b.orient &&
    a.compartmentId === b.compartmentId &&
    a.pos.x === b.pos.x &&
    a.pos.y === b.pos.y &&
    a.pos.z === b.pos.z
  );
}

/** Converts a transient drag preview into the store's drag snapshot shape. */
export function frameToDragState(frame: DragPreviewFrame): DragState {
  return { unitId: frame.unitId, ghost: frame.ghost, valid: frame.valid, reasons: frame.reasons, origin: frame.origin };
}

/**
 * Whether two drag snapshots carry the same discrete state. The continuously moving `ghost.pos` is
 * intentionally excluded: it belongs to the transient preview, not to the store.
 */
export function sameDiscreteDrag(prev: DragState | null, next: DragState): boolean {
  if (!prev) return false;
  return (
    prev.unitId === next.unitId &&
    prev.valid === next.valid &&
    sameReasons(prev.reasons, next.reasons) &&
    prev.ghost.unitId === next.ghost.unitId &&
    prev.ghost.vehicleId === next.ghost.vehicleId &&
    prev.ghost.orient === next.ghost.orient &&
    prev.ghost.compartmentId === next.ghost.compartmentId &&
    samePlacement(prev.origin, next.origin)
  );
}

/** Returns the snapshot to commit when discrete drag state changed, otherwise null. */
export function dragStoreCommit(prev: DragState | null, next: DragState): DragState | null {
  return sameDiscreteDrag(prev, next) ? null : next;
}

/**
 * Publishes one transient drag frame and returns the discrete store snapshot to commit when the
 * discrete state changed (drag start, orientation, validity/reasons, origin), or null otherwise.
 */
export function publishDragPreview(frame: DragPreviewFrame, committed: DragState | null): DragState | null {
  publishDragFrame(frame);
  return dragStoreCommit(committed, frameToDragState(frame));
}

/** Clears any drag ghost published to the native store or held as a transient frame (used on lock). */
export function clearNativeDragGhost(): boolean {
  const hadFrame = activeDragFrame !== null;
  if (hadFrame) publishDragFrame(null);
  const store = useStore.getState();
  if (!store.ui.drag) return hadFrame;
  store.setDrag(null);
  return true;
}

/**
 * Label anchored to a transient (non-React) position: the label store keeps one mutable Vector3 that
 * the projector reads every frame, so moving the ghost redraws without React state or Zustand writes.
 */
export function DynamicSceneLabel({
  positionOf,
  zIndex = 45,
  children,
}: {
  positionOf: () => [number, number, number];
  zIndex?: number;
  children: ReactNode;
}) {
  const store = useContext(LabelContext);
  const id = useId();
  const position = useMemo(() => new Vector3(), []);
  useLayoutEffect(() => {
    if (!store) return;
    const [x, y, z] = positionOf();
    position.set(x, y, z);
    store.set(id, { node: children, position, zIndex, interactive: false });
  }, [store, id, children, position, positionOf, zIndex]);
  useLayoutEffect(() => {
    if (!store) return;
    return () => store.delete(id);
  }, [store, id]);
  useFrame(() => {
    const [x, y, z] = positionOf();
    position.set(x, y, z);
  });
  return null;
}

/**
 * Drag & drop of placed units on the cargo floor (snap, stack, validate, R rotates, Esc cancels).
 * Returns the pointer-down handler for cargo units (HTML5 drops live in DropController).
 */
/**
 * `laneBoxOf` gives the staging-lane box of a waiting (unplaced) unit: such units can be dragged from
 * their lane into the truck.
 */
export function useDragController(
  vehicle: Vehicle,
  draggable: boolean,
  laneBoxOf: (unitId: Id) => Box | undefined,
  readOnly = false,
): (unitId: Id, e: ThreeEvent<PointerEvent>) => void {
  const get = useThree((s) => s.get);
  const gl = useThree((s) => s.gl);
  const connected = useThree((s) => s.events.connected) as HTMLElement | undefined;
  const session = useRef<Session | null>(null);
  const raycaster = useMemo(() => new Raycaster(), []);
  const vehicleRef = useRef(vehicle);
  vehicleRef.current = vehicle;
  const draggableRef = useRef(draggable);
  draggableRef.current = draggable;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const laneBoxRef = useRef(laneBoxOf);
  laneBoxRef.current = laneBoxOf;

  const toNdc = useCallback(
    (clientX: number, clientY: number, out: Vector2) => {
      const r = gl.domElement.getBoundingClientRect();
      return out.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    },
    [gl],
  );

  /** Pointer -> cargo x / y on the floor; in near-horizontal views a vertical plane through `centreY`. */
  const pointerToCargo = useCallback(
    (ndc: Vector2, centreY: number, planeZ = 0): { x: number; y: number } | null => pointerToCargoPlane(raycaster, get().camera, ndc, planeZ, centreY),
    [get, raycaster],
  );

  const end = useCallback(() => {
    session.current = null;
    interaction.dragging = false;
    if (activeDragFrame) publishDragFrame(null);
    syncControls();
  }, []);

  /** Recomputes the candidate from the latest pointer position and publishes it (once per frame). */
  const update = useCallback(() => {
    const s = session.current;
    if (!s || !s.started || !s.ctx || !s.spec || (!s.origin && !s.fromLane)) return;
    if (!resolveNativeDragGate({ readOnly: readOnlyRef.current, draggable: s.draggable, started: s.started }).canUpdate) return;
    s.dirty = false;
    const p = pointerToCargo(s.ndc, s.centreY);
    if (!p) return;
    const centre = { x: p.x + s.grab.x, y: p.y + s.grab.y };
    const size = orientedSize(s.spec.dims, s.orient);
    const v = vehicleRef.current;
    s.inside = centre.x > -0.3 && centre.x < v.cargo.l + 0.3 && centre.y > -0.3 && centre.y < v.cargo.w + 0.3;
    const store = useStore.getState();
    if (s.fromLane && !s.inside) {
      // Still over the dock: no ghost, the unit stays visible in its lane.
      if (activeDragFrame) publishDragFrame(null);
      if (store.ui.drag) store.setDrag(null);
      return;
    }
    const pos = dragCandidate(s.ctx, centre, size);
    const prev = activeDragFrame;
    if (prev && prev.unitId === s.unitId && prev.ghost.vehicleId === v.id && prev.ghost.orient === s.orient && prev.ghost.pos.x === pos.x && prev.ghost.pos.y === pos.y && prev.ghost.pos.z === pos.z) return;
    const ghost: Placement = s.origin ? { ...s.origin, pos, orient: s.orient } : { unitId: s.unitId, vehicleId: v.id, pos, orient: s.orient };
    const check = validateMove(store.plan, ghost);
    s.centreY = pos.y + size.y / 2;
    const frame: DragPreviewFrame = { unitId: s.unitId, ghost, valid: check.ok, reasons: check.reasons, origin: s.origin };
    // Transient frames update Three.js refs directly; only discrete changes reach Zustand.
    const commit = publishDragPreview(frame, store.ui.drag);
    if (commit) store.setDrag(commit);
  }, [pointerToCargo]);

  const cancel = useCallback(() => {
    if (session.current?.started) useStore.getState().setDrag(null);
    end();
  }, [end]);

  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const s = session.current;
      if (!s || ev.pointerId !== s.pointerId) return;
      if (readOnlyRef.current && s.started) return;
      toNdc(ev.clientX, ev.clientY, s.ndc);
      if (!s.started) {
        if (Math.hypot(ev.clientX - s.startX, ev.clientY - s.startY) < DRAG_THRESHOLD_PX) return;
        if (!resolveNativeDragGate({ readOnly: readOnlyRef.current, draggable: s.draggable, started: false }).canStart) return;
        const { plan } = useStore.getState();
        const v = vehicleRef.current;
        const origin = plan.placements[s.unitId];
        const unit = expandUnits(plan).find((u) => u.id === s.unitId);
        const laneBox = origin ? undefined : laneBoxRef.current(s.unitId);
        const fromLane = !!laneBox && !!unit && !isBulk(unit.spec) && !v.bulk;
        if (!unit || (!fromLane && (!origin || origin.vehicleId !== v.id))) {
          s.draggable = false;
          return;
        }
        const c = boxCenter(laneBox ?? placementBox(origin!, unit.spec));
        const startHit = pointerToCargo(toNdc(s.startX, s.startY, new Vector2()), c.y);
        s.started = true;
        s.fromLane = fromLane;
        s.ctx = dragContext(plan, v.id, s.unitId);
        s.origin = fromLane ? null : origin;
        s.spec = unit.spec;
        s.orient = origin?.orient ?? allowedOrientations(unit.spec)[0];
        s.centreY = c.y;
        s.grab = startHit ? { x: c.x - startHit.x, y: c.y - startHit.y } : { x: 0, y: 0 };
      }
      s.dirty = true;
    };
    const onUp = (ev: PointerEvent) => {
      const s = session.current;
      if (!s || ev.pointerId !== s.pointerId) return;
      const store = useStore.getState();
      if (!s.started) {
        store.select([s.unitId], s.additive ? 'toggle' : 'replace');
        end();
        return;
      }
      const gate = resolveNativeDragGate({
        readOnly: readOnlyRef.current,
        draggable: s.draggable,
        started: s.started,
      });
      if (!gate.canCommit) {
        store.setDrag(null);
        end();
        return;
      }
      toNdc(ev.clientX, ev.clientY, s.ndc);
      update();
      const drag = activeDragFrame;
      const origin = s.origin;
      const locale = getLocale();
      const unitFallback = t('common.unit', undefined, locale);
      if (s.fromLane) {
        if (drag && s.inside && drag.valid) {
          markNextPlacement('none');
          store.placeUnits([drag.ghost], 'Place unit');
        } else if (drag && s.inside) {
          store.toast(
            t('scene.dragCantPlace', { name: s.spec?.name ?? unitFallback, reason: drag.reasons[0] ?? t('scene.dragBlocked', undefined, locale) }, locale),
            'error',
          );
        }
      } else if (drag && origin) {
        const moved = drag.ghost.orient !== origin.orient || drag.ghost.pos.x !== origin.pos.x || drag.ghost.pos.y !== origin.pos.y || drag.ghost.pos.z !== origin.pos.z;
        if (drag.valid && moved) store.moveUnit(s.unitId, drag.ghost.pos, drag.ghost.orient);
        else if (!drag.valid) {
          store.toast(
            t('scene.dragCantPlace', { name: s.spec?.name ?? unitFallback, reason: drag.reasons[0] ?? t('scene.dragBlocked', undefined, locale) }, locale),
            'error',
          );
        }
      }
      store.setDrag(null);
      store.select([s.unitId], 'replace');
      end();
    };
    const onKey = (ev: KeyboardEvent) => {
      const s = session.current;
      if (!s?.started) return;
      if (!resolveNativeDragGate({ readOnly: readOnlyRef.current, draggable: s.draggable, started: s.started }).canUpdate) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        cancel();
      } else if (ev.key === 'r' || ev.key === 'R') {
        ev.preventDefault();
        ev.stopPropagation();
        if (!s.spec) return;
        const options = allowedOrientations(s.spec);
        if (options.length < 2) {
          useStore.getState().toast(t('scene.dragMustNotRotate', { name: s.spec.name }), 'error');
          return;
        }
        s.orient = options[(options.indexOf(s.orient) + 1) % options.length];
        s.dirty = true;
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [toNdc, pointerToCargo, update, end, cancel]);

  // Cancel a drag in progress if the scene unmounts (e.g. switching to the Plan view).
  useEffect(() => () => cancel(), [cancel]);

  // R7-P0-8: entering preview / request edit lock cancels any in-flight drag and clears its ghost.
  useEffect(() => {
    if (!readOnly) return;
    const gate = resolveNativeDragGate({
      readOnly,
      draggable: true,
      started: Boolean(session.current?.started),
    });
    if (gate.cancelInFlight) cancel();
    else if (session.current) end();
    clearNativeDragGhost();
  }, [readOnly, cancel, end]);

  useFrame(() => {
    if (!readOnlyRef.current && session.current?.dirty) update();
  });

  return useCallback((unitId: Id, e: ThreeEvent<PointerEvent>) => {
    const ev = e.nativeEvent;
    const locked = readOnlyRef.current;
    session.current = {
      unitId,
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      additive: ev.shiftKey || ev.ctrlKey || ev.metaKey,
      draggable: draggableRef.current && !locked,
      started: false,
      ctx: null,
      origin: null,
      spec: null,
      orient: 0,
      grab: { x: 0, y: 0 },
      centreY: 0,
      ndc: new Vector2(),
      dirty: false,
      fromLane: false,
      inside: false,
    };
    interaction.dragging = true;
    syncControls();
    // Keep receiving the pointer (and its release) even when it leaves the viewport.
    if (connected?.setPointerCapture) connected.setPointerCapture(ev.pointerId);
  }, [connected]);
}

export const ghostMaterials = {
  valid: new MeshBasicMaterial({ color: '#15803d', transparent: true, opacity: 0.22, depthWrite: false }),
  invalid: new MeshBasicMaterial({ color: '#c2261d', transparent: true, opacity: 0.28, depthWrite: false }),
};

const ghostHullCentre = new Vector3();
const ghostHullSize = new Vector3();

/** Moves the ghost Three.js objects to a transient frame without re-rendering React. */
function applyDragGhostFrame(frame: DragPreviewFrame | null, spec: ItemSpec, body: Group | null, hull: Mesh | null): void {
  if (!frame || !body || !hull) return;
  const box = placementBox(frame.ghost, spec);
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  setThree(body.position, cx, cy, box.min.z);
  boxToThree(box, ghostHullCentre, ghostHullSize);
  hull.position.copy(ghostHullCentre);
  hull.scale.set(ghostHullSize.x + 0.06, ghostHullSize.y + 0.06, ghostHullSize.z + 0.06);
}

/** Drag ghost: the unit at the candidate position inside a green/red hull, the origin outline and the reason. */
export function DragGhost({ spec, color }: { spec: ItemSpec; color: string }) {
  const { t } = useI18n();
  const drag = useStore((s) => s.ui.drag);
  const bodyRef = useRef<Group>(null);
  const hullRef = useRef<Mesh>(null);
  const orient = drag?.ghost.orient ?? 0;
  const parts = useMemo(() => {
    if (!drag) return null;
    const box = placementBox(drag.ghost, spec);
    const c = boxCenter(box);
    const hullCentre = new Vector3();
    const hullSize = new Vector3();
    boxToThree(box, hullCentre, hullSize);
    hullSize.addScalar(0.06);
    return { box, position: toThree(c.x, c.y, box.min.z), hullCentre, hullSize };
  }, [drag, spec]);
  // Unit geometry relative to its footprint centre; only changes with the orientation.
  const local = useMemo(() => {
    const s = orientedSize(spec.dims, orient);
    return { min: { x: -s.x / 2, y: -s.y / 2, z: 0 }, max: { x: s.x / 2, y: s.y / 2, z: s.z } };
  }, [spec, orient]);
  const origin = drag?.origin ?? null;
  const originEdges = useMemo(() => {
    if (!origin) return null;
    const b = placementBox(origin, spec);
    return boxEdgePoints([b.min.x, b.min.y, b.min.z], [b.max.x, b.max.y, b.max.z]);
  }, [origin, spec]);

  // R11-P1-1: follow the transient preview imperatively; discrete changes re-render the structure above.
  useEffect(() => {
    applyDragGhostFrame(currentDragFrame(), spec, bodyRef.current, hullRef.current);
    return subscribeDragFrame((frame) => applyDragGhostFrame(frame, spec, bodyRef.current, hullRef.current));
  }, [spec, drag]);

  const labelPositionOf = useCallback((): [number, number, number] => {
    const ghost = currentDragFrame()?.ghost ?? drag?.ghost;
    if (!ghost) return [0, 0, 0];
    const box = placementBox(ghost, spec);
    const cx = (box.min.x + box.max.x) / 2;
    const cy = (box.min.y + box.max.y) / 2;
    return toThree(cx, cy, box.max.z + 0.15);
  }, [drag?.ghost, spec]);

  if (!drag || !parts) return null;
  return (
    <group>
      <group ref={bodyRef} position={parts.position}>
        <UnitMesh spec={spec} orient={orient} box={local} color={color} />
      </group>
      <mesh ref={hullRef} geometry={UNIT_BOX} material={drag.valid ? ghostMaterials.valid : ghostMaterials.invalid} position={parts.hullCentre} scale={parts.hullSize} />
      {originEdges && <CLines points={originEdges} />}
      {!drag.valid && (
        <DynamicSceneLabel positionOf={labelPositionOf} zIndex={45}>
          <div className="w-max max-w-72 -translate-x-1/2 -translate-y-full rounded-md bg-bad px-2 py-1 text-xs font-medium text-white shadow-card">{drag.reasons[0] ?? t('scene.dragNotAllowed')}</div>
        </DynamicSceneLabel>
      )}
    </group>
  );
}
