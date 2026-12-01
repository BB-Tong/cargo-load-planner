import { solveBatch3Candidates } from './engine';
import type {
  ActualLoadingRecord,
  ContainerTypeSpec,
  EsbOutboundLog,
  InboundLog,
  KdOrder,
  KdOrderItem,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  OceanDestRule,
  PartLoadingAttr,
  RepackConfig,
} from './types';

export const SEED_CONTAINERS: ContainerTypeSpec[] = [
  {
    code: '20GP',
    name: '20尺标准干货柜 (20GP)',
    teuFactor: 1,
    innerLengthMm: 5898,
    innerWidthMm: 2352,
    innerHeightMm: 2393,
    doorWidthMm: 2340,
    doorHeightMm: 2280,
    volumeM3: 33.2,
    tareWeightKg: 2230,
    maxPayloadKg: 21770,
    maxGrossVgmKg: 24000,
    unitLengthLoadKgPerM: 4500,
    targetLoadMinPct: 75,
    targetLoadMaxPct: 95,
    weightSegments: 3,
    endMaxSharePct: 45,
    cornerCastingMm: 100,
    chassisAxleLimitPctWarn: 100,
  },
  {
    code: '40GP',
    name: '40尺标准干货柜 (40GP)',
    teuFactor: 2,
    innerLengthMm: 12032,
    innerWidthMm: 2352,
    innerHeightMm: 2393,
    doorWidthMm: 2340,
    doorHeightMm: 2280,
    volumeM3: 67.7,
    tareWeightKg: 3750,
    maxPayloadKg: 26730,
    maxGrossVgmKg: 30480,
    unitLengthLoadKgPerM: 4500,
    targetLoadMinPct: 78,
    targetLoadMaxPct: 95,
    weightSegments: 3,
    endMaxSharePct: 45,
    cornerCastingMm: 120,
    chassisAxleLimitPctWarn: 100,
  },
  {
    code: '40HQ',
    name: '40尺高柜 (40HQ)',
    teuFactor: 2,
    innerLengthMm: 12032,
    innerWidthMm: 2352,
    innerHeightMm: 2698,
    doorWidthMm: 2340,
    doorHeightMm: 2585,
    volumeM3: 76.3,
    tareWeightKg: 3940,
    maxPayloadKg: 26540,
    maxGrossVgmKg: 30480,
    unitLengthLoadKgPerM: 4500,
    targetLoadMinPct: 78,
    targetLoadMaxPct: 95,
    weightSegments: 3,
    endMaxSharePct: 45,
    cornerCastingMm: 120,
    chassisAxleLimitPctWarn: 100,
  },
  {
    code: '45HQ',
    name: '45尺超高加长柜 (45HQ)',
    teuFactor: 2.25,
    innerLengthMm: 13556,
    innerWidthMm: 2352,
    innerHeightMm: 2698,
    doorWidthMm: 2340,
    doorHeightMm: 2585,
    volumeM3: 86.0,
    tareWeightKg: 4800,
    maxPayloadKg: 25680,
    maxGrossVgmKg: 30480,
    unitLengthLoadKgPerM: 4200,
    targetLoadMinPct: 78,
    targetLoadMaxPct: 95,
    weightSegments: 3,
    endMaxSharePct: 45,
    cornerCastingMm: 140,
    chassisAxleLimitPctWarn: 100,
  },
];

