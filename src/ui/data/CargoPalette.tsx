import { Box, Boxes, Container, Cylinder, Disc3, Droplet, FilePlus2, Fuel, Minus, MoveHorizontal, Mountain, Package, Plus, Search, Truck, Upload, X, type LucideIcon } from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { isBulk } from '../../domain/geometry';
import { materialColor, withMaterialVolume } from '../../domain/materials';
import { VEHICLE_PRESETS, type PresetCategory } from '../../domain/presets';
import type { Id, ItemSpec, ItemTemplate, PackagingKind } from '../../domain/types';
import { formatDims, formatMaterialVolume, formatWeight } from '../../domain/units';
import { useI18n } from '../../i18n';
import { materialName, presetDisplayName, templateGroupLabel, translateLimitLabel } from '../../i18n/domain';
import { proposeVehicles } from '../../packing';
import { useActiveVehicle } from '../../state/hooks';
import { useStore } from '../../state/store';
import { Button, IconButton } from '../common/Button';
import { CARGO_TEMPLATE_MIME, type TemplateDragData } from '../common/dragTypes';
import { inputClass, MaterialVolumeInput, TextInput } from '../common/fields';
import { bulkCardDefault, vehicleSuits, type BulkCardDefault } from './itemChecks';
import { addCargoToVehicle } from './placement';
import { StopPicker } from './StopPicker';
import { TEMPLATE_GROUPS, templateGroup, useAllTemplates } from './TemplatePicker';

const PALLETS: Partial<Record<PackagingKind, true>> = { 'eur-pallet': true, 'eur-half': true, 'industrial-pallet': true, 'us-pallet': true };

/** Icon by packaging / shape: pallets, cartons, crates, drums, IBCs, jerrycans, rolls, long goods; a drop or heap for bulk. */
function iconFor(spec: ItemSpec): LucideIcon {
  if (isBulk(spec)) return spec.material?.state === 'solid' ? Mountain : Droplet;
  if (PALLETS[spec.packaging]) return Boxes;
  switch (spec.packaging) {
    case 'carton':
      return Package;
    case 'crate':
      return Box;
    case 'drum':
      return Cylinder;
    case 'ibc':
      return Container;
    case 'jerrycan':
      return Fuel;
    case 'long-goods':
      return MoveHorizontal;
    default:
      return spec.shape === 'cylinder-lying' ? Disc3 : spec.shape === 'cylinder-upright' ? Cylinder : Package;
  }
}

/** Which kind of vehicle a spec needs, for messages and the fallback preset category. */
function neededVehicle(spec: ItemSpec, t: ReturnType<typeof useI18n>['t']): { label: string; category: PresetCategory } {
  if (!isBulk(spec)) return { label: t('palette.neededBox'), category: 'truck' };
  return spec.material?.state === 'solid' ? { label: t('palette.neededTipper'), category: 'tipper' } : { label: t('palette.neededTanker'), category: 'tanker' };
}

interface Mismatch {
  templateId: Id;
  presetId: string;
  presetName: string;
  needed: string;
}

/**
 * Cargo palette: add templates straight into the active vehicle (or drag a card onto the 3D truck).
 * Rendered by the shell as a drawer; `onClose` hides it (Esc or ✕).
 */
