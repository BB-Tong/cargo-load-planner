import Papa from 'papaparse';
import { PACKAGING_PRESETS } from '../data/packaging';
import { CUSTOM_MATERIAL_ID, MATERIAL_LIBRARY, maxFillPct, type MaterialDef } from '../domain/materials';
import { HAZMAT_CLASSES } from '../domain/settings';
import type { CargoLine, Dims, Hazmat, ItemSpec, MaterialContents, MaterialState, PackagingKind, PackingGroup, Plan, Priority, RotationRule, Shape, Stop, TempClass, UnitSystem } from '../domain/types';
import { formatDensity, formatMaterialDensity, formatMaterialVolume, formatWeight, L_PER_CU_YD, L_PER_US_GAL, lbToKg, M_PER_FT, toKg, toMetres, type LengthUnit, type WeightUnit } from '../domain/units';
import { getLocale, t } from '../i18n';
import { importFieldLabel, materialStateLabel, packagingLabel } from '../i18n/domain';

/**
 * Bulk item import from CSV / TSV text (files or spreadsheet paste). Pure: parse -> auto-map columns ->
 * convert rows into cargo lines with a per-row report. The UI applies the result to the store.
 */

// --- parsing ----------------------------------------------------------------

export interface ParsedCsv {
  headers: string[];
  /** Data rows, each padded/truncated to the header length. */
  rows: string[][];
  delimiter: ',' | ';' | '\t';
}

/** Parses CSV, semicolon-separated or tab-separated text (pasted spreadsheet cells are TSV). Throws on empty input. */
export function parseCsvText(text: string): ParsedCsv {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  if (!firstLine) throw new Error(t('csvErr.noData'));
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delimiter: ParsedCsv['delimiter'] = count('\t') > 0 ? '\t' : count(';') > count(',') ? ';' : ',';
  const result = Papa.parse<string[]>(clean, { delimiter, skipEmptyLines: 'greedy' });
  const data = result.data.filter((r) => r.some((c) => c.trim() !== ''));
  const headers = (data[0] ?? []).map((h) => h.trim());
  if (headers.every((h) => h === '')) throw new Error(t('csvErr.noHeaders'));
  if (data.length < 2) throw new Error(t('csvErr.onlyHeader'));
  const rows = data.slice(1).map((r) => headers.map((_, i) => r[i] ?? ''));
  return { headers, rows, delimiter };
}

// --- fields and auto-mapping ------------------------------------------------

export type ImportField =
  | 'name'
  | 'sku'
  | 'length'
  | 'width'
  | 'height'
  | 'weight'
  | 'quantity'
  | 'stop'
  | 'customer'
  | 'priority'
  | 'contents'
  | 'temp'
  | 'food'
  | 'stackable'
  | 'maxLoadOnTop'
  | 'layers'
  | 'fragile'
  | 'keepUpright'
  | 'rotation'
  | 'shape'
  | 'packaging'
  | 'palletHeight'
  | 'cogX'
  | 'cogY'
  | 'cogZ'
  | 'unNumber'
  | 'hazClass'
  | 'packingGroup'
  | 'category'
  | 'origin'
  | 'notes'
  | 'material'
  | 'materialState'
  | 'volume'
  | 'density'
  | 'containerCapacity';

export type FieldKind = 'text' | 'length' | 'weight' | 'volume' | 'density' | 'integer' | 'boolean' | 'choice';

export interface FieldDef {
  field: ImportField;
  label: string;
  kind: FieldKind;
  group: 'Item' | 'Delivery' | 'Handling' | 'Material' | 'Hazmat' | 'Details';
  /** Required unless a material column is mapped (material rows derive size and weight). */
  required?: boolean;
}

export const IMPORT_FIELDS: FieldDef[] = [
  { field: 'name', label: 'Name / description', kind: 'text', group: 'Item' },
  { field: 'sku', label: 'SKU / article', kind: 'text', group: 'Item' },
  { field: 'length', label: 'Length', kind: 'length', group: 'Item', required: true },
  { field: 'width', label: 'Width', kind: 'length', group: 'Item', required: true },
  { field: 'height', label: 'Height', kind: 'length', group: 'Item', required: true },
  { field: 'weight', label: 'Weight per unit', kind: 'weight', group: 'Item', required: true },
  { field: 'quantity', label: 'Quantity', kind: 'integer', group: 'Item' },
  { field: 'stop', label: 'Stop / destination', kind: 'text', group: 'Delivery' },
  { field: 'customer', label: 'Customer', kind: 'text', group: 'Delivery' },
  { field: 'priority', label: 'Priority', kind: 'choice', group: 'Delivery' },
  { field: 'contents', label: 'Contents', kind: 'text', group: 'Delivery' },
  { field: 'temp', label: 'Temperature', kind: 'choice', group: 'Handling' },
  { field: 'food', label: 'Food', kind: 'boolean', group: 'Handling' },
  { field: 'stackable', label: 'Stackable', kind: 'boolean', group: 'Handling' },
  { field: 'maxLoadOnTop', label: 'Max load on top', kind: 'weight', group: 'Handling' },
  { field: 'layers', label: 'Max stack layers', kind: 'integer', group: 'Handling' },
  { field: 'fragile', label: 'Fragile', kind: 'boolean', group: 'Handling' },
  { field: 'keepUpright', label: 'Keep upright', kind: 'boolean', group: 'Handling' },
  { field: 'rotation', label: 'Rotation', kind: 'choice', group: 'Handling' },
  { field: 'shape', label: 'Shape', kind: 'choice', group: 'Handling' },
  { field: 'packaging', label: 'Packaging / container', kind: 'choice', group: 'Handling' },
  { field: 'palletHeight', label: 'Pallet height', kind: 'length', group: 'Handling' },
  { field: 'cogX', label: 'COG offset (length)', kind: 'length', group: 'Handling' },
  { field: 'cogY', label: 'COG offset (width)', kind: 'length', group: 'Handling' },
  { field: 'cogZ', label: 'COG offset (height)', kind: 'length', group: 'Handling' },
  { field: 'unNumber', label: 'UN number', kind: 'text', group: 'Hazmat' },
  { field: 'hazClass', label: 'Hazmat class', kind: 'text', group: 'Hazmat' },
  { field: 'packingGroup', label: 'Packing group', kind: 'choice', group: 'Hazmat' },
  { field: 'category', label: 'Category', kind: 'text', group: 'Details' },
  { field: 'origin', label: 'Origin', kind: 'text', group: 'Details' },
  { field: 'notes', label: 'Notes', kind: 'text', group: 'Details' },
  { field: 'material', label: 'Material (liquid or dry bulk)', kind: 'text', group: 'Material' },
  { field: 'materialState', label: 'Liquid / solid', kind: 'choice', group: 'Material' },
  { field: 'volume', label: 'Volume per unit', kind: 'volume', group: 'Material' },
  { field: 'density', label: 'Density', kind: 'density', group: 'Material' },
  { field: 'containerCapacity', label: 'Container capacity (other container)', kind: 'volume', group: 'Material' },
];

