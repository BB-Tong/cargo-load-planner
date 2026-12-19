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
  REFRESH_CONFLICT: 'sp.api.err.REFRESH_CONFLICT',
  SESSION_IDENTITY_MISMATCH: 'sp.api.err.SESSION_IDENTITY_MISMATCH',
  PAGE_SESSION_REQUIRED: 'sp.api.err.PAGE_SESSION_REQUIRED',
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
  CSV_FILE_TOO_LARGE: 'sp.api.err.CSV_FILE_TOO_LARGE',
  CSV_MISSING_COLUMNS: 'sp.api.err.CSV_MISSING_COLUMNS',
  CSV_ROWS_EXCEEDED: 'sp.api.err.CSV_ROWS_EXCEEDED',
  CSV_VALIDATION_ERROR: 'sp.api.err.CSV_VALIDATION_ERROR',
  PALLET_LIMIT_EXCEEDED: 'sp.api.err.PALLET_LIMIT_EXCEEDED',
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

function numericDetail(details: unknown, keys: string[]): number | null {
  if (!details || typeof details !== 'object') return null;
  const record = details as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return null;
}

function numbersInMessage(message?: string): number[] {
  if (!message) return [];
  return Array.from(message.matchAll(/\d+(?:\.\d+)?/g))
    .map((m) => Number(m[0]))
    .filter((n) => Number.isFinite(n));
}

function formatCsvRowsExceeded(fallbackMessage: string | undefined, locale: Locale, details?: unknown): string {
  const actualRows = numericDetail(details, ['rowCount', 'actualRows', 'rows']);
  const maxRows = numericDetail(details, ['maxRows']);
  const nums = numbersInMessage(fallbackMessage);
  const actual = actualRows ?? (nums.length >= 1 ? nums[0] : null);
  const max = maxRows ?? (nums.length >= 2 ? nums[1] : null);
  if (actual !== null && max !== null) {
    return t('sp.api.err.CSV_ROWS_EXCEEDED_DETAIL', { actualRows: actual, maxRows: max }, locale);
  }
  return t('sp.api.err.CSV_ROWS_EXCEEDED', undefined, locale);
}

function formatCsvFileTooLarge(fallbackMessage: string | undefined, locale: Locale, details?: unknown): string {
  const maxMb =
    numericDetail(details, ['maxFileMb', 'maxCsvFileMb', 'maxMb']) ??
    numbersInMessage(fallbackMessage)[0] ??
    null;
  if (maxMb !== null) {
    return t('sp.api.err.CSV_FILE_TOO_LARGE_DETAIL', { maxMb }, locale);
  }
  return t('sp.api.err.CSV_FILE_TOO_LARGE', undefined, locale);
}

