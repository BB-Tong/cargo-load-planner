import { ChevronDown, ChevronUp, CircleAlert, Plus, Trash2, TriangleAlert, Truck } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { uid } from '../../domain/ids';
import { materialDef } from '../../domain/materials';
import { createCustomVehicle, createVehicle, PRESET_CATEGORIES, sliderPositions, VEHICLE_PRESETS, vehicleTareKg } from '../../domain/presets';
import type { AccessSide, ArticStatics, AxleGroup, BodyStyle, BulkSpec, Compartment, FuelProfile, Id, Region, TempClass, UnitSystem, Vehicle, VehicleKind } from '../../domain/types';
import { bigLengthUnit, formatLength, formatLitres, formatMass, formatMaterialVolume, formatPercent, kgToLb, L_PER_US_GAL, lbToKg, lPer100kmToMpg, M_PER_FT, weightUnit } from '../../domain/units';
import { useI18n } from '../../i18n';
import { bodyStyleLabel, materialName, presetCategoryLabel, presetDisplayName, presetDisplaySummary, regionLabel, tempLabel, translateLimitLabel, vehicleKindLabel } from '../../i18n/domain';
import { curvePeak, loadDistributionCurve, maxLegalFill } from '../../physics';
import { useUnitSystem } from '../../state/hooks';
import { useStore } from '../../state/store';
import { Button, IconButton } from '../common/Button';
import { Field, inputClass, LengthInput, LitresInput, NumberInput, SegmentedControl, Select, TextInput, Toggle, WeightInput } from '../common/fields';
import { Modal } from '../common/Modal';
import {
  addZone,
  barrelLitres,
  isAutoLayout,
  layoutCompartments,
  mergeCompartment,
  moveBulkhead,
  moveCompartment,
  moveTankBulkhead,
  removeZone,
  splitCompartment,
  validateVehicle,
  withBody,
  withCargo,
  withKind,
  withStaticsType,
} from './vehicleDraft';
import { LoadCurveChart, VehicleSchematic } from './VehiclePreview';

const CUSTOM = 'custom';
const REGION_VALUES: Region[] = ['ID', 'EU', 'US', 'INTL', 'custom'];
const KIND_VALUES: VehicleKind[] = ['van', 'rigid', 'semi', 'container', 'flatbed', 'tanker', 'tipper'];
/** Kinds whose body can be a box, curtainsider, wingbox or dropside. */
const STYLED_KINDS: VehicleKind[] = ['van', 'rigid', 'semi'];
const BODY_STYLE_VALUES: BodyStyle[] = ['box', 'curtain', 'wingbox', 'dropside'];
/** Reference loads shown for a dump body: struck capacity × bulk density. */
const DUMP_REFERENCE = ['sand-dry', 'sand-wet', 'gravel', 'coal'].flatMap((id) => materialDef(id) ?? []);
const ACCESS_VALUES: AccessSide[] = ['rear', 'side', 'top'];
const TEMP_KEYS: TempClass[] = ['ambient', 'chilled', 'frozen'];
const DEFAULT_SLIDER_STEP = 0.1524;

function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-card border border-line p-4">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="flex-1 text-[13px] font-semibold text-ink">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

const grid = 'grid grid-cols-2 gap-3 sm:grid-cols-3';

/** Fuel volume (or volume per hour): litres (metric) or US gallons (imperial). */
function FuelVolumeInput({ litres, onChange, sys, perHour, label, disabled }: { litres: number; onChange: (litres: number) => void; sys: UnitSystem; perHour?: boolean; label: string; disabled?: boolean }) {
  const unit = sys === 'metric' ? 'L' : 'gal';
  return (
    <NumberInput
      value={sys === 'metric' ? litres : litres / L_PER_US_GAL}
      onChange={(n) => onChange(sys === 'metric' ? n : n * L_PER_US_GAL)}
      digits={perHour ? 2 : 0}
      min={0}
      suffix={perHour ? `${unit}/h` : unit}
      aria-label={label}
      disabled={disabled}
    />
  );
}

/** Driving consumption: L/100 km (metric) or US mpg (imperial); the value is always L/100 km. */
function ConsumptionInput({ lPer100km, onChange, sys, label }: { lPer100km: number; onChange: (lPer100km: number) => void; sys: UnitSystem; label: string }) {
  return sys === 'metric' ? (
    <NumberInput value={lPer100km} onChange={onChange} digits={1} min={0.1} aria-label={label} />
  ) : (
    <NumberInput value={lPer100kmToMpg(lPer100km)} onChange={(mpg) => onChange(lPer100kmToMpg(mpg))} digits={1} min={0.1} aria-label={label} />
  );
}

/** Weight-per-length input: kg/m (metric) or lb/ft (imperial). */
function FloorRatingInput({ kgPerM, onChange, sys }: { kgPerM: number; onChange: (kgPerM: number) => void; sys: UnitSystem }) {
  return sys === 'metric' ? (
    <NumberInput value={kgPerM} onChange={onChange} digits={0} min={0} suffix="kg/m" />
  ) : (
    <NumberInput value={kgToLb(kgPerM) * M_PER_FT} onChange={(lbPerFt) => onChange(lbToKg(lbPerFt) / M_PER_FT)} digits={0} min={0} suffix="lb/ft" />
  );
}

