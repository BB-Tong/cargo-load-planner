export type BrandCode = 'ALL' | 'GAC_AION' | 'GAC_TRUMPCHI';
export type KdMode = 'DKD' | 'SKD' | 'CKD';
export type BearingLevel = 'A' | 'B' | 'C' | 'D';
export type TriStateStatus = 'PASS' | 'TOLERATE' | 'FAIL';
export type StrategyCode = 'MAX_UTIL' | 'MIN_TEU' | 'BALANCED';
export type PlanStatus = 'CANDIDATE' | 'SELECTED' | 'UNSELECTED' | 'PARTIAL_VOID' | 'VOIDED';
export type OrderPlanStatus = 'UNPLANNED' | 'CANDIDATE' | 'SELECTED' | 'PARTIAL_VOID' | 'VOIDED';
export type ContainerStatus = 'WAIT_OP' | 'OPERATED' | 'VOIDED';
export type HazmatMixMode = 'ALLOW' | 'CONDITIONAL_DOOR' | 'FORBID';
export type RoleCode = 'LOAD_PLANNER' | 'PACK_ENG' | 'APPROVER' | 'OPERATOR' | 'BIZ_ADMIN';

export type ConcreteBrandCode = 'GAC_AION' | 'GAC_TRUMPCHI';
export type AppRoleCode = 'BIZ_ADMIN' | 'LOAD_PLANNER' | 'PACK_ENG' | 'OPERATOR';
export type NavPageId = 'orders' | 'workbench' | 'master' | 'integration' | 'admin';

export interface ContainerTypeSpec {
  code: string;
  name: string;
  teuFactor: number;
  innerLengthMm: number;
  innerWidthMm: number;
  innerHeightMm: number;
  doorWidthMm: number;
  doorHeightMm: number;
  volumeM3: number;
  tareWeightKg: number;
  maxPayloadKg: number;
  maxGrossVgmKg: number;
  unitLengthLoadKgPerM: number;
  targetLoadMinPct: number;
  targetLoadMaxPct: number;
  weightSegments: number;
  endMaxSharePct: number;
  cornerCastingMm: number;
  chassisAxleLimitPctWarn: number;
  version?: number;
}

export interface PartLoadingAttr {
  partNo: string;
  partName: string;
  brandCode: Exclude<BrandCode, 'ALL'>;
  kdMode: KdMode;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  netWeightKg: number;
  bearingLevel: BearingLevel;
  allowYaw90: boolean;
  allowSideLying: boolean;
  maxLoadOnTopKg?: number;
  loadPriority: number;
  isHazmat: boolean;
  hazmatClass?: string;
  unNumber?: string;
  version?: number;
}

export interface LoadingUnit {
  id: string;
  orderId: string;
  orderNo: string;
  unitCode: string;
  unitName: string;
  partSummary: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  grossWeightKg: number;
  bearingLevel: BearingLevel;
  bearingSource: 'DERIVED' | 'MANUAL';
  maxLoadOnTopKg?: number;
  allowYaw90: boolean;
  allowSideLying: boolean;
  loadPriority: number;
  isHazmat: boolean;
  hazmatClass?: string;
  unNumber?: string;
  isIrregular: boolean;
  planStatus: 'UNPLANNED' | 'PLANNED';
  currentPlanId?: string;
  currentContainerId?: string;
  version?: number;
}

export interface KdOrderItem {
  id: string;
  orderId: string;
  lineNo: string;
  partNo: string;
  partName: string;
  reqQty: number;
  packedQty: number;
  palletNo: string | null;
  loadingUnitId: string | null;
  withRackFlag: boolean;
  bearingLevel: BearingLevel;
  isHazmat: boolean;
  hazmatClass?: string;
  planStatus: 'UNPLANNED' | 'PLANNED';
}

export interface KdOrder {
  id: string;
  orderNo: string;
  orderBatchNo: string;
  prodBatchNo: string;
  shipBatchNo: string;
  brandCode: Exclude<BrandCode, 'ALL'>;
  kdMode: KdMode;
  destCountry: string;
  destCountryName: string;
  shippingLine: string;
  vehicleModel: string;
  setQty: number;
  etdDate: string;
  planStatus: OrderPlanStatus;
  version?: number;
}