/** Fields that still need a column. Material rows derive size from the container and weight from volume × density. */
export function missingRequiredFields(mapping: FieldMapping): FieldDef[] {
  if (mapping.material !== undefined) return [];
  return IMPORT_FIELDS.filter((f) => f.required && mapping[f.field] === undefined);
}

/** Normalised header keys (lowercase, alphanumerics only, unit suffix removed) per field. */
const ALIASES: Record<ImportField, string[]> = {
  name: ['name', 'item', 'itemname', 'description', 'desc', 'itemdescription', 'goods', 'title'],
  sku: ['sku', 'article', 'articleno', 'articlenumber', 'artno', 'itemno', 'itemnumber', 'itemcode', 'partno', 'partnumber', 'productcode', 'code', 'ref', 'reference'],
  length: ['length', 'l', 'len', 'lng'],
  width: ['width', 'w', 'wid', 'breadth'],
  height: ['height', 'h', 'ht', 'hgt'],
  weight: ['weight', 'grossweight', 'gross', 'wt', 'mass', 'unitweight', 'weightperunit', 'grossweightperunit', 'weighteach', 'gw'],
  quantity: ['qty', 'quantity', 'count', 'pcs', 'pieces', 'units', 'numberofunits', 'noofunits', 'amount', 'pallets', 'packages'],
  stop: ['stop', 'stopname', 'destination', 'dest', 'deliverystop', 'drop', 'deliverto', 'delivery', 'stopno', 'stopnumber'],
  customer: ['customer', 'customername', 'client', 'consignee', 'receiver', 'recipient', 'buyer'],
  priority: ['priority', 'prio', 'urgency'],
  contents: ['contents', 'content', 'innerqty', 'cartons'],
  temp: ['temp', 'temperature', 'tempclass', 'temperatureclass', 'tempzone', 'temperaturezone', 'temprange'],
  food: ['food', 'isfood', 'foodstuff', 'foodgrade', 'foodstuffs'],
  stackable: ['stackable', 'stack', 'canstack', 'stacking'],
  maxLoadOnTop: ['maxloadontop', 'loadontop', 'maxtopload', 'topload', 'maxload', 'maxstackweight', 'stackweight', 'maxweightontop'],
  layers: ['layers', 'maxlayers', 'maxstacklayers', 'stacklayers', 'maxstack', 'tiers', 'maxtiers'],
  fragile: ['fragile', 'breakable'],
  keepUpright: ['keepupright', 'upright', 'thissideup', 'thiswayup'],
  rotation: ['rotation', 'rotate', 'rotations', 'allowedrotation', 'allowedrotations', 'orientation'],
  shape: ['shape', 'form'],
  packaging: ['packaging', 'package', 'packagetype', 'packagingtype', 'packtype', 'pallettype', 'pallet', 'handlingunit', 'container', 'containertype'],
  palletHeight: ['palletheight', 'palleth'],
  cogX: ['cogoffsetx', 'cogx', 'cogxoffset', 'cogoffsetl', 'coglength'],
  cogY: ['cogoffsety', 'cogy', 'cogyoffset', 'cogoffsetw', 'cogwidth'],
  cogZ: ['cogoffsetz', 'cogz', 'cogzoffset', 'cogoffseth', 'cogheight'],
  unNumber: ['un', 'unnumber', 'unno', 'unid', 'unnr', 'idnumber'],
  hazClass: ['class', 'hazmatclass', 'hazardclass', 'hazclass', 'dgclass', 'adrclass', 'hazmat', 'division', 'dangerousgoodsclass'],
  packingGroup: ['packinggroup', 'pg', 'packgroup'],
  category: ['category', 'cat', 'type', 'producttype'],
  origin: ['origin', 'countryoforigin', 'coo', 'country', 'madein'],
  notes: ['notes', 'note', 'remarks', 'remark', 'comment', 'comments', 'instructions'],
  material: ['material', 'materialname', 'materialid', 'liquid', 'liquidtype', 'liquidname', 'liquidid', 'fluid', 'fluidtype', 'bulkmaterial', 'muatan'],
  materialState: ['materialstate', 'matterstate', 'phase', 'liquidorsolid'],
  volume: ['volume', 'vol', 'volumeperunit', 'fillvolume', 'fill', 'netvolume', 'volumeusgal', 'volumecum', 'volumecuyd', 'cbm'],
  density: ['density', 'sg', 'specificgravity', 'bulkdensity', 'densitykgl', 'densitykgperl', 'densitylbgal', 'densitylbpergal', 'densitykgm3', 'densitykgperm3', 'densitytm3', 'densitytonm3', 'densitylbft3', 'densitylbcuft'],
  containerCapacity: ['containercapacity', 'containercapacityl', 'capacity', 'containervolume', 'brimcapacity'],
};

/**
 * Headers that name a material in a bulk sheet ("Commodity: sand") but the goods themselves in an ordinary
 * item list ("Product: TV"): they map to the material only when the sheet also has a volume or density column.
 */
const MATERIAL_WHEN_MEASURED: Record<string, ImportField> = { product: 'name', productname: 'name', commodity: 'category' };

const FIELD_BY_ALIAS = new Map<string, ImportField>(
  (Object.entries(ALIASES) as [ImportField, string[]][]).flatMap(([field, keys]) => keys.map((k) => [k, field] as const)),
);

/** Fallback for unmatched headers: substring -> field, tried in order (e.g. "Gross weight per pallet"). */
const CONTAINS: [string, ImportField][] = [
  ['density', 'density'],
  ['containercapacity', 'containerCapacity'],
  ['volume', 'volume'],
  ['liquid', 'material'],
  ['material', 'material'],
  ['palletheight', 'palletHeight'],
  ['loadontop', 'maxLoadOnTop'],
  ['weight', 'weight'],
  ['length', 'length'],
  ['width', 'width'],
  ['height', 'height'],
  ['quantity', 'quantity'],
  ['qty', 'quantity'],
  ['description', 'name'],
  ['destination', 'stop'],
  ['customer', 'customer'],
  ['stop', 'stop'],
  ['temperature', 'temp'],
  ['hazard', 'hazClass'],
  ['sku', 'sku'],
  ['name', 'name'],
];

