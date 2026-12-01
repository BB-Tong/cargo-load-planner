import { RotateCcw, Settings } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { defaultSettings, HAZMAT_CLASSES, hazmatRule } from '../../domain/settings';
import type { HazmatRule, PlanMeta, PlanSettings, TempClass, UnitSystem } from '../../domain/types';
import { bigLengthUnit, kgToLb, KM_PER_MI, L_PER_US_GAL, lbToKg, weightUnit } from '../../domain/units';
import { useI18n, type Locale } from '../../i18n';
import { hazmatClassName, tempLabel } from '../../i18n/domain';
import { useStore } from '../../state/store';
import { Button } from '../common/Button';
import { Field, LengthInput, NumberInput, SegmentedControl, TextInput, WeightInput, inputClass } from '../common/fields';
import { Modal } from '../common/Modal';

/** Common currencies for fuel cost; any other ISO 4217 code already in the plan is kept. */
const CURRENCIES = ['USD', 'EUR', 'GBP', 'IDR', 'AUD', 'CAD', 'CHF', 'JPY', 'CNY', 'SGD', 'MYR', 'THB', 'INR', 'BRL', 'MXN', 'ZAR'];
const NEXT_RULE: Record<HazmatRule, HazmatRule> = { ok: 'separate', separate: 'never', never: 'ok' };
const RULE_CELL: Record<HazmatRule, [string, string]> = {
  ok: ['bg-ok-soft/60 text-ok/70', '·'],
  separate: ['bg-warn-soft text-warn', 'S'],
  never: ['bg-bad-soft text-bad', '✕'],
};
const TEMPS: TempClass[] = ['ambient', 'chilled', 'frozen'];

const toDisplayTemp = (c: number, sys: UnitSystem) => (sys === 'metric' ? c : (c * 9) / 5 + 32);
const fromDisplayTemp = (t: number, sys: UnitSystem) => (sys === 'metric' ? t : ((t - 32) * 5) / 9);

