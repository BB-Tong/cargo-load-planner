import { CircleAlert, Container, Info, ListChecks, OctagonAlert, PackageOpen, TriangleAlert, Waves, Wand2 } from 'lucide-react';
import type { Severity, Violation, ViolationKind } from '../../domain/types';
import { useI18n } from '../../i18n';
import { useEvaluation } from '../../state/hooks';
import { useStore } from '../../state/store';
import { Button } from '../common/Button';
import { Chip } from '../common/Chip';
import { scrollToItemTable } from './navigation';
import { Section } from './Section';
import { severityLabel, SEVERITY_ORDER, stageShort } from './shellFormat';

const ICON: Record<Severity, typeof Info> = { error: OctagonAlert, warning: TriangleAlert, info: Info };
const TONE: Record<Severity, string> = { error: 'text-bad', warning: 'text-warn', info: 'text-info' };

function ViolationRow({ v }: { v: Violation }) {
  const { locale, t } = useI18n();
  const select = useStore((s) => s.select);
  const requestFocus = useStore((s) => s.requestFocus);
  const applyFix = useStore((s) => s.applyFix);
  const toast = useStore((s) => s.toast);
  const kindMeta: Partial<Record<ViolationKind, { icon: typeof Info; title: string }>> = {
    bulk: { icon: Container, title: t('checks.bulkRule') },
    surge: { icon: Waves, title: t('checks.liquidSurge') },
  };
  const kind = kindMeta[v.kind];
  const Icon = kind?.icon ?? ICON[v.severity];
  const focusable = v.unitIds.length > 0;
  return (
    <li className="group flex items-start gap-2 rounded-lg px-1.5 py-1.5 -mx-1.5 hover:bg-black/[0.03]">
      <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${TONE[v.severity]}`} aria-hidden />
      <button
        type="button"
        disabled={!focusable}
        onClick={() => {
          select(v.unitIds);
          requestFocus(v.unitIds[0]);
        }}
        className="min-w-0 flex-1 rounded text-left text-xs leading-snug text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default"
        title={focusable ? t('checks.focusTitle') : undefined}
      >
        {kind && <span className={`mr-1 font-semibold ${TONE[v.severity]}`}>{kind.title}:</span>}
        {v.message}
        {v.stage !== undefined && (
          <Chip tone={v.stage === 0 ? 'neutral' : 'info'} className="ml-1.5 align-[1px]">
            {stageShort(v.stage, locale)}
          </Chip>
        )}
      </button>
      {v.fix && (
        <Button
          size="sm"
          variant="secondary"
          className="!h-7 !px-2"
          icon={<Wand2 className="h-3.5 w-3.5" />}
          title={v.fix.label}
          onClick={() => {
            const fix = v.fix!;
            applyFix(fix.action);
            toast(t('checks.applied', { label: fix.label }), 'success');
          }}
        >
          {t('checks.fix')}
        </Button>
      )}
    </li>
  );
}

/** Violations of the active vehicle grouped by severity, with one-click fixes and camera focus. */
export function ViolationsList({ vehicleId }: { vehicleId: string }) {
  const { locale, t } = useI18n();
  const evaluation = useEvaluation();
  const setTableTab = useStore((s) => s.setTableTab);
  const list = evaluation.byVehicle[vehicleId]?.violations ?? [];
  const elsewhere = evaluation.violations.length - list.length;
  const errors = list.filter((v) => v.severity === 'error').length;
  const warnings = list.filter((v) => v.severity === 'warning').length;
  const unplaced = evaluation.unplaced.length;

  return (
    <Section
      title={t('checks.title')}
      icon={<ListChecks />}
      right={
        list.length === 0 ? (
          <Chip tone="ok">{t('checks.allClear')}</Chip>
        ) : (
          <span className="flex gap-1">
            {errors > 0 && <Chip tone="bad">{t(errors === 1 ? 'checks.errorCount' : 'checks.errorCountPlural', { n: errors })}</Chip>}
            {warnings > 0 && <Chip tone="warn">{t(warnings === 1 ? 'checks.warningCount' : 'checks.warningCountPlural', { n: warnings })}</Chip>}
          </span>
        )
      }
    >
      {list.length === 0 && <p className="text-xs text-muted">{t('checks.allPass')}</p>}
      {SEVERITY_ORDER.map((sev) => {
        const items = list.filter((v) => v.severity === sev);
        if (!items.length) return null;
        return (
          <div key={sev} className="mb-2 last:mb-0">
            <h4 className={`mb-0.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide ${TONE[sev]}`}>
              {severityLabel(sev, locale)} <span className="num text-muted">{items.length}</span>
            </h4>
            <ul>
              {items.map((v) => (
                <ViolationRow key={v.id} v={v} />
              ))}
            </ul>
          </div>
        );
      })}
      {unplaced > 0 && (
        <button
          type="button"
          onClick={() => {
            setTableTab('unplaced');
            scrollToItemTable();
          }}
          className="mt-2 flex w-full items-center gap-2 rounded-lg border border-dashed border-line-strong px-2.5 py-2 text-left text-xs text-ink-soft hover:bg-black/[0.03] focus-visible:outline-2 focus-visible:outline-accent"
        >
          <PackageOpen className="h-3.5 w-3.5 text-muted" aria-hidden />
          <span className="flex-1">{t(unplaced === 1 ? 'checks.unplacedOne' : 'checks.unplacedMany', { n: unplaced })}</span>
          <span className="text-muted">{t('common.show')}</span>
        </button>
      )}
      {elsewhere > 0 && (
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted">
          <CircleAlert className="h-3.5 w-3.5" aria-hidden /> {t('checks.elsewhere', { n: elsewhere })}
        </p>
      )}
    </Section>
  );
}