interface GroupFieldsProps {
  group: AxleGroup;
  onChange: (group: AxleGroup) => void;
  sys: UnitSystem;
  xLabel?: string;
  xHint?: string;
  /** Hide the position input (steer axle is the tractor datum). */
  fixedX?: boolean;
  showTare?: boolean;
  /** Replaces the position input (e.g. slider hole picker). */
  xInput?: ReactNode;
}

function GroupFields({ group: g, onChange, sys, xLabel, xHint, fixedX, showTare = true, xInput }: GroupFieldsProps) {
  const { t } = useI18n();
  const lu = bigLengthUnit(sys);
  const wu = weightUnit(sys);
  const resolvedXLabel = xLabel ?? t('vehEd.position');
  const counts = [
    { value: '1', label: t('vehEd.axleCount.1') },
    { value: '2', label: t('vehEd.axleCount.2') },
    { value: '3', label: t('vehEd.axleCount.3') },
    { value: '4', label: t('vehEd.axleCount.4') },
  ];
  const set = (patch: Partial<AxleGroup>) => onChange({ ...g, ...patch });
  return (
    <div className="rounded-lg bg-canvas/70 p-3">
      <div className={grid}>
        <Field label={t('vehEd.compLabel')}>
          <TextInput value={g.label} onChange={(e) => set({ label: e.target.value })} />
        </Field>
        {!fixedX && (
          <Field label={resolvedXLabel} hint={xHint}>
            {xInput ?? <LengthInput metres={g.x} onChange={(x) => set({ x })} unit={lu} min={-30} aria-label={`${g.label} ${resolvedXLabel}`} />}
          </Field>
        )}
        <Field label={t('vehEd.axlesLabel')}>
          <Select
            value={String(g.count)}
            onChange={(c) => set({ count: Number(c), spread: Number(c) === 1 ? 0 : g.spread || 1.3 })}
            options={counts}
            aria-label={`${g.label} ${t('vehEd.axlesLabel')}`}
          />
        </Field>
        {g.count > 1 && (
          <Field label={t('vehEd.spread')}>
            <LengthInput metres={g.spread} onChange={(spread) => set({ spread })} unit={lu} aria-label={`${g.label} ${t('vehEd.spread')}`} />
          </Field>
        )}
        {showTare && (
          <Field label={t('vehEd.tareLoad')} hint={t('vehEd.tareHint')}>
            <WeightInput kg={g.tareKg} onChange={(tareKg) => set({ tareKg })} unit={wu} aria-label={`${g.label} ${t('vehEd.tareLoad')}`} />
          </Field>
        )}
        <Field label={t('vehEd.maxLoad')}>
          <WeightInput kg={g.maxKg} onChange={(maxKg) => set({ maxKg })} unit={wu} aria-label={`${g.label} ${t('vehEd.maxLoad')}`} />
        </Field>
        <Field label={t('vehEd.minShare')} hint={t('vehEd.minShareHint')}>
          <NumberInput value={(g.minShare ?? 0) * 100} onChange={(p) => set({ minShare: p > 0 ? p / 100 : undefined })} digits={1} min={0} max={90} suffix="%" aria-label={`${g.label} ${t('vehEd.minShare')}`} />
        </Field>
      </div>
    </div>
  );
}

function initialDraft(request: { mode: 'create' | 'edit'; vehicleId?: Id }, vehicles: Vehicle[], presetId: string): Vehicle | null {
  if (request.mode === 'edit') {
    const v = vehicles.find((x) => x.id === request.vehicleId);
    return v ? structuredClone(v) : null;
  }
  return presetId === CUSTOM ? createCustomVehicle() : createVehicle(presetId);
}