export function CargoPalette({ onClose }: { onClose: () => void }) {
  const { t, locale } = useI18n();
  const plan = useStore((s) => s.plan);
  const vehicle = useActiveVehicle();
  const templates = useAllTemplates();
  const sys = plan.settings.units;
  const [query, setQuery] = useState('');
  const [chosenStop, setStopId] = useState<Id>('');
  const [quantities, setQuantities] = useState<Record<Id, number>>({});
  /** Bulk fill volumes the user typed, keyed by `${vehicleId}:${templateId}` so defaults follow the active vehicle. */
  const [volumes, setVolumes] = useState<Record<string, number>>({});
  const [mismatch, setMismatch] = useState<Mismatch | null>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);

  // The palette stays open across plan changes (new / loaded plans): fall back to the first stop when the chosen one is gone.
  const stopId = plan.stops.some((s) => s.id === chosenStop) ? chosenStop : ([...plan.stops].sort((a, b) => a.sequence - b.sequence)[0]?.id ?? '');
  const stopValid = stopId !== '';
  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const words = q.split(/\s+/).filter(Boolean);
    const list = words.length
      ? templates.filter((tpl) => {
          const hay = [
            tpl.spec.name,
            tpl.spec.sku,
            tpl.spec.category,
            tpl.contents ?? '',
            tpl.spec.material?.name ?? '',
            tpl.spec.material ? materialName(tpl.spec.material.materialId, tpl.spec.material.name, locale) : '',
            tpl.spec.hazmat?.unNumber ?? '',
            templateGroup(tpl),
            templateGroupLabel(templateGroup(tpl), locale),
          ]
            .join(' ')
            .toLowerCase();
          return words.every((w) => hay.includes(w));
        })
      : templates;
    return TEMPLATE_GROUPS.flatMap((g) => list.filter((tpl) => templateGroup(tpl) === g).map((tpl) => ({ t: tpl, group: g })));
  }, [templates, q, locale]);

  /** Bulk cards: default fill per template for the active vehicle (capped at its best free compartment's legal max). */
  const bulkDefaults = useMemo(() => {
    const map: Record<Id, BulkCardDefault> = {};
    for (const tpl of templates) if (isBulk(tpl.spec)) map[tpl.id] = bulkCardDefault(plan, vehicle, tpl.spec, locale);
    return map;
  }, [templates, plan, vehicle, locale]);

  const qtyOf = (id: Id) => quantities[id] ?? 1;
  const setQty = (id: Id, n: number) => setQuantities((m) => ({ ...m, [id]: Math.min(999, Math.max(1, Math.round(n) || 1)) }));
  const volumeOf = (tpl: ItemTemplate) => volumes[`${vehicle.id}:${tpl.id}`] ?? bulkDefaults[tpl.id]?.volumeL ?? tpl.spec.material?.volumeL ?? 0;
  const setVolume = (tpl: ItemTemplate, litres: number) => setVolumes((m) => ({ ...m, [`${vehicle.id}:${tpl.id}`]: litres }));
  /** The spec a card adds: bulk templates with the chosen fill volume (weight recomputed), others unchanged. */
  const specOf = (tpl: ItemTemplate): ItemSpec => (isBulk(tpl.spec) ? withMaterialVolume(tpl.spec, volumeOf(tpl)) : tpl.spec);
  const focusCard = (i: number) => cardRefs.current[Math.max(0, Math.min(visible.length - 1, i))]?.focus();

  const load = (tpl: ItemTemplate, vehicleId: Id) => {
    const { plan: current, setHighlightLines, select, setActiveVehicle, toast } = useStore.getState();
    const quantity = qtyOf(tpl.id);
    const spec = specOf(tpl);
    const result = addCargoToVehicle(spec, quantity, stopId, vehicleId, { contents: tpl.contents });
    const name = current.vehicles.find((v) => v.id === vehicleId)?.name.split(' · ')[0] ?? t('common.vehicle');
    const what = spec.material && isBulk(spec) ? `${formatMaterialVolume(spec.material.volumeL, spec.material.state, sys)} ${spec.name}` : spec.name;
    setActiveVehicle(vehicleId);
    setHighlightLines([result.lineId]);
    setMismatch(null);
    // Select without moving the camera, so the forklift's trip from the warehouse stays in view.
    if (result.placed.length) select([result.placed[0]]);
    if (!result.unplaced.length) toast(t('palette.toastAdded', { qty: quantity, what, name }), 'success');
    else if (result.placed.length) toast(t('palette.toastPartial', { placed: result.placed.length, unplaced: result.unplaced.length }), 'info');
    else toast(t('palette.toastNoneFit', { what, name }), 'error');
  };

  const add = (tpl: ItemTemplate) => {
    if (!stopValid) {
      useStore.getState().toast(t('palette.chooseStopFirst'), 'error');
      return;
    }
    const { plan: current, ui } = useStore.getState();
    const suiting = current.vehicles.filter((v) => vehicleSuits(tpl.spec, v));
    const target = suiting.find((v) => v.id === ui.activeVehicleId) ?? suiting[0];
    if (target) return load(tpl, target.id);
    // No vehicle of the right kind: propose one (smallest legal preset for this line) to add in one click.
    const needed = neededVehicle(tpl.spec, t);
    const probe = { ...current, lines: [{ id: 'palette-probe', spec: specOf(tpl), quantity: qtyOf(tpl.id), stopId, priority: 'normal' as const }], placements: {} };
    const presetId = proposeVehicles(probe)[0] ?? VEHICLE_PRESETS.find((p) => p.category === needed.category)?.id;
    if (!presetId) return;
    const rawPresetName = VEHICLE_PRESETS.find((p) => p.id === presetId)?.name ?? presetId;
    setMismatch({
      templateId: tpl.id,
      presetId,
      presetName: presetDisplayName(presetId, rawPresetName, locale),
      needed: needed.label,
    });
  };

  const addVehicleAndLoad = (tpl: ItemTemplate, m: Mismatch) => {
    const vehicleId = useStore.getState().addVehicle(m.presetId);
    load(tpl, vehicleId);
  };

  const onDragStart = (e: DragEvent, tpl: ItemTemplate) => {
    const data: TemplateDragData = { templateId: tpl.id, quantity: qtyOf(tpl.id), stopId, ...(isBulk(tpl.spec) ? { volumeL: volumeOf(tpl) } : {}) };
    e.dataTransfer.setData(CARGO_TEMPLATE_MIME, JSON.stringify(data));
    e.dataTransfer.setData('text/plain', tpl.spec.name);
    e.dataTransfer.effectAllowed = 'copy';
  };

  const onCardKey = (e: KeyboardEvent, tpl: ItemTemplate, i: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ArrowDown') focusCard(i + 1);
    else if (e.key === 'ArrowUp') (i === 0 ? document.getElementById('cargo-palette-search')?.focus() : focusCard(i - 1));
    else if (e.key === 'Enter') add(tpl);
    else if (e.key === '+' || e.key === '=') setQty(tpl.id, qtyOf(tpl.id) + 1);
    else if (e.key === '-') setQty(tpl.id, qtyOf(tpl.id) - 1);
    else return;
    e.preventDefault();
  };

  const vehicleShort = vehicle.name.split(' · ')[0];

  return (
    <div
      data-cargo-palette
      className="flex h-full min-h-0 w-full flex-col bg-card"
      role="dialog"
      aria-label={t('palette.aria', { name: vehicle.name })}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="flex flex-col gap-2 border-b border-line px-3 pb-3 pt-2.5">
        <div className="flex items-center gap-2">
          <Truck className="h-4 w-4 shrink-0 text-accent-strong" aria-hidden />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-ink" title={vehicle.name}>
            {t('palette.title', { name: vehicleShort })}
          </h2>
          <IconButton label={t('palette.close')} size="sm" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-ink-soft">{t('palette.deliverTo')}</span>
          <StopPicker value={stopId} onChange={setStopId} invalid={!stopValid} />
        </label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <TextInput
            id="cargo-palette-search"
            className="pl-8"
            placeholder={t('palette.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                focusCard(0);
              } else if (e.key === 'Enter' && visible[0]) {
                e.preventDefault();
                add(visible[0].t);
              }
            }}
            aria-label={t('palette.searchAria')}
            autoFocus
          />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto" role="list" aria-label={t('palette.listAria')}>
        {visible.length === 0 && <p className="px-3 py-8 text-center text-xs text-muted">{t('palette.noMatch', { query })}</p>}
        {visible.map(({ t: tpl, group }, i) => {
          const Icon = iconFor(tpl.spec);
          const spec = specOf(tpl);
          const m = spec.material;
          const bulk = isBulk(spec) && !!m;
          const figures = m ? `${formatMaterialVolume(m.volumeL, m.state, sys)} · ${formatWeight(spec.weightKg, sys)}` : `${formatDims(spec.dims, sys)} · ${formatWeight(spec.weightKg, sys)}`;
          const suitsActive = vehicleSuits(tpl.spec, vehicle);
          const showGroup = i === 0 || visible[i - 1].group !== group;
          const qty = qtyOf(tpl.id);
          const fill = bulk ? bulkDefaults[tpl.id] : undefined;
          const neededLabel = neededVehicle(tpl.spec, t).label;
          const limitLabel = fill?.legal ? translateLimitLabel(fill.legal.limitedBy, locale) : '';
          return (
            <div key={tpl.id} role="listitem">
              {showGroup && (
                <div className="sticky top-0 z-10 border-b border-line bg-canvas px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  {templateGroupLabel(group, locale)}
                </div>
              )}
              <div
                ref={(el) => {
                  cardRefs.current[i] = el;
                }}
                tabIndex={0}
                draggable
                onDragStart={(e) => onDragStart(e, tpl)}
                onKeyDown={(e) => onCardKey(e, tpl, i)}
                aria-label={`${tpl.spec.name}, ${figures}`}
                className="group flex cursor-grab flex-col gap-1.5 border-b border-line px-3 py-2 hover:bg-canvas focus-visible:bg-accent-soft focus-visible:outline-none active:cursor-grabbing"
              >
                <div className="flex items-start gap-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-canvas text-ink-soft group-hover:bg-card">
                    <Icon className="h-4.5 w-4.5" style={m ? { color: materialColor(m.materialId, m.state) } : undefined} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-ink" title={tpl.spec.name}>
                      {tpl.spec.name}
                    </span>
                    <span className="block truncate font-mono num text-[11px] text-muted" title={figures}>
                      {figures}
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-1 pl-[2.625rem]">
                  {bulk && m ? (
                    <div className="mr-auto w-[6.5rem] shrink-0" title={t('palette.volTitle', { kind: t(m.state === 'solid' ? 'itemEd.wordLoad' : 'itemEd.wordFill') })}>
                      <MaterialVolumeInput litres={m.volumeL} onChange={(l) => setVolume(tpl, l)} state={m.state} sys={sys} className="h-6! text-xs" aria-label={t('itemEd.volume')} />
                    </div>
                  ) : (
                    <span className="mr-auto truncate text-[11px] text-muted" title={suitsActive ? tpl.contents : t('palette.needsVehicle', { label: neededLabel })}>
                      {suitsActive ? (tpl.contents ?? '') : t('palette.needsVehicle', { label: neededLabel })}
                    </span>
                  )}
                  <IconButton label={t('palette.fewer', { name: tpl.spec.name })} size="sm" className="h-6! w-6!" disabled={qty <= 1} onClick={() => setQty(tpl.id, qty - 1)} tabIndex={-1}>
                    <Minus className="h-3.5 w-3.5" />
                  </IconButton>
                  {/* inputClass carries w-full; the wrapper fixes the stepper width. */}
                  <div className="w-10 shrink-0">
                    <input
                      value={qty}
                      inputMode="numeric"
                      onChange={(e) => setQty(tpl.id, Number(e.target.value))}
                      onFocus={(e) => e.target.select()}
                      aria-label={t('palette.qtyOf', { name: tpl.spec.name })}
                      className={`${inputClass} num h-6! px-1 text-center text-xs`}
                    />
                  </div>
                  <IconButton label={t('palette.more', { name: tpl.spec.name })} size="sm" className="h-6! w-6!" disabled={qty >= 999} onClick={() => setQty(tpl.id, qty + 1)} tabIndex={-1}>
                    <Plus className="h-3.5 w-3.5" />
                  </IconButton>
                  <Button size="sm" variant="primary" className="ml-1 h-6! px-2" disabled={bulk && !(volumeOf(tpl) > 0)} onClick={() => add(tpl)} aria-label={t('palette.addAria', { qty, name: tpl.spec.name })}>
                    {t('common.add')}
                  </Button>
                </div>
                {fill && m && (
                  <div className="flex items-center gap-1.5 pl-[2.625rem] text-[11px]">
                    {fill.legal ? (
                      <>
                        <span className="truncate text-muted" title={t('palette.legalLimitedBy', { limit: locale === 'en' ? limitLabel.toLowerCase() : limitLabel })}>
                          {t('palette.fitsLegal', {
                            label: fill.legal.label,
                            vol: formatMaterialVolume(fill.legal.litres, m.state, sys),
                            pct: Math.round(fill.legal.pctOfCapacity),
                          })}
                        </span>
                        <button type="button" tabIndex={-1} className="ml-auto shrink-0 font-medium text-accent-strong hover:underline" onClick={() => setVolume(tpl, fill.legal!.litres)}>
                          {t('palette.fillToMax')}
                        </button>
                      </>
                    ) : (
                      <span className="truncate text-warn">{fill.problem}</span>
                    )}
                  </div>
                )}
                {mismatch?.templateId === tpl.id && (
                  <div className="ml-[2.625rem] flex flex-col gap-1.5 rounded-lg border border-warn/30 bg-warn-soft px-2.5 py-2 text-[11px] text-warn" role="status">
                    <span>{t('palette.mismatchDesc', { name: tpl.spec.name, needed: mismatch.needed })}</span>
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" variant="primary" className="h-auto! min-h-7 max-w-full whitespace-normal! py-1 text-left" icon={<Truck className="h-3.5 w-3.5 shrink-0" />} onClick={() => addVehicleAndLoad(tpl, mismatch)}>
                        {t('palette.addPreset', { name: mismatch.presetName.split(' (')[0] })}
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7" onClick={() => setMismatch(null)}>
                        {t('common.cancel')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <footer className="flex gap-2 border-t border-line px-3 py-2.5">
        <Button size="sm" className="flex-1" icon={<FilePlus2 className="h-3.5 w-3.5" />} onClick={() => useStore.getState().openDialog('itemEditor', { mode: 'create', stopId: stopValid ? stopId : undefined })}>
          {t('palette.newCustom')}
        </Button>
        <Button size="sm" className="flex-1" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => useStore.getState().openDialog('import', true)}>
          {t('topbar.menu.importCsv')}
        </Button>
      </footer>
    </div>
  );
}
