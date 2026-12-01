import {
  CalendarClock,
  Container,
  Mountain,
  Scale,
  Droplets,
  Download,
  FileJson,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Forklift,
  Link2,
  Loader2,
  PanelLeft,
  PackagePlus,
  Printer,
  Redo2,
  Route,
  Settings,
  Siren,
  Sparkles,
  Undo2,
  Upload,
  Warehouse,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { createEmptyPlan } from '../../data/emptyPlan';
import { createSeedPlan, createTankerSeedPlan, createTipperSeedPlan } from '../../data/seed';
import type { UnitSystem } from '../../domain/types';
import { useI18n, type Locale } from '../../i18n';
import { downloadItemsCsv } from '../../io/csv';
import { downloadPlanJson, readPlanFile } from '../../io/planFile';
import { useStore, type ViewMode } from '../../state/store';
import { Button, IconButton } from '../common/Button';
import { SegmentedControl } from '../common/fields';
import { Menu, type MenuEntry } from './Menu';
import { useLoadSimulation } from './navigation';
import { formatPlanDate } from './shellFormat';

function LogoMark() {
  return (
    <svg viewBox="0 0 32 32" className="h-8 w-8 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--color-ink)" />
      <path d="M8 19.5 16 15l8 4.5L16 24z" fill="var(--color-accent)" />
      <path d="M8 19.5V12l8-4.5V15z" fill="#fff" fillOpacity="0.9" />
      <path d="M24 19.5V12l-8-4.5V15z" fill="#fff" fillOpacity="0.55" />
    </svg>
  );
}

function PlanName() {
  const { t } = useI18n();
  const name = useStore((s) => s.plan.name);
  const renamePlan = useStore((s) => s.renamePlan);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const next = draft?.trim();
    if (next && next !== name) renamePlan(next);
    setDraft(null);
  };
  return (
    <input
      aria-label={t('topbar.planName')}
      value={draft ?? name}
      onFocus={() => setDraft(name)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
      className="h-8 w-full min-w-0 max-w-[150px] truncate rounded-lg border border-transparent bg-transparent px-2 text-sm font-medium text-ink-soft hover:border-line focus:border-accent focus:bg-card focus:outline-none focus:ring-2 focus:ring-accent/25 min-[1800px]:max-w-[260px]"
    />
  );
}

function MetaChips() {
  const { locale, t } = useI18n();
  const meta = useStore((s) => s.plan.meta);
  const stops = useStore((s) => s.plan.stops.length);
  const openDialog = useStore((s) => s.openDialog);
  const chip = 'flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-xs text-ink-soft hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-accent';
  const dateText = formatPlanDate(meta.date, locale);
  return (
    <div className="hidden items-center gap-0.5 lg:flex">
      <button type="button" className={chip} onClick={() => openDialog('settings', true)} title={t('topbar.metaTitle', { date: dateText, time: meta.time })}>
        <CalendarClock className="h-3.5 w-3.5 text-muted" aria-hidden />
        <span className="num font-medium text-ink">{meta.time}</span>
        <span className="hidden min-[1800px]:inline">{dateText}</span>
      </button>
      {meta.dock && (
        <button type="button" className={`${chip} !hidden min-[1800px]:!flex`} onClick={() => openDialog('settings', true)} title={t('topbar.editPlanDetails')}>
          <Warehouse className="h-3.5 w-3.5 text-muted" aria-hidden />
          {meta.dock}
        </button>
      )}
      <button type="button" className={chip} onClick={() => openDialog('settings', true)} title={t('topbar.editPlanDetails')}>
        <Route className="h-3.5 w-3.5 text-muted" aria-hidden />
        {meta.route && <span className="hidden font-medium text-ink min-[1800px]:inline">{meta.route}</span>}
        <span>{t(stops === 1 ? 'topbar.stopsCount' : 'topbar.stopsCountPlural', { count: stops })}</span>
      </button>
    </div>
  );
}

function OptimiseButton() {
  const { t } = useI18n();
  const optimise = useStore((s) => s.ui.optimise);
  const startOptimise = useStore((s) => s.startOptimise);
  const cancelOptimise = useStore((s) => s.cancelOptimise);
  if (optimise.running) {
    return (
      <div className="flex items-center gap-1" role="status" aria-live="polite">
        <Button variant="primary" disabled className="!opacity-90" icon={<Loader2 className="h-4 w-4 animate-spin" />}>
          <span className="num">{t('topbar.optimisingPct', { pct: Math.round(optimise.progress * 100) })}</span>
        </Button>
        <IconButton label={t('topbar.cancelOptimise')} variant="secondary" onClick={cancelOptimise}>
          <X className="h-4 w-4" />
        </IconButton>
      </div>
    );
  }
  return (
    <Button variant="primary" icon={<Sparkles className="h-4 w-4" />} onClick={() => startOptimise()} title={t('topbar.optimiseTitle')}>
      {t('topbar.optimise')}
    </Button>
  );
}

function FileMenu() {
  const { t } = useI18n();
  const fileRef = useRef<HTMLInputElement>(null);
  const s = useStore.getState;
  const entries: MenuEntry[] = [
    { kind: 'heading', label: t('topbar.menu.plan') },
    { label: t('topbar.menu.sampleReefer'), icon: <Container />, onSelect: () => s().replacePlan(createSeedPlan(), { keepHistory: true }) },
    { label: t('topbar.menu.sampleTanker'), icon: <Droplets />, onSelect: () => s().replacePlan(createTankerSeedPlan(), { keepHistory: true }) },
    { label: t('topbar.menu.sampleTipper'), icon: <Mountain />, onSelect: () => s().replacePlan(createTipperSeedPlan(), { keepHistory: true }) },
    { label: t('topbar.menu.emptyPlan'), icon: <FilePlus2 />, onSelect: () => s().replacePlan(createEmptyPlan(), { keepHistory: true }) },
    { label: t('topbar.menu.plans'), icon: <FolderOpen />, onSelect: () => s().openDialog('plans', true) },
    { kind: 'separator' },
    { kind: 'heading', label: t('topbar.menu.importExport') },
    { label: t('topbar.menu.importJson'), icon: <Upload />, onSelect: () => fileRef.current?.click() },
    { label: t('topbar.menu.exportJson'), icon: <FileJson />, onSelect: () => downloadPlanJson(s().plan) },
    { label: t('topbar.menu.importCsv'), icon: <FileSpreadsheet />, onSelect: () => s().openDialog('import', true) },
    { label: t('topbar.menu.exportCsv'), icon: <Download />, onSelect: () => downloadItemsCsv(s().plan) },
    { label: t('topbar.menu.shareLink'), icon: <Link2 />, onSelect: () => s().openDialog('share', true) },
    { kind: 'separator' },
    { label: t('topbar.menu.printReport'), icon: <Printer />, onSelect: () => s().openDialog('report', true) },
    { kind: 'separator' },
    { kind: 'heading', label: t('topbar.menu.refSettings') },
    { label: t('topbar.menu.materialWeights'), icon: <Scale />, onSelect: () => s().openDialog('materials', true) },
    { label: t('topbar.menu.settings'), icon: <Settings />, onSelect: () => s().openDialog('settings', true) },
  ];
  return (
    <>
      <Menu
        label={t('topbar.fileMenu')}
        align="right"
        entries={entries}
        triggerClassName="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-medium text-ink hover:bg-canvas"
        trigger={
          <>
            <FileText className="h-4 w-4" aria-hidden />
            <span className="hidden xl:inline">{t('topbar.file')}</span>
          </>
        }
      />
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          try {
            const plan = await readPlanFile(file);
            s().replacePlan(plan, { keepHistory: true });
            s().toast(t('topbar.imported', { name: plan.name }), 'success');
          } catch (err) {
            s().toast(err instanceof Error ? err.message : t('topbar.readError'), 'error');
          }
        }}
      />
    </>
  );
}