/** 'auto': liquids in L (imperial: US gal), dry bulk in m³ (imperial: yd³). */
export type VolumeUnit = 'auto' | 'L' | 'gal' | 'm3' | 'yd3';
/** 'auto': liquids in kg/L (imperial: lb/gal), dry bulk in t/m³ (imperial: lb/ft³). t/m³ equals kg/L numerically. */
export type DensityUnit = 'auto' | 'kg/L' | 't/m3' | 'kg/m3' | 'lb/gal' | 'lb/ft3';
export const VOLUME_UNITS: VolumeUnit[] = ['auto', 'L', 'gal', 'm3', 'yd3'];
export const DENSITY_UNITS: DensityUnit[] = ['auto', 'kg/L', 't/m3', 'kg/m3', 'lb/gal', 'lb/ft3'];
type FixedVolumeUnit = Exclude<VolumeUnit, 'auto'>;
type FixedDensityUnit = Exclude<DensityUnit, 'auto'>;
const LITRES_PER: Record<FixedVolumeUnit, number> = { L: 1, gal: L_PER_US_GAL, m3: 1000, yd3: L_PER_CU_YD };
/** kg/L per unit of each density unit. */
const KG_PER_L_PER: Record<FixedDensityUnit, number> = { 'kg/L': 1, 't/m3': 1, 'kg/m3': 0.001, 'lb/gal': lbToKg(1) / L_PER_US_GAL, 'lb/ft3': lbToKg(1) / (M_PER_FT ** 3 * 1000) };

type UnitToken = { kind: 'length'; unit: LengthUnit } | { kind: 'weight'; unit: WeightUnit } | { kind: 'volume'; unit: FixedVolumeUnit };

