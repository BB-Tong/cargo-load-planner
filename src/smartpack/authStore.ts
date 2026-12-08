import { create } from 'zustand';
import { t } from '../i18n';
import { ApiError, authApi, setSessionExpiredHandler } from './api/client';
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

function syncSmartPackScopeFromUser(user: AuthUser) {
  useSmartPackStore.getState().syncAuthScope(user);
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'loading',
  user: null,
  error: null,
  sessionExpiredNotice: null,

  checkSession: async () => {
    set({ status: 'loading', error: null });
    try {
      const { user } = await authApi.me();
      syncSmartPackScopeFromUser(user);
      set({ status: 'authenticated', user, sessionExpiredNotice: null });
    } catch {
      useSmartPackStore.getState().clearAuthScope();
      set({ status: 'unauthenticated', user: null });
    }
  },

  login: async (username, password, orgCode) => {
    set({ error: null });
    try {
      const { user } = await authApi.login({ username, password, orgCode: orgCode || undefined });
      syncSmartPackScopeFromUser(user);
      set({ status: 'authenticated', user, error: null, sessionExpiredNotice: null });
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t('sp.auth.loginFailed');
      set({ error: msg });
      return false;
    }
  },

  logout: async () => {
    try {
      await authApi.logout();
    } catch {
      // ignore network error on logout
    }
    useSmartPackStore.getState().clearAuthScope();
    set({ status: 'unauthenticated', user: null, error: null });
  },

  changePassword: async (currentPassword, newPassword) => {
    set({ error: null });
    try {
      const { user } = await authApi.changePassword({ currentPassword, newPassword });
      syncSmartPackScopeFromUser(user);
      useSmartPackStore.setState({ hydrateError: null });
      set({ user, error: null });
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : t('sp.auth.changePasswordFailed');
      set({ error: msg });
      return false;
    }
  },

  markSessionExpired: (message) => {
    useSmartPackStore.getState().clearAuthScope();
    set({
      status: 'unauthenticated',
      user: null,
      sessionExpiredNotice: message || t('sp.auth.sessionExpiredNotice'),
    });
  },

  clearError: () => set({ error: null }),
}));

setSessionExpiredHandler((msg) => {
  useAuthStore.getState().markSessionExpired(msg);
});