/** App header: brand, plan name and details, view switch, simulation/optimise actions, units, history, file menu. */
export function TopBar({ sidebarOpen, onToggleSidebar }: { sidebarOpen: boolean; onToggleSidebar: () => void }) {
  const { locale, setLocale, t } = useI18n();
  const view = useStore((s) => s.ui.view);
  const setView = useStore((s) => s.setView);
  const units = useStore((s) => s.plan.settings.units);
  const updateSettings = useStore((s) => s.updateSettings);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const openDialog = useStore((s) => s.openDialog);
  const paletteOpen = useStore((s) => s.ui.paletteOpen);
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);
  const startLoadSimulation = useLoadSimulation();

  const views: { value: ViewMode; label: string; title: string }[] = [
    { value: '3d', label: t('view.3d'), title: t('view.3dTitle') },
    { value: 'side', label: t('view.side'), title: t('view.sideTitle') },
    { value: 'top', label: t('view.top'), title: t('view.topTitle') },
    { value: 'plan', label: t('view.plan'), title: t('view.planTitle') },
  ];

  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-card px-3 py-2 print:hidden">
      <IconButton label={t(sidebarOpen ? 'topbar.hideSidebar' : 'topbar.showSidebar')} active={sidebarOpen} onClick={onToggleSidebar}>
        <PanelLeft className="h-4.5 w-4.5" />
      </IconButton>
      <div className="flex min-w-0 items-center gap-2">
        <LogoMark />
        <span className="hidden whitespace-nowrap text-[15px] font-semibold tracking-tight min-[1800px]:inline">{t('app.name')}</span>
        <span className="hidden h-5 w-px bg-line min-[1800px]:block" aria-hidden />
        <PlanName />
      </div>
      <MetaChips />
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <SegmentedControl label={t('view.label')} value={view} onChange={setView} options={views} />
        <Button
          icon={<PackagePlus className="h-4 w-4" />}
          aria-pressed={paletteOpen}
          onClick={() => setPaletteOpen(!paletteOpen)}
          title={t('topbar.addCargoTitle')}
          className={`!border-accent !text-accent-strong hover:!bg-accent-soft ${paletteOpen ? '!bg-accent-soft' : ''}`}
        >
          {t('topbar.addCargo')}
        </Button>
        <Button icon={<Siren className="h-4 w-4" />} onClick={() => openDialog('urgent', true)} title={t('topbar.urgentOrderTitle')}>
          <span className="hidden min-[1440px]:inline">{t('topbar.urgentOrder')}</span>
        </Button>
        <Button icon={<Forklift className="h-4 w-4" />} onClick={startLoadSimulation} title={t('topbar.loadAtDockTitle')}>
          <span className="hidden min-[1440px]:inline">{t('topbar.loadAtDock')}</span>
        </Button>
        <OptimiseButton />
        <span className="hidden h-6 w-px bg-line md:block" aria-hidden />
        <SegmentedControl<UnitSystem>
          size="sm"
          label={t('topbar.units')}
          value={units}
          onChange={(u) => updateSettings({ units: u })}
          options={[
            { value: 'metric', label: t('units.metric'), title: t('units.metricTitle') },
            { value: 'imperial', label: t('units.imperial'), title: t('units.imperialTitle') },
          ]}
        />
        <SegmentedControl<Locale>
          size="sm"
          label={t('lang.label')}
          value={locale}
          onChange={setLocale}
          options={[
            { value: 'en', label: t('lang.en'), title: t('lang.enFull') },
            { value: 'zh', label: t('lang.zh'), title: t('lang.zhFull') },
          ]}
        />
        <div className="flex items-center">
          <IconButton label={t('topbar.undo')} disabled={!canUndo} onClick={undo}>
            <Undo2 className="h-4 w-4" />
          </IconButton>
          <IconButton label={t('topbar.redo')} disabled={!canRedo} onClick={redo}>
            <Redo2 className="h-4 w-4" />
          </IconButton>
        </div>
        <FileMenu />
      </div>
    </header>
  );
}
