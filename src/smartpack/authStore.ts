import { create } from 'zustand';
import { t } from '../i18n';
import * as apiClient from './api/client';
import { ApiError, authApi, setSessionExpiredHandler } from './api/client';
import { hasSavedDraftInSession } from './draftRecovery';
import { useSmartPackStore } from './store';
import type { AuthUser } from './types';

export interface AuthState {
  status: 'loading' | 'authenticated' | 'unauthenticated';
  user: AuthUser | null;
  error: string | null;
  sessionExpiredNotice: string | null;
  checkSession: () => Promise<void>;
  login: (username: string, password: string, orgCode?: string) => Promise<boolean>;
  logout: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<boolean>;
  markSessionExpired: (message?: string) => void;
  clearError: () => void;
}

let authEpoch = 0;

function notifyApiSessionChanged(): void {
  if (
    Object.keys(apiClient).includes('bumpApiSessionEpoch') &&
    typeof apiClient.bumpApiSessionEpoch === 'function'
  ) {
    apiClient.bumpApiSessionEpoch();
  }
}

function syncSmartPackScopeFromUser(user: AuthUser) {
  useSmartPackStore.getState().syncAuthScope(user);
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'loading',
  user: null,
  error: null,
  sessionExpiredNotice: null,

  checkSession: async () => {
    const reqEpoch = ++authEpoch;
    set({ status: 'loading', error: null });
    try {
      const { user } = await authApi.me();
      if (authEpoch !== reqEpoch) return;
      syncSmartPackScopeFromUser(user);
      set({ status: 'authenticated', user, sessionExpiredNotice: null });
    } catch {
      if (authEpoch !== reqEpoch) return;
      useSmartPackStore.getState().clearAuthScope();
      set({ status: 'unauthenticated', user: null });
    }
  },

  login: async (username, password, orgCode) => {
    const reqEpoch = ++authEpoch;
    set({ error: null });
    try {
      const { user } = await authApi.login({ username, password, orgCode: orgCode || undefined });
      if (authEpoch !== reqEpoch) return false;
      syncSmartPackScopeFromUser(user);
      set({ status: 'authenticated', user, error: null, sessionExpiredNotice: null });
      return true;
    } catch (err) {
      if (authEpoch !== reqEpoch) return false;
      const msg = err instanceof ApiError ? err.message : t('sp.auth.loginFailed');
      set({ error: msg });
      return false;
    }
  },

  logout: async () => {
    authEpoch += 1;
    notifyApiSessionChanged();
    useSmartPackStore.getState().clearAuthScope();
    set({ status: 'unauthenticated', user: null, error: null });
    try {
      await authApi.logout();
    } catch {
      // ignore network error on logout
    }
  },

  changePassword: async (currentPassword, newPassword) => {
    const reqEpoch = authEpoch;
    set({ error: null });
    try {
      const { user } = await authApi.changePassword({ currentPassword, newPassword });
      if (authEpoch !== reqEpoch) return false;
      syncSmartPackScopeFromUser(user);
      useSmartPackStore.setState({ hydrateError: null });
      set({ user, error: null });
      return true;
    } catch (err) {
      if (authEpoch !== reqEpoch) return false;
      const msg = err instanceof ApiError ? err.message : t('sp.auth.changePasswordFailed');
      set({ error: msg });
      return false;
    }
  },

  markSessionExpired: (message) => {
    authEpoch += 1;
    notifyApiSessionChanged();
    // D-7: a 401 expiry passes the specific API error text (e.g. TOKEN_INVALID); when a
    // session draft backup was preserved, append the dedicated i18n suffix so the login page
    // tells the planner the unsaved 3D draft is safe. Identity-mismatch notices stay exact.
    const identityMismatchNotice = t('sp.auth.sessionIdentityMismatchNotice');
    const draftPreserved = hasSavedDraftInSession();
    useSmartPackStore.getState().clearAuthScope();
    const baseNotice = message || t('sp.auth.sessionExpiredNotice');
    const sessionExpiredNotice =
      draftPreserved &&
      message !== identityMismatchNotice &&
      baseNotice !== t('sp.auth.sessionExpiredNotice')
        ? `${baseNotice}${t('sp.auth.sessionExpiredDraftPreservedSuffix')}`
        : baseNotice;
    set({
      status: 'unauthenticated',
      user: null,
      sessionExpiredNotice,
    });
  },

  clearError: () => set({ error: null }),
}));

setSessionExpiredHandler((msg) => {
  useAuthStore.getState().markSessionExpired(msg);
});
