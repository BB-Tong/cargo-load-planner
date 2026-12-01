import { HAZMAT_CLASS_NAMES } from '../domain/settings';
import type {
  AxleStatus,
  BodyStyle,
  MaterialState,
  Orientation,
  PackagingKind,
  Region,
  TempClass,
  UnitStatus,
  VehicleKind,
} from '../domain/types';
import type { MaterialCategory } from '../domain/materials';
import type { PresetCategory } from '../domain/presets';
import type { Locale, MessageKey } from './index';
import { getLocale, t } from './index';

const TEMP_KEYS: Record<TempClass, MessageKey> = {
  ambient: 'temp.ambient',
  chilled: 'temp.chilled',
  frozen: 'temp.frozen',
};

const AXLE_KEYS: Record<AxleStatus, MessageKey> = {
  legal: 'axleStatus.legal',
  near: 'axleStatus.near',
  over: 'axleStatus.over',
  under: 'axleStatus.under',
};

const UNIT_KEYS: Record<UnitStatus, MessageKey> = {
  planned: 'unitStatus.planned',
  loaded: 'unitStatus.loaded',
  unplaced: 'unitStatus.unplaced',
  check: 'unitStatus.check',
  urgent: 'unitStatus.urgent',
};

const ORIENT_KEYS: Record<Orientation, MessageKey> = {
  0: 'orient.0',
  1: 'orient.1',
  2: 'orient.2',
  3: 'orient.3',
  4: 'orient.4',
  5: 'orient.5',
};

const PRESET_CAT_KEYS: Record<PresetCategory, MessageKey> = {
  truck: 'presetCat.truck',
  van: 'presetCat.van',
  reefer: 'presetCat.reefer',
  semi: 'presetCat.semi',
  container: 'presetCat.container',
  tanker: 'presetCat.tanker',
  tipper: 'presetCat.tipper',
  flatbed: 'presetCat.flatbed',
};

const REGION_KEYS: Record<Region, MessageKey> = {
  ID: 'region.ID',
  EU: 'region.EU',
  US: 'region.US',
  INTL: 'region.INTL',
  custom: 'region.custom',
};

const VEHICLE_KIND_KEYS: Record<VehicleKind, MessageKey> = {
  van: 'vehKind.van',
  rigid: 'vehKind.rigid',
  semi: 'vehKind.semi',
  container: 'vehKind.container',
  flatbed: 'vehKind.flatbed',
  tanker: 'vehKind.tanker',
  tipper: 'vehKind.tipper',
};

const BODY_STYLE_KEYS: Record<BodyStyle, MessageKey> = {
  box: 'bodyStyle.box',
  curtain: 'bodyStyle.curtain',
  wingbox: 'bodyStyle.wingbox',
  dropside: 'bodyStyle.dropside',
};

const MAT_CAT_KEYS: Record<MaterialCategory, MessageKey> = {
  water: 'matCat.water',
  fuel: 'matCat.fuel',
  oil: 'matCat.oil',
  food: 'matCat.food',
  chemical: 'matCat.chemical',
  gas: 'matCat.gas',
  aggregate: 'matCat.aggregate',
  mineral: 'matCat.mineral',
  agri: 'matCat.agri',
  biomass: 'matCat.biomass',
};

const PKG_LABEL_KEYS: Record<PackagingKind, MessageKey> = {
  'eur-pallet': 'pkg.eur-pallet.label',
  'eur-half': 'pkg.eur-half.label',
  'industrial-pallet': 'pkg.industrial-pallet.label',
  'us-pallet': 'pkg.us-pallet.label',
  carton: 'pkg.carton.label',
  crate: 'pkg.crate.label',
  drum: 'pkg.drum.label',
  ibc: 'pkg.ibc.label',
  jerrycan: 'pkg.jerrycan.label',
  bulk: 'pkg.bulk.label',
  'long-goods': 'pkg.long-goods.label',
  custom: 'pkg.custom.label',
};

