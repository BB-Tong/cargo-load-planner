import { ArrowLeft, ArrowRight, CircleAlert, ClipboardPaste, FileSpreadsheet, Info, MapPin, TriangleAlert, Upload } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type DragEvent } from 'react';
import type { UnitSystem } from '../../domain/types';
import { formatDims, formatMaterialDensity, formatMaterialVolume, formatWeight, LENGTH_UNITS, WEIGHT_UNITS, type LengthUnit, type WeightUnit } from '../../domain/units';
import { useI18n } from '../../i18n';
import { importFieldLabel, importGroupLabel, materialName, tempLabel, vehicleKindLabel } from '../../i18n/domain';
import {
  autoMapColumns,
  bindNewStops,
  DENSITY_UNITS,
  IMPORT_FIELDS,
  missingRequiredFields,
  parseCsvText,
  rowsToLines,
  VOLUME_UNITS,
  type DensityUnit,
  type FieldDef,
  type FieldMapping,
  type ImportReportEntry,
  type ParsedCsv,
  type VolumeUnit,
} from '../../io/csvImport';
import { useUnitSystem } from '../../state/hooks';
import { useStore } from '../../state/store';
import { Button } from '../common/Button';
import { Chip } from '../common/Chip';
import { Field, Select, inputClass } from '../common/fields';
import { Modal } from '../common/Modal';

type Step = 'source' | 'mapping' | 'review';
const PREVIEW_ROWS = 5;
const NOT_MAPPED = '';
const GROUPS: FieldDef['group'][] = ['Item', 'Delivery', 'Handling', 'Material', 'Hazmat', 'Details'];

const defaultLengthUnit = (sys: UnitSystem): LengthUnit => (sys === 'metric' ? 'cm' : 'in');
const defaultWeightUnit = (sys: UnitSystem): WeightUnit => (sys === 'metric' ? 'kg' : 'lb');

