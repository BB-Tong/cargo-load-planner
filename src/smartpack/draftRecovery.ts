import type { SolvedContainer } from './types';

export interface RecoveredDraftRecord {
  planId: string;
  userId: string;
  baseVersion: number;
  savedAt: string;
  containers: SolvedContainer[];
}

const DRAFT_STORAGE_KEY_PREFIX = 'smartpack:draft:';

export function getDraftStorageKey(userId: string, planId: string): string {
  return `${DRAFT_STORAGE_KEY_PREFIX}${userId}:${planId}`;
}

/**
 * True when any per-user/per-plan draft backup is still present in sessionStorage
 * (e.g. the unsaved 3D draft preserved when the session expires).
 */
export function hasSavedDraftInSession(storage?: Storage | null): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    for (let i = 0; i < target.length; i += 1) {
      const key = target.key(i);
      if (key && key.startsWith(DRAFT_STORAGE_KEY_PREFIX)) return true;
    }
  } catch {
    // ignore storage access errors
  }
  return false;
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveDraftToSession(
  record: RecoveredDraftRecord,
  storage?: Storage | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target || !record.userId || !record.planId) return false;
  try {
    target.setItem(getDraftStorageKey(record.userId, record.planId), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function loadDraftFromSession(
  userId: string,
  planId: string,
  storage?: Storage | null,
): RecoveredDraftRecord | null {
  const target = resolveStorage(storage);
  if (!target || !userId || !planId) return null;
  try {
    const raw = target.getItem(getDraftStorageKey(userId, planId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoveredDraftRecord> | null;
    if (
      !parsed ||
      parsed.userId !== userId ||
      parsed.planId !== planId ||
      typeof parsed.baseVersion !== 'number' ||
      !Number.isInteger(parsed.baseVersion) ||
      parsed.baseVersion < 1 ||
      typeof parsed.savedAt !== 'string' ||
      !Array.isArray(parsed.containers)
    ) {
      return null;
    }
    return parsed as RecoveredDraftRecord;
  } catch {
    return null;
  }
}

export function clearDraftFromSession(
  userId: string,
  planId: string,
  storage?: Storage | null,
): void {
  const target = resolveStorage(storage);
  if (!target || !userId || !planId) return;
  try {
    target.removeItem(getDraftStorageKey(userId, planId));
  } catch {
    // ignore storage quota/security errors
  }
}

export function getPlanLockVersion(
  plan: { version?: number; currentVersionNo?: number } | undefined,
): number {
  return plan?.version ?? plan?.currentVersionNo ?? 1;
}

export function isDraftVersionStale(
  draftBaseVersion: number,
  currentPlanVersion: number,
): boolean {
  return draftBaseVersion !== currentPlanVersion;
}