const PKG_NOTE_KEYS: Partial<Record<PackagingKind, MessageKey>> = {
  'eur-pallet': 'pkg.eur-pallet.note',
  'eur-half': 'pkg.eur-half.note',
  'industrial-pallet': 'pkg.industrial-pallet.note',
  'us-pallet': 'pkg.us-pallet.note',
  carton: 'pkg.carton.note',
  crate: 'pkg.crate.note',
  drum: 'pkg.drum.note',
  ibc: 'pkg.ibc.note',
  jerrycan: 'pkg.jerrycan.note',
  bulk: 'pkg.bulk.note',
  'long-goods': 'pkg.long-goods.note',
};

const ZH_MATERIALS: Record<string, { name: string; note?: string }> = {
  water: { name: '水' },
  'drinking-water': { name: '饮用水' },
  seawater: { name: '海水 / 盐水' },
  diesel: { name: '柴油', note: '常见范围 0.82–0.86 kg/L' },
  gasoline: { name: '汽油', note: '常见范围 0.72–0.77 kg/L' },
  kerosene: { name: '煤油' },
  'jet-a1': { name: '航空煤油 (Jet A-1)' },
  'crude-oil': { name: '原油', note: '范围 0.80–0.95 kg/L；包装类别视原油性质而定' },
  'lube-oil': { name: '润滑油 / 机油' },
  'palm-oil': { name: '棕榈油 (CPO)', note: '常保温运输；加热后密度略降' },
  'vegetable-oil': { name: '食用植物油' },
  milk: { name: '牛奶' },
  'fruit-juice': { name: '果汁' },
  molasses: { name: '糖蜜' },
  ethanol: { name: '乙醇' },
  methanol: { name: '甲醇', note: '次要危险性 6.1（有毒）' },
  'sulfuric-acid': { name: '硫酸 (98%)' },
  'hydrochloric-acid': { name: '盐酸 (33%)' },
  'caustic-soda': { name: '氢氧化钠溶液 (50%)' },
  'liquid-fertilizer': { name: '液体肥料 (UAN 32)' },
  lpg: { name: '液化石油气 LPG（加压）', note: '仅限压力罐；丙烷/丁烷混合气' },
  'sand-dry': { name: '干砂', note: '松散干砂 1.5–1.7 t/m³' },
  'sand-wet': { name: '湿砂', note: '淋雨或水洗会增加 15–25% 重量' },
  gravel: { name: '碎石 / 砾石', note: '常见范围 1.5–1.7 t/m³' },
  soil: { name: '松土 / 土方', note: '开挖土方 1.2–1.5 t/m³；湿黏土更重' },
  clay: { name: '松散黏土', note: '湿黏土可达 2.0 t/m³' },
  asphalt: { name: '热拌沥青混合料', note: '约 150 °C 运输；车厢内松散堆积密度' },
  coal: { name: '煤炭', note: '松散堆密度通常为 0.80–0.90 t/m³' },
  'nickel-ore': { name: '红土镍矿', note: '湿红土镍矿 1.5–1.9 t/m³' },
  'iron-ore': { name: '铁矿石', note: '块矿 2.2–2.6 t/m³' },
  limestone: { name: '碎石灰石' },
  salt: { name: '粗盐' },
  paddy: { name: '稻谷（未脱壳）', note: '未去壳稻谷' },
  rice: { name: '大米' },
  corn: { name: '玉米' },
  wheat: { name: '小麦' },
  soybeans: { name: '大豆' },
  sugar: { name: '砂糖' },
  'palm-ffb': { name: '油棕鲜果串 (TBS)', note: '松散鲜果串 0.45–0.55 t/m³' },
  urea: { name: '颗粒尿素化肥' },
  'wood-chips': { name: '木屑 / 木片', note: '鲜木片 0.25–0.40 t/m³' },
};