function ReportList({ entries }: { entries: ImportReportEntry[] }) {
  const { t } = useI18n();
  if (!entries.length) return <p className="rounded-lg bg-ok-soft px-3 py-2 text-xs text-ok">{t('csv.everyValid')}</p>;
  return (
    <ul className="flex max-h-72 flex-col divide-y divide-line overflow-y-auto rounded-lg border border-line">
      {entries.map((e, i) => {
        const Icon = e.level === 'error' ? CircleAlert : e.level === 'warning' ? TriangleAlert : Info;
        const tone = e.level === 'error' ? 'text-bad' : e.level === 'warning' ? 'text-warn' : 'text-info';
        return (
          <li key={i} className="flex items-start gap-2 px-3 py-1.5 text-xs">
            <Icon className={`mt-px h-3.5 w-3.5 shrink-0 ${tone}`} />
            <span className="w-14 shrink-0 font-mono text-muted num">{e.row ? t('csv.rowN', { n: e.row }) : t('csv.fileScope')}</span>
            <span className="text-ink">{e.message}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Bulk item import: file or paste -> column mapping with live preview -> per-row report -> import. */
export function CsvImportDialog() {
  const { t, locale } = useI18n();
  const sys = useUnitSystem();
  const plan = useStore((s) => s.plan);
  const closeDialog = useStore((s) => s.closeDialog);
  const addStop = useStore((s) => s.addStop);
  const addLines = useStore((s) => s.addLines);
  const setHighlightLines = useStore((s) => s.setHighlightLines);
  const toast = useStore((s) => s.toast);

  const steps: { key: Step; label: string }[] = [
    { key: 'source', label: t('csv.step.source') },
    { key: 'mapping', label: t('csv.step.mapping') },
    { key: 'review', label: t('csv.step.review') },
  ];
  const volumeLabels: Record<VolumeUnit, string> = { auto: t('csv.volByMaterial'), L: 'L', gal: 'US gal', m3: 'm³', yd3: 'yd³' };
  const densityLabels: Record<DensityUnit, string> = {
    auto: t('csv.volByMaterial'),
    'kg/L': 'kg/L',
    't/m3': 't/m³',
    'kg/m3': 'kg/m³',
    'lb/gal': 'lb/gal',
    'lb/ft3': 'lb/ft³',
  };
  const delimiterLabel = (delim: ParsedCsv['delimiter']) => t(delim === ',' ? 'csv.delim.,' : delim === ';' ? 'csv.delim.;' : 'csv.delim.\t');

  const [step, setStep] = useState<Step>('source');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedCsv | null>(null);
  const [mapping, setMapping] = useState<FieldMapping>({});
  const [lengthUnit, setLengthUnit] = useState<LengthUnit>(defaultLengthUnit(sys));
  const [weightUnit, setWeightUnit] = useState<WeightUnit>(defaultWeightUnit(sys));
  const [volumeUnit, setVolumeUnit] = useState<VolumeUnit>('auto');
  const [densityUnit, setDensityUnit] = useState<DensityUnit>('auto');
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const close = useCallback(() => closeDialog('import'), [closeDialog]);

  const result = useMemo(() => {
    void locale;
    return parsed ? rowsToLines(parsed.rows, mapping, { lengthUnit, weightUnit, volumeUnit, densityUnit }, plan) : null;
  }, [parsed, mapping, lengthUnit, weightUnit, volumeUnit, densityUnit, plan, locale]);
  const missingRequired = missingRequiredFields(mapping);
  const materialMapped = mapping.material !== undefined;

  const readFile = async (file: File) => {
    setFileName(file.name);
    setText(await file.text());
    setParseError(null);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) void readFile(file);
  };

  const goToMapping = () => {
    try {
      const p = parseCsvText(text);
      const auto = autoMapColumns(p.headers);
      setParsed(p);
      setMapping(auto.mapping);
      setLengthUnit(auto.lengthUnit ?? defaultLengthUnit(sys));
      setWeightUnit(auto.weightUnit ?? defaultWeightUnit(sys));
      setVolumeUnit(auto.volumeUnit ?? 'auto');
      setDensityUnit(auto.densityUnit ?? 'auto');
      setParseError(null);
      setStep('mapping');
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    }
  };

  const doImport = () => {
    if (!result || !result.lines.length) return;
    const stopIds = result.newStops.map((s) => addStop({ name: s.name, customerName: s.customerName }));
    const ids = addLines(bindNewStops(result.lines, result.newStops, stopIds));
    setHighlightLines(ids);
    const units = result.lines.reduce((n, l) => n + l.quantity, 0);
    const linesStr = locale === 'zh' ? `${ids.length} 行` : `${ids.length} line${ids.length === 1 ? '' : 's'}`;
    const unitsStr = locale === 'zh' ? `${units} 件` : `${units} unit${units === 1 ? '' : 's'}`;
    const parts = [t('csv.toastImported', { lines: linesStr, units: unitsStr })];
    if (result.newStops.length) {
      parts.push(t('csv.toastNewStops', { n: result.newStops.length, plural: result.newStops.length === 1 ? '' : 's' }));
    }
    if (result.skipped) {
      parts.push(t('csv.toastSkipped', { n: result.skipped, plural: result.skipped === 1 ? '' : 's' }));
    }
    toast(parts.join(' · '), result.skipped ? 'info' : 'success');
    close();
  };

  const counts = result
    ? {
        errors: result.report.filter((r) => r.level === 'error').length,
        warnings: result.report.filter((r) => r.level === 'warning').length,
        units: result.lines.reduce((n, l) => n + l.quantity, 0),
      }
    : null;

  const columnOptions = parsed
    ? [{ value: NOT_MAPPED, label: t('csv.notMapped') }, ...parsed.headers.map((h, i) => ({ value: String(i), label: h || t('csv.colN', { n: i + 1 }) }))]
    : [];
  const stopName = (id: string) => plan.stops.find((s) => s.id === id)?.name ?? result?.newStops.find((s) => s.key === id)?.name ?? '';

  const footer = (
    <>
      {step !== 'source' && (
        <Button icon={<ArrowLeft className="h-4 w-4" />} onClick={() => setStep(step === 'review' ? 'mapping' : 'source')} className="mr-auto">
          {t('common.back')}
        </Button>
      )}
      <Button onClick={close}>{t('common.cancel')}</Button>
      {step === 'source' && (
        <Button variant="primary" icon={<ArrowRight className="h-4 w-4" />} disabled={!text.trim()} onClick={goToMapping}>
          {t('csv.mapColumnsBtn')}
        </Button>
      )}
      {step === 'mapping' && (
        <Button variant="primary" icon={<ArrowRight className="h-4 w-4" />} disabled={missingRequired.length > 0} onClick={() => setStep('review')}>
          {t('csv.reviewBtn')}
        </Button>
      )}
      {step === 'review' && (
        <Button variant="primary" disabled={!result?.lines.length} onClick={doImport}>
          {t((result?.lines.length ?? 0) === 1 ? 'csv.importBtn' : 'csv.importBtnPlural', { n: result?.lines.length ?? 0 })}
        </Button>
      )}
    </>
  );

  return (
    <Modal open width="max-w-4xl" icon={<FileSpreadsheet />} title={t('csv.title')} onClose={close} footer={footer}>
      <ol className="mb-4 flex gap-2 text-xs" aria-label={t('csv.title')}>
        {steps.map((s) => (
          <li key={s.key} aria-current={s.key === step ? 'step' : undefined} className={`rounded-full px-3 py-1 font-medium ${s.key === step ? 'bg-accent-soft text-accent-strong' : 'bg-canvas text-muted'}`}>
            {s.label}
          </li>
        ))}
      </ol>

      {step === 'source' && (
        <div className="flex flex-col gap-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className={`flex flex-col items-center gap-2 rounded-card border-2 border-dashed px-4 py-7 text-center transition-colors ${dragOver ? 'border-accent bg-accent-soft' : 'border-line-strong bg-canvas/60'}`}
          >
            <Upload className="h-6 w-6 text-muted" />
            <p className="text-sm text-ink">{t('csv.dropText')}</p>
            <Button size="sm" onClick={() => fileInput.current?.click()}>
              {t('csv.chooseFile')}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
              className="hidden"
              aria-label={t('csv.chooseFile')}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void readFile(file);
                e.target.value = '';
              }}
            />
            {fileName && <p className="text-xs text-muted">{t('csv.loadedFile', { name: fileName })}</p>}
          </div>
          <Field label={<span className="inline-flex items-center gap-1.5"><ClipboardPaste className="h-3.5 w-3.5" /> {t('csv.pasteLabel')}</span>}>
            <textarea
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setFileName(null);
                setParseError(null);
              }}
              rows={8}
              spellCheck={false}
              placeholder={'Item\tQty\tLength (cm)\tWidth (cm)\tHeight (cm)\tWeight (kg)\tStop\nApparel cartons\t4\t120\t80\t160\t320\tNordWear Outlet'}
              className={`${inputClass} h-auto py-2 font-mono text-xs`}
            />
          </Field>
          {parseError && <p className="rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad">{parseError}</p>}
          <p className="text-xs text-muted">{t('csv.helpText')}</p>
        </div>
      )}

      {step === 'mapping' && parsed && result && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <p className="mr-auto text-xs text-muted">
              {t('csv.summaryLine', {
                rows: parsed.rows.length,
                plural: parsed.rows.length === 1 ? '' : 's',
                cols: parsed.headers.length,
                delim: delimiterLabel(parsed.delimiter),
              })}
            </p>
            <Field label={t('csv.lengthsIn')} className="w-28">
              <Select value={lengthUnit} onChange={setLengthUnit} options={LENGTH_UNITS.map((u) => ({ value: u, label: u }))} aria-label={t('csv.lengthsIn')} />
            </Field>
            <Field label={t('csv.weightsIn')} className="w-28">
              <Select value={weightUnit} onChange={setWeightUnit} options={WEIGHT_UNITS.map((u) => ({ value: u, label: u }))} aria-label={t('csv.weightsIn')} />
            </Field>
            {materialMapped && (
              <>
                <Field label={t('csv.volumesIn')} className="w-40" hint={volumeUnit === 'auto' ? t(sys === 'metric' ? 'csv.volAutoMetric' : 'csv.volAutoImp') : undefined}>
                  <Select value={volumeUnit} onChange={setVolumeUnit} options={VOLUME_UNITS.map((u) => ({ value: u, label: volumeLabels[u] }))} aria-label={t('csv.volumesIn')} />
                </Field>
                <Field label={t('csv.densityIn')} className="w-40" hint={densityUnit === 'auto' ? t(sys === 'metric' ? 'csv.densAutoMetric' : 'csv.densAutoImp') : undefined}>
                  <Select value={densityUnit} onChange={setDensityUnit} options={DENSITY_UNITS.map((u) => ({ value: u, label: densityLabels[u] }))} aria-label={t('csv.densityIn')} />
                </Field>
              </>
            )}
          </div>
          {missingRequired.length > 0 && (
            <p className="rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad">
              {t('csv.mapRequiredHint', {
                fields: missingRequired.map((f) => importFieldLabel(f.field, f.label, locale).toLowerCase()).join(', '),
              })}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {GROUPS.map((group) => (
              <fieldset key={group} className="rounded-card border border-line p-3">
                <legend className="px-1 text-xs font-semibold text-ink">{importGroupLabel(group, locale)}</legend>
                <div className="flex flex-col gap-1.5">
                  {IMPORT_FIELDS.filter((f) => f.group === group).map((f) => {
                    const label = importFieldLabel(f.field, f.label, locale);
                    return (
                      <label key={f.field} className="grid grid-cols-[9.5rem_minmax(0,1fr)] items-center gap-2 text-xs">
                        <span className={mapping[f.field] === undefined ? 'text-muted' : 'font-medium text-ink'}>
                          {label}
                          {f.required && !materialMapped && <span className="text-bad"> *</span>}
                        </span>
                        <Select
                          value={mapping[f.field] === undefined ? NOT_MAPPED : String(mapping[f.field])}
                          onChange={(value) => {
                            const next = { ...mapping };
                            if (value === NOT_MAPPED) delete next[f.field];
                            else next[f.field] = Number(value);
                            setMapping(next);
                          }}
                          options={columnOptions}
                          className="h-8 text-xs"
                          aria-label={label}
                        />
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ))}
          </div>
          <div>
            <h3 className="mb-1.5 text-[13px] font-semibold">{t('csv.previewTitle', { n: Math.min(PREVIEW_ROWS, parsed.rows.length) })}</h3>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full text-xs">
                <thead className="bg-canvas text-left text-muted">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">{t('csv.colRow')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('table.col.item')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('table.col.qty')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('csv.colSizeContents')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('table.col.weight')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('table.col.stop')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('csv.colTempHaz')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {parsed.rows.slice(0, PREVIEW_ROWS).map((_, i) => {
                    const rowNo = i + 2;
                    const li = result.rowOfLine.indexOf(rowNo);
                    const line = li >= 0 ? result.lines[li] : null;
                    const rowErrors = result.report.filter((r) => r.row === rowNo && r.level === 'error');
                    return (
                      <tr key={rowNo} className={line ? '' : 'bg-bad-soft/50'}>
                        <td className="px-2 py-1.5 font-mono text-muted num">{rowNo}</td>
                        {line ? (
                          <>
                            <td className="px-2 py-1.5 text-ink">{line.spec.name}</td>
                            <td className="px-2 py-1.5 font-mono num">{line.quantity}</td>
                            <td className="whitespace-nowrap px-2 py-1.5 font-mono num">
                              {line.spec.material ? (
                                <span title={`${materialName(line.spec.material.materialId, line.spec.material.name, locale)}, ${formatMaterialDensity(line.spec.material.densityKgPerL, line.spec.material.state, sys)}`}>
                                  {formatMaterialVolume(line.spec.material.volumeL, line.spec.material.state, sys, line.spec.material.state === 'liquid' ? 0 : 2)} {materialName(line.spec.material.materialId, line.spec.material.name, locale)}
                                  <span className="text-muted">
                                    {' · '}
                                    {line.spec.packaging === 'bulk' ? vehicleKindLabel(line.spec.material.state === 'liquid' ? 'tanker' : 'tipper', locale).toLowerCase() : formatDims(line.spec.dims, sys)}
                                  </span>
                                </span>
                              ) : (
                                formatDims(line.spec.dims, sys)
                              )}
                            </td>
                            <td className="whitespace-nowrap px-2 py-1.5 font-mono num">{formatWeight(line.spec.weightKg, sys)}</td>
                            <td className="px-2 py-1.5">
                              {stopName(line.stopId)}
                              {result.newStops.some((s) => s.key === line.stopId) && (
                                <Chip tone="info" className="ml-1">
                                  {t('common.new')}
                                </Chip>
                              )}
                            </td>
                            <td className="px-2 py-1.5">
                              {tempLabel(line.spec.temp, locale)}
                              {line.spec.hazmat ? ` · ${line.spec.hazmat.unNumber} (${line.spec.hazmat.hazClass})` : ''}
                            </td>
                          </>
                        ) : (
                          <td colSpan={6} className="px-2 py-1.5 text-bad">
                            {rowErrors.map((r) => r.message).join('; ') || t('csv.skipped')}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {step === 'review' && result && counts && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: t('csv.linesToImport'), value: result.lines.length, tone: 'text-ink' },
              { label: locale === 'zh' ? '总件数' : 'Units', value: counts.units, tone: 'text-ink' },
              { label: t('csv.rowsSkipped'), value: result.skipped, tone: result.skipped ? 'text-bad' : 'text-ink' },
              { label: t('common.warnings'), value: counts.warnings, tone: counts.warnings ? 'text-warn' : 'text-ink' },
            ].map((c) => (
              <div key={c.label} className="rounded-card border border-line px-3 py-2">
                <div className="text-[11px] text-muted">{c.label}</div>
                <div className={`font-mono text-lg font-semibold num ${c.tone}`}>{c.value}</div>
              </div>
            ))}
          </div>
          {result.newStops.length > 0 && (
            <div className="rounded-lg bg-info-soft px-3 py-2 text-xs text-info">
              <p className="mb-1 flex items-center gap-1.5 font-medium">
                <MapPin className="h-3.5 w-3.5" />{' '}
                {t('csv.newStopsAdded', {
                  n: result.newStops.length,
                  plural: result.newStops.length === 1 ? '' : 's',
                })}
              </p>
              <ul className="list-inside list-disc text-ink-soft">
                {result.newStops.map((s) => (
                  <li key={s.key}>
                    {s.name}
                    {s.customerName !== s.name ? ` (${s.customerName})` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="mb-1.5 text-[13px] font-semibold">
              {t('csv.reportTitle')}
              {counts.errors ? (locale === 'zh' ? ` · ${counts.errors} 个错误` : ` · ${counts.errors} error${counts.errors === 1 ? '' : 's'}`) : ''}
            </h3>
            <ReportList entries={result.report} />
          </div>
          {!result.lines.length && <p className="text-xs text-bad">{t('csv.nothingToImport')}</p>}
        </div>
      )}
    </Modal>
  );
}