export const SEED_OCEAN_RULES: OceanDestRule[] = [
  {
    id: 'or-th',
    destCountry: 'TH',
    destCountryName: '泰国 (林查班)',
    shippingLine: 'COSCO',
    containerCode: '*',
    maxVgmOverrideKg: 29500,
    maxCogEccentricMm: 600,
    allowCoLoad: false,
    allowAboveRack: true,
    ippcWoodNotice: '木质托盘须加盖 IPPC 熏蒸标识',
  },
  {
    id: 'or-it',
    destCountry: 'IT',
    destCountryName: '意大利 (热那亚)',
    shippingLine: 'MSC',
    containerCode: '*',
    maxVgmOverrideKg: 28000,
    maxCogEccentricMm: 500,
    allowCoLoad: false,
    allowAboveRack: true,
    ippcWoodNotice: '欧盟 ISPM-15 熏蒸木托合规查验',
  },
  {
    id: 'or-sa',
    destCountry: 'SA',
    destCountryName: '沙特 (吉达)',
    shippingLine: 'MAERSK',
    containerCode: '*',
    maxVgmOverrideKg: 29000,
    maxCogEccentricMm: 600,
    allowCoLoad: false,
    allowAboveRack: false,
    ippcWoodNotice: '高温航线建议箱内配置干燥剂并固定重货',
  },
  {
    id: 'or-kh',
    destCountry: 'KH',
    destCountryName: '柬埔寨 (西哈努克)',
    shippingLine: '*',
    containerCode: '*',
    maxVgmOverrideKg: 27500,
    maxCogEccentricMm: 650,
    allowCoLoad: true,
    allowAboveRack: true,
    ippcWoodNotice: '允许同船期尾柜拼柜及平架上方放件',
  },
];

export const SEED_LOADING_RULE: LoadingRuleConfig = {
  flatFirst: true,
  stepStack: false,
  defaultGapMm: 20,
  cogOffsetXMaxPct: 7,
  cogOffsetYMaxPct: 5,
  maxOverhangPct: 10,
  noBigOnSmall: true,
  stackCompatMode: 'FREE',
  voidBraceWarnMm: 150,
  highwayAxleMode: 'WARN',
  hazmatMatrix: {
    '9': { '3': 'never', '2.1': 'never', '8': 'separate', '9': 'ok' },
    '3': { '9': 'never', '5.1': 'separate', '3': 'ok' },
    '8': { '9': 'separate', '8': 'ok' },
  },
};

export const SEED_REPACK_CONFIG: RepackConfig = {
  minSupportRatioPct: 80,
  maxCenterOffsetPct: 20,
  minCtnLoadPct: 75,
  triggerFaceRatio: 0.3333,
  endWeightPassPct: 45,
  endWeightTolPct: 50,
  cogXPassPct: 5,
  cogXTolPct: 7,
  cogYPassPct: 3,
  cogYTolPct: 5,
  maxRepackRounds: 8,
};

export const SEED_PARTS: PartLoadingAttr[] = [
  {
    partNo: 'AE-BAT-901',
    partName: '弹匣电池模组箱 (9类危)',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    lengthMm: 1550,
    widthMm: 1120,
    heightMm: 950,
    netWeightKg: 1280,
    bearingLevel: 'A',
    allowYaw90: true,
    allowSideLying: false,
    maxLoadOnTopKg: 0,
    loadPriority: 90,
    isHazmat: true,
    hazmatClass: '9',
    unNumber: 'UN3480',
  },
  {
    partNo: 'AE-DRV-204',
    partName: '三合一电驱总成托',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    lengthMm: 1400,
    widthMm: 1100,
    heightMm: 980,
    netWeightKg: 1120,
    bearingLevel: 'A',
    allowYaw90: true,
    allowSideLying: false,
    maxLoadOnTopKg: 1600,
    loadPriority: 10,
    isHazmat: false,
  },
  {
    partNo: 'AE-CHASSIS-310',
    partName: '前后副车架与悬架托',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    lengthMm: 1600,
    widthMm: 1120,
    heightMm: 1020,
    netWeightKg: 940,
    bearingLevel: 'B',
    allowYaw90: true,
    allowSideLying: false,
    maxLoadOnTopKg: 1200,
    loadPriority: 20,
    isHazmat: false,
  },
  {
    partNo: 'AE-DOOR-412',
    partName: '四门钣金件周转木箱',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    lengthMm: 1450,
    widthMm: 1100,
    heightMm: 1080,
    netWeightKg: 580,
    bearingLevel: 'C',
    allowYaw90: true,
    allowSideLying: false,
    maxLoadOnTopKg: 800,
    loadPriority: 30,
    isHazmat: false,
  },
  {
    partNo: 'AE-TRIM-518',
    partName: '仪表台与前后保泡沫箱',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    lengthMm: 1380,
    widthMm: 1080,
    heightMm: 960,
    netWeightKg: 260,
    bearingLevel: 'D',
    allowYaw90: true,
    allowSideLying: false,
    maxLoadOnTopKg: 0,
    loadPriority: 50,
    isHazmat: false,
  },
  {
    partNo: 'TC-ENG-101',
    partName: '2.0T 发动机与变速箱托',
    brandCode: 'GAC_TRUMPCHI',
    kdMode: 'DKD',
    lengthMm: 1480,
    widthMm: 1120,
    heightMm: 1040,
    netWeightKg: 1350,
    bearingLevel: 'A',
    allowYaw90: true,
    allowSideLying: false,
    maxLoadOnTopKg: 1800,
    loadPriority: 10,
    isHazmat: false,
  },
  {
    partNo: 'TC-GLS-209',
    partName: '前挡风与天幕玻璃立箱',
    brandCode: 'GAC_TRUMPCHI',
    kdMode: 'CKD',
    lengthMm: 1520,
    widthMm: 1080,
    heightMm: 1120,
    netWeightKg: 490,
    bearingLevel: 'D',
    allowYaw90: true,
    allowSideLying: false,
    maxLoadOnTopKg: 0,
    loadPriority: 60,
    isHazmat: false,
  },
];

