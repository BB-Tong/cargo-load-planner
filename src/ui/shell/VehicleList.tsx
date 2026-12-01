import { Lightbulb, MoreHorizontal, Pencil, Plus, Repeat, Trash2, Wrench, X } from 'lucide-react';
import { useState } from 'react';
import { createVehicle, VEHICLE_PRESETS } from '../../domain/presets';
import { formatDims, formatMass } from '../../domain/units';
import { getLocale, useI18n } from '../../i18n';
import { presetDisplayName } from '../../i18n/domain';
import { proposeVehicles } from '../../packing';
import { useEvaluation, useUnitSystem } from '../../state/hooks';
import { useStore } from '../../state/store';
import { Button } from '../common/Button';
import { Modal } from '../common/Modal';
import { bulkSummary } from './bulk';
import { Menu, type MenuEntry } from './Menu';
import { PresetList, PresetPopover } from './PresetPicker';
import { HEALTH_DOT, healthLabel, vehicleHealth } from './shellFormat';

const presetName = (id: string): string => presetDisplayName(id, VEHICLE_PRESETS.find((p) => p.id === id)?.name ?? id);

/** Replaces the plan's vehicles with a proposal (keeping matching vehicles and their placements), then optimises. */
function applyProposal(presetIds: string[]): void {
  const { plan, commit, setActiveVehicle, startOptimise } = useStore.getState();
  const locale = getLocale();
  const kept = new Set<string>();
  const vehicles = presetIds.map((presetId, i) => {
    const existing = plan.vehicles[i];
    if (existing && existing.presetId === presetId) {
      kept.add(existing.id);
      return structuredClone(existing);
    }
    const v = createVehicle(presetId);
    v.name = `${locale === 'zh' ? `车辆 ${i + 1}` : `Truck ${i + 1}`} · ${presetDisplayName(presetId, v.name, locale)}`;
    return v;
  });
  commit('Apply suggested vehicles', (d) => {
    d.vehicles = vehicles;
    for (const [unitId, p] of Object.entries(d.placements)) if (!kept.has(p.vehicleId)) delete d.placements[unitId];
  });
  setActiveVehicle(vehicles[0].id);
  startOptimise();
}

function VehicleActions({ vehicleId, presetId, canRemove }: { vehicleId: string; presetId: string; canRemove: boolean }) {
  const { t } = useI18n();
  const s = useStore.getState;
  const [switching, setSwitching] = useState(false);
  const entries: MenuEntry[] = [
    { label: t('vehicles.edit'), icon: <Pencil />, onSelect: () => s().openDialog('vehicleEditor', { mode: 'edit', vehicleId }) },
    { label: t('vehicles.switchPreset'), icon: <Repeat />, hint: t('vehicles.switchHint'), onSelect: () => setSwitching(true) },
    { kind: 'separator' },
    { label: t('vehicles.remove'), icon: <Trash2 />, danger: true, disabled: !canRemove, onSelect: () => s().removeVehicle(vehicleId) },
  ];
  return (
    <>
      <Menu
        label={t('vehicles.actions')}
        align="right"
        width="w-56"
        entries={entries}
        triggerClassName="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-black/5 hover:text-ink"
        trigger={<MoreHorizontal className="h-4 w-4" aria-hidden />}
      />
      <Modal open={switching} onClose={() => setSwitching(false)} title={t('vehicles.switchTitle')} icon={<Repeat />} width="max-w-md">
        <p className="mb-2 text-xs text-muted">{t('vehicles.switchDesc')}</p>
        <div className="flex max-h-[60vh] flex-col rounded-xl border border-line">
          <PresetList
            currentId={presetId}
            onPick={(id) => {
              setSwitching(false);
              s().switchVehiclePreset(vehicleId, id);
              s().startOptimise({ vehicleIds: [vehicleId] });
            }}
          />
        </div>
      </Modal>
    </>
  );
}

