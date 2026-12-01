import { Copy, Download, FilePlus2, FileSpreadsheet, FolderOpen, Pencil, Save, Sparkles, Trash2, Upload } from 'lucide-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { createEmptyPlan } from '../../data/emptyPlan';
import { createSeedPlan } from '../../data/seed';
import { VEHICLE_PRESETS } from '../../domain/presets';
import type { Id, Plan } from '../../domain/types';
import { downloadItemsCsv } from '../../io/csv';
import {
  deleteSavedPlan,
  duplicateSavedPlan,
  listSavedPlans,
  loadSavedPlan,
  overwriteSavedPlan,
  renameSavedPlan,
  savePlanAs,
  type SavedPlanInfo,
} from '../../io/persistence';
import { presetDisplayName } from '../../i18n/domain';
import { useI18n } from '../../i18n';
import { downloadPlanJson, readPlanFile } from '../../io/planFile';
import { useStore } from '../../state/store';
import { Button, IconButton } from '../common/Button';
import { Chip } from '../common/Chip';
import { Select, TextInput } from '../common/fields';
import { Modal } from '../common/Modal';

const formatUpdated = (ms: number, locale: string) => new Date(ms).toLocaleString(locale === 'zh' ? 'zh-CN' : undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Gives the working plan (and its undo history) a new identity after "Save as", so later saves overwrite that entry. */
function adoptIdentity(id: Id, name: string) {
  useStore.setState((s) => ({
    plan: { ...s.plan, id, name },
    past: s.past.map((p) => ({ ...p, id })),
    future: s.future.map((p) => ({ ...p, id })),
  }));
}

/** True when the working plan is not saved or differs from its saved copy. */
function hasUnsavedChanges(plan: Plan): boolean {
  const saved = loadSavedPlan(plan.id);
  return !saved || JSON.stringify(saved) !== JSON.stringify(plan);
}

interface PendingSwitch {
  /** What happens to the current plan, e.g. "Opening “Monday run”". */
  what: string;
  run: () => void;
}

/** Saved plans manager: save / save as, open, rename, duplicate, delete, new plans and JSON import/export. */
export function PlansDialog() {
  const { t, locale } = useI18n();
  const plan = useStore((s) => s.plan);
  const closeDialog = useStore((s) => s.closeDialog);
  const replacePlan = useStore((s) => s.replacePlan);
  const renamePlan = useStore((s) => s.renamePlan);
  const toast = useStore((s) => s.toast);

  const [plans, setPlans] = useState<SavedPlanInfo[]>(() => listSavedPlans());
  const [saveAsName, setSaveAsName] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: Id; name: string } | null>(null);
  const [deleting, setDeleting] = useState<Id | null>(null);
  const [pending, setPending] = useState<PendingSwitch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preset, setPreset] = useState('eu-rigid-18');
  const jsonInput = useRef<HTMLInputElement>(null);
  const close = useCallback(() => closeDialog('plans'), [closeDialog]);

  const refresh = () => setPlans(listSavedPlans());
  const currentSaved = plans.some((p) => p.id === plan.id);

  /** Runs a storage operation; failures (e.g. full storage) are shown in the dialog. */
  const attempt = <T,>(op: () => T): T | undefined => {
    try {
      const result = op();
      setError(null);
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  };

  const saveAs = (name: string): boolean => {
    const info = attempt(() => savePlanAs(plan, name));
    if (!info) return false;
    adoptIdentity(info.id, info.name);
    refresh();
    setSaveAsName(null);
    toast(t('plans.savedAsToast', { name: info.name }), 'success');
    return true;
  };

  const save = (): boolean => {
    if (!currentSaved) return saveAs(plan.name);
    const info = attempt(() => overwriteSavedPlan(plan.id, plan));
    if (!info) return false;
    refresh();
    toast(t('plans.savedToast', { name: info.name }), 'success');
    return true;
  };

  /** Replaces the working plan, asking first when it has unsaved changes. */
  const switchTo = (what: string, run: () => void) => {
    if (hasUnsavedChanges(plan)) setPending({ what, run });
    else run();
  };

  const finishSwitch = (next: Plan, message: string) => {
    replacePlan(next);
    toast(message, 'success');
    close();
  };

  const open = (info: SavedPlanInfo) =>
    switchTo(t('plans.opening', { name: info.name }), () => {
      const p = loadSavedPlan(info.id);
      if (!p) {
        setError(t('plans.corrupt', { name: info.name }));
        return;
      }
      finishSwitch(p, t('plans.opened', { name: p.name }));
    });

  const commitRename = () => {
    if (!renaming) return;
    const info = attempt(() => renameSavedPlan(renaming.id, renaming.name));
    if (info && info.id === plan.id) renamePlan(info.name);
    setRenaming(null);
    refresh();
  };

  const importJson = async (file: File) => {
    try {
      const p = await readPlanFile(file);
      setError(null);
      switchTo(t('plans.importing', { name: p.name }), () => finishSwitch(p, t('plans.opened', { name: p.name })));
    } catch (err) {
      setError(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const sectionTitle = (text: string, right?: ReactNode) => (
    <div className="mb-2 flex items-center gap-2">
      <h3 className="flex-1 text-[13px] font-semibold text-ink">{text}</h3>
      {right}
    </div>
  );

  return (
    <Modal open width="max-w-4xl" icon={<FolderOpen />} title={t('plans.title')} onClose={close}>
      <div className="flex flex-col gap-5">
        {error && <p className="rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad">{error}</p>}

        {pending && (
          <div role="alertdialog" aria-label={t('plans.unsavedAria')} className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2.5 text-xs text-warn">
            <p className="min-w-60 flex-1">
              <span className="font-semibold">{pending.what}</span> {t('plans.unsavedPrompt', { name: plan.name })}
            </p>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" onClick={() => setPending(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  setPending(null);
                  pending.run();
                }}
              >
                {t('plans.discardChanges')}
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  if (save()) {
                    setPending(null);
                    pending.run();
                  }
                }}
              >
                {t('plans.saveAndContinue')}
              </Button>
            </div>
          </div>
        )}

        <section>
          {sectionTitle(t('plans.currentPlan'))}
          <div className="flex flex-wrap items-center gap-2 rounded-card border border-line p-3">
            <div className="mr-auto min-w-0">
              <p className="truncate text-sm font-medium text-ink">{plan.name}</p>
              <p className="text-xs text-muted">{currentSaved ? t('plans.savedDesc') : t('plans.unsavedDesc')}</p>
            </div>
            {saveAsName === null ? (
              <>
                <Button icon={<Save className="h-4 w-4" />} variant="primary" onClick={() => void save()}>
                  {t('common.save')}
                </Button>
                <Button onClick={() => setSaveAsName(currentSaved ? `${plan.name} (copy)` : plan.name)}>{t('plans.saveAs')}</Button>
              </>
            ) : (
              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (saveAsName.trim()) saveAs(saveAsName);
                }}
              >
                <TextInput autoFocus value={saveAsName} onChange={(e) => setSaveAsName(e.target.value)} aria-label={t('plans.saveAs')} className="w-64" />
                <Button type="submit" variant="primary" disabled={!saveAsName.trim()}>
                  {t('common.save')}
                </Button>
                <Button onClick={() => setSaveAsName(null)}>{t('common.cancel')}</Button>
              </form>
            )}
          </div>
        </section>

        <section>
          {sectionTitle(t('plans.savedPlans'), <span className="text-xs text-muted">{t('plans.inThisBrowser', { n: plans.length })}</span>)}
          {plans.length === 0 ? (
            <p className="rounded-card border border-dashed border-line-strong px-4 py-6 text-center text-sm text-muted">{t('plans.noneSaved')}</p>
          ) : (
            <div className="overflow-x-auto rounded-card border border-line">
              <table className="w-full text-sm">
                <thead className="bg-canvas text-left text-xs text-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">{locale === 'zh' ? '名称' : 'Name'}</th>
                    <th className="px-3 py-2 font-medium">{t('plans.colUpdated')}</th>
                    <th className="px-3 py-2 font-medium">{t('plans.colUnits')}</th>
                    <th className="px-3 py-2 font-medium">{t('plans.colVehicles')}</th>
                    <th className="px-3 py-2" aria-label={t('table.col.actions')} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {plans.map((p) => (
                    <tr key={p.id} className={p.id === plan.id ? 'bg-accent-soft/40' : ''}>
                      <td className="px-3 py-2">
                        {renaming?.id === p.id ? (
                          <form
                            className="flex items-center gap-1.5"
                            onSubmit={(e) => {
                              e.preventDefault();
                              commitRename();
                            }}
                          >
                            <TextInput
                              autoFocus
                              value={renaming.name}
                              onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  setRenaming(null);
                                }
                              }}
                              aria-label={t('plans.rename')}
                              className="h-8"
                            />
                            <Button size="sm" type="submit" variant="primary" disabled={!renaming.name.trim()}>
                              {t('plans.rename')}
                            </Button>
                          </form>
                        ) : (
                          <span className="flex items-center gap-2">
                            <span className="font-medium text-ink">{p.name}</span>
                            {p.id === plan.id && <Chip tone="accent">{t('plans.openChip')}</Chip>}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-muted">{formatUpdated(p.updatedAt, locale)}</td>
                      <td className="px-3 py-2 text-xs">{p.units === 'metric' ? t('units.metricShort') : t('units.imperialShort')}</td>
                      <td className="max-w-56 truncate px-3 py-2 text-xs text-ink-soft" title={p.vehicles.join('\n')}>
                        {p.vehicles.join(', ')}
                      </td>
                      <td className="px-3 py-2">
                        {deleting === p.id ? (
                          <span className="flex items-center justify-end gap-1.5 text-xs">
                            <span className="text-bad">{t('plans.deleteConfirm')}</span>
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => {
                                attempt(() => deleteSavedPlan(p.id));
                                setDeleting(null);
                                refresh();
                                toast(t('plans.deletedToast', { name: p.name }), 'info');
                              }}
                            >
                              {t('common.delete')}
                            </Button>
                            <Button size="sm" onClick={() => setDeleting(null)}>
                              {t('common.keep')}
                            </Button>
                          </span>
                        ) : (
                          <span className="flex items-center justify-end gap-0.5">
                            <Button size="sm" icon={<FolderOpen className="h-3.5 w-3.5" />} onClick={() => open(p)} disabled={p.id === plan.id && !hasUnsavedChanges(plan)}>
                              {t('common.open')}
                            </Button>
                            <IconButton label={`${t('plans.rename')} ${p.name}`} size="sm" onClick={() => setRenaming({ id: p.id, name: p.name })}>
                              <Pencil className="h-3.5 w-3.5" />
                            </IconButton>
                            <IconButton
                              label={`${t('common.copy')} ${p.name}`}
                              size="sm"
                              onClick={() => {
                                const info = attempt(() => duplicateSavedPlan(p.id));
                                if (info) toast(t('plans.createdToast', { name: info.name }), 'success');
                                refresh();
                              }}
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </IconButton>
                            <IconButton label={`${t('common.delete')} ${p.name}`} size="sm" className="hover:text-bad" onClick={() => setDeleting(p.id)}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </IconButton>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="grid gap-4 md:grid-cols-2">
          <section>
            {sectionTitle(t('plans.newPlan'))}
            <div className="flex flex-col gap-2 rounded-card border border-line p-3">
              <Button
                icon={<Sparkles className="h-4 w-4" />}
                className="justify-start"
                onClick={() => switchTo(t('plans.startSample'), () => finishSwitch(createSeedPlan(), t('plans.startedSample')))}
              >
                {t('plans.sampleBtn')}
              </Button>
              <div className="flex gap-2">
                <Select
                  value={preset}
                  onChange={setPreset}
                  options={VEHICLE_PRESETS.map((p) => ({ value: p.id, label: presetDisplayName(p.id, p.name, locale) }))}
                  aria-label={t('common.vehicle')}
                />
                <Button
                  icon={<FilePlus2 className="h-4 w-4" />}
                  onClick={() => switchTo(t('plans.startEmpty'), () => finishSwitch(createEmptyPlan(preset), t('plans.startedEmpty')))}
                >
                  {t('plans.startEmpty')}
                </Button>
              </div>
            </div>
          </section>
          <section>
            {sectionTitle(t('plans.files'))}
            <div className="flex flex-col gap-2 rounded-card border border-line p-3">
              <div className="flex flex-wrap gap-2">
                <Button icon={<Download className="h-4 w-4" />} onClick={() => downloadPlanJson(plan)}>
                  {t('plans.exportJson')}
                </Button>
                <Button icon={<Upload className="h-4 w-4" />} onClick={() => jsonInput.current?.click()}>
                  {t('plans.importJson')}
                </Button>
                <Button icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => downloadItemsCsv(plan)}>
                  {t('plans.exportCsv')}
                </Button>
              </div>
              <p className="text-xs text-muted">{t('plans.jsonHint')}</p>
              <input
                ref={jsonInput}
                type="file"
                accept=".json,application/json"
                className="hidden"
                aria-label="Plan JSON file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void importJson(file);
                  e.target.value = '';
                }}
              />
            </div>
          </section>
        </div>
      </div>
    </Modal>
  );
}