export const SEED_ORDERS: KdOrder[] = [
  {
    id: 'ord-aion-001',
    orderNo: 'KD-202611-AION-001',
    orderBatchNo: 'OB-202611-TH60',
    prodBatchNo: 'PB-AION-1101',
    shipBatchNo: 'SB-TH-202612A',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'TH',
    destCountryName: '泰国',
    shippingLine: 'COSCO',
    vehicleModel: 'AION Y Plus',
    setQty: 60,
    etdDate: '2026-12-18',
    planStatus: 'CANDIDATE',
  },
  {
    id: 'ord-aion-002',
    orderNo: 'KD-202611-AION-002',
    orderBatchNo: 'OB-202611-IT30',
    prodBatchNo: 'PB-AION-1102',
    shipBatchNo: 'SB-IT-202612B',
    brandCode: 'GAC_AION',
    kdMode: 'CKD',
    destCountry: 'IT',
    destCountryName: '意大利',
    shippingLine: 'MSC',
    vehicleModel: 'AION V',
    setQty: 30,
    etdDate: '2026-12-22',
    planStatus: 'UNPLANNED',
  },
  {
    id: 'ord-gs8-003',
    orderNo: 'KD-202611-GS8-003',
    orderBatchNo: 'OB-202611-SA30',
    prodBatchNo: 'PB-GS8-1105',
    shipBatchNo: 'SB-SA-202612C',
    brandCode: 'GAC_TRUMPCHI',
    kdMode: 'DKD',
    destCountry: 'SA',
    destCountryName: '沙特',
    shippingLine: 'MAERSK',
    vehicleModel: '传祺 GS8',
    setQty: 30,
    etdDate: '2026-12-25',
    planStatus: 'UNPLANNED',
  },
  {
    id: 'ord-emkoo-004',
    orderNo: 'KD-202611-EMKOO-004',
    orderBatchNo: 'OB-202611-KH30',
    prodBatchNo: 'PB-EMK-1109',
    shipBatchNo: 'SB-KH-202612C',
    brandCode: 'GAC_TRUMPCHI',
    kdMode: 'CKD',
    destCountry: 'KH',
    destCountryName: '柬埔寨',
    shippingLine: 'COSCO',
    vehicleModel: '传祺 影酷',
    setQty: 30,
    etdDate: '2026-12-25',
    planStatus: 'UNPLANNED',
  },
];

