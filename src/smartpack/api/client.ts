import { getLocale, t, type Locale, type MessageKey } from '../../i18n';
import type {
  ActualLoadingRecord,
  AdminUserItem,
  AppRoleCode,
  AuditLogEntry,
  AuthUser,
  ConcreteBrandCode,
  ContainerTypeSpec,
  EsbOutboundLog,
  InboundLog,
  KdMode,
  KdOrder,
  KdOrderItem,
  LoadingPlanCandidate,
  LoadingRuleConfig,
  LoadingStrategy,
  LoadingUnit,
  OceanDestRule,
  PartLoadingAttr,
  PlanVersionSummary,
  RepackConfig,
  SolvedContainer,
  SystemThresholds,
  ThresholdBounds,
} from '../types';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const API_ERROR_KEY_MAP: Partial<Record<string, MessageKey>> = {
  INVALID_CREDENTIALS: 'sp.api.err.INVALID_CREDENTIALS',
  UNAUTHORIZED: 'sp.api.err.UNAUTHORIZED',
  TOKEN_INVALID: 'sp.api.err.TOKEN_INVALID',
  REFRESH_MISSING: 'sp.api.err.REFRESH_MISSING',
  REFRESH_INVALID: 'sp.api.err.REFRESH_INVALID',
  REFRESH_EXPIRED: 'sp.api.err.REFRESH_EXPIRED',
  USER_DISABLED_OR_MISSING: 'sp.api.err.USER_DISABLED_OR_MISSING',
  PASSWORD_CHANGE_REQUIRED: 'sp.api.err.PASSWORD_CHANGE_REQUIRED',
  SAME_PASSWORD: 'sp.api.err.SAME_PASSWORD',
  CURRENT_PASSWORD_WRONG: 'sp.api.err.CURRENT_PASSWORD_WRONG',
  FORBIDDEN: 'sp.api.err.FORBIDDEN',
  FORBIDDEN_BRAND: 'sp.api.err.FORBIDDEN_BRAND',
  VALIDATION_ERROR: 'sp.api.err.VALIDATION_ERROR',
  OPTIMISTIC_LOCK_CONFLICT: 'sp.api.err.OPTIMISTIC_LOCK_CONFLICT',
  PLAN_LOCKED: 'sp.api.err.PLAN_LOCKED',
  SOLVE_TIMEOUT: 'sp.api.err.SOLVE_TIMEOUT',
  TOO_MANY_REQUESTS: 'sp.api.err.TOO_MANY_REQUESTS',
  FST_ERR_RATE_LIMIT: 'sp.api.err.TOO_MANY_REQUESTS',
  NETWORK_ERROR: 'sp.api.err.NETWORK_ERROR',
  INTERNAL_ERROR: 'sp.api.err.INTERNAL_ERROR',
  ORDER_ALREADY_SELECTED: 'sp.api.err.ORDER_ALREADY_SELECTED',
  HARD_CONSTRAINT_FAILED: 'sp.api.err.HARD_CONSTRAINT_FAILED',
  ORDER_BRAND_CHANGE_FORBIDDEN: 'sp.api.err.ORDER_BRAND_CHANGE_FORBIDDEN',
  ORDER_NOT_FOUND: 'sp.api.err.ORDER_NOT_FOUND',
  PART_NOT_FOUND: 'sp.api.err.PART_NOT_FOUND',
  UNIT_NOT_FOUND: 'sp.api.err.UNIT_NOT_FOUND',
  PLAN_NOT_FOUND: 'sp.api.err.PLAN_NOT_FOUND',
  CONTAINER_NOT_FOUND: 'sp.api.err.CONTAINER_NOT_FOUND',
  CONTAINER_VOIDED: 'sp.api.err.CONTAINER_VOIDED',
  INVALID_CONTAINER_CODE: 'sp.api.err.INVALID_CONTAINER_CODE',
  INVALID_CONTAINER_STATUS: 'sp.api.err.INVALID_CONTAINER_STATUS',
  INVALID_PLACEMENT_COORDINATES: 'sp.api.err.INVALID_PLACEMENT_COORDINATES',
  INVALID_PLAN_STATUS: 'sp.api.err.INVALID_PLAN_STATUS',
  INVALID_USER_ID: 'sp.api.err.INVALID_USER_ID',
  INVALID_VERSION_NO: 'sp.api.err.INVALID_VERSION_NO',
  MIXED_BRAND_BATCH_FORBIDDEN: 'sp.api.err.MIXED_BRAND_BATCH_FORBIDDEN',
  MISSING_RULE_CONFIG: 'sp.api.err.MISSING_RULE_CONFIG',
  OCEAN_RULE_NOT_FOUND: 'sp.api.err.OCEAN_RULE_NOT_FOUND',
  RULES_NOT_FOUND: 'sp.api.err.RULES_NOT_FOUND',
  PLAN_SELECTED: 'sp.api.err.PLAN_SELECTED',
  PRECHECK_FAILED: 'sp.api.err.PRECHECK_FAILED',
  SOLVE_ALREADY_RUNNING: 'sp.api.err.SOLVE_ALREADY_RUNNING',
  PHYSICAL_VALIDATION_FAILED: 'sp.api.err.PHYSICAL_VALIDATION_FAILED',
  CSV_EMPTY: 'sp.api.err.CSV_EMPTY',
  CSV_FILE_REQUIRED: 'sp.api.err.CSV_FILE_REQUIRED',
  CSV_MISSING_COLUMNS: 'sp.api.err.CSV_MISSING_COLUMNS',
  CSV_VALIDATION_ERROR: 'sp.api.err.CSV_VALIDATION_ERROR',
  EMPTY_CONTAINER: 'sp.api.err.EMPTY_CONTAINER',
  EMPTY_ACTIVE_CONTAINER: 'sp.api.err.EMPTY_ACTIVE_CONTAINER',
  USER_NOT_FOUND: 'sp.api.err.USER_NOT_FOUND',
  VERSION_NOT_FOUND: 'sp.api.err.VERSION_NOT_FOUND',
  WORKER_SOLVE_FAILED: 'sp.api.err.WORKER_SOLVE_FAILED',
};