const ZH_PRESETS: Record<string, { name: string; summary: string; keywords?: string[] }> = {
  'id-pickup': { name: '轻型皮卡 1 t (Gran Max / Carry)', summary: '2.45 m 栏板货厢 · 载重 1 t · 敞开式', keywords: ['皮卡', '微卡', '1吨'] },
  'id-cde-box': { name: 'CDE 轻型厢式货车 (4 轮)', summary: '3.1 m 货厢 · 载重 2.5 t', keywords: ['轻卡', '4轮', '厢车'] },
  'id-cdd-box': { name: 'CDD 中型厢式货车 (6 轮)', summary: '4.3 m 货厢 · 载重 4.5 t', keywords: ['中卡', '6轮', '厢车'] },
  'id-cdd-reefer': { name: 'CDD 冷藏厢式车 (冷冻，6 轮)', summary: '4.0 m · 载重 3.8 t · 冷冻', keywords: ['冷藏车', '冷冻', '冷链'] },
  'id-fuso-box': { name: 'Fuso 中型厢式卡车 (4×2)', summary: '6.5 m 货厢 · 载重 9 t', keywords: ['中型卡车', '厢式'] },
  'id-tronton-wingbox': { name: 'Tronton 飞翼车 (6×2，10 轮)', summary: '9.4 m · 载重 15.5 t · 侧装卸', keywords: ['飞翼车', '侧装', '10轮'] },
  'id-trailer-wingbox': { name: '12.5 m 半挂飞翼车 (6×4 牵引车)', summary: '12.5 m · 载重 26 t · 侧装卸', keywords: ['飞翼半挂', '挂车'] },
  'id-dump-cdd': { name: 'CDD 自卸车 (4×2，6 轮)', summary: '4.6 m³ 斗容 · 载重 4.5 t', keywords: ['自卸车', '翻斗车', '渣土车'] },
  'id-dump-tronton': { name: 'Tronton 重型自卸车 (6×4，10 轮)', summary: '16 m³ 斗容 · 载重 15 t', keywords: ['重型自卸车', '10轮自卸'] },
  'id-water-cdd-5k': { name: '5,000 L 饮用水罐车 (CDD 4×2)', summary: '单仓带防波板 · 食品级 · 5 t', keywords: ['水罐车', '食品级'] },
  'id-water-tronton-16k': { name: '16,000 L 饮用水罐车 (Tronton 6×4)', summary: '2 × 8,000 L · 食品级 · 16 t', keywords: ['水罐车', '食品级'] },
  'id-fuel-tronton-16k': { name: '16,000 L 燃油罐车 (Tronton 6×4)', summary: '2 × 8,000 L · 16 t 载重', keywords: ['油罐车', '燃油'] },
  'container-20': { name: '20 英尺干货集装箱', summary: '5.90 m · 28.2 t 箱重限制 · 公路限重', keywords: ['20尺柜', '集装箱'] },
  'container-40': { name: '40 英尺干货集装箱', summary: '12.03 m · 26.7 t · 公路限重', keywords: ['40尺柜', '集装箱'] },
  'container-40hc-reefer': { name: '40 英尺高柜冷藏集装箱', summary: '11.58 m · 冷冻 · 发电机组', keywords: ['40尺高柜', '冷柜'] },
  'eu-van-35': { name: '欧标 3.5 t 封闭货车 (Van)', summary: '4.3 m · 载重 1.2 t · 带侧门', keywords: ['面包车', '厢式轻客'] },
  'eu-rigid-18': { name: '欧标 18 t 单体厢式货车', summary: '7.3 m · 载重 9.5 t · 可装 18 欧托盘', keywords: ['欧标卡车', '厢车'] },
  'eu-curtainsider-136': { name: '欧标 13.6 m 侧帘半挂车', summary: '13.6 m · 载重 25.7 t · 可装 33 欧托盘', keywords: ['侧帘车', '半挂车'] },
  'us-dry-van-53': { name: '美标 53 英尺干货半挂车', summary: '16.0 m · 载重 20.4 t · 可调滑动双轴', keywords: ['美标挂车', '53尺'] },
  'us-reefer-53': { name: '美标 53 英尺冷藏半挂车 (多温区)', summary: '15.7 m · 载重 20.0 t · 3 温区', keywords: ['冷藏半挂', '多温区'] },
  'container-40hc': { name: '美标 40 英尺高柜集装箱', summary: '12.03 m · 载重 26.6 t · 公路限重', keywords: ['40尺高柜', '美标'] },
  'us-flatbed-48': { name: '美标 48 英尺平板半挂车', summary: '14.6 m · 载重 21.5 t · 敞开式甲板', keywords: ['平板车', '半挂'] },
  'tanker-rigid-16k': { name: '16,000 L 燃油罐车 (单体 6×4)', summary: '4 × 4,000 L · 16 t 载重', keywords: ['油罐车'] },
  'tanker-semi-32k': { name: '32,000 L 燃油半挂罐车', summary: '5 分仓 · 25.1 t 载重', keywords: ['半挂油罐车'] },
  'tanker-water-8k': { name: '8,000 L 供水罐车 (单体 4×2)', summary: '单仓带防波板 · 食品级', keywords: ['水罐车'] },
  'tanker-food-24k': { name: '24,000 L 食品级保温半挂罐车', summary: '3 × 8,000 L · 牛奶、食用油', keywords: ['食品罐车', '保温罐车'] },
  'tanker-lpg-44k': { name: '44,000 L LPG 液化气压力半挂罐车', summary: '单压力容器 · 最高充装 85% · 20.2 t LPG', keywords: ['液化气罐车', '压力罐车'] },
};

