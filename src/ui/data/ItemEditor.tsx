import { BookmarkPlus, Check, ChevronDown, ChevronUp, CircleAlert, Package, PackagePlus, RotateCcw, Scale, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { PACKAGING_KINDS, PACKAGING_PRESETS } from '../../data/packaging';
import { makeSpec } from '../../data/seed';
import { TEMP_COLORS } from '../../domain/colors';
import { isBulk, unitIdOf } from '../../domain/geometry';
import { CUSTOM_MATERIAL_ID, materialColor, materialDef, materialWeightKg, maxFillPct, type MaterialDef } from '../../domain/materials';
import { HAZMAT_CLASSES } from '../../domain/settings';
import type { ItemSpec, ItemTemplate, MaterialContents, MaterialState, PackagingKind, PackingGroup, Plan, Shape, TempClass, UnitSystem } from '../../domain/types';
import {
  formatArea,
  formatDensity,
  formatLength,
  formatMaterialDensity,
  formatMaterialVolume,
  formatNumber,
  formatVolume,
  formatWeight,
  itemLengthUnit,
  LENGTH_UNITS,
  WEIGHT_UNITS,
  weightUnit,
  type LengthUnit,
  type WeightUnit,
} from '../../domain/units';
import { useI18n } from '../../i18n';
import { hazmatClassName, materialName, materialNote, materialStateLabel, packagingLabel, packagingNote, presetDisplayName, tempLabel, translateLimitLabel } from '../../i18n/domain';
import { ItemPreview } from '../../scene/ItemPreview';
import { useStore, type ItemEditorRequest } from '../../state/store';
import { Button } from '../common/Button';
import { Chip, ColorDot } from '../common/Chip';
import { Field, inputClass, LengthInput, MaterialDensityInput, MaterialVolumeInput, NumberInput, SegmentedControl, Select, TextInput, Toggle, WeightInput } from '../common/fields';
import { Modal } from '../common/Modal';
import { bestLegalFill, checkDraft, containerCapacityL, deriveItem, hasErrors, materialTareKg, presetVehicleList, vehicleSuits, type DraftIssues, type LineDraft, type VehicleFit } from './itemChecks';
import { MaterialBadges, MaterialPicker } from './MaterialPicker';
import { placeOnVehicle, targetVehicleId } from './placement';
import { StopPicker } from './StopPicker';
import { TemplatePicker, useAllTemplates } from './TemplatePicker';

const DEFAULT_PALLET_HEIGHT = 0.144;
/** Default volume of a new bulk fill or load, litres (5,000 L / 5 m³). */
const DEFAULT_BULK_L = 5000;

type ContainerKind = 'drum' | 'ibc' | 'jerrycan';
type MaterialMode = ContainerKind | 'other' | 'bulk';
const CONTAINERS: ContainerKind[] = ['drum', 'ibc', 'jerrycan'];
const CONTAINER_NAMES: Record<ContainerKind, string> = { drum: 'Drum', ibc: 'IBC', jerrycan: 'Jerrycan' };
const isContainer = (k: PackagingKind): k is ContainerKind => (CONTAINERS as PackagingKind[]).includes(k);

function materialModeOf(spec: ItemSpec): MaterialMode {
  if (isBulk(spec)) return 'bulk';
  return isContainer(spec.packaging) ? spec.packaging : 'other';
}

/** Container weight of a material unit: preset containers use the preset tare, bulk fills none, other containers the user's tare. */
function tareFor(spec: ItemSpec, otherTareKg: number): number {
  if (isBulk(spec)) return 0;
  return isContainer(spec.packaging) ? PACKAGING_PRESETS[spec.packaging].tareKg : otherTareKg;
}

/** Keeps a material spec's gross weight = volume × density + container. */
function syncWeight(spec: ItemSpec, otherTareKg: number): ItemSpec {
  return spec.material ? { ...spec, weightKg: materialWeightKg(spec.material) + tareFor(spec, otherTareKg) } : spec;
}

/** Hazmat, food and temperature defaults a library material brings along. */
function materialPrefill(def: MaterialDef): Partial<ItemSpec> {
  return { hazmat: def.hazmat ? { ...def.hazmat } : undefined, isFood: def.isFood, temp: def.temp };
}

/** A loose bulk fill: no box, handling or orientation (it takes the shape of its compartment or body). */
function bulkPatch(material: MaterialContents): Partial<ItemSpec> {
  return {
    packaging: 'bulk',
    rotation: 'none',
    dims: { l: 1, w: 1, h: 1 },
    palletHeight: 0,
    shape: 'box',
    stackable: false,
    maxLoadOnTopKg: 0,
    maxStackLayers: 1,
    fragile: false,
    keepUpright: true,
    cogOffset: { x: 0, y: 0, z: 0 },
    material: { ...material, volumeL: Math.max(material.volumeL, DEFAULT_BULK_L), containerCapacityL: undefined },
  };
}

function blankSpec(): ItemSpec {
  const eur = PACKAGING_PRESETS['eur-pallet'];
  return makeSpec({ name: '', dims: { l: 1.2, w: 0.8, h: 1.344 }, weightKg: eur.tareKg, packaging: 'eur-pallet', palletHeight: eur.palletHeight });
}

function initialDraft(request: ItemEditorRequest, plan: Plan, templates: ItemTemplate[]): LineDraft | null {
  if (request.mode === 'edit') {
    const line = plan.lines.find((l) => l.id === request.lineId);
    if (!line) return null;
    const { id: _id, ...rest } = structuredClone(line);
    return rest;
  }
  const template = templates.find((t) => t.id === request.templateId);
  const firstStop = [...plan.stops].sort((a, b) => a.sequence - b.sequence)[0];
  return {
    spec: template ? structuredClone(template.spec) : blankSpec(),
    quantity: 1,
    contents: template?.contents,
    stopId: request.stopId ?? firstStop?.id ?? '',
    priority: 'normal',
  };
}

const toDisplayTemp = (c: number, sys: UnitSystem) => (sys === 'metric' ? `${formatNumber(c, 0)} °C` : `${formatNumber((c * 9) / 5 + 32, 0)} °F`);
/** Material volume for display: litres whole from 100 L up, gallons and m³ / yd³ to one decimal. */
const vol = (litres: number, state: MaterialState, sys: UnitSystem) => formatMaterialVolume(litres, state, sys, state === 'liquid' && sys === 'metric' && litres >= 100 ? 0 : 1);
/** Material weight for display: dry bulk in tonnes (metric) like "19.0 t", liquids in kg / lb. */
const matWeight = (kg: number, state: MaterialState, sys: UnitSystem) => (state === 'solid' && sys === 'metric' ? formatWeight(kg, sys, { unit: 't', digits: 1 }) : formatWeight(kg, sys));

function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-line pb-4 last:border-b-0">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-xs font-semibold uppercase tracking-wide text-muted">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

function FitList({ title, fits, empty }: { title: string; fits: VehicleFit[]; empty: string }) {
  const { locale } = useI18n();
  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-ink-soft">{title}</div>
      {fits.length === 0 && <p className="text-xs text-muted">{empty}</p>}
      <ul className="flex flex-col gap-0.5">
        {fits.map((f) => (
          <li key={f.id} className="flex items-start gap-1.5 text-xs">
            {f.fits ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-bad" />}
            <span className={f.fits ? 'text-ink' : 'text-muted'}>
              {f.id.startsWith('preset:') ? presetDisplayName(f.id.slice(7), f.name, locale) : f.name}
              {f.detail && <span className="font-mono text-ink-soft"> · {f.detail}</span>}
              {f.reason && <span className={f.fits ? 'text-warn' : 'text-bad'}> · {f.reason}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function IssueList({ issues }: { issues: DraftIssues }) {
  const { t } = useI18n();
  const fieldErrors = Object.values(issues.errors);
  if (!fieldErrors.length && !issues.blocking.length && !issues.warnings.length) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-ok">
        <Check className="h-3.5 w-3.5" /> {t('itemEd.readyToSave')}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1 text-xs">
      {[...issues.blocking, ...fieldErrors].map((e) => (
        <li key={e} className="flex items-start gap-1.5 text-bad">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {e}
        </li>
      ))}
      {issues.warnings.map((w) => (
        <li key={w} className="flex items-start gap-1.5 text-warn">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {w}
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-canvas px-2.5 py-2">
      <div className="text-[11px] text-muted">{label}</div>
      <div className="font-mono num text-sm font-semibold text-ink">{value}</div>
      {sub && <div className="font-mono num text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

/** Wrapper that resolves the request (closing it when the edited line no longer exists). */
export function ItemEditor({ request }: { request: ItemEditorRequest }) {
  const templates = useAllTemplates();
  const [initial] = useState(() => initialDraft(request, useStore.getState().plan, templates));
  const closeDialog = useStore((s) => s.closeDialog);
  useEffect(() => {
    if (!initial) closeDialog('itemEditor');
  }, [initial, closeDialog]);
  if (!initial) return null;
  return <ItemEditorForm request={request} initial={initial} />;
}

function ItemEditorForm({ request, initial }: { request: ItemEditorRequest; initial: LineDraft }) {
  const { t, locale } = useI18n();
  const plan = useStore((s) => s.plan);
  const sys = plan.settings.units;
  const closeDialog = useStore((s) => s.closeDialog);
  const openDialog = useStore((s) => s.openDialog);
  const addLine = useStore((s) => s.addLine);
  const updateLine = useStore((s) => s.updateLine);
  const saveTemplate = useStore((s) => s.saveTemplate);
  const toast = useStore((s) => s.toast);

  const [draft, setDraft] = useState<LineDraft>(initial);
  const [lenUnit, setLenUnit] = useState<LengthUnit>(itemLengthUnit(sys));
  const [wUnit, setWUnit] = useState<WeightUnit>(weightUnit(sys));
  const [showTemplates, setShowTemplates] = useState(false);
  const [showMaterials, setShowMaterials] = useState(false);
  const [touched, setTouched] = useState(request.mode === 'edit');
  /** Container weight of "Other container" materials (preset containers use their preset tare). */
  const [otherTareKg, setOtherTareKg] = useState(() => materialTareKg(initial.spec));

  const { spec } = draft;
  const material = spec.material;
  const bulk = isBulk(spec);
  const solid = material?.state === 'solid';
  const derived = useMemo(() => deriveItem(spec, plan, locale), [spec, plan, locale]);
  const issues = useMemo(() => checkDraft(draft, plan, derived, locale), [draft, plan, derived, locale]);
  const invalid = hasErrors(issues);
  const err = (k: keyof DraftIssues['errors']) => (touched ? issues.errors[k] : undefined);
  /** Dry bulk: the largest legal load among the plan's dump trucks (or the dump-truck presets when the plan has none). */
  const legal = useMemo(() => {
    if (!bulk || !material || material.state !== 'solid') return null;
    const planTrucks = plan.vehicles.filter((v) => vehicleSuits(spec, v));
    let best: { litres: number; limitedBy: string; vehicle: string } | null = null;
    for (const v of planTrucks.length ? planTrucks : presetVehicleList().filter((x) => vehicleSuits(spec, x))) {
      const fill = bestLegalFill(v, material);
      if (fill && (!best || fill.litres > best.litres)) {
        const displayName = v.id.startsWith('preset:') ? presetDisplayName(v.id.slice(7), v.name, locale) : v.name;
        best = { litres: fill.litres, limitedBy: fill.limitedBy, vehicle: displayName };
      }
    }
    return best;
  }, [bulk, material, plan, spec, locale]);

  const close = useCallback(() => closeDialog('itemEditor'), [closeDialog]);
  const setSpec = (patch: Partial<ItemSpec>) => setDraft((d) => ({ ...d, spec: syncWeight({ ...d.spec, ...patch }, otherTareKg) }));
  const setMaterial = (patch: Partial<MaterialContents>) => setDraft((d) => (d.spec.material ? { ...d, spec: syncWeight({ ...d.spec, material: { ...d.spec.material, ...patch } }, otherTareKg) } : d));
  const set = (patch: Partial<LineDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const palletized = spec.palletHeight > 0;
  const goodsH = spec.dims.h - spec.palletHeight;
  const setDims = (l: number, w: number, goods: number) => setSpec({ dims: { l, w, h: goods + spec.palletHeight } });

  const applyTemplate = (tpl: ItemTemplate) => {
    setDraft((d) => ({ ...d, spec: structuredClone(tpl.spec), contents: tpl.contents }));
    setOtherTareKg(materialTareKg(tpl.spec));
    setShowTemplates(false);
    toast(t('itemEd.toastPrefilled', { name: tpl.spec.name }), 'info');
  };

  const applyPackaging = (kind: PackagingKind) => {
    const next = PACKAGING_PRESETS[kind];
    if (material) {
      // Materials: the weight follows the container; preset containers start at their nominal fill.
      const volumeL = next.nominalL ?? material.volumeL;
      setSpec({ packaging: kind, ...(next.dims ? { dims: { ...next.dims }, palletHeight: next.palletHeight, shape: next.shape } : {}), material: { ...material, volumeL, containerCapacityL: isContainer(kind) ? undefined : material.containerCapacityL } });
      return;
    }
    const prev = PACKAGING_PRESETS[spec.packaging];
    const weightKg = Math.max(next.tareKg, spec.weightKg - prev.tareKg + next.tareKg);
    if (!next.dims) return setSpec({ packaging: kind, weightKg });
    setSpec({ packaging: kind, dims: { ...next.dims }, palletHeight: next.palletHeight, shape: next.shape, weightKg });
  };

  const setShape = (shape: Shape) => {
    if (shape === 'cylinder-upright') setSpec({ shape, dims: { ...spec.dims, w: spec.dims.l }, rotation: spec.rotation === 'any' ? 'yaw' : spec.rotation, keepUpright: true });
    else if (shape === 'cylinder-lying') setSpec({ shape, dims: { ...spec.dims, h: spec.dims.w + spec.palletHeight } });
    else setSpec({ shape });
  };

  const setPalletized = (on: boolean) => {
    const ph = on ? PACKAGING_PRESETS[spec.packaging].palletHeight || DEFAULT_PALLET_HEIGHT : 0;
    setSpec({ palletHeight: ph, dims: { ...spec.dims, h: goodsH + ph } });
  };

  const setPalletHeight = (ph: number) => setSpec({ palletHeight: ph, dims: { ...spec.dims, h: goodsH + ph } });

  // Materials ---------------------------------------------------------------------------------------

  const setMaterialOn = (on: boolean) => {
    if (!on) {
      // Back to manual weight entry; a bulk fill becomes an ordinary custom unit.
      setDraft((d) => {
        const { material: _material, ...rest } = d.spec;
        const wasBulk = isBulk(d.spec);
        return { ...d, spec: { ...rest, ...(wasBulk ? { packaging: 'custom' as const, rotation: 'yaw' as const } : {}) } };
      });
      return;
    }
    const def = materialDef('water')!;
    const kind: ContainerKind = isContainer(spec.packaging) ? spec.packaging : 'drum';
    const p = PACKAGING_PRESETS[kind];
    setSpec({
      packaging: kind,
      dims: { ...p.dims! },
      shape: p.shape,
      palletHeight: 0,
      name: spec.name.trim() ? spec.name : def.name,
      ...materialPrefill(def),
      material: { materialId: def.id, name: def.name, state: def.state, densityKgPerL: def.densityKgPerL, volumeL: p.nominalL! },
    });
    setShowMaterials(true);
  };

  /** Dry bulk only travels loose (dump truck) or in an "other" container (e.g. a big bag), not in drums, IBCs or jerrycans. */
  const forState = (next: MaterialContents): Partial<ItemSpec> => (next.state === 'solid' && isContainer(spec.packaging) ? bulkPatch(next) : { material: next });

  const pickMaterial = (materialId: string) => {
    if (!material) return;
    setShowMaterials(false);
    const keepName = spec.name.trim() !== '' && spec.name !== material.name;
    if (materialId === CUSTOM_MATERIAL_ID) {
      const name = material.materialId === CUSTOM_MATERIAL_ID ? material.name : t('itemEd.customMaterial');
      setSpec({ name: keepName ? spec.name : name, material: { ...material, materialId, name } });
      return;
    }
    const def = materialDef(materialId)!;
    const next: MaterialContents = { ...material, materialId, name: def.name, state: def.state, densityKgPerL: def.densityKgPerL };
    setSpec({ name: keepName ? spec.name : materialName(def.id, def.name, locale), ...materialPrefill(def), ...forState(next) });
  };

  const setCustomState = (state: MaterialState) => {
    if (!material || material.state === state) return;
    setSpec(forState({ ...material, state }));
  };

  const setMode = (mode: MaterialMode) => {
    if (!material || mode === materialModeOf(spec)) return;
    const fromBulk = bulk;
    if (mode === 'bulk') {
      setSpec(bulkPatch(material));
    } else if (mode === 'other') {
      setSpec({ packaging: 'custom', ...(fromBulk ? { rotation: 'yaw' as const, dims: { l: 1.0, w: 1.0, h: 1.0 }, material: { ...material, volumeL: Math.min(material.volumeL, 1000) } } : {}) });
    } else {
      const p = PACKAGING_PRESETS[mode];
      setSpec({
        packaging: mode,
        dims: { ...p.dims! },
        shape: p.shape,
        palletHeight: 0,
        ...(fromBulk ? { rotation: 'yaw' as const } : {}),
        material: { ...material, volumeL: p.nominalL!, containerCapacityL: undefined },
      });
    }
  };

  const setOtherTare = (kg: number) => {
    setOtherTareKg(kg);
    setDraft((d) => ({ ...d, spec: syncWeight(d.spec, kg) }));
  };

  // Save --------------------------------------------------------------------------------------------

  const finalLine = (): LineDraft => ({
    ...draft,
    contents: draft.contents?.trim() || undefined,
    spec: {
      ...spec,
      name: spec.name.trim(),
      notes: spec.notes?.trim() || undefined,
      hazmat: spec.hazmat ? { ...spec.hazmat, unNumber: spec.hazmat.unNumber.trim().toUpperCase() } : undefined,
      material: material ? { ...material, name: material.name.trim() } : undefined,
    },
  });

  const save = (place: boolean) => {
    setTouched(true);
    if (invalid) return;
    const line = finalLine();
    if (request.mode === 'edit' && request.lineId) {
      const { spec: nextSpec, quantity, contents, stopId, priority, timeWindow } = line;
      updateLine(request.lineId, { spec: nextSpec, quantity, contents, stopId, priority, timeWindow });
      toast(
        t('itemEd.toastUpdated', {
          name: nextSpec.name,
          qty: locale === 'zh' ? `${quantity} 件` : `${quantity} unit${quantity === 1 ? '' : 's'}`,
        }),
        'success',
      );
    } else {
      const id = addLine(line);
      const vehicleId = place ? targetVehicleId(line.spec) : undefined;
      if (place && !vehicleId) {
        const needed = t(!isBulk(line.spec) ? 'table.neededBox' : line.spec.material?.state === 'solid' ? 'table.neededTipper' : 'table.neededTanker');
        toast(t('itemEd.toastNoVehicle', { name: line.spec.name, needed }), 'error');
      } else if (vehicleId) {
        const placed = placeOnVehicle(
          Array.from({ length: line.quantity }, (_, i) => unitIdOf(id, i)),
          vehicleId,
        );
        const vehicleName = useStore.getState().plan.vehicles.find((v) => v.id === vehicleId)?.name ?? t('common.vehicle');
        if (placed === line.quantity) toast(t('itemEd.toastPlacedAll', { placed, total: line.quantity, vehicle: vehicleName }), 'success');
        else toast(t('itemEd.toastPlacedPartial', { placed, total: line.quantity, vehicle: vehicleName }), placed ? 'info' : 'error');
      } else {
        toast(t('itemEd.toastAddedUnplaced', { name: line.spec.name }), 'success');
      }
    }
    close();
  };

  const saveAsTemplate = () => {
    setTouched(true);
    if (issues.errors.name || issues.errors.dims || issues.errors.weight || issues.errors.volume || issues.errors.density) return;
    const line = finalLine();
    saveTemplate(line.spec, line.contents);
    toast(t('itemEd.toastSavedTpl', { name: line.spec.name }), 'success');
  };

  const lengthField = (label: string, metres: number, onChange: (m: number) => void, error?: string) => (
    <Field label={label} error={error}>
      <LengthInput metres={metres} onChange={onChange} unit={lenUnit} aria-label={label} />
    </Field>
  );

  const cogField = (axis: 'x' | 'y' | 'z', label: string, half: number) => (
    <Field label={label} hint={`± ${formatLength(half, sys, { unit: lenUnit })}`}>
      <LengthInput
        metres={spec.cogOffset[axis]}
        onChange={(m) => setSpec({ cogOffset: { ...spec.cogOffset, [axis]: m } })}
        unit={lenUnit}
        min={Number.NEGATIVE_INFINITY}
        aria-label={`${t('itemEd.cogOffset')} ${label}`}
      />
    </Field>
  );

  const temps: TempClass[] = ['ambient', 'chilled', 'frozen'];
  const range = plan.settings.tempRanges[spec.temp];
  const totalKg = spec.weightKg * draft.quantity;
  const tare = PACKAGING_PRESETS[spec.packaging].tareKg;
  const mode = material ? materialModeOf(spec) : null;
  const materialKg = material ? materialWeightKg(material) : 0;
  const containerKg = material ? tareFor(spec, otherTareKg) : 0;
  const libraryDef = material ? materialDef(material.materialId) : undefined;
  const cap = material && !bulk ? containerCapacityL(spec) : undefined;
  const fillPct = material ? maxFillPct(material.materialId, material.state) : 0;
  const state: MaterialState = material?.state ?? 'liquid';
  const unitWord = t(bulk ? (solid ? 'itemEd.wordLoad' : 'itemEd.wordFill') : 'itemEd.wordUnit');
  const shortContainerNames: Record<ContainerKind, string> =
    locale === 'zh' ? { drum: '圆桶', ibc: 'IBC 吨桶', jerrycan: '塑料桶' } : CONTAINER_NAMES;

  const footer = (
    <>
      <div className="mr-auto text-xs text-muted">
        {invalid && touched ? (
          <span className="text-bad">{t('itemEd.fixToSave')}</span>
        ) : request.mode === 'edit' ? (
          t('itemEd.editAllHint')
        ) : (
          t('itemEd.createUnplacedHint')
        )}
      </div>
      <Button variant="ghost" onClick={close}>
        {t('common.cancel')}
      </Button>
      <Button icon={<BookmarkPlus className="h-4 w-4" />} onClick={saveAsTemplate}>
        {t('itemEd.saveAsTpl')}
      </Button>
      {request.mode === 'create' && (
        <Button icon={<PackagePlus className="h-4 w-4" />} onClick={() => save(true)} disabled={touched && invalid}>
          {t('itemEd.saveAndPlace')}
        </Button>
      )}
      <Button variant="primary" onClick={() => save(false)} disabled={touched && invalid}>
        {t('common.save')}
      </Button>
    </>
  );

  const unitSelects = (
    <div className="flex items-center gap-1.5 text-xs text-muted">
      {t('topbar.units')}
      {!bulk && (
        <div className="w-[4.5rem]">
          <Select value={lenUnit} onChange={setLenUnit} options={LENGTH_UNITS.map((u) => ({ value: u, label: u }))} className="h-7 text-xs" aria-label={t('itemEd.length')} />
        </div>
      )}
      <div className="w-[4.5rem]">
        <Select value={wUnit} onChange={setWUnit} options={WEIGHT_UNITS.map((u) => ({ value: u, label: u }))} className="h-7 text-xs" aria-label={t('table.col.weight')} />
      </div>
    </div>
  );

  return (
    <Modal open title={request.mode === 'edit' ? t('itemEd.editTitle', { name: initial.spec.name }) : t('itemEd.createTitle')} icon={<Package />} onClose={close} width="max-w-5xl" footer={footer}>
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-4" onBlur={() => setTouched(true)}>
          <Section
            title={t('itemEd.startFrom')}
            right={
              <Button size="sm" variant="ghost" icon={showTemplates ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} onClick={() => setShowTemplates((v) => !v)} aria-expanded={showTemplates}>
                {t(showTemplates ? 'itemEd.hideTpl' : 'itemEd.chooseTpl')}
              </Button>
            }
          >
            {showTemplates && <TemplatePicker onPick={applyTemplate} />}
            {!bulk && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('itemEd.packaging')} hint={packagingNote(spec.packaging, locale)}>
                  <Select
                    value={spec.packaging}
                    onChange={applyPackaging}
                    options={PACKAGING_KINDS.filter((k) => k !== 'bulk').map((k) => ({ value: k, label: packagingLabel(k, locale) }))}
                    aria-label={t('itemEd.packaging')}
                  />
                </Field>
                <Field label={t('itemEd.shape')}>
                  <SegmentedControl<Shape>
                    label={t('itemEd.shape')}
                    size="sm"
                    value={spec.shape}
                    onChange={setShape}
                    options={[
                      { value: 'box', label: t('itemEd.shapeBox') },
                      { value: 'cylinder-upright', label: t('itemEd.shapeDrum'), title: t('itemEd.shapeDrumTitle') },
                      { value: 'cylinder-lying', label: t('itemEd.shapeRoll'), title: t('itemEd.shapeRollTitle') },
                    ]}
                  />
                </Field>
              </div>
            )}
          </Section>

          <Section
            title={t('itemEd.material')}
            right={
              <Button size="sm" variant="ghost" icon={<Scale className="h-3.5 w-3.5" />} onClick={() => openDialog('materials', true)}>
                {t('itemEd.materialWeights')}
              </Button>
            }
          >
            <Toggle checked={!!material} onChange={setMaterialOn} label={t('itemEd.matToggle')} hint={t('itemEd.matToggleHint')} />
            {material && mode && (
              <>
                <div className="flex flex-col gap-2 rounded-lg border border-line p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <ColorDot color={materialColor(material.materialId, material.state)} size={12} className="ring-1 ring-black/10" />
                    <span className="text-sm font-medium text-ink">{libraryDef ? materialName(libraryDef.id, libraryDef.name, locale) : t('itemEd.customMaterial')}</span>
                    <Chip>{materialStateLabel(material.state, locale)}</Chip>
                    {libraryDef && <span className="font-mono num text-xs text-muted">{formatMaterialDensity(libraryDef.densityKgPerL, libraryDef.state, sys)}</span>}
                    {libraryDef && <MaterialBadges def={libraryDef} />}
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setShowMaterials((v) => !v)} aria-expanded={showMaterials}>
                      {t(showMaterials ? 'itemEd.closeList' : 'itemEd.changeMaterial')}
                    </Button>
                  </div>
                  {showMaterials && <MaterialPicker value={material.materialId} onPick={pickMaterial} sys={sys} />}
                  {libraryDef?.note && !showMaterials && <p className="text-[11px] text-muted">{materialNote(libraryDef.id, libraryDef.note, locale)}</p>}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {!libraryDef && (
                    <>
                      <Field label={t('itemEd.materialName')} error={err('materialName')}>
                        <TextInput value={material.name} onChange={(e) => setMaterial({ name: e.target.value })} placeholder={t('itemEd.materialNamePlaceholder')} aria-label={t('itemEd.materialName')} />
                      </Field>
                      <Field label={t('itemEd.state')}>
                        <SegmentedControl<MaterialState>
                          label={t('itemEd.state')}
                          size="sm"
                          value={material.state}
                          onChange={setCustomState}
                          options={[
                            { value: 'liquid', label: materialStateLabel('liquid', locale) },
                            { value: 'solid', label: materialStateLabel('solid', locale) },
                          ]}
                        />
                      </Field>
                    </>
                  )}
                  <Field
                    label={t(solid ? 'itemEd.bulkDensity' : 'itemEd.density')}
                    error={err('density')}
                    hint={
                      libraryDef && Math.abs(libraryDef.densityKgPerL - material.densityKgPerL) > 1e-9
                        ? t('itemEd.libDensity', { val: formatMaterialDensity(libraryDef.densityKgPerL, libraryDef.state, sys) })
                        : libraryDef
                          ? t(solid ? 'itemEd.solidDensityHint' : 'itemEd.liquidDensityHint')
                          : undefined
                    }
                  >
                    <div className="flex gap-1">
                      <div className="min-w-0 flex-1">
                        <MaterialDensityInput kgPerL={material.densityKgPerL} onChange={(densityKgPerL) => setMaterial({ densityKgPerL })} state={material.state} sys={sys} min={0} aria-label={t('itemEd.density')} />
                      </div>
                      {libraryDef && Math.abs(libraryDef.densityKgPerL - material.densityKgPerL) > 1e-9 && (
                        <Button size="sm" variant="ghost" className="h-9" title={t('itemEd.resetDensityTitle')} aria-label={t('itemEd.resetDensity')} onClick={() => setMaterial({ densityKgPerL: libraryDef.densityKgPerL })}>
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </Field>
                </div>

                <Field label={t('itemEd.howTravels')}>
                  <SegmentedControl<MaterialMode>
                    label={t('itemEd.howTravels')}
                    size="sm"
                    value={mode}
                    onChange={setMode}
                    options={
                      solid
                        ? [
                            { value: 'bulk', label: t('itemEd.bulkTipperLabel'), title: t('itemEd.bulkTipperTitle') },
                            { value: 'other', label: t('itemEd.otherContainer'), title: t('itemEd.otherSolidTitle') },
                          ]
                        : [
                            ...CONTAINERS.map((k) => ({
                              value: k,
                              label: `${shortContainerNames[k]} ${formatMaterialVolume(PACKAGING_PRESETS[k].nominalL!, 'liquid', sys, sys === 'metric' ? 0 : 1)}`,
                              title: packagingNote(k, locale),
                            })),
                            { value: 'other' as const, label: t('itemEd.otherContainer'), title: t('itemEd.otherLiquidTitle') },
                            { value: 'bulk' as const, label: t('itemEd.bulkTankerLabel'), title: t('itemEd.bulkTankerTitle') },
                          ]
                    }
                  />
                </Field>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <Field
                    label={t('itemEd.volPerUnit', { word: unitWord })}
                    error={err('volume')}
                    hint={
                      bulk
                        ? solid
                          ? t('itemEd.struckHint')
                          : t('itemEd.maxFillCompHint', { pct: fillPct })
                        : cap
                          ? t('itemEd.capFillHint', { cap: vol(cap, state, sys), pct: fillPct, max: vol((cap * fillPct) / 100, state, sys) })
                          : t('itemEd.capNotSet')
                    }
                  >
                    <MaterialVolumeInput litres={material.volumeL} onChange={(volumeL) => setMaterial({ volumeL })} state={material.state} sys={sys} aria-label={t('itemEd.volume')} />
                  </Field>
                  {mode === 'other' && (
                    <>
                      <Field label={t('itemEd.containerWeight')} hint={t(solid ? 'itemEd.containerBagHint' : 'itemEd.containerPalHint')}>
                        <WeightInput kg={otherTareKg} onChange={setOtherTare} unit={wUnit} aria-label={t('itemEd.containerWeight')} />
                      </Field>
                      <Field label={t('itemEd.containerCapacity')} hint={t('itemEd.containerCapacityHint')}>
                        <MaterialVolumeInput litres={material.containerCapacityL ?? 0} onChange={(l) => setMaterial({ containerCapacityL: l > 0 ? l : undefined })} state={material.state} sys={sys} aria-label={t('itemEd.containerCapacity')} />
                      </Field>
                    </>
                  )}
                </div>
                <p className="rounded-lg bg-canvas px-2.5 py-2 font-mono num text-xs text-ink-soft" aria-label={t('matWt.calcAria')}>
                  {vol(material.volumeL, state, sys)} × {formatMaterialDensity(material.densityKgPerL, state, sys)} = {matWeight(materialKg, state, sys)}
                  {bulk ? '' : ` + ${locale === 'zh' ? '容器 ' : 'container '}${formatWeight(containerKg, sys)} = `}
                  {!bulk && <span className="font-semibold text-ink">{formatWeight(spec.weightKg, sys)}</span>} {t('itemEd.perWord', { word: unitWord })}
                </p>
              </>
            )}
          </Section>

          <Section title={t('itemEd.identity')}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field label={t('itemEd.name')} error={err('name')} className="col-span-2">
                <TextInput value={spec.name} onChange={(e) => setSpec({ name: e.target.value })} placeholder={t('itemEd.namePlaceholder')} autoFocus={request.mode === 'create'} aria-invalid={!!err('name')} />
              </Field>
              <Field label={t('itemEd.sku')}>
                <TextInput value={spec.sku} onChange={(e) => setSpec({ sku: e.target.value })} />
              </Field>
              <Field label={t('itemEd.category')}>
                <TextInput value={spec.category} onChange={(e) => setSpec({ category: e.target.value })} />
              </Field>
              <Field label={t('itemEd.origin')}>
                <TextInput value={spec.origin} onChange={(e) => setSpec({ origin: e.target.value })} />
              </Field>
              <Field label={t('itemEd.colorOverride')} hint={t('itemEd.colorOverrideHint')}>
                <div className="flex items-center gap-2">
                  <Toggle checked={!!spec.color} onChange={(on) => setSpec({ color: on ? '#8E7CC3' : undefined })} label={t(spec.color ? 'common.custom' : 'itemEd.off')} />
                  {spec.color && <input type="color" value={spec.color} onChange={(e) => setSpec({ color: e.target.value })} className="h-8 w-10 cursor-pointer rounded border border-line bg-card" aria-label={t('itemEd.colorOverride')} />}
                </div>
              </Field>
              <Field label={t('common.notes')} className="col-span-2 sm:col-span-3">
                <textarea value={spec.notes ?? ''} onChange={(e) => setSpec({ notes: e.target.value })} rows={2} className={`${inputClass} h-auto py-1.5`} />
              </Field>
            </div>
          </Section>

          <Section title={t(bulk ? 'table.quantity' : 'itemEd.sizeWeight')} right={unitSelects}>
            {!bulk && (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {spec.shape === 'box' && (
                    <>
                      {lengthField(t('itemEd.length'), spec.dims.l, (m) => setDims(m, spec.dims.w, goodsH), err('dims'))}
                      {lengthField(t('itemEd.width'), spec.dims.w, (m) => setDims(spec.dims.l, m, goodsH))}
                      {lengthField(t(palletized ? 'itemEd.goodsHeight' : 'itemEd.height'), goodsH, (m) => setDims(spec.dims.l, spec.dims.w, m))}
                    </>
                  )}
                  {spec.shape === 'cylinder-upright' && (
                    <>
                      {lengthField(t('itemEd.diameter'), spec.dims.l, (m) => setDims(m, m, goodsH), err('dims'))}
                      {lengthField(t(palletized ? 'itemEd.goodsHeight' : 'itemEd.height'), goodsH, (m) => setDims(spec.dims.l, spec.dims.w, m))}
                    </>
                  )}
                  {spec.shape === 'cylinder-lying' && (
                    <>
                      {lengthField(t('itemEd.lengthAxis'), spec.dims.l, (m) => setDims(m, spec.dims.w, goodsH), err('dims'))}
                      {lengthField(t('itemEd.diameter'), spec.dims.w, (m) => setDims(spec.dims.l, m, m))}
                    </>
                  )}
                </div>
                <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
                  <Toggle checked={palletized} onChange={setPalletized} label={t('itemEd.palletized')} hint={t('itemEd.palletizedHint')} />
                  {palletized && (
                    <Field label={t('itemEd.palletHeight')} error={err('palletHeight')}>
                      <LengthInput metres={spec.palletHeight} onChange={setPalletHeight} unit={lenUnit} aria-label={t('itemEd.palletHeight')} />
                    </Field>
                  )}
                  {palletized && (
                    <div className="text-xs text-muted">
                      {t('itemEd.totalHeight')}
                      <div className="font-mono num text-sm font-semibold text-ink">{formatLength(spec.dims.h, sys, { unit: lenUnit })}</div>
                    </div>
                  )}
                </div>
              </>
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field
                label={material ? t('itemEd.weightCalc', { word: unitWord }) : t('itemEd.weightGross')}
                error={err('weight')}
                hint={material ? t(bulk ? 'itemEd.weightHintBulk' : 'itemEd.weightHintMat') : tare ? t('itemEd.weightHintTare', { tare: formatWeight(tare, sys) }) : t('itemEd.weightHintPkg')}
              >
                <WeightInput kg={spec.weightKg} onChange={(kg) => setSpec({ weightKg: kg })} unit={wUnit} readOnly={!!material} disabled={!!material} aria-label={t('table.col.weight')} />
              </Field>
              <Field
                label={t(bulk ? (solid ? 'itemEd.loadsTipper' : 'itemEd.fillsTanker') : 'table.quantity')}
                error={err('quantity')}
                hint={`${t('itemEd.totalHint', { mass: formatWeight(totalKg, sys) })}${material ? ` · ${vol(material.volumeL * draft.quantity, state, sys)}` : ''}`}
              >
                <NumberInput value={draft.quantity} onChange={(n) => set({ quantity: n })} digits={0} min={1} aria-label={t('table.quantity')} />
              </Field>
              <Field label={t('itemEd.contents')} hint={t(material ? 'itemEd.contentsHintMat' : 'itemEd.contentsHintBox')}>
                <TextInput value={draft.contents ?? ''} onChange={(e) => set({ contents: e.target.value })} />
              </Field>
            </div>
          </Section>

          {!bulk && (
            <Section title={t('itemEd.cogOffset')}>
              <div className="grid grid-cols-3 gap-3">
                {cogField('x', t('itemEd.alongLength'), spec.dims.l / 2)}
                {cogField('y', t('itemEd.acrossWidth'), spec.dims.w / 2)}
                {cogField('z', t('itemEd.vertical'), spec.dims.h / 2)}
              </div>
              {err('cog') && <p className="text-xs text-bad">{err('cog')}</p>}
            </Section>
          )}

          {!bulk && (
            <Section title={t('itemEd.handling')}>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Toggle checked={spec.stackable && !spec.fragile} disabled={spec.fragile} onChange={(on) => setSpec({ stackable: on, maxStackLayers: on ? Math.max(2, spec.maxStackLayers) : 1, maxLoadOnTopKg: on ? spec.maxLoadOnTopKg || spec.weightKg : 0 })} label={t('itemEd.stackable')} hint={t('itemEd.stackableHint')} />
                <Field label={t('itemEd.maxLoadOnTop')}>
                  <WeightInput kg={spec.maxLoadOnTopKg} onChange={(kg) => setSpec({ maxLoadOnTopKg: kg })} unit={wUnit} disabled={!spec.stackable || spec.fragile} aria-label={t('itemEd.maxLoadOnTop')} />
                </Field>
                <Field label={t('itemEd.maxStackLayers')} error={err('maxStackLayers')}>
                  <NumberInput value={spec.maxStackLayers} onChange={(n) => setSpec({ maxStackLayers: n })} digits={0} min={1} aria-label={t('itemEd.maxStackLayers')} />
                </Field>
                <Toggle checked={spec.fragile} onChange={(on) => setSpec({ fragile: on, ...(on ? { stackable: false, maxLoadOnTopKg: 0 } : {}) })} label={t('itemEd.fragile')} hint={t('itemEd.fragileHint')} />
                <Toggle checked={spec.keepUpright || spec.shape === 'cylinder-upright'} disabled={spec.shape === 'cylinder-upright'} onChange={(on) => setSpec({ keepUpright: on })} label={t('itemEd.keepUpright')} hint={t('itemEd.keepUprightHint')} />
                <Field label={t('itemEd.rotation')} hint={spec.rotation === 'any' && (spec.keepUpright || spec.shape === 'cylinder-upright') ? t('itemEd.rotUprightHint') : undefined}>
                  <SegmentedControl<ItemSpec['rotation']>
                    label={t('itemEd.rotation')}
                    size="sm"
                    value={spec.rotation}
                    onChange={(rotation) => setSpec({ rotation })}
                    options={[
                      { value: 'none', label: t('itemEd.rotNone') },
                      { value: 'yaw', label: t('itemEd.rotTurn'), title: t('itemEd.rotTurnTitle') },
                      { value: 'any', label: t('itemEd.rotAny'), title: t('itemEd.rotAnyTitle') },
                    ]}
                  />
                </Field>
              </div>
            </Section>
          )}

          <Section title={t('itemEd.tempFood')}>
            <div className="grid grid-cols-2 items-end gap-3">
              <Field label={t('itemEd.tempClass')} hint={`${toDisplayTemp(range.min, sys)} … ${toDisplayTemp(range.max, sys)}${bulk && !solid && spec.temp !== 'ambient' ? t('itemEd.needsInsulated') : ''}`}>
                <SegmentedControl<TempClass>
                  label={t('itemEd.tempClass')}
                  size="sm"
                  value={spec.temp}
                  onChange={(temp) => setSpec({ temp })}
                  options={temps.map((k) => ({
                    value: k,
                    label: (
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full" style={{ background: TEMP_COLORS[k] }} />
                        {tempLabel(k, locale)}
                      </span>
                    ),
                  }))}
                />
              </Field>
              <Toggle checked={spec.isFood} onChange={(isFood) => setSpec({ isFood })} label={t('itemEd.foodFlag')} hint={t(bulk && !solid ? 'itemEd.foodTankHint' : 'itemEd.foodBoxHint')} />
            </div>
          </Section>

          <Section title={t('itemEd.dangerousGoods')}>
            <Toggle checked={!!spec.hazmat} onChange={(on) => setSpec({ hazmat: on ? { unNumber: 'UN', hazClass: '9' } : undefined })} label={t('itemEd.hazFlag')} hint={t('itemEd.hazFlagHint')} />
            {spec.hazmat && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label={t('itemEd.unNumber')} error={err('unNumber')}>
                  <TextInput value={spec.hazmat.unNumber} onChange={(e) => setSpec({ hazmat: { ...spec.hazmat!, unNumber: e.target.value.toUpperCase().replace(/\s/g, '') } })} placeholder="UN3480" maxLength={6} className="font-mono" aria-invalid={!!err('unNumber')} />
                </Field>
                <Field label={t('itemEd.classDiv')} error={err('hazClass')}>
                  <Select
                    value={spec.hazmat.hazClass}
                    onChange={(hazClass) => setSpec({ hazmat: { ...spec.hazmat!, hazClass } })}
                    options={HAZMAT_CLASSES.map((c) => ({ value: c, label: `${c} · ${hazmatClassName(c, locale)}` }))}
                    aria-label={t('itemEd.classDiv')}
                  />
                </Field>
                <Field label={t('itemEd.packingGroup')}>
                  <Select<PackingGroup | ''>
                    value={spec.hazmat.packingGroup ?? ''}
                    onChange={(pg) => setSpec({ hazmat: { ...spec.hazmat!, packingGroup: pg || undefined } })}
                    options={[
                      { value: '', label: t('itemEd.pgNone') },
                      { value: 'I', label: t('itemEd.pg1') },
                      { value: 'II', label: t('itemEd.pg2') },
                      { value: 'III', label: t('itemEd.pg3') },
                    ]}
                    aria-label={t('itemEd.packingGroup')}
                  />
                </Field>
                <Field label={t('itemEd.netQty')}>
                  <WeightInput kg={spec.hazmat.netQtyKg ?? 0} onChange={(kg) => setSpec({ hazmat: { ...spec.hazmat!, netQtyKg: kg > 0 ? kg : undefined } })} unit={wUnit} aria-label={t('itemEd.netQty')} />
                </Field>
              </div>
            )}
          </Section>

          <Section title={t('itemEd.delivery')}>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('table.col.stop')} error={err('stop')}>
                <StopPicker value={draft.stopId} onChange={(stopId) => set({ stopId })} invalid={!!err('stop')} />
              </Field>
              <Field label={t('itemEd.priority')}>
                <SegmentedControl<LineDraft['priority']>
                  label={t('itemEd.priority')}
                  size="sm"
                  value={draft.priority}
                  onChange={(priority) => set({ priority })}
                  options={[
                    { value: 'normal', label: t('itemEd.prioNormal') },
                    { value: 'urgent', label: t('itemEd.prioUrgent') },
                  ]}
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
              <Toggle checked={!!draft.timeWindow} onChange={(on) => set({ timeWindow: on ? { from: '08:00', to: '12:00' } : undefined })} label={t('itemEd.timeWindow')} />
              {draft.timeWindow && (
                <>
                  <Field label={t('itemEd.from')} error={err('timeWindow')}>
                    <TextInput type="time" value={draft.timeWindow.from} onChange={(e) => set({ timeWindow: { ...draft.timeWindow!, from: e.target.value } })} />
                  </Field>
                  <Field label={t('common.to')}>
                    <TextInput type="time" value={draft.timeWindow.to} onChange={(e) => set({ timeWindow: { ...draft.timeWindow!, to: e.target.value } })} />
                  </Field>
                </>
              )}
            </div>
          </Section>
        </div>

        <aside className="flex flex-col gap-3 md:sticky md:top-0 md:self-start">
          <ItemPreview spec={spec} className="h-60 overflow-hidden rounded-lg border border-line bg-canvas" />
          <div className="grid grid-cols-2 gap-1.5">
            {bulk && material ? (
              <>
                <Stat label={t('itemEd.volPerUnit', { word: unitWord })} value={vol(material.volumeL, state, sys)} sub={draft.quantity > 1 ? `× ${draft.quantity} = ${vol(material.volumeL * draft.quantity, state, sys)}` : undefined} />
                <Stat label={t(solid ? 'itemEd.bulkDensity' : 'itemEd.density')} value={formatMaterialDensity(material.densityKgPerL, state, sys)} />
                <Stat label={locale === 'zh' ? `每${unitWord}重量` : `Weight per ${unitWord}`} value={matWeight(spec.weightKg, state, sys)} sub={draft.quantity > 1 ? t('itemEd.totalHint', { mass: matWeight(totalKg, state, sys) }) : undefined} />
                {solid ? (
                  <Stat
                    label={t('itemEd.legalMaxLoad')}
                    value={legal ? vol(legal.litres, state, sys) : '-'}
                    sub={legal ? `${legal.vehicle} (${locale === 'zh' ? translateLimitLabel(legal.limitedBy, locale) : translateLimitLabel(legal.limitedBy, locale).toLowerCase()})` : t('itemEd.noDumpTruck')}
                  />
                ) : (
                  <Stat label={t('itemEd.maxFill')} value={`${fillPct} %`} sub={t('itemEd.ofCompCap')} />
                )}
              </>
            ) : (
              <>
                <Stat label={t('itemEd.volume')} value={formatVolume(derived.volume, sys)} sub={draft.quantity > 1 ? `× ${draft.quantity} = ${formatVolume(derived.volume * draft.quantity, sys)}` : undefined} />
                <Stat label={t('itemEd.density')} value={Number.isFinite(derived.density) ? formatDensity(derived.density, sys) : '-'} />
                <Stat label={t('itemEd.footprint')} value={formatArea(derived.footprint, sys)} />
                <Stat label={t('itemEd.loadingMetres')} value={`${formatNumber(derived.ldm, 2)} ldm`} sub={draft.quantity > 1 ? `× ${draft.quantity} = ${formatNumber(derived.ldm * draft.quantity, 2)} ldm` : undefined} />
                <Stat label={t('table.col.weight')} value={formatWeight(spec.weightKg, sys)} sub={draft.quantity > 1 ? t('itemEd.totalHint', { mass: formatWeight(totalKg, sys) }) : undefined} />
                <Stat label={t('itemEd.forklift')} value={t(spec.weightKg > plan.settings.forkliftCapacityKg ? 'itemEd.overCap' : 'common.ok')} sub={t('itemEd.forkliftLimit', { weight: formatWeight(plan.settings.forkliftCapacityKg, sys) })} />
              </>
            )}
          </div>
          <div className="flex flex-col gap-2.5 rounded-lg border border-line p-2.5">
            {bulk && solid ? (
              <>
                <FitList title={t('itemEd.fitsPlanDump')} fits={derived.planFits} empty={t('itemEd.emptyPlanDump')} />
                <FitList title={t('itemEd.presetDump')} fits={derived.presetFits} empty={t('itemEd.emptyPresetDump')} />
              </>
            ) : bulk ? (
              <>
                <FitList title={t('itemEd.fitsPlanTanker')} fits={derived.planFits} empty={t('itemEd.emptyPlanTanker')} />
                <FitList title={t('itemEd.presetTanker')} fits={derived.presetFits} empty={t('itemEd.emptyPresetTanker')} />
              </>
            ) : (
              <>
                <FitList title={t('itemEd.fitsPlanBox')} fits={derived.planFits} empty={t('itemEd.emptyPlanBox')} />
                <FitList title={t('itemEd.presetBox')} fits={derived.presetFits} empty={t('itemEd.emptyPresetBox')} />
              </>
            )}
          </div>
          <div className="rounded-lg border border-line p-2.5">
            <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-ink-soft">
              {locale === 'zh' ? '校验检查' : 'Checks'}
              {issues.warnings.length > 0 && (
                <Chip tone="warn">
                  {locale === 'zh' ? `${issues.warnings.length} 条警告` : `${issues.warnings.length} warning${issues.warnings.length === 1 ? '' : 's'}`}
                </Chip>
              )}
            </div>
            <IssueList issues={issues} />
          </div>
        </aside>
      </div>
    </Modal>
  );
}