function buildOrderDataset(): { items: KdOrderItem[]; units: LoadingUnit[] } {
  const items: KdOrderItem[] = [];
  const units: LoadingUnit[] = [];

  const addUnit = (
    order: KdOrder,
    idx: number,
    spec: {
      unitName: string;
      partNo: string;
      partSummary: string;
      l: number;
      w: number;
      h: number;
      kg: number;
      bearing: 'A' | 'B' | 'C' | 'D';
      isHazmat?: boolean;
      hazClass?: string;
      unNumber?: string;
      qty?: number;
      irregular?: boolean;
    },
  ) => {
    const unitCode = `PLT-${order.orderNo.slice(-3)}-${String(idx).padStart(3, '0')}`;
    const unitId = `u-${order.id}-${idx}`;
    const itemId = `it-${order.id}-${idx}`;
    const qty = spec.qty ?? 10;

    units.push({
      id: unitId,
      orderId: order.id,
      orderNo: order.orderNo,
      unitCode,
      unitName: spec.unitName,
      partSummary: spec.partSummary,
      lengthMm: spec.l,
      widthMm: spec.w,
      heightMm: spec.h,
      grossWeightKg: spec.kg,
      bearingLevel: spec.bearing,
      bearingSource: 'DERIVED',
      allowYaw90: true,
      allowSideLying: false,
      loadPriority: spec.bearing === 'A' ? 10 : spec.bearing === 'B' ? 20 : spec.bearing === 'C' ? 30 : 40,
      isHazmat: Boolean(spec.isHazmat),
      hazmatClass: spec.hazClass,
      unNumber: spec.unNumber,
      isIrregular: Boolean(spec.irregular),
      planStatus: 'UNPLANNED',
    });

    items.push({
      id: itemId,
      orderId: order.id,
      lineNo: String(idx * 10),
      partNo: spec.partNo,
      partName: spec.unitName,
      reqQty: qty,
      packedQty: qty,
      palletNo: unitCode,
      loadingUnitId: unitId,
      withRackFlag: false,
      bearingLevel: spec.bearing,
      isHazmat: Boolean(spec.isHazmat),
      hazmatClass: spec.hazClass,
      planStatus: 'UNPLANNED',
    });
  };

  // Order 1: AION Y Plus (28 realistic pallets -> ~2x 40HQ + 1x 20GP/40GP)
  const o1 = SEED_ORDERS[0];
  let idx1 = 1;
  for (let i = 0; i < 6; i++)
    addUnit(o1, idx1++, {
      unitName: '三合一电驱总成托',
      partNo: 'AE-DRV-204',
      partSummary: '电驱总成 ×10台',
      l: 1450,
      w: 1100,
      h: 1050,
      kg: 1120,
      bearing: 'A',
    });
  for (let i = 0; i < 6; i++)
    addUnit(o1, idx1++, {
      unitName: '副车架与悬架总成托',
      partNo: 'AE-CHASSIS-310',
      partSummary: '前/后副车架 ×10套',
      l: 1550,
      w: 1120,
      h: 1020,
      kg: 920,
      bearing: 'B',
    });
  for (let i = 0; i < 6; i++)
    addUnit(o1, idx1++, {
      unitName: '四门钣金件周转木箱',
      partNo: 'AE-DOOR-412',
      partSummary: '左右前后门板 ×20片',
      l: 1450,
      w: 1100,
      h: 1080,
      kg: 580,
      bearing: 'C',
    });
  for (let i = 0; i < 6; i++)
    addUnit(o1, idx1++, {
      unitName: '仪表台与前后保泡沫箱',
      partNo: 'AE-TRIM-518',
      partSummary: '前后保险杠/仪表台 ×15套',
      l: 1380,
      w: 1080,
      h: 980,
      kg: 260,
      bearing: 'D',
    });
  for (let i = 0; i < 4; i++)
    addUnit(o1, idx1++, {
      unitName: '弹匣电池模组箱 (9类)',
      partNo: 'AE-BAT-901',
      partSummary: '动力电池模组 ×5组',
      l: 1550,
      w: 1100,
      h: 960,
      kg: 1260,
      bearing: 'A',
      isHazmat: true,
      hazClass: '9',
      unNumber: 'UN3480',
    });

  // Order 2: AION V (14 pallets)
  const o2 = SEED_ORDERS[1];
  let idx2 = 1;
  for (let i = 0; i < 4; i++)
    addUnit(o2, idx2++, { unitName: 'AION V 电驱底盘托', partNo: 'AV-DRV-101', partSummary: '电驱+副车架 ×8套', l: 1500, w: 1120, h: 1040, kg: 1060, bearing: 'A' });
  for (let i = 0; i < 5; i++)
    addUnit(o2, idx2++, { unitName: 'AION V 车身侧围钣金箱', partNo: 'AV-BDY-205', partSummary: '侧围冲压件 ×12片', l: 1480, w: 1100, h: 1060, kg: 640, bearing: 'C' });
  for (let i = 0; i < 5; i++)
    addUnit(o2, idx2++, { unitName: '全景天幕与灯具顶层箱', partNo: 'AV-GLS-308', partSummary: '天幕玻璃+前大灯 ×15套', l: 1420, w: 1080, h: 980, kg: 310, bearing: 'D' });

  // Order 3: GS8 (12 pallets)
  const o3 = SEED_ORDERS[2];
  let idx3 = 1;
  for (let i = 0; i < 4; i++)
    addUnit(o3, idx3++, { unitName: '2.0T 发动机总成托', partNo: 'TC-ENG-101', partSummary: '2.0T发动机 ×8台', l: 1480, w: 1120, h: 1040, kg: 1350, bearing: 'A' });
  for (let i = 0; i < 4; i++)
    addUnit(o3, idx3++, { unitName: 'GS8 变速箱与传动轴托', partNo: 'TC-TRN-108', partSummary: '8AT变速箱 ×8台', l: 1450, w: 1100, h: 1000, kg: 920, bearing: 'B' });
  for (let i = 0; i < 4; i++)
    addUnit(o3, idx3++, { unitName: 'GS8 内外饰大件箱', partNo: 'TC-INT-220', partSummary: '座椅骨架/地毯 ×15套', l: 1400, w: 1100, h: 1050, kg: 390, bearing: 'D' });

  // Order 4: EMKOO (8 packed + 3 missing pallet items -> demonstrates Kit Check blocking!)
  const o4 = SEED_ORDERS[3];
  let idx4 = 1;
  for (let i = 0; i < 4; i++)
    addUnit(o4, idx4++, { unitName: '影酷 底盘悬架托', partNo: 'EM-CHS-102', partSummary: '麦弗逊悬架 ×10套', l: 1460, w: 1100, h: 980, kg: 780, bearing: 'B' });
  for (let i = 0; i < 4; i++)
    addUnit(o4, idx4++, { unitName: '影酷 车门与翼子板箱', partNo: 'EM-PNL-204', partSummary: '冲压覆盖件 ×15件', l: 1420, w: 1080, h: 1020, kg: 460, bearing: 'C' });

  items.push(
    {
      id: `it-${o4.id}-miss-1`,
      orderId: o4.id,
      lineNo: '90',
      partNo: 'EM-RAD-501',
      partName: '散热器冷凝器模块 (待打托)',
      reqQty: 30,
      packedQty: 12,
      palletNo: null,
      loadingUnitId: null,
      withRackFlag: false,
      bearingLevel: 'C',
      isHazmat: false,
      planStatus: 'UNPLANNED',
    },
    {
      id: `it-${o4.id}-miss-2`,
      orderId: o4.id,
      lineNo: '100',
      partNo: 'EM-WIR-602',
      partName: '整车线束包 (未采集尺寸)',
      reqQty: 30,
      packedQty: 0,
      palletNo: null,
      loadingUnitId: null,
      withRackFlag: false,
      bearingLevel: 'D',
      isHazmat: false,
      planStatus: 'UNPLANNED',
    },
    {
      id: `it-${o4.id}-miss-3`,
      orderId: o4.id,
      lineNo: '110',
      partNo: 'EM-GLS-703',
      partName: '前风挡夹层玻璃 (待装木箱)',
      reqQty: 30,
      packedQty: 0,
      palletNo: null,
      loadingUnitId: null,
      withRackFlag: false,
      bearingLevel: 'D',
      isHazmat: false,
      planStatus: 'UNPLANNED',
    },
  );

  return { items, units };
}

