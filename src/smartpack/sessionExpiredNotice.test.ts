import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { t } from '../i18n';
import { useAuthStore } from './authStore';
import { hasSavedDraftInSession, saveDraftToSession } from './draftRecovery';
import { useSmartPackStore } from './store';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('session expiry notice preserves the unsaved 3D draft hint (D-7)', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  let storage: Storage;

  beforeEach(() => {
    storage = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { sessionStorage: storage };
    useSmartPackStore.getState().resetBusinessData();
  });

  afterEach(() => {
    useSmartPackStore.getState().resetBusinessData();
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  });

  it('detects only smartpack draft backups in sessionStorage', () => {
    expect(hasSavedDraftInSession(storage)).toBe(false);
    storage.setItem('unrelated:key', '1');
    expect(hasSavedDraftInSession(storage)).toBe(false);

    saveDraftToSession(
      {
        userId: 'user-d7',
        planId: 'plan-d7',
        baseVersion: 1,
        savedAt: '2026-12-19T00:00:00.000Z',
        containers: [],
      },
      storage,
    );
    expect(hasSavedDraftInSession(storage)).toBe(true);
  });

  it('defines the dedicated draft-preserved suffix in both zh and en', () => {
    expect(t('sp.auth.sessionExpiredDraftPreservedSuffix', undefined, 'zh')).toBe(
      '（未保存的 3D 草稿已自动保留）',
    );
    expect(t('sp.auth.sessionExpiredDraftPreservedSuffix', undefined, 'en')).toBe(
      ' (unsaved 3D drafts have been preserved)',
    );
  });

  it('appends the dedicated suffix to a 401 expiry message when a draft backup exists', () => {
    saveDraftToSession(
      {
        userId: 'user-d7',
        planId: 'plan-d7',
        baseVersion: 1,
        savedAt: '2026-12-19T00:00:00.000Z',
        containers: [],
      },
      storage,
    );
    const expiredMessage = t('sp.api.err.TOKEN_INVALID');
    useAuthStore.getState().markSessionExpired(expiredMessage);

    const auth = useAuthStore.getState();
    expect(auth.status).toBe('unauthenticated');
    expect(auth.user).toBeNull();
    expect(auth.sessionExpiredNotice).toBe(
      `${expiredMessage}${t('sp.auth.sessionExpiredDraftPreservedSuffix')}`,
    );
    expect(auth.sessionExpiredNotice).toContain(t('sp.auth.sessionExpiredDraftPreservedSuffix'));
  });

  it('does not append the draft suffix when no draft backup exists', () => {
    const expiredMessage = t('sp.api.err.UNAUTHORIZED');
    useAuthStore.getState().markSessionExpired(expiredMessage);
    expect(useAuthStore.getState().sessionExpiredNotice).toBe(expiredMessage);
  });

  it('keeps identity-mismatch notices exact even when a draft backup exists', () => {
    saveDraftToSession(
      {
        userId: 'user-d7',
        planId: 'plan-d7',
        baseVersion: 1,
        savedAt: '2026-12-19T00:00:00.000Z',
        containers: [],
      },
      storage,
    );
    const mismatch = t('sp.auth.sessionIdentityMismatchNotice');
    useAuthStore.getState().markSessionExpired(mismatch);
    expect(useAuthStore.getState().sessionExpiredNotice).toBe(mismatch);
  });
});
