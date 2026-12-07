import Papa from 'papaparse';
import type { BearingLevel, KdMode } from '../../src/smartpack/types';
import type { ConcreteBrandCode } from '../auth/jwt';
import { AppHttpError } from '../middleware/auth';

export const ORDER_UNIT_CSV_HEADERS = [
  'order_no',
  'brand_code',
  'kd_mode',
  'dest_country',
  'dest_country_name',
  'shipping_line',
  'vehicle_model',
  'set_qty',
  'etd_date',
  'unit_code',
  'unit_name',
  'part_summary',
  'length_mm',
  'width_mm',
  'height_mm',
  'gross_weight_kg',
  'bearing_level',
  'allow_yaw_90',
  'allow_side_lying',
  'is_hazmat',
  'hazmat_class',
] as const;

const REQUIRED_COLUMNS = [
  'order_no',
  'brand_code',
  'kd_mode',
  'dest_country',
  'unit_code',
  'unit_name',
  'length_mm',
  'width_mm',
  'height_mm',
  'gross_weight_kg',
  'bearing_level',
] as const;

export interface ParsedUnitImport {
  unitCode: string;
  unitName: string;
  partSummary: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  grossWeightKg: number;
  bearingLevel: BearingLevel;
  allowYaw90: boolean;
  allowSideLying: boolean;
  isHazmat: boolean;
  hazmatClass?: string;
}

export interface ParsedOrderImport {
  orderNo: string;
  brandCode: ConcreteBrandCode;
  kdMode: KdMode;
  destCountry: string;
  destCountryName: string;
  shippingLine: string;
  vehicleModel: string;
  setQty: number;
  etdDate: string;
  units: ParsedUnitImport[];
}

export function buildOrdersCsvTemplate(): { filename: string; content: string } {
  const rows = [
    ORDER_UNIT_CSV_HEADERS.join(','),
    [
      'KD-202612-AION-101',
      'GAC_AION',
      'SKD',
      'TH',
      '泰国',
      '东南亚线',
      'AION Y Plus',
      '30',
      '2026-12-20',
      'PLT-101-01',
      '电驱总成托盘',
      'TZ200XY × 30',
      '1200',
      '1000',
      '950',
      '820',
      'A',
      'true',
      'false',
      'false',
      '',
    ].join(','),
    [
      'KD-202612-TRUMPCHI-102',
      'GAC_TRUMPCHI',
      'CKD',
      'SA',
      '沙特',
      '中东线',
      'GS3 影速',
      '60',
      '2026-12-25',
      'PLT-102-01',
      '动力电池模块木箱',
      'BAT-48V × 20',
      '1150',
      '900',
      '780',
      '640',
      'B',
      'true',
      'false',
      'true',
      '9',
    ].join(','),
  ];
  return {
    filename: 'SmartPack_Orders_Units_Template.csv',
    content: '\ufeff' + rows.join('\n'),
  };
}

function parseBoolCell(raw: string | undefined, defaultVal: boolean): boolean | null {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return defaultVal;
  if (v === 'true' || v === '1' || v === 'yes' || v === 'y' || v === '是') return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'n' || v === '否') return false;
  return null;
}