export const DEFAULT_STRATEGY: LoadingStrategy = {
  containerMode: 'MIXED',
  allowedContainerCodes: ['40HQ', '40GP', '20GP'],
  targetMaxLoadPct: 92,
  allowTailDowngrade: true,
  samePartGrouping: 'FLAT',
  allowOrderMerge: false,
  hazmatMixMode: 'CONDITIONAL_DOOR',
  kitCheck: true,
  kitBatchScope: 'ORDER',
  crossPalletSupport: true,
  allowIrregularStack: false,
};

export function createInitialSeedState(): {
  orders: KdOrder[];
  items: KdOrderItem[];
  units: LoadingUnit[];
  plans: LoadingPlanCandidate[];
  inboundLogs: InboundLog[];
  outboundLogs: EsbOutboundLog[];
  actualRecords: ActualLoadingRecord[];
} {
  const { items, units } = buildOrderDataset();
  const order1 = SEED_ORDERS[0];
  const order1Units = units.filter((u) => u.orderId === order1.id);

  const initialPlans = solveBatch3Candidates({
    taskNo: 'TASK-20261128-001',
    orders: [order1],
    units: order1Units,
    containers: SEED_CONTAINERS,
    strategy: DEFAULT_STRATEGY,
    rule: SEED_LOADING_RULE,
    repack: SEED_REPACK_CONFIG,
    destRules: SEED_OCEAN_RULES,
  });

  const inboundLogs: InboundLog[] = [
    {
      id: 'in-1',
      traceId: 'ESB-KDMS-20261128-0081',
      sourceSys: 'KDMS',
      bizType: 'KD_ORDER',
      orderNo: 'KD-202611-AION-001',
      processStatus: 'PARSED',
      summary: 'AION Y Plus SKD 60台订单及 28 托PDA采集数据入库成功',
      receivedTime: '2026-11-28 09:12:04',
    },
    {
      id: 'in-2',
      traceId: 'ESB-RND-20261128-0076',
      sourceSys: 'RND_KDBOM',
      bizType: 'PART_MASTER',
      orderNo: 'ALL',
      processStatus: 'PARSED',
      summary: 'KD-BOM 增量同步 7 项核心零件长宽高净重与危规主数据',
      receivedTime: '2026-11-28 08:30:00',
    },
    {
      id: 'in-3',
      traceId: 'ESB-KDMS-20261128-0092',
      sourceSys: 'KDMS',
      bizType: 'PALLET_INFO',
      orderNo: 'KD-202611-EMKOO-004',
      processStatus: 'RECEIVED',
      summary: '影酷 CKD 批次同步 8 托，尚有 3 条明细未完成打托',
      receivedTime: '2026-11-28 10:45:19',
    },
  ];

  const outboundLogs: EsbOutboundLog[] = [
    {
      id: 'out-1',
      traceId: 'ESB-OUT-20261127-019',
      bizType: 'PLAN_SELECTED',
      bizRefNo: 'SP-HIST-202611-01',
      sendStatus: 'SUCCESS',
      summary: '已推送 3 个虚拟柜分配及装箱步骤摘要至 KDMS',
      createTime: '2026-11-27 17:40:12',
    },
  ];

  const actualRecords: ActualLoadingRecord[] = [
    {
      id: 'act-1',
      virtualCtnNo: 'VCTN-261127-01',
      realCtnNo: 'CSLU6428910',
      containerCode: '40HQ',
      plannedLoadPct: 86.4,
      actualLoadPct: 85.1,
      diffReasonCode: 'SWAP',
      diffNote: '现场第14/15托顺延换位，同口径重算满载率偏差 -1.3pp',
      recalcTime: '2026-11-27 21:15:00',
    },
  ];

  return {
    orders: SEED_ORDERS,
    items,
    units,
    plans: initialPlans,
    inboundLogs,
    outboundLogs,
    actualRecords,
  };
}