const UNIT_TOKENS: Record<string, UnitToken> = {};
const addTokens = (token: UnitToken, words: string[]) => words.forEach((w) => (UNIT_TOKENS[w] = token));
addTokens({ kind: 'length', unit: 'mm' }, ['mm', 'millimeter', 'millimeters', 'millimetre', 'millimetres']);
addTokens({ kind: 'length', unit: 'cm' }, ['cm', 'centimeter', 'centimeters', 'centimetre', 'centimetres']);
addTokens({ kind: 'length', unit: 'm' }, ['m', 'meter', 'meters', 'metre', 'metres']);
addTokens({ kind: 'length', unit: 'in' }, ['in', 'inch', 'inches', '"']);
addTokens({ kind: 'length', unit: 'ft' }, ['ft', 'foot', 'feet']);
addTokens({ kind: 'weight', unit: 'kg' }, ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms']);
addTokens({ kind: 'weight', unit: 't' }, ['t', 'ton', 'tons', 'tonne', 'tonnes']);
addTokens({ kind: 'weight', unit: 'lb' }, ['lb', 'lbs', 'pound', 'pounds']);
addTokens({ kind: 'volume', unit: 'L' }, ['l', 'lt', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters']);
addTokens({ kind: 'volume', unit: 'gal' }, ['gal', 'gals', 'gallon', 'gallons', 'usgal']);
addTokens({ kind: 'volume', unit: 'm3' }, ['m3', 'm³', 'cum', 'cbm', 'cubicmeter', 'cubicmeters', 'cubicmetre', 'cubicmetres', 'kubik']);
addTokens({ kind: 'volume', unit: 'yd3' }, ['yd3', 'yd³', 'cuyd', 'cuyds', 'cubicyard', 'cubicyards']);

/** Unit token for a written unit, ignoring spaces and a trailing dot ("cu m", "m³", "yd3."). */
const unitToken = (written: string): UnitToken | undefined => UNIT_TOKENS[written.toLowerCase().replace(/[\s.]/g, '')];

/** Header -> normalised key and the unit named in it ("Length (in)", "weight_kg", "Height [mm]", "Volume (m³)", "Volume (cu yd)"). */
function analyseHeader(header: string): { key: string; unit?: UnitToken } {
  const h = header.trim().toLowerCase();
  if (h.length > 1 && UNIT_TOKENS[h]) return { key: '', unit: UNIT_TOKENS[h] };
  const m = /^(.*?)\s*[([]\s*([a-z"³][a-z0-9³ ]*?)\.?\s*[)\]]$/.exec(h) ?? /^(.*?)[\s_\-/]+([a-z"³][a-z0-9³]*)\.?$/.exec(h);
  const unit = m ? unitToken(m[2]) : undefined;
  const base = unit && m ? m[1] : h;
  return { key: base.replace(/[^a-z0-9]/g, ''), unit };
}

/** Source column index per target field. */
export type FieldMapping = Partial<Record<ImportField, number>>;

export interface AutoMapResult {
  mapping: FieldMapping;
  /** Unit named in the dimension headers, if any. */
  lengthUnit?: LengthUnit;
  /** Unit named in the weight headers, if any. */
  weightUnit?: WeightUnit;
  /** Unit named in the volume header ("Volume (gal)", "volume_l", "Volume (m³)", "Litres"), if any. */
  volumeUnit?: VolumeUnit;
  /** Unit named in the density header ("Density (lb/gal)", "Bulk density t/m3"), if any. */
  densityUnit?: DensityUnit;
}

const LENGTH_FIELDS: ImportField[] = ['length', 'width', 'height', 'palletHeight', 'cogX', 'cogY', 'cogZ'];
const WEIGHT_FIELDS: ImportField[] = ['weight', 'maxLoadOnTop'];
const VOLUME_FIELDS: ImportField[] = ['volume', 'containerCapacity'];

/** Density unit written in a header or cell: "lb/gal", "lb/ft³", "kg/m3", "t/m³", "kg/L". */
function densityUnitIn(text: string): FixedDensityUnit | undefined {
  const t = text.toLowerCase().replace(/[\s_]+/g, '');
  if (/lbs?(\/|per)(us)?gal/.test(t)) return 'lb/gal';
  if (/(lbs?(\/|per)(cu)?(ft|foot)(3|³)?|pcf)/.test(t)) return 'lb/ft3';
  if (/kg(\/|per)(m(3|³)|cbm|cum)/.test(t)) return 'kg/m3';
  if (/(^|[^a-z])(t|ton|tons|tonne|tonnes)(\/|per)(m(3|³)|cbm|cum)/.test(t)) return 't/m3';
  if (/(kg(\/|per)(l|ltr|litre|liter)\b|g\/ml|g\/cm(3|³))/.test(t)) return 'kg/L';
  return undefined;
}

/** Maps headers to fields by case/space-insensitive aliases; detects unit suffixes. */
export function autoMapColumns(headers: string[]): AutoMapResult {
  const analysed = headers.map(analyseHeader);
  const mapping: FieldMapping = {};
  const used = new Set<number>();
  const assign = (field: ImportField, i: number) => {
    if (mapping[field] !== undefined || used.has(i)) return;
    mapping[field] = i;
    used.add(i);
  };
  const measured = analysed.some(({ key, unit }) => unit?.kind === 'volume' || /volume|density|^vol$|^sg$|^cbm$/.test(key));
  analysed.forEach(({ key, unit }, i) => {
    const ambiguous = MATERIAL_WHEN_MEASURED[key];
    const field = ambiguous
      ? measured
        ? 'material'
        : ambiguous
      : (FIELD_BY_ALIAS.get(key) ?? (key === '' && unit?.kind === 'weight' ? 'weight' : key === '' && unit?.kind === 'volume' ? 'volume' : undefined));
    if (field) assign(field, i);
  });
  analysed.forEach(({ key }, i) => {
    if (used.has(i) || !key) return;
    const hit = CONTAINS.find(([needle, field]) => key.includes(needle) && mapping[field] === undefined);
    if (hit) assign(hit[1], i);
  });
  const unitOf = (fields: ImportField[], kind: UnitToken['kind']) => {
    for (const f of fields) {
      const i = mapping[f];
      const u = i === undefined ? undefined : analysed[i].unit;
      if (u?.kind === kind) return u.unit;
    }
    return undefined;
  };
  const volumeUnit =
    (unitOf(VOLUME_FIELDS, 'volume') as VolumeUnit | undefined) ??
    (mapping.volume !== undefined && /gal/i.test(headers[mapping.volume]) ? 'gal' : undefined);
  return {
    mapping,
    lengthUnit: unitOf(LENGTH_FIELDS, 'length') as LengthUnit | undefined,
    weightUnit: unitOf(WEIGHT_FIELDS, 'weight') as WeightUnit | undefined,
    volumeUnit,
    densityUnit: mapping.density === undefined ? undefined : densityUnitIn(headers[mapping.density]),
  };
}

// --- cell parsers -------------------------------------------------------------

/**
 * Number typed in any common locale: "1200", "1,200.5", "1.200,5", "1,5" (decimal comma), "1 200".
 * A single comma followed by exactly three digits ("1,450") is read as a thousands separator. NaN when invalid.
 */
export function parseNumberCell(text: string): number {
  let t = text.trim().replace(/[\s\u00a0\u202f']/g, '');
  if (t === '') return Number.NaN;
  const comma = t.lastIndexOf(',');
  const dot = t.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) t = comma > dot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (comma >= 0) t = /^[-+]?\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : Number.NaN;
}

/** A number with an optional written unit: "48 in", "1200mm", "10 m³", "2.5 cu m", "264 gal". */
function splitUnit(text: string): { value: string; written?: string } {
  const m = /^(.*?\d)\s*([a-z"³][a-z0-9³ ]*?)\.?$/i.exec(text.trim());
  return m ? { value: m[1], written: m[2] } : { value: text.trim() };
}

/** Length or weight cell in SI (m, kg); a unit written in the cell ("48 in", "1200mm", "500 lb") overrides the column unit. */
function parseMeasure(text: string, kind: 'length' | 'weight', unit: LengthUnit | WeightUnit): number | string {
  const { value, written } = splitUnit(text);
  let u = unit;
  if (written) {
    const token = unitToken(written);
    if (!token) return t('csvErr.unknownUnit', { written });
    if (token.kind !== kind) {
      const kindWord = getLocale() === 'en' ? kind : t(kind === 'length' ? 'itemEd.length' : 'table.col.weight');
      return t('csvErr.notKindUnit', { written, kind: kindWord });
    }
    u = token.unit;
  }
  const n = parseNumberCell(value);
  if (!Number.isFinite(n)) return t('csvErr.notNumber');
  return kind === 'length' ? toMetres(n, u as LengthUnit) : toKg(n, u as WeightUnit);
}

/** Volume unit written in a cell, if any (undefined when none is written or it is not a volume unit). */
function writtenVolumeUnit(text: string): FixedVolumeUnit | undefined {
  const { written } = splitUnit(text);
  const token = written ? unitToken(written) : undefined;
  return token?.kind === 'volume' ? token.unit : undefined;
}

/** Volume cell in litres; a unit written in the cell ("1000 L", "10 m³", "13 cu yd") overrides `unit`. */
function parseVolume(text: string, unit: FixedVolumeUnit): number | string {
  const { value, written } = splitUnit(text);
  let u = unit;
  if (written) {
    const token = unitToken(written);
    if (!token) return t('csvErr.unknownUnit', { written });
    if (token.kind !== 'volume') return t('csvErr.notVolumeUnit', { written });
    u = token.unit;
  }
  const n = parseNumberCell(value);
  return Number.isFinite(n) ? n * LITRES_PER[u] : t('csvErr.notNumber');
}

/** Density unit written after the number in a cell ("7.0 lb/gal", "1.6 t/m³"), if any. */
function writtenDensityUnit(text: string): FixedDensityUnit | undefined {
  const written = /^[-+]?[\d.,\s]*\d\s*(.+)$/.exec(text.trim())?.[1];
  return written ? densityUnitIn(written) : undefined;
}

/** Density cell in kg/L (= t/m³); a unit written in the cell ("7.0 lb/gal", "1600 kg/m3", "1.6 t/m³") overrides `unit`. */
function parseDensity(text: string, unit: FixedDensityUnit): number | string {
  const m = /^([-+]?[\d.,\s]*\d)\s*(.*)$/.exec(text.trim());
  if (!m) return t('csvErr.notNumber');
  const n = parseNumberCell(m[1]);
  if (!Number.isFinite(n)) return t('csvErr.notNumber');
  const written = m[2].trim();
  const u = written ? densityUnitIn(written) : unit;
  return u ? n * KG_PER_L_PER[u] : t('csvErr.unknownDensityUnit', { written });
}

/** Units that only make sense for one state of matter. kg/m³ is used for both, so it implies nothing. */
const STATE_OF_VOLUME_UNIT: Record<FixedVolumeUnit, MaterialState> = { L: 'liquid', gal: 'liquid', m3: 'solid', yd3: 'solid' };
const STATE_OF_DENSITY_UNIT: Partial<Record<FixedDensityUnit, MaterialState>> = { 'kg/L': 'liquid', 'lb/gal': 'liquid', 't/m3': 'solid', 'lb/ft3': 'solid' };

/** The unit an 'auto' column means for a material state in the plan's unit system. */
function resolveVolumeUnit(unit: VolumeUnit, state: MaterialState, sys: UnitSystem): FixedVolumeUnit {
  if (unit !== 'auto') return unit;
  if (state === 'liquid') return sys === 'metric' ? 'L' : 'gal';
  return sys === 'metric' ? 'm3' : 'yd3';
}

function resolveDensityUnit(unit: DensityUnit, state: MaterialState, sys: UnitSystem): FixedDensityUnit {
  if (unit !== 'auto') return unit;
  if (state === 'liquid') return sys === 'metric' ? 'kg/L' : 'lb/gal';
  return sys === 'metric' ? 't/m3' : 'lb/ft3';
}

/** Plausible densities, kg/L: liquids from LPG (0.54) to sulfuric acid (1.84); dry bulk from wood chips (≈ 0.3) to iron ore (≈ 2.6). */
const DENSITY_RANGE: Record<MaterialState, [number, number]> = { liquid: [0.3, 3], solid: [0.1, 5] };

const materialKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Lookup keys per library material: id, full name, name without its bracketed part, and each bracketed / slash-separated alias. */
const MATERIAL_BY_KEY = new Map<string, MaterialDef>();
for (const def of MATERIAL_LIBRARY) {
  const bracket = /\(([^)]*)\)/.exec(def.name)?.[1] ?? '';
  const keys = [def.id, def.name, def.name.replace(/\([^)]*\)/, ''), ...def.name.split('/'), ...bracket.split(/[,/]/)];
  for (const k of keys.map(materialKey)) if (k && !MATERIAL_BY_KEY.has(k)) MATERIAL_BY_KEY.set(k, def);
}

/** Library material by id or name, case-insensitive ("diesel", "solar", "crude oil", "CPO", "sand-wet", "batubara"). */
export function findMaterial(text: string): MaterialDef | undefined {
  return MATERIAL_BY_KEY.get(materialKey(text));
}

const BOOL_WORDS: Record<string, boolean> = {
  yes: true, y: true, true: true, t: true, '1': true, x: true, ja: true, oui: true, si: true, sí: true, on: true, '✓': true, '✔': true,
  no: false, n: false, false: false, f: false, '0': false, nein: false, non: false, off: false, '-': false,
};

/** yes/no/true/false/1/0/x; undefined for an empty cell, null when unrecognised. */
export function parseBoolCell(text: string): boolean | undefined | null {
  const t = text.trim().toLowerCase();
  if (t === '') return undefined;
  return Object.hasOwn(BOOL_WORDS, t) ? BOOL_WORDS[t] : null;
}

/** Temperature class from words ("frozen", "reefer", "dry") or a set-point in °C ("-18", "+2..+4 °C"). */
export function parseTempCell(text: string): TempClass | null {
  const t = text.trim().toLowerCase();
  if (t === '' || /^(ambient|amb|dry|normal|none|room|general|ambient temp(erature)?|a)$/.test(t)) return 'ambient';
  if (/^(chilled|chill|chiller|cool|cooled|refrigerated|fresh|cold|c|chilled\s*\(.*\))$/.test(t)) return 'chilled';
  if (/^(frozen|freeze|freezer|deep[\s-]?frozen|deepfreeze|fz|f|frozen\s*\(.*\))$/.test(t)) return 'frozen';
  const n = /^([-+−]?\d+(?:[.,]\d+)?)/.exec(t.replace('−', '-'));
  if (!n) return null;
  const c = parseNumberCell(n[1]);
  if (!Number.isFinite(c)) return null;
  if (c <= -10) return 'frozen';
  if (c <= 8) return 'chilled';
  return 'ambient';
}

function parseChoice<T extends string>(text: string, table: [RegExp, T][]): T | null {
  const t = text.trim().toLowerCase();
  return table.find(([re]) => re.test(t))?.[1] ?? null;
}

const ROTATIONS: [RegExp, RotationRule][] = [
  [/^(none|no|fixed|locked|0|no rotation|not allowed)$/, 'none'],
  [/^(yaw|vertical|vertical axis|turn|turnable|z|horizontal only|floor|90|2)$/, 'yaw'],
  [/^(any|all|free|6|all 6|all orientations|yes)$/, 'any'],
];
const SHAPES: [RegExp, Shape][] = [
  [/^(box|carton|cuboid|rectangular|pallet|crate)$/, 'box'],
  [/^(cylinder-upright|upright cylinder|cylinder upright|drum|barrel|cylinder|keg|upright)$/, 'cylinder-upright'],
  [/^(cylinder-lying|lying cylinder|cylinder lying|roll|coil|reel|lying)$/, 'cylinder-lying'],
];
const PACKAGING: [RegExp, PackagingKind][] = [
  [/^(eur-pallet|eur|euro|euro pallet|eur pallet|epal|eur1|europallet)$/, 'eur-pallet'],
  [/^(eur-half|half|half pallet|eur half|eur6|euro half)$/, 'eur-half'],
  [/^(industrial-pallet|industrial|industrial pallet|1200x1000|block pallet)$/, 'industrial-pallet'],
  [/^(us-pallet|us pallet|gma|gma pallet|48x40|us)$/, 'us-pallet'],
  [/^(carton|box|cardboard|case)$/, 'carton'],
  [/^(crate|wooden crate|skid)$/, 'crate'],
  [/^(drum|barrel|steel drum|200 l drum|200l drum|200 l|200l)$/, 'drum'],
  [/^(ibc|tote|ibc tote|ibc tote 1000 l|1000 l ibc)$/, 'ibc'],
  [/^(jerrycan|jerry can|jerry-can|jerrycan 20 l|can|20 l can)$/, 'jerrycan'],
  [/^(bulk|bulk-liquid|bulk liquid|bulk solid|loose bulk|curah|tanker|tank|tanker compartment|compartment|tipper|dump|dump truck|dump body)$/, 'bulk'],
  [/^(long-goods|long goods|long|bundle|profiles)$/, 'long-goods'],
  [/^(custom|other|other container|none|loose)$/, 'custom'],
];
const PRIORITIES: [RegExp, Priority][] = [
  [/^(urgent|high|rush|express|asap|yes|y|1|true|x)$/, 'urgent'],
  [/^(normal|standard|low|regular|no|n|0|false)$/, 'normal'],
];

/** "UN3480", "3480", "un 1263", "NA1993" -> "UN3480" / "NA1993"; null when malformed. */
export function normaliseUnNumber(text: string): string | null {
  const m = /^(UN|NA)?\s*-?\s*(\d{4})$/i.exec(text.trim());
  return m ? `${(m[1] ?? 'UN').toUpperCase()}${m[2]}` : null;
}

/** "3", "Class 2.1", "5.1 (oxidiser)" -> "3" / "2.1" / "5.1"; null when not a known class or division. */
export function normaliseHazClass(text: string): string | null {
  const m = /(?<![\d.])(\d(?:\.\d)?)(?![\d.])/.exec(text.trim());
  return m && HAZMAT_CLASSES.includes(m[1]) ? m[1] : null;
}

function parsePackingGroup(text: string): PackingGroup | null {
  const t = text.trim().toUpperCase().replace(/^PG\s*/, '');
  return ({ I: 'I', II: 'II', III: 'III', '1': 'I', '2': 'II', '3': 'III' } as Record<string, PackingGroup>)[t] ?? null;
}

// --- rows -> lines ------------------------------------------------------------

export interface ImportUnits {
  lengthUnit: LengthUnit;
  weightUnit: WeightUnit;
  volumeUnit: VolumeUnit;
  densityUnit: DensityUnit;
}

export interface ImportReportEntry {
  /** Spreadsheet row number (the header is row 1); 0 for messages about the whole file. */
  row: number;
  level: 'error' | 'warning' | 'info';
  message: string;
}

/** A stop the import will create; lines refer to it through `key` until bound (see bindNewStops). */
export interface NewStop {
  key: string;
  name: string;
  customerName: string;
}

export interface ImportResult {
  lines: Omit<CargoLine, 'id'>[];
  /** Spreadsheet row number of each line. */
  rowOfLine: number[];
  newStops: NewStop[];
  report: ImportReportEntry[];
  /** Rows skipped because of errors. */
  skipped: number;
}

const NEW_STOP_PREFIX = 'new-stop:';
const MAX_QUANTITY = 1000;
const LARGE_QUANTITY = 300;
/** Nominal box of a bulk fill (ignored by packing; matches makeBulkSpec). */
const BULK_DIMS: Dims = { l: 1, w: 1, h: 1 };
const STATES: [RegExp, MaterialState][] = [
  [/^(liquid|l|fluid|cair|wet bulk)$/, 'liquid'],
  [/^(solid|s|dry|dry bulk|bulk solid|padat|granular|loose)$/, 'solid'],
];

/** Converts parsed rows into cargo lines (SI units) with validation; rows with errors are skipped. */
export function rowsToLines(rows: string[][], mapping: FieldMapping, units: ImportUnits, plan: Plan): ImportResult {
  const report: ImportReportEntry[] = [];
  const lines: ImportResult['lines'] = [];
  const rowOfLine: number[] = [];
  const newStops: NewStop[] = [];
  const sys = plan.settings.units;
  const stops = [...plan.stops].sort((a, b) => a.sequence - b.sequence);
  const customerName = (s: Stop) => plan.customers.find((c) => c.id === s.customerId)?.name ?? '';
  let skipped = 0;

  const locale = getLocale();
  for (const f of missingRequiredFields(mapping)) {
    const fieldName = locale === 'en' ? f.label.toLowerCase() : importFieldLabel(f.field, f.label, locale);
    report.push({ row: 0, level: 'error', message: t('csvErr.noColumnMapped', { field: fieldName }) });
  }
  if (mapping.stop === undefined && mapping.customer === undefined && stops[0]) {
    report.push({ row: 0, level: 'info', message: t('csvErr.noStopCol', { seq: stops[0].sequence, name: stops[0].name }) });
  }

  const newStopKey = (name: string, customer: string): string => {
    const existing = newStops.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.key;
    const stop: NewStop = { key: `${NEW_STOP_PREFIX}${newStops.length}`, name, customerName: customer || name };
    newStops.push(stop);
    return stop.key;
  };

  rows.forEach((row, index) => {
    const rowNo = index + 2;
    if (row.every((c) => c.trim() === '')) return;
    const errors: string[] = [];
    const warnings: string[] = [];
    const cell = (f: ImportField): string => {
      const i = mapping[f];
      return i === undefined ? '' : (row[i] ?? '').trim();
    };
    const label = (f: ImportField) => importFieldLabel(f, IMPORT_FIELDS.find((d) => d.field === f)!.label, locale);

    const measure = (f: ImportField, kind: 'length' | 'weight', opts: { required?: boolean; positive?: boolean; signed?: boolean }): number | undefined => {
      const text = cell(f);
      if (text === '') {
        if (opts.required) errors.push(t('csvErr.missing', { field: label(f) }));
        return undefined;
      }
      const v = parseMeasure(text, kind, kind === 'length' ? units.lengthUnit : units.weightUnit);
      if (typeof v === 'string') {
        errors.push(`${label(f)} "${text}" ${v}`);
        return undefined;
      }
      if (opts.positive && v <= 0) errors.push(t('csvErr.gt0', { field: label(f) }));
      else if (!opts.signed && v < 0) errors.push(t('csvErr.notNeg', { field: label(f) }));
      return v;
    };
    const volume = (f: ImportField, unit: FixedVolumeUnit): number | undefined => {
      const text = cell(f);
      if (text === '') return undefined;
      const v = parseVolume(text, unit);
      if (typeof v === 'string') errors.push(`${label(f)} "${text}" ${v}`);
      else if (v <= 0) errors.push(t('csvErr.gt0', { field: label(f) }));
      else return v;
      return undefined;
    };
    const integer = (f: ImportField, fallback: number, min: number): number => {
      const text = cell(f);
      if (text === '') return fallback;
      const n = parseNumberCell(text);
      if (!Number.isInteger(n) || n < min) {
        errors.push(t('csvErr.wholeMin', { field: label(f), text, min }));
        return fallback;
      }
      return n;
    };
    const bool = (f: ImportField, fallback: boolean): boolean => {
      const b = parseBoolCell(cell(f));
      if (b === null) {
        const fb = locale === 'en' ? (fallback ? 'yes' : 'no') : t(fallback ? 'common.yes' : 'common.no');
        warnings.push(t('csvErr.boolBad', { field: label(f), text: cell(f), fallback: fb }));
        return fallback;
      }
      return b ?? fallback;
    };
    const choice = <T extends string>(f: ImportField, parse: (t: string) => T | null, fallback: T): T => {
      const text = cell(f);
      if (text === '') return fallback;
      const v = parse(text);
      if (v === null) warnings.push(t('csvErr.choiceBad', { field: label(f), text, fallback }));
      return v ?? fallback;
    };

    // packaging and material contents decide which columns a row needs
    const materialText = cell('material');
    const def = materialText ? findMaterial(materialText) : undefined;
    const volumeText = cell('volume');
    const densityText = cell('density');
    const dimsGiven = cell('length') !== '' || cell('width') !== '' || cell('height') !== '';
    const packaging = choice('packaging', (text) => parseChoice(text, PACKAGING), materialText && !dimsGiven ? 'bulk' : 'custom');
    const preset = PACKAGING_PRESETS[packaging];
    const bulk = packaging === 'bulk';
    // An unknown material name with nothing measured describes ordinary goods (e.g. a "Product" column).
    const isMaterial = bulk || (materialText !== '' && (!!def || volumeText !== '' || densityText !== ''));

    let material: MaterialContents | undefined;
    if (isMaterial) {
      if (!materialText) errors.push(t('csvErr.bulkNeedsMat'));
      const stateText = cell('materialState');
      const stated = stateText ? parseChoice(stateText, STATES) : undefined;
      if (stated === null) warnings.push(t('csvErr.stateBad', { field: label('materialState'), text: stateText }));
      if (def && stated && stated !== def.state) {
        warnings.push(t('csvErr.stateMismatch', { name: def.name, state: locale === 'en' ? def.state : materialStateLabel(def.state, locale), text: stateText }));
      }
      const unitHint = writtenDensityUnit(densityText) ?? (units.densityUnit === 'auto' ? undefined : units.densityUnit);
      const volumeHint = writtenVolumeUnit(volumeText) ?? (units.volumeUnit === 'auto' ? undefined : units.volumeUnit);
      const state: MaterialState =
        def?.state ?? stated ?? (unitHint && STATE_OF_DENSITY_UNIT[unitHint]) ?? (volumeHint && STATE_OF_VOLUME_UNIT[volumeHint]) ?? 'liquid';

      let volumeL = volume('volume', resolveVolumeUnit(units.volumeUnit, state, sys));
      if (volumeText === '') {
        if (!bulk && preset.nominalL) volumeL = preset.nominalL;
        else errors.push(t('csvErr.volMissing'));
      }
      let densityKgPerL = def?.densityKgPerL;
      if (densityText) {
        const d = parseDensity(densityText, resolveDensityUnit(units.densityUnit, state, sys));
        const [lo, hi] = DENSITY_RANGE[state];
        if (typeof d === 'string') errors.push(`${label('density')} "${densityText}" ${d}`);
        else if (d < lo || d > hi) {
          errors.push(t('csvErr.densityRange', { val: formatMaterialDensity(d, state, sys), state: locale === 'en' ? state : materialStateLabel(state, locale) }));
        } else densityKgPerL = d;
      } else if (materialText && !def) errors.push(t('csvErr.unknownMatDensity', { text: materialText }));
      let containerCapacityL: number | undefined;
      if (cell('containerCapacity') !== '') {
        if (bulk) warnings.push(t('csvErr.capIgnoredBulk'));
        else if (preset.capacityL) {
          warnings.push(t('csvErr.capIgnoredPreset', { label: packagingLabel(packaging, locale), cap: formatMaterialVolume(preset.capacityL, state, sys, 0) }));
        } else containerCapacityL = volume('containerCapacity', resolveVolumeUnit(units.volumeUnit, state, sys));
      }
      if (materialText && volumeL !== undefined && densityKgPerL !== undefined) {
        material = {
          materialId: def?.id ?? CUSTOM_MATERIAL_ID,
          name: def?.name ?? materialText,
          state,
          densityKgPerL,
          volumeL,
          ...(containerCapacityL ? { containerCapacityL } : {}),
        };
        const brim = bulk ? undefined : (preset.capacityL ?? containerCapacityL);
        const pct = maxFillPct(material.materialId, state);
        if (brim && volumeL > (brim * pct) / 100 + 1e-6) {
          const v = (litres: number) => formatMaterialVolume(litres, state, sys, 0);
          warnings.push(t('csvErr.overfilled', { vol: v(volumeL), cap: v(brim), max: v((brim * pct) / 100), pct }));
        }
      }
    }

    // identity
    let name = cell('name') || def?.name || materialText;
    if (!name) {
      name = cell('sku') || t('csvErr.itemRowFallback', { row: rowNo });
      warnings.push(t('csvErr.noNameFallback', { name }));
    }

    // physical: material rows fall back to the container's size and derive the weight from volume × density
    let l = measure('length', 'length', { required: !isMaterial, positive: true });
    let w = measure('width', 'length', { required: !isMaterial, positive: true });
    let h = measure('height', 'length', { required: !isMaterial, positive: true });
    if (isMaterial && (l === undefined || w === undefined || h === undefined)) {
      const fallback = bulk ? BULK_DIMS : preset.dims;
      if (fallback) {
        l ??= fallback.l;
        w ??= fallback.w;
        h ??= fallback.h;
      } else errors.push(t('csvErr.dimsMissing'));
    }
    let weightKg = measure('weight', 'weight', { required: !isMaterial, positive: true });
    if (material) {
      const computed = material.volumeL * material.densityKgPerL + (bulk ? 0 : preset.tareKg);
      if (cell('weight') === '') weightKg = computed;
      else if (weightKg !== undefined && Math.abs(weightKg - computed) > 0.1 * computed) {
        const suffix = bulk ? '' : locale === 'en' ? ' + container' : ' + 容器';
        warnings.push(t('csvErr.weightDiffers', { given: formatWeight(weightKg, sys), suffix, computed: formatWeight(computed, sys) }));
      }
    }
    const quantity = integer('quantity', 1, 1);
    if (quantity > MAX_QUANTITY) errors.push(t('csvErr.qtyOverLimit', { qty: quantity, max: MAX_QUANTITY }));
    else if (quantity > LARGE_QUANTITY) warnings.push(t('csvErr.qtyLarge', { qty: quantity }));
    const palletHeight = measure('palletHeight', 'length', {}) ?? 0;
    if (h !== undefined && palletHeight >= h) errors.push(t('csvErr.palletLtHeight'));
    const cog = {
      x: measure('cogX', 'length', { signed: true }) ?? 0,
      y: measure('cogY', 'length', { signed: true }) ?? 0,
      z: measure('cogZ', 'length', { signed: true }) ?? 0,
    };
    if ((l !== undefined && Math.abs(cog.x) > l / 2) || (w !== undefined && Math.abs(cog.y) > w / 2) || (h !== undefined && Math.abs(cog.z) > h / 2)) {
      errors.push(t('csvErr.cogOutside'));
    }

    // handling
    const stackable = bool('stackable', false);
    const maxLoadOnTopKg = measure('maxLoadOnTop', 'weight', {}) ?? (stackable && weightKg !== undefined ? weightKg : 0);
    const maxStackLayers = integer('layers', stackable ? 2 : 1, 1);
    const fragile = bool('fragile', false);
    const keepUpright = bool('keepUpright', true);
    const rotation = choice('rotation', (text) => parseChoice(text, ROTATIONS), bulk ? 'none' : 'yaw');
    const shape = choice('shape', (text) => parseChoice(text, SHAPES), preset.shape);
    const temp = choice('temp', parseTempCell, def?.temp ?? 'ambient');
    const isFood = bool('food', def?.isFood ?? false);
    const priority = choice('priority', (text) => parseChoice(text, PRIORITIES), 'normal');

    // hazmat
    let hazmat: Hazmat | undefined;
    const unText = cell('unNumber');
    const classText = cell('hazClass');
    if (unText || classText) {
      const unNumber = unText ? normaliseUnNumber(unText) : null;
      const hazClass = classText ? normaliseHazClass(classText) : null;
      if (unText && !unNumber) errors.push(t('csvErr.unBad', { text: unText }));
      if (classText && !hazClass) errors.push(t('csvErr.hazClassBad', { text: classText }));
      if (!unText) errors.push(t('csvErr.hazClassNeedsUn', { cls: classText }));
      if (!classText) errors.push(t('csvErr.unNeedsHazClass', { un: unText }));
      if (unNumber && hazClass) {
        hazmat = { unNumber, hazClass };
        const pgText = cell('packingGroup');
        if (pgText) {
          const pg = parsePackingGroup(pgText);
          if (pg) hazmat.packingGroup = pg;
          else warnings.push(t('csvErr.pgBad', { text: pgText }));
        }
      }
    } else if (def?.hazmat) hazmat = { ...def.hazmat };

    if (errors.length || l === undefined || w === undefined || h === undefined || weightKg === undefined) {
      skipped++;
      for (const message of errors) report.push({ row: rowNo, level: 'error', message });
      return;
    }

    // stop
    let stopId: string;
    const stopText = cell('stop');
    const customerText = cell('customer');
    if (stopText) {
      const seq = /^(?:stop\s*)?#?(\d+)$/i.exec(stopText);
      const lower = stopText.toLowerCase();
      const byCustomer = stops.filter((s) => customerName(s).trim().toLowerCase() === lower);
      const found =
        (seq ? stops.find((s) => s.sequence === Number(seq[1])) : undefined) ??
        stops.find((s) => s.name.trim().toLowerCase() === lower) ??
        (byCustomer.length === 1 ? byCustomer[0] : undefined);
      if (found) stopId = found.id;
      else {
        const isNew = !newStops.some((s) => s.name.toLowerCase() === lower);
        stopId = newStopKey(stopText, customerText);
        if (isNew) warnings.push(t('csvErr.unknownStop', { text: stopText }));
      }
    } else if (customerText) {
      const found = stops.find((s) => customerName(s).trim().toLowerCase() === customerText.toLowerCase());
      if (found) stopId = found.id;
      else {
        const isNew = !newStops.some((s) => s.name.toLowerCase() === customerText.toLowerCase());
        stopId = newStopKey(customerText, customerText);
        if (isNew) warnings.push(t('csvErr.unknownCustomer', { text: customerText }));
      }
    } else if (stops[0]) {
      stopId = stops[0].id;
      if (mapping.stop !== undefined) warnings.push(t('csvErr.noStopAssigned', { seq: stops[0].sequence }));
    } else {
      stopId = newStopKey('Stop 1', 'Customer 1');
    }

    if (!bulk) {
      const density = weightKg / (l * w * h);
      if (density < 10 || density > 8000) warnings.push(t('csvErr.implausibleDensity', { val: formatDensity(density, sys) }));
    }
    if (fragile && stackable) warnings.push(t('csvErr.fragileStackable'));
    for (const message of warnings) report.push({ row: rowNo, level: 'warning', message });

    const notes = cell('notes');
    const contents = cell('contents');
    const spec: ItemSpec = {
      name,
      sku: cell('sku'),
      category: cell('category') || (bulk && material ? (material.state === 'liquid' ? 'Bulk liquid' : 'Dry bulk') : ''),
      origin: cell('origin'),
      shape,
      dims: { l, w, h },
      weightKg,
      cogOffset: cog,
      packaging,
      palletHeight,
      stackable,
      maxLoadOnTopKg,
      maxStackLayers,
      fragile,
      keepUpright,
      rotation,
      temp,
      isFood,
      ...(notes ? { notes } : {}),
      ...(hazmat ? { hazmat } : {}),
      ...(material ? { material } : {}),
    };
    lines.push({ spec, quantity, stopId, priority, ...(contents ? { contents } : {}) });
    rowOfLine.push(rowNo);
  });

  return { lines, rowOfLine, newStops, report, skipped };
}

/** Replaces new-stop keys in imported lines with the ids of the stops created for them (same order as newStops). */
export function bindNewStops(lines: Omit<CargoLine, 'id'>[], newStops: NewStop[], stopIds: string[]): Omit<CargoLine, 'id'>[] {
  const idByKey = new Map(newStops.map((s, i) => [s.key, stopIds[i]]));
  return lines.map((l) => (idByKey.has(l.stopId) ? { ...l, stopId: idByKey.get(l.stopId)! } : l));
}