const ZH_LIMIT_LABELS: Record<string, string> = {
  Payload: '核定载重',
  'Gross weight': '总重上限',
  Capacity: '容积上限',
  'Front axle': '前轴',
  'Rear axle': '后轴',
  'Rear tandem': '后双轴',
  'Steer axle': '转向轴',
  'Drive axle': '驱动轴',
  'Drive tandem': '驱动双轴',
  'Trailer axle': '挂车轴',
  'Trailer tandem': '挂车双轴',
  'Trailer tridem': '挂车三轴',
  'Chassis tandem': '底盘双轴',
  'Chassis tridem': '底盘三轴',
};

export function tempLabel(temp: TempClass, locale: Locale = getLocale()): string {
  return t(TEMP_KEYS[temp], undefined, locale);
}

export function hazmatClassName(hazClass: string, locale: Locale = getLocale()): string {
  const key = `hazmat.${hazClass}` as MessageKey;
  const translated = t(key, undefined, locale);
  if (translated !== key || locale === 'en') return translated;
  return HAZMAT_CLASS_NAMES[hazClass] ?? hazClass;
}

export function orientationLabel(orientation: Orientation, locale: Locale = getLocale()): string {
  return t(ORIENT_KEYS[orientation], undefined, locale);
}

export function axleStatusLabel(status: AxleStatus, locale: Locale = getLocale()): string {
  return t(AXLE_KEYS[status], undefined, locale);
}

export function unitStatusLabel(status: UnitStatus, locale: Locale = getLocale()): string {
  return t(UNIT_KEYS[status], undefined, locale);
}

export function packagingLabel(kind: PackagingKind, locale: Locale = getLocale()): string {
  return t(PKG_LABEL_KEYS[kind], undefined, locale);
}

export function packagingNote(kind: PackagingKind, locale: Locale = getLocale()): string | undefined {
  const key = PKG_NOTE_KEYS[kind];
  return key ? t(key, undefined, locale) : undefined;
}

export function presetCategoryLabel(cat: PresetCategory, locale: Locale = getLocale()): string {
  return t(PRESET_CAT_KEYS[cat], undefined, locale);
}

export function regionLabel(region: Region, variant: 'full' | 'short' = 'full', locale: Locale = getLocale()): string {
  if (variant === 'short') {
    if (region === 'EU') return t('region.EUShort', undefined, locale);
    if (region === 'US') return t('region.USShort', undefined, locale);
  }
  if (variant === 'full' && region === 'INTL') return t('region.INTLIso', undefined, locale);
  return t(REGION_KEYS[region], undefined, locale);
}

export function vehicleKindLabel(kind: VehicleKind, locale: Locale = getLocale()): string {
  return t(VEHICLE_KIND_KEYS[kind], undefined, locale);
}

export function bodyStyleLabel(style: BodyStyle, locale: Locale = getLocale()): string {
  return t(BODY_STYLE_KEYS[style], undefined, locale);
}

export function materialCategoryLabel(cat: MaterialCategory, locale: Locale = getLocale()): string {
  return t(MAT_CAT_KEYS[cat], undefined, locale);
}

