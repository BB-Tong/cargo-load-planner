import { create } from 'zustand';
import { ApiError, authApi, setSessionExpiredHandler } from './api/client';
import { useSmartPackStore } from './store';
import type { AuthUser, BrandCode } from './types';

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
  const defaultBrand: BrandCode =
    user.role === 'BIZ_ADMIN' || user.allowedBrands.length > 1
      ? 'ALL'
      : user.allowedBrands[0] ?? 'GAC_AION';
  useSmartPackStore.setState((state) => ({
    currentUserId: user.userId,
    activeRole: user.role,
    brandFilter: defaultBrand,
    activePage: state.activePage === 'admin' && user.role !== 'BIZ_ADMIN' ? 'orders' : state.activePage,
  }));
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
      const msg = err instanceof ApiError ? err.message : '登录失败，请稍后重试';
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
    useSmartPackStore.getState().resetBusinessData();
    useSmartPackStore.setState({ currentUserId: null });
    set({ status: 'unauthenticated', user: null, error: null });
  },

  changePassword: async (currentPassword, newPassword) => {
    set({ error: null });
    try {
      const { user } = await authApi.changePassword({ currentPassword, newPassword });
      set({ user, error: null });
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '修改密码失败';
      set({ error: msg });
      return false;
    }
  },

  markSessionExpired: (message) => {
    set({
      status: 'unauthenticated',
      user: null,
      sessionExpiredNotice: message || '登录态已过期，请重新登录（未保存的 3D 草稿已自动保留）',
    });
  },

  clearError: () => set({ error: null }),
}));

setSessionExpiredHandler((msg) => {
  useAuthStore.getState().markSessionExpired(msg);
});
