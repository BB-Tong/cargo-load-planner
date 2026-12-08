import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SEED_CONTAINERS,
  SEED_LOADING_RULE,
  SEED_OCEAN_RULES,
  SEED_REPACK_CONFIG,
} from './seedData';
import type { AuthUser, KdOrder } from './types';

const mockApi = vi.hoisted(() => ({
  login: vi.fn(),
  me: vi.fn(),
  logout: vi.fn(),
  changePassword: vi.fn(),
  masterGetAll: vi.fn(),
  ordersList: vi.fn(),
  plansList: vi.fn(),
  integrationOverview: vi.fn(),
}));

vi.mock('./api/client', () => {
  class ApiError extends Error {
    status: number;
    code: string;
    details?: unknown;
    constructor(status: number, code: string, message: string, details?: unknown) {
      super(message);
      this.status = status;
      this.code = code;
      this.details = details;
    }
  }
  return {
    ApiError,
    setSessionExpiredHandler: vi.fn(),
    authApi: {
      login: mockApi.login,
      me: mockApi.me,
      logout: mockApi.logout,
      changePassword: mockApi.changePassword,
    },
    masterApi: { getAll: mockApi.masterGetAll },
    ordersApi: { list: mockApi.ordersList },
    plansApi: { list: mockApi.plansList },
    integrationApi: { overview: mockApi.integrationOverview },
    adminApi: {},
  };
});

import { ApiError } from './api/client';
import { useAuthStore } from './authStore';
import { shouldHydrateWorkspace } from './SmartPackApp';
import { buildUserScopeKey, useSmartPackStore } from './store';

describe('forced password change hydration flow (R2-P1-2)', () => {
  const mustChangeUser: AuthUser = {
    userId: 'user-init-1',
    organizationId: 'org-1',
    username: 'admin',
    displayName: '管理员',
    role: 'BIZ_ADMIN',
    allowedBrands: ['GAC_AION', 'GAC_TRUMPCHI'],
    mustChangePassword: true,
  };

  const clearedUser: AuthUser = {
    ...mustChangeUser,
    mustChangePassword: false,
  };

  const existingOrder: KdOrder = {
    id: 'ord-existing-1',
    orderNo: 'KD-FIRST-001',
    orderBatchNo: 'OB-1',
    prodBatchNo: 'PB-1',
    shipBatchNo: 'SB-1',
    brandCode: 'GAC_AION',
    kdMode: 'SKD',
    destCountry: 'SA',
    destCountryName: '沙特阿拉伯',
    shippingLine: '*',
    vehicleModel: 'AION Y',
    setQty: 12,
    etdDate: '2026-12-30',
    planStatus: 'UNPLANNED',
    version: 1,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useSmartPackStore.getState().clearAuthScope();
    useAuthStore.setState({
      status: 'unauthenticated',
      user: null,
      error: null,
      sessionExpiredNotice: null,
    });
    mockApi.masterGetAll.mockResolvedValue({
      containers: SEED_CONTAINERS,
      parts: [],
      oceanRules: SEED_OCEAN_RULES,
      loadingRule: SEED_LOADING_RULE,
      repackConfig: SEED_REPACK_CONFIG,
      ruleConfigVersion: 1,
      thresholds: null,
    });
  });

  it('defers workspace hydration while mustChangePassword=true and hydrates immediately once password is changed', async () => {
    mockApi.login.mockResolvedValueOnce({ user: mustChangeUser });
    mockApi.ordersList.mockRejectedValueOnce(
      new ApiError(403, 'PASSWORD_CHANGE_REQUIRED', '首次登录或密码重置后必须先修改密码'),
    );

    const loggedIn = await useAuthStore.getState().login('admin', 'Admin@123456');
    expect(loggedIn).toBe(true);

    const authBefore = useAuthStore.getState();
    const scopeBefore = authBefore.user ? buildUserScopeKey(authBefore.user) : null;
    expect(
      shouldHydrateWorkspace({
        status: authBefore.status,
        user: authBefore.user,
        currentScopeKey: scopeBefore,
      }),
    ).toBe(false);
    expect(mockApi.ordersList).not.toHaveBeenCalled();

    // Direct business API call prior to changing password is rejected with 403 PASSWORD_CHANGE_REQUIRED
    await useSmartPackStore.getState().hydrateAll();
    expect(useSmartPackStore.getState().hydrated).toBe(false);
    expect(useSmartPackStore.getState().orders).toEqual([]);

    // Complete forced password change -> scope flips and workspace effect condition becomes true without page reload
    mockApi.changePassword.mockResolvedValueOnce({ user: clearedUser });
    mockApi.ordersList.mockResolvedValueOnce({ orders: [existingOrder], items: [], units: [] });
    mockApi.plansList.mockResolvedValueOnce({ plans: [] });
    mockApi.integrationOverview.mockResolvedValueOnce({
      inboundLogs: [],
      outboundLogs: [],
      actualRecords: [],
    });

    const changed = await useAuthStore.getState().changePassword('Admin@123456', 'Strong#Pass2026');
    expect(changed).toBe(true);

    const authAfter = useAuthStore.getState();
    const scopeAfter = authAfter.user ? buildUserScopeKey(authAfter.user) : null;
    expect(authAfter.user?.mustChangePassword).toBe(false);
    expect(useSmartPackStore.getState().hydrateError).toBeNull();
    expect(
      shouldHydrateWorkspace({
        status: authAfter.status,
        user: authAfter.user,
        currentScopeKey: scopeAfter,
      }),
    ).toBe(true);

    // Effect triggers hydrateAll() immediately upon mustChangePassword flipping to false
    await useSmartPackStore.getState().hydrateAll();
    const storeAfter = useSmartPackStore.getState();
    expect(storeAfter.hydrated).toBe(true);
    expect(storeAfter.orders.map((o) => o.orderNo)).toEqual(['KD-FIRST-001']);
  });
});