const CHECK_CODE_KEY_MAP: Record<string, MessageKey> = {
  VGM: 'sp.check.VGM',
  PAYLOAD: 'sp.check.PAYLOAD',
  FLOOR_LOAD: 'sp.check.FLOOR_LOAD',
  COG_ECCENTRIC: 'sp.check.COG_ECCENTRIC',
  CO_LOAD: 'sp.check.CO_LOAD',
  HAZMAT: 'sp.check.HAZMAT',
  AXLE: 'sp.check.AXLE',
};

function sanitizeDetailText(value: unknown, locale: Locale): string {
  if (typeof value !== 'string') return '';
  if (locale === 'zh') return value.trim();
  return value
    .replace(/[\u4e00-\u9fff\u3001-\u3003\u3008-\u3011\uff08\uff09\uff1a\uff1b\uff0c]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractOrderPlanRefs(fallbackMessage?: string, details?: unknown): string[] {
  const refs = new Set<string>();
  if (details && typeof details === 'object') {
    const d = details as { planNo?: unknown; orderNos?: unknown };
    if (typeof d.planNo === 'string' && d.planNo.trim()) {
      refs.add(d.planNo.trim());
    }
    if (Array.isArray(d.orderNos)) {
      for (const item of d.orderNos) {
        if (typeof item === 'string' && item.trim()) refs.add(item.trim());
      }
    }
  }
  if (fallbackMessage) {
    const matches = fallbackMessage.match(/[A-Za-z0-9]+(?:[-_/][A-Za-z0-9]+)+|\b[A-Z]{2,}[A-Z0-9_-]*\b/g);
    if (matches) {
      for (const token of matches) refs.add(token);
    }
  }
  return Array.from(refs);
}

function formatHardConstraintError(
  fallbackMessage: string | undefined,
  locale: Locale,
  details?: unknown,
): string {
  if (details && typeof details === 'object') {
    const d = details as {
      containerSeq?: unknown;
      containerCode?: unknown;
      failures?: Array<{
        code?: unknown;
        label?: unknown;
        actualText?: unknown;
        thresholdText?: unknown;
      }>;
    };
    const failures = Array.isArray(d.failures) ? d.failures : [];
    const containerCode = typeof d.containerCode === 'string' ? d.containerCode.trim() : '';
    const sep = locale === 'zh' ? '\uff1b' : '; ';
    const reasons = failures
      .map((f) => {
        const codeStr = typeof f.code === 'string' ? f.code : '';
        const mappedKey = CHECK_CODE_KEY_MAP[codeStr];
        const cleanLabel = sanitizeDetailText(f.label, locale);
        const label = mappedKey
          ? t(mappedKey, undefined, locale)
          : cleanLabel || t('sp.check.UNKNOWN', undefined, locale);
        const actual = sanitizeDetailText(f.actualText, locale) || 'FAIL';
        const limit = sanitizeDetailText(f.thresholdText, locale);
        return limit
          ? t('sp.api.err.constraintReason', { label, actual, limit }, locale)
          : t('sp.api.err.constraintReasonNoLimit', { label, actual }, locale);
      })
      .join(sep);

    if (typeof d.containerSeq === 'number' && reasons) {
      return t(
        'sp.api.err.HARD_CONSTRAINT_FAILED_DETAIL',
        { seq: d.containerSeq, containerCode: containerCode || '-', reasons },
        locale,
      );
    }
    if (containerCode && reasons) {
      return t(
        'sp.api.err.HARD_CONSTRAINT_FAILED_NO_SEQ',
        { containerCode, reasons },
        locale,
      );
    }
  }
  const cleanFallback = sanitizeDetailText(fallbackMessage, locale);
  if (cleanFallback && (!/[\u4e00-\u9fff]/.test(cleanFallback))) {
    return `${t('sp.api.err.HARD_CONSTRAINT_FAILED', undefined, locale)}: ${cleanFallback}`;
  }
  return t('sp.api.err.HARD_CONSTRAINT_FAILED', undefined, locale);
}

export function translateApiError(
  code: string,
  status: number,
  fallbackMessage?: string,
  locale: Locale = getLocale(),
  details?: unknown,
): string {
  if (code === 'ORDER_ALREADY_SELECTED') {
    const refs = extractOrderPlanRefs(fallbackMessage, details);
    if (refs.length > 0) {
      return t('sp.api.err.ORDER_ALREADY_SELECTED_DETAIL', { refs: refs.join(', ') }, locale);
    }
    return t('sp.api.err.ORDER_ALREADY_SELECTED', undefined, locale);
  }
  if (code === 'HARD_CONSTRAINT_FAILED') {
    return formatHardConstraintError(fallbackMessage, locale, details);
  }
  const key = API_ERROR_KEY_MAP[code];
  if (key) {
    return t(key, undefined, locale);
  }
  if (status === 429) {
    return t('sp.api.err.TOO_MANY_REQUESTS', undefined, locale);
  }
  if (fallbackMessage && fallbackMessage.trim()) {
    return fallbackMessage;
  }
  return t('sp.api.err.REQUEST_ERROR', { status }, locale);
}

let sessionExpiredHandler: ((message: string) => void) | null = null;
let activeRefreshPromise: Promise<boolean> | null = null;
let activeRefreshEpoch = 0;
let apiSessionEpoch = 0;

export function getApiSessionEpoch(): number {
  return apiSessionEpoch;
}

export function bumpApiSessionEpoch(): number {
  apiSessionEpoch += 1;
  activeRefreshPromise = null;
  activeRefreshEpoch = 0;
  return apiSessionEpoch;
}

export function setSessionExpiredHandler(fn: (message: string) => void): void {
  sessionExpiredHandler = fn;
}

function isAuthEndpoint(path: string): boolean {
  return (
    path.includes('/auth/login') ||
    path.includes('/auth/refresh') ||
    path.includes('/auth/logout')
  );
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  try {
    const json = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
    if (json?.error) {
      const code = json.error.code ?? 'REQUEST_ERROR';
      return new ApiError(
        res.status,
        code,
        translateApiError(code, res.status, json.error.message, getLocale(), json.error.details),
        json.error.details,
      );
    }
  } catch {
    // ignore JSON parse failure
  }
  return new ApiError(res.status, 'REQUEST_ERROR', translateApiError('REQUEST_ERROR', res.status));
}

async function tryRefreshSession(expectedEpoch: number): Promise<boolean> {
  if (activeRefreshPromise && activeRefreshEpoch === expectedEpoch) {
    return activeRefreshPromise;
  }
  let pending!: Promise<boolean>;
  pending = (async () => {
    try {
      const res = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      return res.ok && apiSessionEpoch === expectedEpoch;
    } catch {
      return false;
    } finally {
      if (activeRefreshPromise === pending) {
        activeRefreshPromise = null;
        activeRefreshEpoch = 0;
      }
    }
  })();
  activeRefreshPromise = pending;
  activeRefreshEpoch = expectedEpoch;
  return pending;
}

export async function requestJson<T>(
  path: string,
  init: Omit<RequestInit, 'body'> & { body?: unknown } = {},
): Promise<T> {
  const url = path.startsWith('/api/') ? path : `/api/v1${path}`;
  const reqSessionEpoch = apiSessionEpoch;
  const isSessionScoped = !isAuthEndpoint(url);
  if (url.includes('/auth/logout')) {
    bumpApiSessionEpoch();
  }
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const headers = new Headers(init.headers);
  let body: BodyInit | undefined;

  if (init.body !== undefined) {
    if (isFormData) {
      body = init.body as FormData;
    } else if (typeof init.body === 'string') {
      body = init.body;
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    } else {
      body = JSON.stringify(init.body);
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    }
  }

  const doFetch = () =>
    fetch(url, {
      ...init,
      headers,
      body,
      credentials: 'include',
    });

  let res: Response;
  try {
    res = await doFetch();
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', translateApiError('NETWORK_ERROR', 0));
  }

  if (isSessionScoped && apiSessionEpoch !== reqSessionEpoch) {
    throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
  }

  if (res.status === 401 && !isAuthEndpoint(url)) {
    const refreshed = await tryRefreshSession(reqSessionEpoch);
    if (apiSessionEpoch !== reqSessionEpoch) {
      throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
    }
    if (refreshed) {
      try {
        res = await doFetch();
      } catch {
        throw new ApiError(0, 'NETWORK_ERROR', translateApiError('NETWORK_ERROR', 0));
      }
      if (apiSessionEpoch !== reqSessionEpoch) {
        throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
      }
    } else {
      const err = await parseErrorResponse(res);
      if (apiSessionEpoch === reqSessionEpoch) {
        sessionExpiredHandler?.(err.message);
      }
      throw err;
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (url.includes('/auth/login')) {
    bumpApiSessionEpoch();
  }

  if (isSessionScoped && apiSessionEpoch !== reqSessionEpoch) {
    throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const data = (await res.json()) as T;
  if (isSessionScoped && apiSessionEpoch !== reqSessionEpoch) {
    throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
  }
  return data;
}

export const authApi = {
  login: (payload: { username: string; password: string; orgCode?: string }) =>
    requestJson<{ user: AuthUser }>('/auth/login', { method: 'POST', body: payload }),
  refresh: () => requestJson<{ user: AuthUser }>('/auth/refresh', { method: 'POST' }),
  logout: () => requestJson<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  me: () => requestJson<{ user: AuthUser }>('/auth/me'),
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    requestJson<{ ok: boolean; user: AuthUser }>('/auth/change-password', {
      method: 'POST',
      body: payload,
    }),
};

export const adminApi = {
  listUsers: () => requestJson<{ users: AdminUserItem[] }>('/admin/users'),
  createUser: (payload: {
    username: string;
    displayName: string;
    password: string;
    role: AppRoleCode;
    allowedBrands: ConcreteBrandCode[];
  }) => requestJson<{ user: AdminUserItem }>('/admin/users', { method: 'POST', body: payload }),
  updateUser: (
    id: string,
    payload: {
      displayName?: string;
      role?: AppRoleCode;
      allowedBrands?: ConcreteBrandCode[];
      status?: 'ACTIVE' | 'DISABLED';
      expectedVersion: number;
    },
  ) => requestJson<{ user: AdminUserItem }>(`/admin/users/${id}`, { method: 'PATCH', body: payload }),
  resetPassword: (id: string, newPassword: string) =>
    requestJson<{ ok: boolean; user: AdminUserItem }>(`/admin/users/${id}/reset-password`, {
      method: 'POST',
      body: { newPassword },
    }),
  getThresholds: () =>
    requestJson<{ thresholds: SystemThresholds; bounds: ThresholdBounds }>('/admin/thresholds'),
  updateThresholds: (payload: Omit<SystemThresholds, 'version' | 'updatedAt'> & { expectedVersion: number }) =>
    requestJson<{ thresholds: SystemThresholds; bounds: ThresholdBounds }>('/admin/thresholds', {
      method: 'PUT',
      body: payload,
    }),
  seedDemo: () =>
    requestJson<{ ok: boolean; summary: { insertedOrders: number; insertedUnits: number; insertedPlans: number } }>(
      '/admin/seed-demo',
      { method: 'POST' },
    ),
  listAuditLogs: (limit = 50) =>
    requestJson<{ logs: AuditLogEntry[] }>(`/admin/audit-logs?limit=${limit}`),
};

export const masterApi = {
  getAll: () =>
    requestJson<{
      containers: ContainerTypeSpec[];
      parts: PartLoadingAttr[];
      oceanRules: OceanDestRule[];
      loadingRule: LoadingRuleConfig;
      repackConfig: RepackConfig;
      ruleConfigVersion: number;
      thresholds: SystemThresholds | null;
    }>('/master-data'),
  updateContainer: (code: string, patch: Partial<ContainerTypeSpec> & { expectedVersion: number }) =>
    requestJson<{ container: ContainerTypeSpec }>(`/master-data/containers/${encodeURIComponent(code)}`, {
      method: 'PUT',
      body: patch,
    }),
  createPart: (part: PartLoadingAttr) =>
    requestJson<{ part: PartLoadingAttr }>('/master-data/parts', { method: 'POST', body: part }),
  updatePart: (partNo: string, patch: Partial<PartLoadingAttr> & { expectedVersion: number }) =>
    requestJson<{ part: PartLoadingAttr }>(`/master-data/parts/${encodeURIComponent(partNo)}`, {
      method: 'PUT',
      body: patch,
    }),
  updateRules: (payload: {
    loadingRule?: Partial<LoadingRuleConfig>;
    repackConfig?: Partial<RepackConfig>;
    expectedVersion: number;
  }) =>
    requestJson<{
      loadingRule: LoadingRuleConfig;
      repackConfig: RepackConfig;
      ruleConfigVersion: number;
    }>('/master-data/rules', { method: 'PUT', body: payload }),
  createOceanRule: (rule: Omit<OceanDestRule, 'id' | 'version'>) =>
    requestJson<{ oceanRule: OceanDestRule }>('/master-data/ocean-rules', { method: 'POST', body: rule }),
  updateOceanRule: (id: string, patch: Partial<OceanDestRule> & { expectedVersion: number }) =>
    requestJson<{ oceanRule: OceanDestRule }>(`/master-data/ocean-rules/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: patch,
    }),
};

export const ordersApi = {
  list: (brandCode?: string) =>
    requestJson<{ orders: KdOrder[]; items: KdOrderItem[]; units: LoadingUnit[] }>(
      brandCode && brandCode !== 'ALL' ? `/orders?brandCode=${encodeURIComponent(brandCode)}` : '/orders',
    ),
  create: (payload: {
    orderNo: string;
    orderBatchNo?: string;
    prodBatchNo?: string;
    shipBatchNo?: string;
    brandCode: ConcreteBrandCode;
    kdMode: KdMode;
    destCountry: string;
    destCountryName?: string;
    shippingLine?: string;
    vehicleModel: string;
    setQty: number;
    etdDate: string;
  }) =>
    requestJson<{ order: KdOrder; units: LoadingUnit[]; items: KdOrderItem[] }>('/orders', {
      method: 'POST',
      body: payload,
    }),
  update: (id: string, payload: Partial<KdOrder> & { expectedVersion: number }) =>
    requestJson<{ order: KdOrder }>(`/orders/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: payload,
    }),
  createUnit: (
    orderId: string,
    payload: Omit<LoadingUnit, 'id' | 'orderId' | 'orderNo' | 'planStatus' | 'version' | 'currentPlanId' | 'currentContainerId'>,
  ) =>
    requestJson<{ unit: LoadingUnit; item: KdOrderItem }>(
      `/orders/${encodeURIComponent(orderId)}/units`,
      { method: 'POST', body: payload },
    ),
  updateUnit: (unitId: string, payload: Partial<LoadingUnit> & { expectedVersion: number }) =>
    requestJson<{ unit: LoadingUnit }>(`/units/${encodeURIComponent(unitId)}`, {
      method: 'PUT',
      body: payload,
    }),
  importCsv: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return requestJson<{ importedOrders: number; importedUnits: number; orderNos: string[] }>(
      '/orders/import-csv',
      { method: 'POST', body: fd },
    );
  },
  templateUrl: () => '/api/v1/orders/import-template',
};

export const plansApi = {
  list: (brandCode?: string) =>
    requestJson<{ plans: LoadingPlanCandidate[] }>(
      brandCode && brandCode !== 'ALL' ? `/plans?brandCode=${encodeURIComponent(brandCode)}` : '/plans',
    ),
  solve: (payload: { orderIds: string[]; unitIds?: string[]; strategy: LoadingStrategy }) =>
    requestJson<{ taskNo: string; plans: LoadingPlanCandidate[] }>('/plans/solve', {
      method: 'POST',
      body: payload,
    }),
  saveDraft: (
    planId: string,
    payload: { containers: SolvedContainer[]; changeSummary?: string; expectedVersion: number },
  ) =>
    requestJson<{ plan: LoadingPlanCandidate }>(`/plans/${encodeURIComponent(planId)}/draft`, {
      method: 'PUT',
      body: payload,
    }),
  repackContainer: (
    planId: string,
    payload: { containerId: string; containerCode?: string; unitIds: string[]; expectedVersion: number },
  ) =>
    requestJson<{ plan: LoadingPlanCandidate }>(
      `/plans/${encodeURIComponent(planId)}/repack-container`,
      { method: 'POST', body: payload },
    ),
  repackOrder: (planId: string, expectedVersion: number) =>
    requestJson<{ plan: LoadingPlanCandidate }>(
      `/plans/${encodeURIComponent(planId)}/repack-order`,
      { method: 'POST', body: { expectedVersion } },
    ),
  listVersions: (planId: string) =>
    requestJson<{ versions: PlanVersionSummary[] }>(`/plans/${encodeURIComponent(planId)}/versions`),
  rollbackVersion: (planId: string, versionNo: number, expectedVersion: number) =>
    requestJson<{ plan: LoadingPlanCandidate }>(
      `/plans/${encodeURIComponent(planId)}/versions/${versionNo}/rollback`,
      { method: 'POST', body: { expectedVersion } },
    ),
  select: (planId: string, expectedVersion: number) =>
    requestJson<{ plan: LoadingPlanCandidate }>(`/plans/${encodeURIComponent(planId)}/select`, {
      method: 'POST',
      body: { expectedVersion },
    }),
  voidOrderPlans: (orderId: string) =>
    requestJson<{ ok: boolean }>(`/orders/${encodeURIComponent(orderId)}/void-plans`, {
      method: 'POST',
    }),
  voidContainers: (planId: string, containerIds: string[], expectedVersion: number) =>
    requestJson<{ plan: LoadingPlanCandidate }>(
      `/plans/${encodeURIComponent(planId)}/void-containers`,
      { method: 'POST', body: { containerIds, expectedVersion } },
    ),
  stepsCsvUrl: (planId: string, containerId: string) =>
    `/api/v1/plans/${encodeURIComponent(planId)}/containers/${encodeURIComponent(containerId)}/steps.csv`,
};

export const integrationApi = {
  overview: (brandCode?: string) =>
    requestJson<{
      inboundLogs: InboundLog[];
      outboundLogs: EsbOutboundLog[];
      actualRecords: ActualLoadingRecord[];
    }>(
      brandCode && brandCode !== 'ALL'
        ? `/integration/overview?brandCode=${encodeURIComponent(brandCode)}`
        : '/integration/overview',
    ),
  mockOrder: (brandCode?: ConcreteBrandCode) =>
    requestJson<{ orderId: string; orderNo: string; unitCount: number; traceId: string }>(
      '/integration/mock-order',
      { method: 'POST', body: brandCode ? { brandCode } : {} },
    ),
  createActualRecord: (
    payload:
      | { mode: 'mock_recalc'; brandCode?: ConcreteBrandCode }
      | {
          mode?: 'manual';
          brandCode: ConcreteBrandCode;
          virtualCtnNo: string;
          realCtnNo: string;
          containerCode: string;
          plannedLoadPct: number;
          actualLoadPct: number;
          diffReasonCode: ActualLoadingRecord['diffReasonCode'];
          diffNote: string;
        },
  ) =>
    requestJson<{ record: ActualLoadingRecord }>('/integration/actual-records', {
      method: 'POST',
      body: payload,
    }),
};