/** Vehicles of the plan with dimensions, payload and health; add/switch/remove/suggest. */
export function VehicleList() {
  const { locale, t } = useI18n();
  const sys = useUnitSystem();
  const evaluation = useEvaluation();
  const activeId = useStore((s) => s.ui.activeVehicleId);
  const setActiveVehicle = useStore((s) => s.setActiveVehicle);
  const animation = useStore((s) => s.ui.animation);
  const setAnimation = useStore((s) => s.setAnimation);
  const [proposal, setProposal] = useState<string[] | null>(null);
  const vehicles = evaluation.plan.vehicles;

  const activate = (id: string) => {
    setActiveVehicle(id);
    if (animation.mode !== 'idle' && animation.vehicleId !== id) setAnimation({ vehicleId: id, step: 0, playing: false });
  };

  const addVehicle = (presetId: string) => activate(useStore.getState().addVehicle(presetId));

  return (
    <div>
      <ul className="space-y-1">
        {vehicles.map((v) => {
          const ve = evaluation.byVehicle[v.id];
          const health = vehicleHealth(ve);
          const hLabel = healthLabel(health, locale);
          const active = v.id === activeId;
          return (
            <li key={v.id} className={`group flex items-start gap-1 rounded-xl border p-2 transition-colors ${active ? 'border-accent/60 bg-accent-soft/50' : 'border-transparent hover:bg-black/[0.03]'}`}>
              <button type="button" aria-pressed={active} onClick={() => activate(v.id)} className="min-w-0 flex-1 rounded text-left focus-visible:outline-2 focus-visible:outline-accent">
                <span className="flex items-center gap-1.5">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${HEALTH_DOT[health]}`} title={hLabel} aria-label={hLabel} role="img" />
                  <span className="truncate text-[13px] font-semibold text-ink">{v.name}</span>
                </span>
                {v.bulk ? (
                  <>
                    <span className="num mt-0.5 block truncate pl-3.5 text-[11px] text-ink-soft">
                      {bulkSummary(v, sys)}
                    </span>
                    <span className="num block truncate pl-3.5 text-[10.5px] text-muted/80">
                      {t(v.bulk.kind === 'tipper' ? 'vehicles.inside' : 'vehicles.barrel', { dims: formatDims(v.cargo, sys, { big: true }) })}
                    </span>
                  </>
                ) : (
                  <span className="num mt-0.5 block truncate pl-3.5 text-[11px] text-muted">{formatDims(v.cargo, sys, { big: true })}</span>
                )}
                <span className="num block truncate pl-3.5 text-[11px] text-muted">
                  {t('vehicles.payloadOf', { cargo: formatMass(ve.axle.cargoKg, sys), payload: formatMass(v.payloadKg, sys) })}
                </span>
              </button>
              <VehicleActions vehicleId={v.id} presetId={v.presetId} canRemove={vehicles.length > 1} />
            </li>
          );
        })}
      </ul>
      <div className="mt-2 flex flex-wrap gap-1">
        <PresetPopover
          label={t('vehicles.addVehicle')}
          onPick={addVehicle}
          triggerClassName="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 text-xs font-medium text-ink hover:bg-canvas"
          trigger={
            <>
              <Plus className="h-3.5 w-3.5" aria-hidden /> {t('vehicles.addVehicle')}
            </>
          }
          footer={(close) => (
            <button
              type="button"
              onClick={() => {
                close();
                useStore.getState().openDialog('vehicleEditor', { mode: 'create' });
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-ink hover:bg-black/5 focus-visible:bg-black/5 focus-visible:outline-none"
            >
              <Wrench className="h-4 w-4 text-muted" aria-hidden /> {t('vehicles.customVehicle')}
            </button>
          )}
        />
        <Button size="sm" variant="ghost" icon={<Lightbulb className="h-3.5 w-3.5" />} onClick={() => setProposal(proposeVehicles(useStore.getState().plan))} title={t('vehicles.suggestTitle')}>
          {t('vehicles.suggest')}
        </Button>
      </div>
      {proposal && (
        <div role="region" aria-label={t('vehicles.suggestedAria')} className="mt-2 rounded-xl border border-info/30 bg-info-soft/60 p-2.5 text-xs">
          <div className="mb-1 flex items-center gap-1">
            <p className="flex-1 font-semibold text-ink">
              {proposal.length === 0
                ? t('vehicles.noneFits')
                : proposal.length === 1
                  ? t('vehicles.oneCarries')
                  : t('vehicles.manyCarries', { count: proposal.length })}
            </p>
            <button type="button" aria-label={t('vehicles.dismissSuggestion')} className="rounded p-0.5 text-muted hover:text-ink" onClick={() => setProposal(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {proposal.length === 0 ? (
            <p className="text-ink-soft">{t('vehicles.noneFitsDesc')}</p>
          ) : (
            <>
              <ol className="mb-2 list-decimal space-y-0.5 pl-4 text-ink-soft">
                {proposal.map((id, i) => (
                  <li key={`${id}-${i}`}>{presetName(id)}</li>
                ))}
              </ol>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  applyProposal(proposal);
                  setProposal(null);
                }}
              >
                {t('vehicles.applyAndOptimise')}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