export function materialStateLabel(state: MaterialState, locale: Locale = getLocale()): string {
  return t(state === 'liquid' ? 'matState.liquid' : 'matState.solid', undefined, locale);
}

export function materialName(materialId: string | undefined, fallback: string, locale: Locale = getLocale()): string {
  if (locale === 'zh' && materialId && ZH_MATERIALS[materialId]) return ZH_MATERIALS[materialId].name;
  return fallback;
}

export function materialNote(materialId: string | undefined, fallback: string | undefined, locale: Locale = getLocale()): string | undefined {
  if (locale === 'zh' && materialId && ZH_MATERIALS[materialId]) return ZH_MATERIALS[materialId].note;
  return fallback;
}

export function presetDisplayName(presetId: string, fallback: string, locale: Locale = getLocale()): string {
  if (locale === 'zh' && ZH_PRESETS[presetId]) return ZH_PRESETS[presetId].name;
  return fallback;
}

export function presetDisplaySummary(presetId: string, fallback: string, locale: Locale = getLocale()): string {
  if (locale === 'zh' && ZH_PRESETS[presetId]) return ZH_PRESETS[presetId].summary;
  return fallback;
}

export function presetSearchText(presetId: string): string {
  const zh = ZH_PRESETS[presetId];
  if (!zh) return '';
  return [zh.name, zh.summary, ...(zh.keywords ?? [])].join(' ');
}

export function templateGroupLabel(group: string, locale: Locale = getLocale()): string {
  if (group === 'Saved') return t('tplGroup.Saved', undefined, locale);
  if (group === 'General freight') return t('tplGroup.General freight', undefined, locale);
  if (group === 'Liquids') return t('tplGroup.Liquids', undefined, locale);
  if (group === 'Dry bulk') return t('tplGroup.Dry bulk', undefined, locale);
  return group;
}

export function disclaimerText(locale: Locale = getLocale()): string {
  return t('disclaimer', undefined, locale);
}

export function translateAxleLabel(label: string, locale: Locale = getLocale()): string {
  if (locale === 'en') return label;
  return ZH_LIMIT_LABELS[label] ?? label;
}

export function translateLimitLabel(limit: string, locale: Locale = getLocale()): string {
  if (locale === 'en') return limit;
  const minSuffix = ' minimum';
  if (limit.endsWith(minSuffix)) {
    const base = limit.slice(0, -minSuffix.length);
    return t('limit.minimumSuffix', { label: translateAxleLabel(base, locale) }, locale);
  }
  return translateAxleLabel(limit, locale);
}

export function translateStageLabel(stageLabel: string, locale: Locale = getLocale()): string {
  if (locale === 'en') return stageLabel;
  if (stageLabel === 'Depart') return t('stage.depart', undefined, locale);
  if (stageLabel.startsWith('After ')) {
    const n = stageLabel.slice('After '.length);
    return t('stage.after', { n }, locale);
  }
  return stageLabel;
}

export function translateFuelLegLabel(legLabel: string, locale: Locale = getLocale()): string {
  if (locale === 'en') return legLabel;
  const depot = t('fuel.depot', undefined, locale);
  return legLabel.replace(/\bDepot\b/g, depot);
}

export function importFieldLabel(field: string, fallback: string, locale: Locale = getLocale()): string {
  const key = `csv.field.${field}` as MessageKey;
  if (locale === 'zh') {
    const val = t(key, undefined, locale);
    if (val !== key) return val;
  }
  return fallback;
}

export function importGroupLabel(group: string, locale: Locale = getLocale()): string {
  const key = `csv.group.${group}` as MessageKey;
  if (locale === 'zh') {
    const val = t(key, undefined, locale);
    if (val !== key) return val;
  }
  return group;
}

export function formatPlanDate(isoDate: string, locale: Locale = getLocale()): string {
  if (!isoDate) return '';
  if (locale === 'en') {
    const [y, m, d] = isoDate.split('-').map(Number);
    if (!y || !m || !d) return isoDate;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${d} ${months[m - 1] ?? m} ${y}`;
  }
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  return `${y}年${m}月${d}日`;
}