/** Custom vehicle editor (create from a preset or edit an existing vehicle) with live side view and load curve. */
export function VehicleEditor({ request }: { request: { mode: 'create' | 'edit'; vehicleId?: Id } }) {
  const { t, locale } = useI18n();
  const sys = useUnitSystem();
  const vehicles = useStore((s) => s.plan.vehicles);
  const closeDialog = useStore((s) => s.closeDialog);
  const updateVehicle = useStore((s) => s.updateVehicle);
  const addVehicle = useStore((s) => s.addVehicle);
  const setActiveVehicle = useStore((s) => s.setActiveVehicle);
  const toast = useStore((s) => s.toast);
  const commit = useStore((s) => s.commit);
  const placements = useStore((s) => s.plan.placements);

  const [presetId, setPresetId] = useState('eu-rigid-18');
  const [draft, setDraft] = useState<Vehicle | null>(() => initialDraft(request, vehicles, presetId));
  /** Compartment positions follow their capacities; off = the user places each bulkhead. */
  const [autoLayout, setAutoLayout] = useState(() => !draft?.bulk || isAutoLayout(draft.bulk.compartments, draft.cargo.l));
  const close = useCallback(() => closeDialog('vehicleEditor'), [closeDialog]);

  const issues = useMemo(() => (draft ? validateVehicle(draft, sys, locale) : []), [draft, sys, locale]);
  const errors = issues.filter((i) => i.level === 'error');
  const curve = useMemo(() => (draft && !errors.length ? loadDistributionCurve(draft) : null), [draft, errors.length]);
  const peak = curve ? curvePeak(curve) : null;

  if (!draft) {
    return (
      <Modal open title={t('vehEd.notFound')} onClose={close} icon={<Truck />}>
        <p className="text-sm text-muted">{t('vehEd.notFoundDesc')}</p>
      </Modal>
    );
  }

  const v = draft;
  const s = v.statics;
  const lu = bigLengthUnit(sys);
  const wu = weightUnit(sys);
  const set = (patch: Partial<Vehicle>) => setDraft({ ...v, ...patch });
  const setArtic = (patch: Partial<ArticStatics>) => s.type === 'artic' && set({ statics: { ...s, ...patch } });

  const setCargo = (patch: Partial<Vehicle['cargo']>) => setDraft(withCargo(v, { ...v.cargo, ...patch }, autoLayout));
  const setTempControlled = (on: boolean) =>
    set(
      on
        ? { tempControlled: true, fuel: v.fuel.reeferLPerHour > 0 ? v.fuel : { ...v.fuel, reeferLPerHour: s.type === 'artic' ? 3.4 : 1.2 } }
        : { tempControlled: false, multiTemp: false, airflowTopGap: 0, zones: [{ id: uid('zone'), temp: 'ambient', fromX: 0, toX: v.cargo.l }], fuel: { ...v.fuel, reeferLPerHour: 0 } },
    );
  const setFuel = (patch: Partial<FuelProfile>) => set({ fuel: { ...v.fuel, ...patch } });
  const consumptionUnit = sys === 'metric' ? 'L/100 km' : 'mpg';
  const toggleAccess = (side: AccessSide) => set({ access: v.access.includes(side) ? v.access.filter((a) => a !== side) : [...v.access, side] });

  const choosePreset = (id: string) => {
    setPresetId(id);
    setDraft(id === CUSTOM ? createCustomVehicle() : createVehicle(id));
    setAutoLayout(true);
  };
  const setKind = (kind: VehicleKind) => {
    if (kind === 'tanker' && v.bulk?.kind !== 'tank') setAutoLayout(true);
    setDraft(withKind(v, kind));
  };

  // tank (tankers only)
  const tank = v.kind === 'tanker' && v.bulk?.kind === 'tank' ? v.bulk : undefined;
  const setTank = (patch: Partial<BulkSpec>) => tank && set({ bulk: { ...tank, ...patch } });
  const setCompartments = (list: Compartment[]) => setTank({ compartments: list });
  const setCapacity = (id: Id, capacityL: number) => {
    const list = (tank?.compartments ?? []).map((c) => (c.id === id ? { ...c, capacityL } : c));
    setCompartments(autoLayout ? layoutCompartments(list, v.cargo.l) : list);
  };
  const setAuto = (on: boolean) => {
    setAutoLayout(on);
    if (on && tank) setCompartments(layoutCompartments(tank.compartments, v.cargo.l));
  };
  const tankLitres = tank?.compartments.reduce((sum, c) => sum + c.capacityL, 0) ?? 0;

  // dump body (dump trucks only): one compartment, capacity = struck volume of the inside dims
  const dumpBody = v.kind === 'tipper' && v.bulk?.kind === 'tipper' ? v.bulk.compartments[0] : undefined;
  const bulkBody = tank ?? (v.kind === 'tipper' ? v.bulk : undefined);
  const styled = STYLED_KINDS.includes(v.kind);

  // Fills placed in this vehicle whose compartment the edit removes go back to Unplaced on save.
  const ownPlacements = request.mode === 'edit' ? Object.values(placements).filter((p) => p.vehicleId === v.id) : [];
  const orphanIds = ownPlacements.filter((p) => p.compartmentId !== undefined && !bulkBody?.compartments.some((c) => c.id === p.compartmentId)).map((p) => p.unitId);
  const packagedAboard = bulkBody ? ownPlacements.filter((p) => p.compartmentId === undefined).length : 0;

  const save = () => {
    if (errors.length) return;
    if (request.mode === 'edit') {
      if (orphanIds.length) {
        commit('Edit vehicle', (d) => {
          const i = d.vehicles.findIndex((x) => x.id === v.id);
          if (i >= 0) d.vehicles[i] = structuredClone(v);
          for (const id of orphanIds) delete d.placements[id];
        });
        toast(
          t('vehEd.toastSavedOrphan', {
            name: v.name,
            n: orphanIds.length,
            plural: orphanIds.length === 1 ? '' : 's',
          }),
          'success',
        );
      } else {
        updateVehicle(v);
        toast(t('vehEd.toastSaved', { name: v.name }), 'success');
      }
    } else {
      const id = addVehicle(v);
      setActiveVehicle(id);
      toast(t('vehEd.toastAdded', { name: v.name }), 'success');
    }
    close();
  };

  // slider helpers (articulated only)
  const holes = sliderPositions(v);
  const snapToHole = (statics: ArticStatics): ArticStatics => {
    const positions = sliderPositions({ ...v, statics });
    if (!positions.length) return statics;
    const x = positions.reduce((best, p) => (Math.abs(p - statics.trailerAxle.x) < Math.abs(best - statics.trailerAxle.x) ? p : best), positions[0]);
    return { ...statics, trailerAxle: { ...statics.trailerAxle, x } };
  };
  const setSliderPart = (patch: Partial<NonNullable<ArticStatics['slider']>>) => {
    if (s.type !== 'artic' || !s.slider) return;
    set({ statics: snapToHole({ ...s, slider: { ...s.slider, ...patch } }) });
  };

  const regions = REGION_VALUES.map((r) => ({ value: r, label: regionLabel(r, r === 'EU' || r === 'US' ? 'short' : 'full', locale) }));
  const kinds = KIND_VALUES.map((k) => ({ value: k, label: vehicleKindLabel(k, locale) }));
  const bodyStyles = BODY_STYLE_VALUES.map((b) => ({ value: b, label: bodyStyleLabel(b, locale) }));
  const accessSides = ACCESS_VALUES.map((a) => ({ value: a, label: t(`vehEd.side.${a}`) }));
  const temps = TEMP_KEYS.map((k) => ({ value: k, label: tempLabel(k, locale) }));

  return (
    <Modal
      open
      width="max-w-5xl"
      icon={<Truck />}
      title={request.mode === 'edit' ? t('vehEd.editTitle', { name: v.name }) : t('vehEd.createTitle')}
      onClose={close}
      footer={
        <>
          <span className={`mr-auto text-xs ${errors.length ? 'text-bad' : 'text-muted'}`}>
            {errors.length
              ? t('vehEd.problemsToFix', { n: errors.length, plural: errors.length === 1 ? '' : 's' })
              : t('vehEd.approxNote')}
          </span>
          <Button onClick={close}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={save} disabled={errors.length > 0}>
            {request.mode === 'edit' ? t('vehEd.saveVehicle') : t('vehEd.addVehicle')}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_400px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section title={t('vehEd.general')}>
            <div className={grid}>
              {request.mode === 'create' && (
                <Field label={locale === 'zh' ? '基于预设模板' : 'Start from'} className="col-span-2 sm:col-span-3">
                  <select value={presetId} onChange={(e) => choosePreset(e.target.value)} className={`${inputClass} pr-7`} aria-label={locale === 'zh' ? '选择预设车型' : 'Start from preset'}>
                    {PRESET_CATEGORIES.map((c) => (
                      <optgroup key={c.id} label={presetCategoryLabel(c.id, locale)}>
                        {VEHICLE_PRESETS.filter((p) => p.category === c.id).map((p) => (
                          <option key={p.id} value={p.id} title={presetDisplaySummary(p.id, p.summary, locale)}>
                            {presetDisplayName(p.id, p.name, locale)} · {regionLabel(p.region, 'full', locale)}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    <optgroup label={t('common.custom')}>
                      <option value={CUSTOM}>{t('vehEd.blankCustom')}</option>
                    </optgroup>
                  </select>
                </Field>
              )}
              <Field label={locale === 'zh' ? '名称' : 'Name'} className="col-span-2 sm:col-span-1">
                <TextInput value={v.name} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label={t('vehEd.region')}>
                <Select value={v.region} onChange={(region) => set({ region })} options={regions} aria-label={t('vehEd.region')} />
              </Field>
              <Field label={t('vehEd.vehicleType')}>
                <Select value={v.kind} onChange={setKind} options={kinds} aria-label={t('vehEd.vehicleType')} />
              </Field>
              {styled && (
                <Field
                  label={t('vehEd.bodyStyle')}
                  hint={v.body === 'wingbox' ? t('vehEd.wingboxHint') : v.body === 'dropside' ? t('vehEd.dropsideHint') : undefined}
                >
                  <Select value={v.body ?? 'box'} onChange={(body) => setDraft(withBody(v, body))} options={bodyStyles} aria-label={t('vehEd.bodyStyle')} />
                </Field>
              )}
              <Field label={t('vehEd.statics')} className="col-span-2 sm:col-span-3">
                <SegmentedControl
                  label={t('vehEd.statics')}
                  value={s.type}
                  onChange={(nextType) => setDraft(withStaticsType(v, nextType))}
                  options={[
                    { value: 'rigid', label: t('vehEd.staticsRigid') },
                    { value: 'artic', label: t('vehEd.staticsArtic') },
                  ]}
                />
              </Field>
            </div>
          </Section>

          <Section title={t(tank ? 'vehEd.secTank' : dumpBody ? 'vehEd.secDump' : 'vehEd.secCargo')}>
            <div className={grid}>
              <Field label={t(tank ? 'vehEd.barrelLen' : dumpBody ? 'vehEd.bodyLen' : 'vehEd.cargoLen')}>
                <LengthInput metres={v.cargo.l} onChange={(l) => setCargo({ l })} unit={lu} aria-label={t('vehEd.cargoLen')} />
              </Field>
              <Field label={t(tank ? 'vehEd.barrelWid' : dumpBody ? 'vehEd.bodyWid' : 'vehEd.cargoWid')}>
                <LengthInput metres={v.cargo.w} onChange={(w) => setCargo({ w })} unit={lu} aria-label={t('vehEd.cargoWid')} />
              </Field>
              <Field label={t(tank ? 'vehEd.barrelHt' : dumpBody ? 'vehEd.sideHt' : v.walls ? 'vehEd.cargoHt' : 'vehEd.heightCap')}>
                <LengthInput metres={v.cargo.h} onChange={(h) => setCargo({ h })} unit={lu} aria-label={t('vehEd.cargoHt')} />
              </Field>
              <Field label={t('vehEd.doorW')}>
                <LengthInput metres={v.door.w} onChange={(w) => set({ door: { ...v.door, w } })} unit={lu} aria-label={t('vehEd.doorW')} />
              </Field>
              <Field label={t('vehEd.doorH')}>
                <LengthInput metres={v.door.h} onChange={(h) => set({ door: { ...v.door, h } })} unit={lu} aria-label={t('vehEd.doorH')} />
              </Field>
              <Field label={t('vehEd.deckH')} hint={t('vehEd.deckHHint')}>
                <LengthInput metres={v.deckHeight} onChange={(deckHeight) => set({ deckHeight })} unit={lu} aria-label={t('vehEd.deckH')} />
              </Field>
              <Field label={t('vehEd.bayLen')} hint={t('vehEd.bayLenHint')}>
                <LengthInput metres={v.bayLength} onChange={(bayLength) => set({ bayLength })} unit={lu} aria-label={t('vehEd.bayLen')} />
              </Field>
              <div className="col-span-2 flex flex-col gap-1 text-xs">
                <span className="font-medium text-ink-soft">{t('vehEd.accessSides')}</span>
                <div className="flex flex-wrap gap-1.5">
                  {accessSides.map((a) => (
                    <button
                      key={a.value}
                      type="button"
                      aria-pressed={v.access.includes(a.value)}
                      onClick={() => toggleAccess(a.value)}
                      className={`h-8 rounded-lg border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                        v.access.includes(a.value) ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line bg-card text-muted hover:text-ink'
                      }`}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-3">
              <Toggle checked={v.walls} onChange={(walls) => set({ walls })} label={t('vehEd.closedBody')} hint={t('vehEd.closedBodyHint')} />
            </div>
          </Section>

          {dumpBody && (
            <Section
              title={vehicleKindLabel('tipper', locale)}
              right={
                <span className="text-[11px] text-muted num">
                  {t('vehEd.struckCap', { vol: formatMaterialVolume(dumpBody.capacityL, 'solid', sys, 2) })}
                </span>
              }
            >
              <div className="flex flex-col gap-3">
                <p className="text-xs text-muted">{t('vehEd.dumpDesc')}</p>
                <div className="overflow-x-auto rounded-lg border border-line">
                  <table className="w-full text-xs">
                    <thead className="bg-canvas text-left text-muted">
                      <tr>
                        <th className="px-2 py-1.5 font-medium">{locale === 'zh' ? '物料' : 'Material'}</th>
                        <th className="px-2 py-1.5 font-medium">{t('vehEd.levelFullWeight')}</th>
                        <th className="px-2 py-1.5 font-medium">{t('vehEd.legalFillEmpty')}</th>
                        <th className="px-2 py-1.5 font-medium">{t('vehEd.limitedBy')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {DUMP_REFERENCE.map((m) => {
                        const fullKg = dumpBody.capacityL * m.densityKgPerL;
                        const legal = errors.length ? null : maxLegalFill(v, [], dumpBody, { materialId: m.id, state: m.state, densityKgPerL: m.densityKgPerL });
                        return (
                          <tr key={m.id}>
                            <td className="px-2 py-1.5 text-ink">{materialName(m.id, m.name, locale)}</td>
                            <td className={`whitespace-nowrap px-2 py-1.5 font-mono num ${fullKg > v.payloadKg ? 'text-bad' : ''}`}>{formatMass(fullKg, sys)}</td>
                            <td className="whitespace-nowrap px-2 py-1.5 font-mono num">
                              {legal ? `${formatMaterialVolume(legal.litres, 'solid', sys, 2)} · ${formatPercent(legal.litres / dumpBody.capacityL)}` : '-'}
                            </td>
                            <td className="px-2 py-1.5 text-muted">{legal ? translateLimitLabel(legal.limitedBy, locale) : t('vehEd.fixFirst')}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </Section>
          )}

          {tank && (
            <Section
              title={t('vehEd.tank')}
              right={
                <span className="text-[11px] text-muted num">
                  {t('vehEd.tankHeaderRight', {
                    vol: formatLitres(tankLitres, sys, 0),
                    n: tank.compartments.length,
                    plural: tank.compartments.length === 1 ? '' : 's',
                    pct: formatPercent(tankLitres / barrelLitres(v)),
                  })}
                </span>
              }
            >
              <div className="flex flex-col gap-3">
                <p className="text-xs text-muted">{t('vehEd.tankDesc')}</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Toggle checked={tank.baffled} onChange={(baffled) => setTank({ baffled })} label={t('vehEd.baffles')} hint={t('vehEd.bafflesHint')} />
                  <Toggle checked={tank.foodGrade} onChange={(foodGrade) => setTank({ foodGrade })} label={t('matPick.food')} hint={t('vehEd.foodGradeHint')} />
                  <Toggle checked={tank.insulated} onChange={(insulated) => setTank({ insulated })} label={locale === 'zh' ? '保温罐体' : 'Insulated'} hint={t('vehEd.insulatedHint')} />
                  <Toggle checked={tank.pressurised} onChange={(pressurised) => setTank({ pressurised })} label={t('vehEd.pressureTitle')} hint={t('vehEd.pressureHint')} />
                </div>
                <Toggle checked={autoLayout} onChange={setAuto} label={t('vehEd.autoLayout')} hint={t('vehEd.autoLayoutHint')} />
                <div className="flex items-center gap-2 text-xs font-medium text-ink-soft">
                  <span className="flex-1">{t('vehEd.compsFrontRear')}</span>
                  <Button
                    size="sm"
                    icon={<Plus className="h-3.5 w-3.5" />}
                    onClick={() => setCompartments(splitCompartment(tank.compartments, v.cargo.l, autoLayout))}
                    disabled={tank.compartments.length >= 12}
                    title={t('vehEd.addCompTitle')}
                  >
                    {t('vehEd.addComp')}
                  </Button>
                </div>
                {tank.compartments.map((c, i) => {
                  const last = i === tank.compartments.length - 1;
                  return (
                    <div key={c.id} className="grid grid-cols-[4.5rem_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] items-end gap-2">
                      <Field label={t('vehEd.compLabel')}>
                        <TextInput value={c.label} onChange={(e) => setCompartments(tank.compartments.map((x) => (x.id === c.id ? { ...x, label: e.target.value } : x)))} aria-label={`${c.label} ${t('vehEd.compLabel')}`} />
                      </Field>
                      <Field label={t('vehEd.compCap')}>
                        <LitresInput litres={c.capacityL} onChange={(litres) => setCapacity(c.id, litres)} sys={sys} aria-label={`${c.label} ${t('vehEd.compCap')}`} />
                      </Field>
                      <Field label={t('itemEd.from')}>
                        <div className="flex h-9 items-center px-1 text-sm text-muted num font-mono">{formatLength(c.fromX, sys, { big: true })}</div>
                      </Field>
                      <Field label={t(last || autoLayout ? 'vehEd.to' : 'vehEd.bulkheadAt')}>
                        {last || autoLayout ? (
                          <div className="flex h-9 items-center px-1 text-sm text-muted num font-mono">{formatLength(c.toX, sys, { big: true })}</div>
                        ) : (
                          <LengthInput metres={c.toX} onChange={(x) => setCompartments(moveTankBulkhead(tank.compartments, i, x))} unit={lu} aria-label={`${c.label} ${t('vehEd.bulkheadAt')}`} />
                        )}
                      </Field>
                      <div className="flex">
                        <IconButton label={locale === 'zh' ? `将 ${c.label} 前移` : `Move ${c.label} forward`} size="sm" disabled={i === 0} onClick={() => setCompartments(moveCompartment(tank.compartments, i, -1, v.cargo.l, autoLayout))}>
                          <ChevronUp className="h-4 w-4" />
                        </IconButton>
                        <IconButton label={locale === 'zh' ? `将 ${c.label} 后移` : `Move ${c.label} back`} size="sm" disabled={last} onClick={() => setCompartments(moveCompartment(tank.compartments, i, 1, v.cargo.l, autoLayout))}>
                          <ChevronDown className="h-4 w-4" />
                        </IconButton>
                        <IconButton
                          label={locale === 'zh' ? `移除 ${c.label}` : `Remove ${c.label} (merge into its neighbour)`}
                          size="sm"
                          disabled={tank.compartments.length <= 1}
                          onClick={() => setCompartments(mergeCompartment(tank.compartments, i, v.cargo.l, autoLayout))}
                        >
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Section>
          )}

          {(orphanIds.length > 0 || packagedAboard > 0) && (
            <div className="flex flex-col gap-1.5 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn" role="status">
              {orphanIds.length > 0 && (
                <p>
                  {t('vehEd.orphanWarn', {
                    n: orphanIds.length,
                    s: orphanIds.length === 1 ? ' sits' : 's sit',
                    pron: orphanIds.length === 1 ? 'it' : 'them',
                  })}
                </p>
              )}
              {packagedAboard > 0 && (
                <p>
                  {t('vehEd.packagedWarn', {
                    n: packagedAboard,
                    is: packagedAboard === 1 ? ' is' : 's are',
                    pron: packagedAboard === 1 ? 'it' : 'they',
                  })}
                </p>
              )}
            </div>
          )}

          <Section title={t('vehEd.temperature')}>
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-x-6 gap-y-3">
                <Toggle checked={v.tempControlled} onChange={setTempControlled} label={t('vehEd.tempControlled')} hint={t('vehEd.tempControlledHint')} />
                <Toggle checked={v.multiTemp} onChange={(multiTemp) => set({ multiTemp })} disabled={!v.tempControlled} label={t('vehEd.movableBulkheads')} hint={t('vehEd.movableBulkheadsHint')} />
              </div>
              {v.tempControlled && (
                <>
                  <div className="max-w-56">
                    <Field label={t('vehEd.airflowGap')}>
                      <LengthInput metres={v.airflowTopGap} onChange={(airflowTopGap) => set({ airflowTopGap })} unit={lu} aria-label={t('vehEd.airflowGap')} />
                    </Field>
                  </div>
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-ink-soft">
                      <span className="flex-1">{t('vehEd.zonesHeader')}</span>
                      <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => set({ zones: addZone(v.zones, v.cargo.l) })} disabled={v.zones.length >= 4}>
                        {t('vehEd.addZone')}
                      </Button>
                    </div>
                    {v.zones.map((z, i) => (
                      <div key={z.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                        <Field label={t('vehEd.zoneN', { n: i + 1 })}>
                          <Select
                            value={z.temp}
                            onChange={(temp) => set({ zones: v.zones.map((x) => (x.id === z.id ? { ...x, temp } : x)) })}
                            options={temps}
                            aria-label={t('vehEd.zoneN', { n: i + 1 })}
                          />
                        </Field>
                        <Field label={t('itemEd.from')}>
                          <div className="flex h-9 items-center px-1 text-sm text-muted num font-mono">{formatLength(z.fromX, sys, { big: true })}</div>
                        </Field>
                        <Field label={t(i < v.zones.length - 1 ? 'vehEd.bulkheadAt' : 'vehEd.toDoors')}>
                          {i < v.zones.length - 1 ? (
                            <LengthInput metres={z.toX} onChange={(x) => set({ zones: moveBulkhead(v.zones, i, x, v.cargo.l) })} unit={lu} aria-label={`${t('vehEd.bulkheadAt')} ${i + 1}`} />
                          ) : (
                            <div className="flex h-9 items-center px-1 text-sm text-muted num font-mono">{formatLength(z.toX, sys, { big: true })}</div>
                          )}
                        </Field>
                        <IconButton label={`${t('common.remove')} ${t('vehEd.zoneN', { n: i + 1 })}`} size="sm" disabled={v.zones.length <= 1} onClick={() => set({ zones: removeZone(v.zones, i, v.cargo.l) })}>
                          <Trash2 className="h-4 w-4" />
                        </IconButton>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </Section>

          <Section title={t('vehEd.weightsLimits')}>
            <div className={grid}>
              <Field label={t(s.type === 'rigid' ? 'vehEd.gvw' : 'vehEd.gcw')}>
                <WeightInput kg={v.grossLimitKg} onChange={(grossLimitKg) => set({ grossLimitKg })} unit={wu} aria-label={t('vehEd.grossLimit')} />
              </Field>
              <Field label={t('vehEd.ratedPayload')}>
                <WeightInput kg={v.payloadKg} onChange={(payloadKg) => set({ payloadKg })} unit={wu} aria-label={t('vehEd.payload')} />
              </Field>
              <Field label={t('vehEd.floorRating')} hint={t('vehEd.floorRatingHint')}>
                <FloorRatingInput kgPerM={v.floorKgPerM} onChange={(floorKgPerM) => set({ floorKgPerM })} sys={sys} />
              </Field>
              <Field label={t('vehEd.maxCogHeight')} hint={t('vehEd.maxCogHeightHint')}>
                <LengthInput metres={v.maxCogHeight} onChange={(maxCogHeight) => set({ maxCogHeight })} unit={lu} aria-label={t('vehEd.maxCogHeight')} />
              </Field>
              <Field label={t('vehEd.latMax')}>
                <NumberInput value={v.lateralMaxImbalance * 100} onChange={(p) => set({ lateralMaxImbalance: p / 100 })} digits={1} min={0} max={100} suffix="%" aria-label={t('vehEd.latMax')} />
              </Field>
              <div className="flex items-end pb-1">
                <Toggle checked={v.bridgeFormula} onChange={(bridgeFormula) => set({ bridgeFormula })} label={t('vehEd.bridgeFormula')} />
              </div>
            </div>
          </Section>

          <Section title={t('fuel.title')} right={<span className="text-[11px] text-muted">{t('vehEd.fuelHint')}</span>}>
            <div className={grid}>
              <Field label={t('vehEd.fuelEmpty', { unit: consumptionUnit })}>
                <ConsumptionInput lPer100km={v.fuel.emptyLPer100km} onChange={(emptyLPer100km) => setFuel({ emptyLPer100km })} sys={sys} label={t('vehEd.fuelEmpty', { unit: consumptionUnit })} />
              </Field>
              <Field label={t('vehEd.fuelFull', { unit: consumptionUnit })}>
                <ConsumptionInput lPer100km={v.fuel.fullLPer100km} onChange={(fullLPer100km) => setFuel({ fullLPer100km })} sys={sys} label={t('vehEd.fuelFull', { unit: consumptionUnit })} />
              </Field>
              <Field label={t('vehEd.fuelTank')}>
                <FuelVolumeInput litres={v.fuel.tankL} onChange={(tankL) => setFuel({ tankL })} sys={sys} label={t('vehEd.fuelTank')} />
              </Field>
              <Field label={t('vehEd.fuelIdle')} hint={t('vehEd.fuelIdleHint')}>
                <FuelVolumeInput litres={v.fuel.idleLPerHour} onChange={(idleLPerHour) => setFuel({ idleLPerHour })} sys={sys} perHour label={t('vehEd.fuelIdle')} />
              </Field>
              <Field label={t('vehEd.fuelReefer')} hint={t(v.tempControlled ? 'vehEd.fuelReeferOnHint' : 'vehEd.fuelReeferOffHint')}>
                <FuelVolumeInput litres={v.fuel.reeferLPerHour} onChange={(reeferLPerHour) => setFuel({ reeferLPerHour })} sys={sys} perHour label={t('vehEd.fuelReefer')} disabled={!v.tempControlled} />
              </Field>
            </div>
          </Section>

          {s.type === 'rigid' ? (
            <Section title={t('vehEd.axlesRigid')} right={<span className="text-[11px] text-muted">{t('vehEd.axlesRigidHint')}</span>}>
              <div className="flex flex-col gap-3">
                <GroupFields group={s.front} onChange={(front) => set({ statics: { ...s, front } })} sys={sys} />
                <GroupFields group={s.rear} onChange={(rear) => set({ statics: { ...s, rear } })} sys={sys} />
              </div>
            </Section>
          ) : (
            <>
              <Section title={t('vehEd.trailer')} right={<span className="text-[11px] text-muted">{t('vehEd.trailerHint')}</span>}>
                <div className="flex flex-col gap-3">
                  <div className={grid}>
                    <Field label={t('vehEd.kingpinPos')}>
                      <LengthInput metres={s.kingpinX} onChange={(kingpinX) => setArtic({ kingpinX })} unit={lu} aria-label={t('vehEd.kingpinPos')} />
                    </Field>
                    <Field label={t('vehEd.trailerTare')}>
                      <WeightInput kg={s.trailerTareKg} onChange={(trailerTareKg) => setArtic({ trailerTareKg })} unit={wu} aria-label={t('vehEd.trailerTare')} />
                    </Field>
                    <Field label={t('vehEd.trailerTareCog')}>
                      <LengthInput metres={s.trailerTareX} onChange={(trailerTareX) => setArtic({ trailerTareX })} unit={lu} aria-label={t('vehEd.trailerTareCog')} />
                    </Field>
                  </div>
                  <GroupFields
                    group={s.trailerAxle}
                    onChange={(trailerAxle) => set({ statics: snapToHole({ ...s, trailerAxle }) })}
                    sys={sys}
                    showTare={false}
                    xLabel={t(s.slider ? 'vehEd.sliderHole' : 'vehEd.position')}
                    xInput={
                      s.slider ? (
                        <Select
                          value={String(Math.max(0, holes.findIndex((x) => Math.abs(x - s.trailerAxle.x) < 0.001)))}
                          onChange={(i) => setArtic({ trailerAxle: { ...s.trailerAxle, x: holes[Number(i)] } })}
                          options={holes.map((x, i) => ({ value: String(i), label: t('vehEd.holeDotLen', { n: i + 1, len: formatLength(x, sys, { big: true }) }) }))}
                          aria-label={t('vehEd.sliderHole')}
                        />
                      ) : undefined
                    }
                  />
                  <Toggle
                    checked={!!s.slider}
                    onChange={(on) => {
                      if (on) setDraft({ ...v, statics: { ...s, slider: { minX: s.trailerAxle.x - 12 * DEFAULT_SLIDER_STEP, step: DEFAULT_SLIDER_STEP, holes: 27 } } });
                      else {
                        const rest = { ...s };
                        delete rest.slider;
                        setDraft({ ...v, statics: rest });
                      }
                    }}
                    label={t('axle.slidingTandem')}
                    hint={t('vehEd.sliderHint')}
                  />
                  {s.slider && (
                    <div className={grid}>
                      <Field label={t('vehEd.foremostHole')}>
                        <LengthInput metres={s.slider.minX} onChange={(minX) => setSliderPart({ minX })} unit={lu} aria-label={t('vehEd.foremostHole')} />
                      </Field>
                      <Field label={t('vehEd.holeSpacing')}>
                        <LengthInput metres={s.slider.step} onChange={(step) => setSliderPart({ step })} unit={sys === 'metric' ? 'cm' : 'in'} aria-label={t('vehEd.holeSpacing')} />
                      </Field>
                      <Field label={t('vehEd.numHoles')}>
                        <NumberInput value={s.slider.holes} onChange={(n) => setSliderPart({ holes: Math.round(n) })} digits={0} min={2} max={60} aria-label={t('vehEd.numHoles')} />
                      </Field>
                    </div>
                  )}
                </div>
              </Section>
              <Section title={t('vehEd.tractor')} right={<span className="text-[11px] text-muted">{t('vehEd.tractorHint')}</span>}>
                <div className="flex flex-col gap-3">
                  <GroupFields group={s.steer} onChange={(steer) => setArtic({ steer: { ...steer, x: 0 } })} sys={sys} fixedX />
                  <GroupFields group={s.drive} onChange={(drive) => setArtic({ drive })} sys={sys} xLabel={t('vehEd.steerToDrive')} />
                  <div className="max-w-56">
                    <Field label={t('vehEd.fifthWheelPos')} hint={t('vehEd.fifthWheelHint')}>
                      <LengthInput metres={s.fifthWheelX} onChange={(fifthWheelX) => setArtic({ fifthWheelX })} unit={lu} aria-label={t('vehEd.fifthWheelPos')} />
                    </Field>
                  </div>
                </div>
              </Section>
            </>
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-0 lg:self-start">
          <div className="rounded-card border border-line p-3">
            <h3 className="mb-2 text-[13px] font-semibold">{t('vehEd.sideView')}</h3>
            <VehicleSchematic vehicle={v} sys={sys} peakX={peak?.x} />
            <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
              <div>
                <dt className="text-muted">{t('vehEd.tare')}</dt>
                <dd className="num font-mono">{formatMass(vehicleTareKg(v), sys)}</dd>
              </div>
              <div>
                <dt className="text-muted">{t('vehEd.grossLimit')}</dt>
                <dd className="num font-mono">{formatMass(v.grossLimitKg, sys)}</dd>
              </div>
              <div>
                <dt className="text-muted">{t('vehEd.payload')}</dt>
                <dd className="num font-mono">{formatMass(v.payloadKg, sys)}</dd>
              </div>
            </dl>
          </div>
          <div className="rounded-card border border-line p-3">
            <h3 className="mb-2 text-[13px] font-semibold">{locale === 'zh' ? '载重分布曲线' : 'Load distribution'}</h3>
            {curve && peak ? (
              <LoadCurveChart vehicle={v} curve={curve} peak={peak} sys={sys} />
            ) : (
              <p className="text-xs text-muted">{t('vehEd.curveFixPrompt')}</p>
            )}
          </div>
          {issues.length > 0 && (
            <ul className="flex flex-col gap-1.5" aria-live="polite">
              {issues.map((i, k) => (
                <li key={k} className={`flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs ${i.level === 'error' ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn'}`}>
                  {i.level === 'error' ? <CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" /> : <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" />}
                  <span>{i.message}</span>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </Modal>
  );
}
