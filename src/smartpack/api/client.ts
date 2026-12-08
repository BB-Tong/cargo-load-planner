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
};

export function translateApiError(
  code: string,
  status: number,
  fallbackMessage?: string,
  locale: Locale = getLocale(),
): string {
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
        translateApiError(code, res.status, json.error.message),
        json.error.details,
      );
    }
  } catch {
    // ignore JSON parse failure
  }
  return new ApiError(res.status, 'REQUEST_ERROR', translateApiError('REQUEST_ERROR', res.status));
}

async function tryRefreshSession(): Promise<boolean> {
  if (activeRefreshPromise) return activeRefreshPromise;
  activeRefreshPromise = (async () => {
    try {
      const res = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      activeRefreshPromise = null;
    }
  })();
  return activeRefreshPromise;
}

export async function requestJson<T>(
  path: string,
  init: Omit<RequestInit, 'body'> & { body?: unknown } = {},
): Promise<T> {
  const url = path.startsWith('/api/') ? path : `/api/v1${path}`;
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

  if (res.status === 401 && !isAuthEndpoint(url)) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      res = await doFetch();
    } else {
      const err = await parseErrorResponse(res);
      sessionExpiredHandler?.(err.message);
      throw err;
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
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