export interface OceanDestRule {
  id: string;
  destCountry: string;
  destCountryName: string;
  shippingLine: string;
  containerCode: string;
  maxVgmOverrideKg: number | null;
  maxCogEccentricMm: number | null;
  allowCoLoad: boolean;
  allowAboveRack: boolean;
  ippcWoodNotice: string;
  version?: number;
}

export interface LoadingRuleConfig {
  flatFirst: boolean;
  stepStack: boolean;
  defaultGapMm: number;
  cogOffsetXMaxPct: number;
  cogOffsetYMaxPct: number;
  maxOverhangPct: number;
  noBigOnSmall: boolean;
  stackCompatMode: 'FREE' | 'SAME_FOOTPRINT';
  voidBraceWarnMm: number;
  highwayAxleMode: 'WARN' | 'HARD';
  hazmatMatrix: Record<string, Record<string, 'ok' | 'separate' | 'never'>>;
}

export interface RepackConfig {
  minSupportRatioPct: number;
  maxCenterOffsetPct: number;
  minCtnLoadPct: number;
  triggerFaceRatio: number;
  endWeightPassPct: number;
  endWeightTolPct: number;
  cogXPassPct: number;
  cogXTolPct: number;
  cogYPassPct: number;
  cogYTolPct: number;
  maxRepackRounds: number;
}

export interface LoadingStrategy {
  containerMode: 'SINGLE' | 'MIXED' | 'AUTO' | 'SPECIFIED';
  allowedContainerCodes: string[];
  targetMaxLoadPct: number;
  allowTailDowngrade: boolean;
  samePartGrouping: 'NONE' | 'VERTICAL' | 'FLAT';
  allowOrderMerge: boolean;
  hazmatMixMode: HazmatMixMode;
  kitCheck: boolean;
  kitBatchScope: 'ORDER' | 'PROD' | 'SHIP';
  crossPalletSupport: boolean;
  allowIrregularStack: boolean;
}

export interface PrecheckIssue {
  unitOrItemCode: string;
  orderNo: string;
  reason: string;
  severity: 'ERROR' | 'WARN';
}

export interface Placement3D {
  unitId: string;
  unitCode: string;
  unitName: string;
  partSummary: string;
  orderId: string;
  orderNo: string;
  loadStepNo: number;
  posXMm: number;
  posYMm: number;
  posZMm: number;
  sizeXMm: number;
  sizeYMm: number;
  sizeZMm: number;
  rotated90: boolean;
  layerNo: number;
  grossWeightKg: number;
  bearingLevel: BearingLevel;
  /** Pallet load-on-top rating preserved from the loading unit for support validation. */
  maxLoadOnTopKg?: number;
  isHazmat: boolean;
  hazmatClass?: string;
  pinned?: boolean;
  braceNote?: string;
}

/** Additive display metadata. Old producers/readers retain ruleName/action unchanged. */
export interface RuleTraceDiagnostic {
  containerSeq: number;
  containerCode: string;
  failures: Array<ContainerCheckReport['items'][number] & { actualValue?: unknown; thresholdValue?: unknown }>;
}
export interface RuleTraceParams {
  [key: string]: string | number | RuleTraceDiagnostic[];
}

export interface RuleTraceEvent {
  /** Stable display code; unknown codes fall back to legacy recognition. */
  traceCode?: string;
  params?: RuleTraceParams;
  seq: number;
  stepNo: number;
  ruleNo: number | null;
  ruleName: string;
  containerSeq?: number;
  action: string;
  result: 'OK' | 'TRIGGERED' | 'WARN';
}

export interface ContainerCheckReport {
  triState: TriStateStatus;
  cogXMm: number;
  cogYMm: number;
  cogZMm: number;
  cogXOffsetPct: number;
  cogYOffsetPct: number;
  segmentSharesPct: number[];
  maxEndSharePct: number;
  floorPeakKgPerM: number;
  dunnageEstKg: number;
  vgmWeightKg: number;
  vgmLimitKg: number;
  highwayAxleRatioPct: number;
  maxVoidGapMm: number;
  braceSuggestions: string[];
  items: Array<{
    code: string;
    label: string;
    actualText: string;
    thresholdText: string;
    status: TriStateStatus;
  }>;
}

