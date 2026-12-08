import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyPlan } from '../data/emptyPlan';
import { makeSpec } from '../data/seed';
import { materialDef } from '../domain/materials';
import { optimise } from '../packing';
import { ApiError, requestJson } from '../smartpack/api/client';
import apiClientSource from '../smartpack/api/client.ts?raw';
import authStoreSource from '../smartpack/authStore.ts?raw';
import changePasswordModalSource from '../smartpack/components/ChangePasswordModal.tsx?raw';
import loginPageSource from '../smartpack/pages/LoginPage.tsx?raw';
import ordersPageSource from '../smartpack/pages/OrdersPage.tsx?raw';
import smartPackStoreSource from '../smartpack/store.ts?raw';
import { evaluatePlan } from '../state/evaluate';
import { getLocale, LOCALE_STORAGE_KEY, setLocale, t } from './index';
import { en, type MessageKey } from './en';
import { zh } from './zh';

const extractParams = (s: string): string[] => {
  const set = new Set<string>();
  for (const m of s.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) set.add(m[1]);
  return [...set].sort();
};

/** Inflection-only placeholders used in English strings that Chinese phrases omit by grammar. */
const EN_GRAMMAR_PARAMS = new Set(['plural', 's', 'is', 'pron']);

afterEach(() => {
  setLocale('en');
  if (typeof window !== 'undefined') window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

describe('i18n dictionaries and runtime', () => {
  it('keeps identical key sets and matching parameter placeholders across en and zh', () => {
    const enKeys = Object.keys(en).sort() as MessageKey[];
    const zhKeys = Object.keys(zh).sort() as MessageKey[];
    expect(zhKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const zhParams = extractParams(zh[key]);
      const enParams = extractParams(en[key]);
      for (const p of zhParams) {
        expect(enParams, `${key}: zh references {${p}} which is absent in en`).toContain(p);
      }
      for (const p of enParams) {
        if (EN_GRAMMAR_PARAMS.has(p)) continue;
        expect(zhParams, `${key}: en parameter {${p}} missing in zh`).toContain(p);
      }
    }
  });

  it('interpolates parameters and preserves unknown or missing tokens', () => {
    expect(t('topbar.stopsCount', { count: 1 }, 'en')).toBe('1 stop');
    expect(t('topbar.stopsCountPlural', { count: 3 }, 'en')).toBe('3 stops');
    expect(t('topbar.stopsCount', { count: 3 }, 'zh')).toBe('3 站');
    expect(t('topbar.stopsCountPlural', undefined, 'en')).toBe('{count} stops');
  });

  it('persists locale switches via setLocale/getLocale and localStorage when available', () => {
    const mockStorage = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => mockStorage.get(k) ?? null,
          setItem: (k: string, v: string) => {
            mockStorage.set(k, v);
          },
          removeItem: (k: string) => {
            mockStorage.delete(k);
          },
        },
      },
    });
    try {
      expect(getLocale()).toBe('en');
      setLocale('zh');
      expect(getLocale()).toBe('zh');
      expect(mockStorage.get(LOCALE_STORAGE_KEY)).toBe('zh');
      setLocale('en');
      expect(getLocale()).toBe('en');
      expect(mockStorage.get(LOCALE_STORAGE_KEY)).toBe('en');
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    }
  });

  it('evaluates plan violations per locale without polluting the cached English evaluation', () => {
    const plan = createEmptyPlan('eu-rigid-18');
    const v = plan.vehicles[0];
    plan.lines.push({
      id: 'line-over',
      stopId: plan.stops[0].id,
      priority: 'normal',
      quantity: 1,
      spec: makeSpec({
        name: 'Test Pallet',
        dims: { l: 1.2, w: 0.8, h: 1.2 },
        weightKg: v.payloadKg + 2000,
      }),
    });
    plan.placements['line-over#0'] = {
      unitId: 'line-over#0',
      vehicleId: v.id,
      pos: { x: 0, y: 0, z: 0 },
      orient: 0,
    };

    const enFirst = evaluatePlan(plan, 'en');
    const zhEval = evaluatePlan(plan, 'zh');
    const enSecond = evaluatePlan(plan, 'en');

    expect(enFirst.violations.some((viol) => viol.message.includes('Payload exceeded'))).toBe(true);
    expect(zhEval.violations.some((viol) => viol.message.includes('超出额定载重'))).toBe(true);
    expect(enSecond.violations.some((viol) => viol.message.includes('Payload exceeded'))).toBe(true);
    expect(enSecond.violations.some((viol) => viol.message.includes('超出额定载重'))).toBe(false);
  });

  it('localises floor and bulk unplaced reasons from the packing optimiser', () => {
    const diesel = materialDef('diesel')!;
    const plan = createEmptyPlan('eu-rigid-18');
    const v = plan.vehicles[0];
    plan.lines.push(
      {
        id: 'huge-box',
        stopId: plan.stops[0].id,
        priority: 'normal',
        quantity: 1,
        spec: makeSpec({ name: 'Oversized crate', dims: { l: v.cargo.l + 1, w: 1, h: 1 }, weightKg: 500 }),
      },
      {
        id: 'diesel-fill',
        stopId: plan.stops[0].id,
        priority: 'normal',
        quantity: 1,
        spec: makeSpec({
          name: 'Diesel',
          packaging: 'bulk',
          rotation: 'none',
          dims: { l: 1, w: 1, h: 1 },
          weightKg: 1000 * diesel.densityKgPerL,
          material: { materialId: diesel.id, name: diesel.name, state: 'liquid', densityKgPerL: diesel.densityKgPerL, volumeL: 1000 },
        }),
      },
    );

    const resZh = optimise({
      plan,
      vehicleIds: [v.id],
      keepExisting: false,
      seed: 1,
      timeBudgetMs: 200,
      locale: 'zh',
    });

    const reasonsZh = Object.fromEntries(resZh.unplaced.map((u) => [u.unitId, u.reason]));
    expect(reasonsZh['huge-box#0']).toBe(t('pack.largerThanCargo', undefined, 'zh'));
    expect(reasonsZh['diesel-fill#0']).toBe(t('pack.needsTanker', undefined, 'zh'));
  });

  it('keeps LoginPage, ChangePasswordModal, OrdersPage, authStore, smartPackStore, and API client free of hardcoded CJK text', () => {
    const cjkPattern = /[\u4e00-\u9fff]/;
    expect(loginPageSource).not.toMatch(cjkPattern);
    expect(changePasswordModalSource).not.toMatch(cjkPattern);
    expect(apiClientSource).not.toMatch(cjkPattern);
    expect(authStoreSource).not.toMatch(cjkPattern);
    expect(ordersPageSource).not.toMatch(cjkPattern);
    expect(smartPackStoreSource).not.toMatch(cjkPattern);
  });

  it('translates API error responses by stable error code for en and zh locales', async () => {
    const originalFetch = globalThis.fetch;
    const cjkPattern = /[\u4e00-\u9fff]/;

    const jsonResponse = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    try {
      setLocale('en');

      const enCases: Array<{
        path: string;
        status: number;
        code: string;
        serverMsg: string;
        refreshStatus?: number;
        refreshBody?: unknown;
      }> = [
        {
          path: '/auth/login',
          status: 401,
          code: 'INVALID_CREDENTIALS',
          serverMsg: '账号或密码错误，或账号已被禁用',
        },
        {
          path: '/auth/change-password',
          status: 400,
          code: 'CURRENT_PASSWORD_WRONG',
          serverMsg: '当前密码不正确',
        },
        {
          path: '/auth/change-password',
          status: 400,
          code: 'SAME_PASSWORD',
          serverMsg: '新密码不能与当前密码相同',
        },
        {
          path: '/orders',
          status: 403,
          code: 'PASSWORD_CHANGE_REQUIRED',
          serverMsg: '首次登录或密码重置后必须先修改密码',
        },
        {
          path: '/plans/p1/draft',
          status: 409,
          code: 'OPTIMISTIC_LOCK_CONFLICT',
          serverMsg: '方案已被他人更新',
        },
        {
          path: '/orders',
          status: 401,
          code: 'TOKEN_INVALID',
          serverMsg: '登录态已失效或过期，请重新登录',
          refreshStatus: 401,
          refreshBody: {
            error: {
              code: 'REFRESH_EXPIRED',
              message: '登录会话已过期，请重新登录',
            },
          },
        },
      ];

      for (const tc of enCases) {
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('/auth/refresh') && tc.refreshStatus !== undefined) {
            return jsonResponse(tc.refreshStatus, tc.refreshBody);
          }
          return jsonResponse(tc.status, {
            error: { code: tc.code, message: tc.serverMsg },
          });
        }) as unknown as typeof fetch;

        let caught: unknown;
        try {
          await requestJson(tc.path);
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ApiError);
        const apiErr = caught as ApiError;
        expect(apiErr.status).toBe(tc.status);
        expect(apiErr.code).toBe(tc.code);
        expect(apiErr.message).not.toMatch(cjkPattern);
        expect(apiErr.message).toBe(t(`sp.api.err.${tc.code}` as MessageKey, undefined, 'en'));
      }

      // NETWORK_ERROR in en
      globalThis.fetch = vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch;
      let netErr: unknown;
      try {
        await requestJson('/orders');
      } catch (err) {
        netErr = err;
      }
      expect(netErr).toBeInstanceOf(ApiError);
      expect((netErr as ApiError).code).toBe('NETWORK_ERROR');
      expect((netErr as ApiError).message).toBe(t('sp.api.err.NETWORK_ERROR', undefined, 'en'));
      expect((netErr as ApiError).message).not.toMatch(cjkPattern);

      // Non-JSON 500 response in en
      globalThis.fetch = vi.fn(async () => new Response('Internal Server Error', { status: 500 })) as unknown as typeof fetch;
      let nonJsonErr: unknown;
      try {
        await requestJson('/orders');
      } catch (err) {
        nonJsonErr = err;
      }
      expect(nonJsonErr).toBeInstanceOf(ApiError);
      expect((nonJsonErr as ApiError).code).toBe('REQUEST_ERROR');
      expect((nonJsonErr as ApiError).message).toBe(t('sp.api.err.REQUEST_ERROR', { status: 500 }, 'en'));
      expect((nonJsonErr as ApiError).message).not.toMatch(cjkPattern);

      // Unknown custom code preserves fallback message
      globalThis.fetch = vi.fn(async () =>
        jsonResponse(400, {
          error: { code: 'CUSTOM_DYNAMIC_CODE', message: 'Dynamic detail 123' },
        }),
      ) as unknown as typeof fetch;
      let customErr: unknown;
      try {
        await requestJson('/orders');
      } catch (err) {
        customErr = err;
      }
      expect(customErr).toBeInstanceOf(ApiError);
      expect((customErr as ApiError).code).toBe('CUSTOM_DYNAMIC_CODE');
      expect((customErr as ApiError).message).toBe('Dynamic detail 123');

      // Verify zh locale
      setLocale('zh');
      globalThis.fetch = vi.fn(async () =>
        jsonResponse(401, {
          error: { code: 'INVALID_CREDENTIALS', message: 'English or custom server message' },
        }),
      ) as unknown as typeof fetch;
      let zhCredErr: unknown;
      try {
        await requestJson('/auth/login');
      } catch (err) {
        zhCredErr = err;
      }
      expect(zhCredErr).toBeInstanceOf(ApiError);
      expect((zhCredErr as ApiError).message).toBe(t('sp.api.err.INVALID_CREDENTIALS', undefined, 'zh'));

      globalThis.fetch = vi.fn(async () =>
        jsonResponse(400, {
          error: { code: 'CURRENT_PASSWORD_WRONG', message: 'Wrong password' },
        }),
      ) as unknown as typeof fetch;
      let zhPwErr: unknown;
      try {
        await requestJson('/auth/change-password');
      } catch (err) {
        zhPwErr = err;
      }
      expect(zhPwErr).toBeInstanceOf(ApiError);
      expect((zhPwErr as ApiError).message).toBe(t('sp.api.err.CURRENT_PASSWORD_WRONG', undefined, 'zh'));

      globalThis.fetch = vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch;
      let zhNetErr: unknown;
      try {
        await requestJson('/orders');
      } catch (err) {
        zhNetErr = err;
      }
      expect(zhNetErr).toBeInstanceOf(ApiError);
      expect((zhNetErr as ApiError).message).toBe(t('sp.api.err.NETWORK_ERROR', undefined, 'zh'));

      globalThis.fetch = vi.fn(async () => new Response('Error', { status: 500 })) as unknown as typeof fetch;
      let zh500Err: unknown;
      try {
        await requestJson('/orders');
      } catch (err) {
        zh500Err = err;
      }
      expect(zh500Err).toBeInstanceOf(ApiError);
      expect((zh500Err as ApiError).message).toBe(t('sp.api.err.REQUEST_ERROR', { status: 500 }, 'zh'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('preserves container, order/plan refs, and limit details for ORDER_ALREADY_SELECTED and HARD_CONSTRAINT_FAILED in en and zh', async () => {
    const originalFetch = globalThis.fetch;
    const cjkPattern = /[\u4e00-\u9fff]/;
    const jsonResponse = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    try {
      for (const locale of ['en', 'zh'] as const) {
        setLocale(locale);

        globalThis.fetch = vi.fn(async () =>
          jsonResponse(409, {
            error: {
              code: 'ORDER_ALREADY_SELECTED',
              message: '所选订单已被方案 PLN-20261208-009 (ORD-001) 选定锁定，禁止重复算柜或选定',
            },
          }),
        ) as unknown as typeof fetch;

        let lockedErr: unknown;
        try {
          await requestJson('/plans/solve', { method: 'POST', body: {} });
        } catch (err) {
          lockedErr = err;
        }
        expect(lockedErr).toBeInstanceOf(ApiError);
        const lockedMsg = (lockedErr as ApiError).message;
        expect(lockedMsg).toContain('PLN-20261208-009');
        expect(lockedMsg).toContain('ORD-001');
        if (locale === 'en') {
          expect(lockedMsg).not.toMatch(cjkPattern);
        }

        globalThis.fetch = vi.fn(async () =>
          jsonResponse(422, {
            error: {
              code: 'HARD_CONSTRAINT_FAILED',
              message: '第 2 柜（40HQ）未通过硬约束校验：VGM 总重(32600 kg，要求 ≤ 30480 kg)',
              details: {
                containerId: 'ctn-2',
                containerSeq: 2,
                containerCode: '40HQ',
                failures: [
                  {
                    code: 'VGM',
                    label: 'VGM 总重',
                    actualText: '32600 kg',
                    thresholdText: '≤ 30480 kg',
                    status: 'FAIL',
                  },
                ],
              },
            },
          }),
        ) as unknown as typeof fetch;

        let hardErr: unknown;
        try {
          await requestJson('/plans/p1/draft', { method: 'PUT', body: {} });
        } catch (err) {
          hardErr = err;
        }
        expect(hardErr).toBeInstanceOf(ApiError);
        const hardMsg = (hardErr as ApiError).message;
        expect(hardMsg).toContain('2');
        expect(hardMsg).toContain('40HQ');
        expect(hardMsg).toContain('32600 kg');
        expect(hardMsg).toContain('≤ 30480 kg');
        if (locale === 'en') {
          expect(hardMsg).not.toMatch(cjkPattern);
          expect(hardMsg).toContain('VGM Weight');
        } else {
          expect(hardMsg).toContain('VGM 总重');
        }
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