function Group({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <fieldset className="rounded-xl border border-line p-3.5">
      <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-ink-soft">{title}</legend>
      {hint && <p className="mb-2 text-[11px] text-muted">{hint}</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">{children}</div>
    </fieldset>
  );
}

function HazmatMatrix({ settings, onChange }: { settings: PlanSettings; onChange: (m: PlanSettings['hazmatMatrix']) => void }) {
  const { locale, t } = useI18n();
  const ruleLabel: Record<HazmatRule, string> = {
    ok: t('settings.hazRule.ok'),
    separate: t('settings.hazRule.separate'),
    never: t('settings.hazRule.never'),
  };
  const set = (a: string, b: string, rule: HazmatRule) => {
    const m: PlanSettings['hazmatMatrix'] = Object.fromEntries(HAZMAT_CLASSES.map((c) => [c, { ...(settings.hazmatMatrix[c] ?? {}) }]));
    if (rule === 'ok') {
      delete m[a][b];
      delete m[b][a];
    } else {
      m[a][b] = rule;
      m[b][a] = rule;
    }
    onChange(m);
  };
  return (
    <div className="overflow-x-auto">
      <table className="border-separate border-spacing-0.5 text-[10.5px]" aria-label={t('settings.hazMatrixAria')}>
        <thead>
          <tr>
            <th />
            {HAZMAT_CLASSES.map((c) => (
              <th key={c} scope="col" className="num w-7 font-semibold text-muted" title={hazmatClassName(c, locale)}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {HAZMAT_CLASSES.map((a) => (
            <tr key={a}>
              <th scope="row" className="num whitespace-nowrap pr-1.5 text-right font-semibold text-muted" title={hazmatClassName(a, locale)}>
                {a} <span className="hidden font-normal md:inline">{hazmatClassName(a, locale)}</span>
              </th>
              {HAZMAT_CLASSES.map((b) => {
                const rule = hazmatRule(settings, a, b);
                const [cls, glyph] = RULE_CELL[rule];
                return (
                  <td key={b} className="p-0">
                    <button
                      type="button"
                      onClick={() => set(a, b, NEXT_RULE[rule])}
                      aria-label={t('settings.hazCellAria', { a, b, rule: ruleLabel[rule] })}
                      title={`${a} ${hazmatClassName(a, locale)} + ${b} ${hazmatClassName(b, locale)}: ${ruleLabel[rule]}`}
                      className={`h-6 w-7 rounded font-bold transition-colors hover:ring-1 hover:ring-ink/30 focus-visible:outline-2 focus-visible:outline-accent ${cls}`}
                    >
                      {glyph}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted">
        {(['ok', 'separate', 'never'] as HazmatRule[]).map((r) => (
          <span key={r} className="flex items-center gap-1">
            <span className={`inline-flex h-4 w-5 items-center justify-center rounded font-bold ${RULE_CELL[r][0]}`}>{RULE_CELL[r][1]}</span> {ruleLabel[r]}
          </span>
        ))}
        <span>{t('settings.hazMatrixHint')}</span>
      </p>
    </div>
  );
}

/** Plan details and every plan setting with unit-aware inputs; saved as one undoable step. */
export function SettingsDialog() {
  const open = useStore((s) => !!s.ui.dialogs.settings);
  return open ? <SettingsForm /> : null;
}

function SettingsForm() {
  const { locale, setLocale, t } = useI18n();
  const plan = useStore((s) => s.plan);
  const commit = useStore((s) => s.commit);
  const closeDialog = useStore((s) => s.closeDialog);
  const toast = useStore((s) => s.toast);
  const [name, setName] = useState(plan.name);
  const [meta, setMeta] = useState<PlanMeta>(plan.meta);
  const [settings, setSettings] = useState<PlanSettings>(plan.settings);
  const sys = settings.units;
  const small = sys === 'metric' ? 'cm' : 'in';
  const big = bigLengthUnit(sys);
  const patch = (p: Partial<PlanSettings>) => setSettings((s) => ({ ...s, ...p }));
  const patchMeta = (p: Partial<PlanMeta>) => setMeta((m) => ({ ...m, ...p }));
  const close = () => closeDialog('settings');
  const tempUnit = sys === 'metric' ? '°C' : '°F';

  const save = () => {
    commit('Edit settings', (d) => {
      d.name = name.trim() || d.name;
      d.meta = structuredClone(meta);
      d.settings = structuredClone(settings);
    });
    toast(t('settings.saved'), 'success');
    close();
  };

  return (
    <Modal
      open
      onClose={close}
      title={t('settings.title')}
      icon={<Settings />}
      width="max-w-4xl"
      footer={
        <>
          <Button variant="ghost" icon={<RotateCcw className="h-4 w-4" />} className="mr-auto" onClick={() => setSettings({ ...defaultSettings(), units: settings.units })}>
            {t('settings.reset')}
          </Button>
          <Button variant="secondary" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={save}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Group title={t('settings.group.details')}>
          <Field label={t('settings.planName')} className="col-span-2">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('settings.driver')}>
            <TextInput value={meta.driver} onChange={(e) => patchMeta({ driver: e.target.value })} />
          </Field>
          <Field label={t('settings.depDate')}>
            <TextInput type="date" value={meta.date} onChange={(e) => patchMeta({ date: e.target.value })} />
          </Field>
          <Field label={t('settings.depTime')}>
            <TextInput type="time" value={meta.time} onChange={(e) => patchMeta({ time: e.target.value })} />
          </Field>
          <Field label={t('settings.dock')}>
            <TextInput value={meta.dock} onChange={(e) => patchMeta({ dock: e.target.value })} />
          </Field>
          <Field label={t('settings.route')}>
            <TextInput value={meta.route} onChange={(e) => patchMeta({ route: e.target.value })} />
          </Field>
          <Field label={t('settings.returnToDepot')} hint={t('settings.returnHint')}>
            <NumberInput
              value={sys === 'metric' ? meta.returnKm : meta.returnKm / KM_PER_MI}
              onChange={(n) => patchMeta({ returnKm: sys === 'metric' ? n : n * KM_PER_MI })}
              min={0}
              digits={1}
              suffix={sys === 'metric' ? 'km' : 'mi'}
            />
          </Field>
          <Field label={t('settings.notes')} className="col-span-2 md:col-span-3">
            <textarea value={meta.notes} onChange={(e) => patchMeta({ notes: e.target.value })} rows={2} className={`${inputClass} h-auto py-2`} />
          </Field>
        </Group>

        <Group title={t('settings.group.units')}>
          <Field label={t('lang.label')} hint={t('settings.languageHint')}>
            <SegmentedControl<Locale>
              label={t('lang.label')}
              value={locale}
              onChange={setLocale}
              options={[
                { value: 'en', label: t('lang.enFull') },
                { value: 'zh', label: t('lang.zhFull') },
              ]}
            />
          </Field>
          <Field label={t('settings.unitSystem')} hint={t('settings.unitSystemHint')} className="col-span-2">
            <SegmentedControl<UnitSystem>
              label={t('settings.unitSystem')}
              value={sys}
              onChange={(units) => patch({ units })}
              options={[
                { value: 'metric', label: t('units.metricFull') },
                { value: 'imperial', label: t('units.imperialFull') },
              ]}
            />
          </Field>
        </Group>

        <Group title={t('settings.group.rules')}>
          <Field label={t('settings.supportRatio')} hint={t('settings.supportRatioHint')}>
            <NumberInput value={settings.supportRatio * 100} onChange={(n) => patch({ supportRatio: n / 100 })} min={10} max={100} digits={0} suffix="%" />
          </Field>
          <Field label={t('settings.ceilingClearance')} hint={t('settings.ceilingClearanceHint')}>
            <LengthInput metres={settings.ceilingClearance} onChange={(m) => patch({ ceilingClearance: m })} unit={small} />
          </Field>
          <Field label={t('settings.overlapTol')}>
            <LengthInput metres={settings.overlapTolerance} onChange={(m) => patch({ overlapTolerance: m })} unit={small} />
          </Field>
          <Field label={t('settings.snapGrid')}>
            <LengthInput metres={settings.snapGrid} onChange={(m) => patch({ snapGrid: m })} unit={small} />
          </Field>
          <Field label={t('settings.forkliftCap')} hint={t('settings.forkliftCapHint')}>
            <WeightInput kg={settings.forkliftCapacityKg} onChange={(kg) => patch({ forkliftCapacityKg: kg })} unit={weightUnit(sys)} />
          </Field>
          <Field label={t('settings.nearLimit')} hint={t('settings.nearLimitHint')}>
            <NumberInput value={settings.nearLimit * 100} onChange={(n) => patch({ nearLimit: n / 100 })} min={50} max={100} digits={0} suffix="%" />
          </Field>
        </Group>

        <Group title={t('settings.group.fuel')}>
          <Field label={t(sys === 'metric' ? 'settings.dieselPriceL' : 'settings.dieselPriceGal')}>
            <div className="flex gap-1">
              <div className="min-w-0 flex-1">
                <NumberInput
                  value={sys === 'metric' ? settings.fuelPricePerL : settings.fuelPricePerL * L_PER_US_GAL}
                  onChange={(n) => patch({ fuelPricePerL: sys === 'metric' ? n : n / L_PER_US_GAL })}
                  min={0}
                  digits={3}
                  aria-label={t('settings.dieselPriceAria')}
                />
              </div>
              <div className="w-[5.5rem] shrink-0">
                <select aria-label={t('settings.currencyAria')} value={settings.currency} onChange={(e) => patch({ currency: e.target.value })} className={inputClass}>
                  {[...new Set([settings.currency, ...CURRENCIES])].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </Field>
          <Field label={t('settings.co2PerUnit')} hint={t('settings.co2Hint')}>
            <NumberInput
              value={sys === 'metric' ? settings.co2KgPerL : kgToLb(settings.co2KgPerL) * L_PER_US_GAL}
              onChange={(n) => patch({ co2KgPerL: sys === 'metric' ? n : lbToKg(n) / L_PER_US_GAL })}
              min={0}
              digits={2}
              suffix={sys === 'metric' ? 'kg/L' : 'lb/gal'}
            />
          </Field>
          <Field label={t('settings.avgSpeed')} hint={t('settings.avgSpeedHint')}>
            <NumberInput
              value={sys === 'metric' ? settings.avgSpeedKmh : settings.avgSpeedKmh / KM_PER_MI}
              onChange={(n) => patch({ avgSpeedKmh: sys === 'metric' ? n : n * KM_PER_MI })}
              min={1}
              digits={0}
              suffix={sys === 'metric' ? 'km/h' : 'mph'}
            />
          </Field>
          <Field label={t('settings.stopTime')} hint={t('settings.stopTimeHint')}>
            <NumberInput value={settings.stopMinutes} onChange={(n) => patch({ stopMinutes: n })} min={0} digits={0} suffix="min" />
          </Field>
          <Field label={t('settings.idleTime')}>
            <NumberInput value={settings.idleMinutesPerStop} onChange={(n) => patch({ idleMinutesPerStop: n })} min={0} digits={0} suffix="min" />
          </Field>
        </Group>

        <Group title={t('settings.group.temps')}>
          {TEMPS.map((tc) => (
            <Field key={tc} label={tempLabel(tc, locale)}>
              <div className="flex items-center gap-1.5">
                <NumberInput
                  aria-label={t('settings.tempMinAria', { label: tempLabel(tc, locale) })}
                  value={toDisplayTemp(settings.tempRanges[tc].min, sys)}
                  onChange={(n) => patch({ tempRanges: { ...settings.tempRanges, [tc]: { ...settings.tempRanges[tc], min: fromDisplayTemp(n, sys) } } })}
                  digits={1}
                  suffix={tempUnit}
                />
                <span className="text-muted">{t('common.to')}</span>
                <NumberInput
                  aria-label={t('settings.tempMaxAria', { label: tempLabel(tc, locale) })}
                  value={toDisplayTemp(settings.tempRanges[tc].max, sys)}
                  onChange={(n) => patch({ tempRanges: { ...settings.tempRanges, [tc]: { ...settings.tempRanges[tc], max: fromDisplayTemp(n, sys) } } })}
                  digits={1}
                  suffix={tempUnit}
                />
              </div>
            </Field>
          ))}
        </Group>

        <fieldset className="rounded-xl border border-line p-3.5">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-ink-soft">{t('settings.group.hazmat')}</legend>
          <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-3">
            <Field label={t('settings.hazSep')} hint={t('settings.hazSepHint')}>
              <LengthInput metres={settings.hazmatSeparationM} onChange={(m) => patch({ hazmatSeparationM: m })} unit={big} />
            </Field>
            <Field label={t('settings.foodSep')} hint={t('settings.foodSepHint')}>
              <LengthInput metres={settings.foodSeparationM} onChange={(m) => patch({ foodSeparationM: m })} unit={big} />
            </Field>
          </div>
          <HazmatMatrix settings={settings} onChange={(hazmatMatrix) => patch({ hazmatMatrix })} />
        </fieldset>

        <Group title={t('settings.group.optimiser')}>
          <Field label={t('settings.timeBudget')}>
            <NumberInput value={settings.optimiserTimeMs / 1000} onChange={(n) => patch({ optimiserTimeMs: Math.round(n * 1000) })} min={0.5} max={60} digits={1} suffix="s" />
          </Field>
          <Field label={t('settings.seed')} hint={t('settings.seedHint')}>
            <NumberInput value={settings.seed} onChange={(n) => patch({ seed: Math.round(n) })} min={0} digits={0} />
          </Field>
        </Group>
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}