function formatPalletLimitExceeded(fallbackMessage: string | undefined, locale: Locale, details?: unknown): string {
  const actualPallets = numericDetail(details, ['palletCount', 'actualPallets', 'unitCount']);
  const maxPallets = numericDetail(details, ['maxPallets', 'maxPalletsPerSolve']);
  const nums = numbersInMessage(fallbackMessage);
  const actual = actualPallets ?? (nums.length >= 1 ? nums[0] : null);
  const max = maxPallets ?? (nums.length >= 2 ? nums[1] : null);
  if (actual !== null && max !== null) {
    return t(
      'sp.api.err.PALLET_LIMIT_EXCEEDED_DETAIL',
      { actualPallets: actual, maxPallets: max },
      locale,
    );
  }
  return t('sp.api.err.PALLET_LIMIT_EXCEEDED', undefined, locale);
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
  if (code === 'CSV_ROWS_EXCEEDED') {
    return formatCsvRowsExceeded(fallbackMessage, locale, details);
  }
  if (code === 'CSV_FILE_TOO_LARGE') {
    return formatCsvFileTooLarge(fallbackMessage, locale, details);
  }
  if (code === 'PALLET_LIMIT_EXCEEDED') {
    return formatPalletLimitExceeded(fallbackMessage, locale, details);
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
type RefreshOutcome = 'ok' | 'failed' | 'mismatch' | 'conflict';
// R10-P1-5: a concurrent rotation loser retries with the shared cookie jar so
// the winner's freshly issued cookies can be picked up without signing out.
const REFRESH_CONFLICT_RETRY_DELAYS_MS = [100, 200];
let activeRefreshPromise: Promise<RefreshOutcome> | null = null;
let activeRefreshEpoch = 0;
let apiSessionEpoch = 0;

export const PAGE_SESSION_HEADER = 'x-sp-page-session';
const PAGE_SESSION_STORAGE_KEY = 'smartpack:api-page-session';
const PAGE_SESSION_BROADCAST_KEY = 'smartpack:api-page-session-broadcast';
const PAGE_SESSION_CHANNEL_NAME = 'smartpack-api-page-session';

export interface PageSessionIdentity {
  userId: string;
  organizationId: string;
  role: string;
  allowedBrands: string[];
}

interface PageSessionBinding {
  token: string;
  identityKey: string;
}

type PageSessionCrossTabMessage =
  | { type: 'identity-changed'; identityKey: string }
  | { type: 'logout' };

let memoryPageSessionBinding: PageSessionBinding | null = null;
let pageSessionBindingLoaded = false;
let pageSessionMismatchHandled = false;
let crossTabSyncInitialized = false;
let pageSessionChannel: BroadcastChannel | null = null;
let pageSessionStorageListener: ((event: StorageEvent) => void) | null = null;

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

function normalizePageSessionBrands(brands: readonly string[]): string[] {
  return Array.from(new Set(brands.filter((b) => typeof b === 'string'))).sort();
}

function buildPageSessionIdentity(user: unknown): PageSessionIdentity | null {
  if (!user || typeof user !== 'object') return null;
  const u = user as Partial<AuthUser>;
  if (
    typeof u.userId !== 'string' ||
    !u.userId ||
    typeof u.organizationId !== 'string' ||
    !u.organizationId ||
    typeof u.role !== 'string' ||
    !u.role ||
    !Array.isArray(u.allowedBrands)
  ) {
    return null;
  }
  return {
    userId: u.userId,
    organizationId: u.organizationId,
    role: u.role,
    allowedBrands: normalizePageSessionBrands(u.allowedBrands),
  };
}

function pageSessionIdentityKey(identity: PageSessionIdentity): string {
  return `${identity.organizationId}:${identity.userId}:${identity.role}:${identity.allowedBrands.join(',')}`;
}

function getPageSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function reloadCurrentPage(): void {
  try {
    if (typeof window === 'undefined') return;
    const locationLike = (window as unknown as { location?: { reload?: () => void } }).location;
    if (locationLike && typeof locationLike.reload === 'function') locationLike.reload();
  } catch {
    // ignore navigation errors in restricted environments
  }
}

function handlePageSessionIdentityMismatch(): void {
  if (pageSessionMismatchHandled) return;
  pageSessionMismatchHandled = true;
  clearStoredPageSessionBinding();
  const message = t('sp.auth.sessionIdentityMismatchNotice');
  sessionExpiredHandler?.(message);
  reloadCurrentPage();
}

function handleCrossTabSessionMessage(message: unknown): void {
  if (!message || typeof message !== 'object') return;
  const msg = message as { type?: unknown; identityKey?: unknown };
  const binding = loadPageSessionBinding();
  if (!binding) return;
  if (msg.type === 'logout') {
    handlePageSessionIdentityMismatch();
    return;
  }
  if (
    msg.type === 'identity-changed' &&
    typeof msg.identityKey === 'string' &&
    msg.identityKey !== binding.identityKey
  ) {
    handlePageSessionIdentityMismatch();
  }
}

function ensureCrossTabSync(): void {
  if (crossTabSyncInitialized) return;
  crossTabSyncInitialized = true;
  try {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const channelCtor =
      (window as unknown as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel ??
      (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
    if (typeof channelCtor === 'function') {
      pageSessionChannel = new channelCtor(PAGE_SESSION_CHANNEL_NAME);
      const onMessage = (event: { data?: unknown }) => handleCrossTabSessionMessage(event?.data);
      if (typeof pageSessionChannel.addEventListener === 'function') {
        pageSessionChannel.addEventListener('message', onMessage as EventListener);
      } else {
        pageSessionChannel.onmessage = onMessage as (ev: MessageEvent) => void;
      }
    }
    pageSessionStorageListener = (event: StorageEvent) => {
      if (event.key !== PAGE_SESSION_BROADCAST_KEY || !event.newValue) return;
      try {
        handleCrossTabSessionMessage(JSON.parse(event.newValue));
      } catch {
        // ignore malformed cross-tab payloads
      }
    };
    window.addEventListener('storage', pageSessionStorageListener as EventListener);
  } catch {
    // Cross-tab sync is best-effort; server-side page-session checks still protect requests.
  }
}

function broadcastCrossTabSessionMessage(message: PageSessionCrossTabMessage): void {
  if (typeof window === 'undefined') return;
  ensureCrossTabSync();
  try {
    pageSessionChannel?.postMessage(message);
  } catch {
    // ignore cross-tab channel failures
  }
  try {
    const storage = (window as unknown as { localStorage?: Storage }).localStorage;
    if (storage) {
      storage.setItem(
        PAGE_SESSION_BROADCAST_KEY,
        JSON.stringify({ ...message, nonce: `${Date.now()}-${Math.random()}` }),
      );
    }
  } catch {
    // ignore storage failures
  }
}

function loadPageSessionBinding(): PageSessionBinding | null {
  if (pageSessionBindingLoaded) return memoryPageSessionBinding;
  pageSessionBindingLoaded = true;
  try {
    const storage = getPageSessionStorage();
    if (!storage) return null;
    const raw = storage.getItem(PAGE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PageSessionBinding> | null;
    if (parsed && typeof parsed.token === 'string' && typeof parsed.identityKey === 'string') {
      memoryPageSessionBinding = { token: parsed.token, identityKey: parsed.identityKey };
      ensureCrossTabSync();
    }
  } catch {
    memoryPageSessionBinding = null;
  }
  return memoryPageSessionBinding;
}

function savePageSessionBinding(binding: PageSessionBinding): void {
  memoryPageSessionBinding = binding;
  pageSessionBindingLoaded = true;
  pageSessionMismatchHandled = false;
  try {
    const storage = getPageSessionStorage();
    if (storage) storage.setItem(PAGE_SESSION_STORAGE_KEY, JSON.stringify(binding));
  } catch {
    // Storage may be unavailable; the in-memory binding still serves this page.
  }
  ensureCrossTabSync();
}

function clearStoredPageSessionBinding(): void {
  memoryPageSessionBinding = null;
  pageSessionBindingLoaded = true;
  try {
    const storage = getPageSessionStorage();
    if (storage) storage.removeItem(PAGE_SESSION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function clearPageSessionBinding(): void {
  clearStoredPageSessionBinding();
  pageSessionMismatchHandled = false;
}

export function resetPageSessionForTests(): void {
  clearStoredPageSessionBinding();
  pageSessionMismatchHandled = false;
  try {
    pageSessionChannel?.close();
  } catch {
    // ignore channel close errors
  }
  pageSessionChannel = null;
  try {
    if (
      pageSessionStorageListener &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('storage', pageSessionStorageListener as EventListener);
    }
  } catch {
    // ignore listener cleanup errors
  }
  pageSessionStorageListener = null;
  crossTabSyncInitialized = false;
  pageSessionBindingLoaded = false;
  memoryPageSessionBinding = null;
}

function isAuthIdentityResponsePath(url: string): boolean {
  return (
    url.includes('/auth/login') ||
    url.includes('/auth/refresh') ||
    url.includes('/auth/me') ||
    url.includes('/auth/change-password')
  );
}

function isPageSessionErrorCode(code: string | null | undefined): boolean {
  return code === 'SESSION_IDENTITY_MISMATCH' || code === 'PAGE_SESSION_REQUIRED';
}

function applyServerAuthResponse(url: string, payload: unknown): boolean {
  if (url.includes('/auth/logout')) {
    clearStoredPageSessionBinding();
    broadcastCrossTabSessionMessage({ type: 'logout' });
    return true;
  }
  if (!isAuthIdentityResponsePath(url)) return true;
  if (!payload || typeof payload !== 'object') return true;
  const data = payload as { user?: unknown; pageSessionToken?: unknown };
  const token = typeof data.pageSessionToken === 'string' ? data.pageSessionToken.trim() : '';
  const identity = buildPageSessionIdentity(data.user);
  if (!identity) return true;
  const identityKey = pageSessionIdentityKey(identity);
  const existing = loadPageSessionBinding();
  const isLogin = url.includes('/auth/login');
  if (!isLogin && existing && existing.identityKey !== identityKey) {
    handlePageSessionIdentityMismatch();
    return false;
  }
  const effectiveToken = token || existing?.token || '';
  savePageSessionBinding({ token: effectiveToken, identityKey });
  const identityChanged = !existing || existing.identityKey !== identityKey;
  if (isLogin || identityChanged) {
    broadcastCrossTabSessionMessage({ type: 'identity-changed', identityKey });
  }
  return true;
}

function getPageSessionToken(): string {
  const binding = loadPageSessionBinding();
  return binding?.token ?? '';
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

async function peekErrorCode(res: Response): Promise<string | null> {
  try {
    const json = (await res.clone().json()) as { error?: { code?: unknown } };
    return typeof json?.error?.code === 'string' ? json.error.code : null;
  } catch {
    return null;
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tryRefreshSession(expectedEpoch: number): Promise<RefreshOutcome> {
  if (activeRefreshPromise && activeRefreshEpoch === expectedEpoch) {
    return activeRefreshPromise;
  }
  let pending!: Promise<RefreshOutcome>;
  pending = (async () => {
    try {
      let res: Response;
      try {
        res = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          credentials: 'include',
        });
      } catch {
        return 'failed';
      }
      let errorCode = res.ok ? null : await peekErrorCode(res);
      for (const delay of REFRESH_CONFLICT_RETRY_DELAYS_MS) {
        if (res.ok || errorCode !== 'REFRESH_CONFLICT') break;
        await sleep(delay);
        if (apiSessionEpoch !== expectedEpoch) return 'failed';
        try {
          res = await fetch('/api/v1/auth/refresh', {
            method: 'POST',
            credentials: 'include',
          });
        } catch {
          return 'failed';
        }
        errorCode = res.ok ? null : await peekErrorCode(res);
      }
      if (res.status === 401 && errorCode === 'REFRESH_CONFLICT') return 'conflict';
      if (!res.ok) return 'failed';
      if (apiSessionEpoch !== expectedEpoch) return 'failed';
      let payload: unknown = null;
      try {
        payload = await res.json();
      } catch {
        payload = null;
      }
      if (apiSessionEpoch !== expectedEpoch) return 'failed';
      if (payload !== null) {
        const applied = applyServerAuthResponse('/auth/refresh', payload);
        if (!applied) return 'mismatch';
      }
      return apiSessionEpoch === expectedEpoch ? 'ok' : 'failed';
    } catch {
      return 'failed';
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

  const doFetch = () => {
    const attemptHeaders = new Headers(headers);
    if (isSessionScoped) {
      const pageSessionToken = getPageSessionToken();
      if (pageSessionToken) {
        attemptHeaders.set(PAGE_SESSION_HEADER, pageSessionToken);
      } else {
        attemptHeaders.delete(PAGE_SESSION_HEADER);
      }
    }
    return fetch(url, {
      ...init,
      headers: attemptHeaders,
      body,
      credentials: 'include',
    });
  };

  let res: Response;
  try {
    res = await doFetch();
  } catch {
    if (url.includes('/auth/logout')) {
      applyServerAuthResponse('/auth/logout', null);
    }
    throw new ApiError(0, 'NETWORK_ERROR', translateApiError('NETWORK_ERROR', 0));
  }

  if (url.includes('/auth/logout')) {
    applyServerAuthResponse('/auth/logout', null);
  }

  if (isSessionScoped && apiSessionEpoch !== reqSessionEpoch) {
    throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
  }

  if (res.status === 401 && !isAuthEndpoint(url)) {
    const peekedCode = await peekErrorCode(res);
    if (isPageSessionErrorCode(peekedCode)) {
      handlePageSessionIdentityMismatch();
      throw await parseErrorResponse(res);
    }
    const outcome = await tryRefreshSession(reqSessionEpoch);
    if (outcome === 'mismatch') {
      throw new ApiError(
        401,
        'SESSION_IDENTITY_MISMATCH',
        translateApiError('SESSION_IDENTITY_MISMATCH', 401),
      );
    }
    if (apiSessionEpoch !== reqSessionEpoch) {
      throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
    }
    if (outcome === 'conflict') {
      // Losing side of a concurrent refresh rotation: another request already
      // rotated the shared cookies. Keep the local session binding alive.
      throw new ApiError(401, 'REFRESH_CONFLICT', translateApiError('REFRESH_CONFLICT', 401));
    }
    if (outcome === 'ok') {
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
        clearStoredPageSessionBinding();
        broadcastCrossTabSessionMessage({ type: 'logout' });
        sessionExpiredHandler?.(err.message);
      }
      throw err;
    }
  }

  if (!res.ok) {
    const err = await parseErrorResponse(res);
    if (isPageSessionErrorCode(err.code)) {
      handlePageSessionIdentityMismatch();
    }
    throw err;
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
  if (isAuthIdentityResponsePath(url)) {
    const applied = applyServerAuthResponse(url, data);
    if (!applied) {
      throw new ApiError(
        401,
        'SESSION_IDENTITY_MISMATCH',
        translateApiError('SESSION_IDENTITY_MISMATCH', 401),
      );
    }
  }
  return data;
}

export interface DownloadedFile {
  blob: Blob;
  filename: string | null;
  contentType: string | null;
}

function parseDownloadFilename(contentDisposition: string | null): string | null {
  if (!contentDisposition) return null;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition);
  if (utf8Match?.[1]) {
    const raw = utf8Match[1].trim().replace(/^"|"$/g, '');
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(contentDisposition);
  const plain = plainMatch?.[1]?.trim() ?? '';
  return plain || null;
}

// R10-P1-6: signed page sessions must not travel in download URLs (browser
// history, access logs, referrers). Controlled downloads fetch the file with
// the same page-session header as JSON requests and rely on the Access Token
// cookie, which the server continues to validate independently.
export async function requestFile(path: string): Promise<DownloadedFile> {
  const url = path.startsWith('/api/') ? path : `/api/v1${path}`;
  const reqSessionEpoch = apiSessionEpoch;
  const isSessionScoped = !isAuthEndpoint(url);

  const doFetch = () => {
    const attemptHeaders = new Headers();
    if (isSessionScoped) {
      const pageSessionToken = getPageSessionToken();
      if (pageSessionToken) {
        attemptHeaders.set(PAGE_SESSION_HEADER, pageSessionToken);
      } else {
        attemptHeaders.delete(PAGE_SESSION_HEADER);
      }
    }
    return fetch(url, { method: 'GET', headers: attemptHeaders, credentials: 'include' });
  };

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
    const peekedCode = await peekErrorCode(res);
    if (isPageSessionErrorCode(peekedCode)) {
      handlePageSessionIdentityMismatch();
      throw await parseErrorResponse(res);
    }
    const outcome = await tryRefreshSession(reqSessionEpoch);
    if (outcome === 'mismatch') {
      throw new ApiError(
        401,
        'SESSION_IDENTITY_MISMATCH',
        translateApiError('SESSION_IDENTITY_MISMATCH', 401),
      );
    }
    if (apiSessionEpoch !== reqSessionEpoch) {
      throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
    }
    if (outcome === 'conflict') {
      throw new ApiError(401, 'REFRESH_CONFLICT', translateApiError('REFRESH_CONFLICT', 401));
    }
    if (outcome === 'ok') {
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
        clearStoredPageSessionBinding();
        broadcastCrossTabSessionMessage({ type: 'logout' });
        sessionExpiredHandler?.(err.message);
      }
      throw err;
    }
  }

  if (!res.ok) {
    const err = await parseErrorResponse(res);
    if (isPageSessionErrorCode(err.code)) {
      handlePageSessionIdentityMismatch();
    }
    throw err;
  }

  if (isSessionScoped && apiSessionEpoch !== reqSessionEpoch) {
    throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
  }

  const blob = await res.blob();
  if (isSessionScoped && apiSessionEpoch !== reqSessionEpoch) {
    throw new ApiError(401, 'STALE_SESSION', translateApiError('UNAUTHORIZED', 401));
  }
  return {
    blob,
    filename: parseDownloadFilename(res.headers.get('content-disposition')),
    contentType: res.headers.get('content-type'),
  };
}

function saveBlobInBrowser(blob: Blob, filename: string): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function downloadFile(path: string, fallbackFilename: string): Promise<void> {
  const file = await requestFile(path);
  saveBlobInBrowser(file.blob, file.filename || fallbackFilename);
}

export const authApi = {
  login: (payload: { username: string; password: string; orgCode?: string }) =>
    requestJson<{ user: AuthUser; pageSessionToken?: string }>('/auth/login', {
      method: 'POST',
      body: payload,
    }),
  refresh: () =>
    requestJson<{ user: AuthUser; pageSessionToken?: string }>('/auth/refresh', { method: 'POST' }),
  logout: () => requestJson<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  me: () => requestJson<{ user: AuthUser; pageSessionToken?: string }>('/auth/me'),
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    requestJson<{ ok: boolean; user: AuthUser; pageSessionToken?: string }>('/auth/change-password', {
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
  downloadTemplate: () =>
    downloadFile('/api/v1/orders/import-template', 'SmartPack_Orders_Units_Template.csv'),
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
  downloadStepsCsv: (planId: string, containerId: string, locale?: 'zh' | 'en') =>
    downloadFile(
      `/api/v1/plans/${encodeURIComponent(planId)}/containers/${encodeURIComponent(containerId)}/steps.csv${
        locale ? `?lang=${encodeURIComponent(locale)}` : ''
      }`,
      `steps-${containerId}.csv`,
    ),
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