export interface SolvedContainer {
  id: string;
  planId: string;
  orderId: string | null;
  orderNo: string;
  virtualCtnNo: string | null;
  containerSeq: number;
  containerCode: string;
  status: ContainerStatus;
  hasHazmat: boolean;
  unitCount: number;
  cargoWeightKg: number;
  volumeLoadPct: number;
  usedVolumeM3: number;
  placements: Placement3D[];
  checks: ContainerCheckReport;
}

export interface LoadingPlanCandidate {
  id: string;
  planNo: string;
  taskNo: string;
  orderIds: string[];
  orderNos: string[];
  candidateIdx: 1 | 2 | 3;
  strategyCode: StrategyCode;
  strategyLabel: string;
  isRecommended: boolean;
  vetoFlag: boolean;
  vetoReason?: string;
  planStatus: PlanStatus;
  brandCode: Exclude<BrandCode, 'ALL'>;
  kdMode: KdMode;
  destCountry: string;
  totalContainers: number;
  totalTeu: number;
  weightedLoadPct: number;
  minCtnLoadPct: number;
  totalCargoKg: number;
  unplacedCount: number;
  unplacedUnitIds: string[];
  containers: SolvedContainer[];
  ruleHits: RuleTraceEvent[];
  strategySnapshot: LoadingStrategy;
  createdAt: string;
  currentVersionNo?: number;
  version?: number;
}

export interface InboundLog {
  id: string;
  traceId: string;
  sourceSys: 'KDMS' | 'RND_KDBOM' | 'MOCK';
  bizType: 'KD_ORDER' | 'PALLET_INFO' | 'ACTUAL_SCAN' | 'PART_MASTER';
  orderNo: string;
  processStatus: 'PARSED' | 'RECEIVED' | 'FAILED';
  summary: string;
  receivedTime: string;
}

export interface EsbOutboundLog {
  id: string;
  traceId: string;
  bizType: 'PLAN_SELECTED' | 'PLAN_VOIDED' | 'ACTUAL_RECALC';
  bizRefNo: string;
  sendStatus: 'SUCCESS' | 'PENDING' | 'FAILED';
  summary: string;
  createTime: string;
}

export interface ActualLoadingRecord {
  id: string;
  virtualCtnNo: string;
  realCtnNo: string;
  containerCode: string;
  plannedLoadPct: number;
  actualLoadPct: number;
  diffReasonCode: 'MATCH' | 'SHORT_LOAD' | 'WRONG_LOAD' | 'SWAP';
  diffNote: string;
  recalcTime: string;
}

export interface AuthUser {
  userId: string;
  organizationId: string;
  username: string;
  displayName: string;
  role: AppRoleCode;
  allowedBrands: ConcreteBrandCode[];
  mustChangePassword: boolean;
}

export interface AdminUserItem {
  id: string;
  organizationId: string;
  username: string;
  displayName: string;
  role: AppRoleCode;
  allowedBrands: ConcreteBrandCode[];
  status: 'ACTIVE' | 'DISABLED';
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ThresholdBound {
  min: number;
  max: number;
  defaultValue: number;
}

export interface ThresholdBounds {
  maxPalletsPerSolve: ThresholdBound;
  solveTimeoutSec: ThresholdBound;
  maxCsvFileMb: ThresholdBound;
  maxCsvRows: ThresholdBound;
  maxPlanVersions: ThresholdBound;
}

export interface SystemThresholds {
  maxPalletsPerSolve: number;
  solveTimeoutSec: number;
  maxCsvFileMb: number;
  maxCsvRows: number;
  maxPlanVersions: number;
  version: number;
  updatedAt: string;
}

export interface PlanVersionSummary {
  id: string;
  planId: string;
  versionNo: number;
  changeType: 'INITIAL_SOLVE' | 'EDIT_3D' | 'REPACK' | 'ROLLBACK' | 'SELECT' | 'VOID';
  changeSummary: string;
  metrics: {
    totalContainers: number;
    totalTeu: number;
    weightedLoadPct: number;
    minCtnLoadPct: number;
    totalCargoKg: number;
    unplacedCount: number;
  };
  createdByName: string;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorUsername: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  summary: string;
  createdAt: string;
}