function parsePositiveNum(raw: string | undefined): number | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseOrdersCsv(
  csvText: string,
  opts: {
    maxRows: number;
    allowedBrands: readonly ConcreteBrandCode[];
    isAdmin: boolean;
  },
): ParsedOrderImport[] {
  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  if (!cleanText) {
    throw new AppHttpError(400, 'CSV_EMPTY', 'CSV 文件为空或不包含有效数据行');
  }

  const parsed = Papa.parse<Record<string, string>>(cleanText, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim(),
  });

  const fields = parsed.meta.fields ?? [];
  const missingCols = REQUIRED_COLUMNS.filter((col) => !fields.includes(col));
  if (missingCols.length > 0) {
    throw new AppHttpError(
      400,
      'CSV_MISSING_COLUMNS',
      `CSV 缺少必填列：${missingCols.join('、')}`,
      { missingColumns: missingCols },
    );
  }

  const rows = parsed.data;
  if (rows.length === 0) {
    throw new AppHttpError(400, 'CSV_EMPTY', 'CSV 文件为空或不包含有效数据行');
  }

  if (rows.length > opts.maxRows) {
    throw new AppHttpError(
      400,
      'CSV_ROWS_EXCEEDED',
      `单次导入行数（${rows.length} 行）超过系统上限（${opts.maxRows} 行），请拆分后导入`,
    );
  }

  const rowErrors: string[] = [];
  const orderMap = new Map<string, ParsedOrderImport>();

  rows.forEach((rawRow, idx) => {
    const rowNo = idx + 2; // 1-based header + data row
    const orderNo = (rawRow.order_no ?? '').trim();
    const brandRaw = (rawRow.brand_code ?? '').trim();
    const kdModeRaw = (rawRow.kd_mode ?? '').trim().toUpperCase();
    const destCountry = (rawRow.dest_country ?? '').trim().toUpperCase();
    const destCountryName = (rawRow.dest_country_name ?? '').trim() || destCountry;
    const shippingLine = (rawRow.shipping_line ?? '').trim() || '海运干线';
    const vehicleModel = (rawRow.vehicle_model ?? '').trim() || 'KD 车型';
    const setQtyRaw = (rawRow.set_qty ?? '').trim();
    const setQty = setQtyRaw ? Number(setQtyRaw) : 30;
    const etdDate = (rawRow.etd_date ?? '').trim() || new Date().toISOString().slice(0, 10);

    const unitCode = (rawRow.unit_code ?? '').trim();
    const unitName = (rawRow.unit_name ?? '').trim();
    const partSummary = (rawRow.part_summary ?? '').trim() || unitName;
    const lengthMm = parsePositiveNum(rawRow.length_mm);
    const widthMm = parsePositiveNum(rawRow.width_mm);
    const heightMm = parsePositiveNum(rawRow.height_mm);
    const grossWeightKg = parsePositiveNum(rawRow.gross_weight_kg);
    const bearingRaw = (rawRow.bearing_level ?? '').trim().toUpperCase();

    if (!orderNo) rowErrors.push(`第 ${rowNo} 行：order_no（订单号）不能为空`);
    if (brandRaw !== 'GAC_AION' && brandRaw !== 'GAC_TRUMPCHI') {
      rowErrors.push(`第 ${rowNo} 行：brand_code 必须为 GAC_AION 或 GAC_TRUMPCHI`);
    } else if (!opts.isAdmin && !opts.allowedBrands.includes(brandRaw)) {
      throw new AppHttpError(
        403,
        'FORBIDDEN_BRAND',
        `第 ${rowNo} 行包含未授权品牌 ${brandRaw}，无权导入`,
      );
    }

    if (kdModeRaw !== 'DKD' && kdModeRaw !== 'SKD' && kdModeRaw !== 'CKD') {
      rowErrors.push(`第 ${rowNo} 行：kd_mode 必须为 DKD、SKD 或 CKD`);
    }
    if (!destCountry) rowErrors.push(`第 ${rowNo} 行：dest_country（目的国代码）不能为空`);
    if (!Number.isInteger(setQty) || setQty < 1 || setQty > 10000) {
      rowErrors.push(`第 ${rowNo} 行：set_qty（台套数）必须为 1~10000 的整数`);
    }
    if (!unitCode) rowErrors.push(`第 ${rowNo} 行：unit_code（托盘号）不能为空`);
    if (!unitName) rowErrors.push(`第 ${rowNo} 行：unit_name（托盘/货物名称）不能为空`);
    if (lengthMm === null || lengthMm < 100 || lengthMm > 15000) {
      rowErrors.push(`第 ${rowNo} 行：length_mm 必须在 100~15000 mm 之间`);
    }
    if (widthMm === null || widthMm < 100 || widthMm > 15000) {
      rowErrors.push(`第 ${rowNo} 行：width_mm 必须在 100~15000 mm 之间`);
    }
    if (heightMm === null || heightMm < 100 || heightMm > 15000) {
      rowErrors.push(`第 ${rowNo} 行：height_mm 必须在 100~15000 mm 之间`);
    }
    if (grossWeightKg === null || grossWeightKg < 0.1 || grossWeightKg > 30000) {
      rowErrors.push(`第 ${rowNo} 行：gross_weight_kg 必须在 0.1~30000 kg 之间`);
    }
    if (bearingRaw !== 'A' && bearingRaw !== 'B' && bearingRaw !== 'C' && bearingRaw !== 'D') {
      rowErrors.push(`第 ${rowNo} 行：bearing_level 必须为 A、B、C 或 D`);
    }

    const allowYaw90 = parseBoolCell(rawRow.allow_yaw_90, true);
    const allowSideLying = parseBoolCell(rawRow.allow_side_lying, false);
    const isHazmat = parseBoolCell(rawRow.is_hazmat, false);
    if (allowYaw90 === null || allowSideLying === null || isHazmat === null) {
      rowErrors.push(`第 ${rowNo} 行：布尔字段请填写 true/false、1/0 或 是/否`);
    }

    const hazmatClass = (rawRow.hazmat_class ?? '').trim() || undefined;

    if (
      orderNo &&
      (brandRaw === 'GAC_AION' || brandRaw === 'GAC_TRUMPCHI') &&
      (kdModeRaw === 'DKD' || kdModeRaw === 'SKD' || kdModeRaw === 'CKD') &&
      destCountry &&
      unitCode &&
      unitName &&
      lengthMm !== null &&
      widthMm !== null &&
      heightMm !== null &&
      grossWeightKg !== null &&
      (bearingRaw === 'A' || bearingRaw === 'B' || bearingRaw === 'C' || bearingRaw === 'D') &&
      allowYaw90 !== null &&
      allowSideLying !== null &&
      isHazmat !== null
    ) {
      const existingOrder = orderMap.get(orderNo);
      if (existingOrder && existingOrder.brandCode !== brandRaw) {
        rowErrors.push(`第 ${rowNo} 行：同一订单号 ${orderNo} 不能混用不同品牌（${existingOrder.brandCode} 与 ${brandRaw}）`);
        return;
      }
      const unit: ParsedUnitImport = {
        unitCode,
        unitName,
        partSummary,
        lengthMm: Math.round(lengthMm),
        widthMm: Math.round(widthMm),
        heightMm: Math.round(heightMm),
        grossWeightKg,
        bearingLevel: bearingRaw,
        allowYaw90,
        allowSideLying,
        isHazmat,
        hazmatClass: isHazmat ? hazmatClass ?? '9' : undefined,
      };
      if (existingOrder) {
        existingOrder.units.push(unit);
      } else {
        orderMap.set(orderNo, {
          orderNo,
          brandCode: brandRaw,
          kdMode: kdModeRaw,
          destCountry,
          destCountryName,
          shippingLine,
          vehicleModel,
          setQty,
          etdDate,
          units: [unit],
        });
      }
    }
  });

  if (rowErrors.length > 0) {
    throw new AppHttpError(400, 'CSV_VALIDATION_ERROR', `CSV 数据校验失败：${rowErrors[0]}`, {
      rowErrors: rowErrors.slice(0, 20),
    });
  }

  return Array.from(orderMap.values());
}
