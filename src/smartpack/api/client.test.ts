import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  authApi,
  ordersApi,
  plansApi,
  setSessionExpiredHandler,
} from './client';

function createDeferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('API client session epoch isolation (R3-P0-1)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setSessionExpiredHandler(() => {});
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setSessionExpiredHandler(() => {});
    vi.restoreAllMocks();
  });

  it('aborts 401 refresh and sessionExpiredHandler when logout happens before stale saveDraft resolves', async () => {
    const staleFetch = createDeferred<Response>();
    const expiredHandler = vi.fn();
    setSessionExpiredHandler(expiredHandler);

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/plans/plan-a/draft')) {
        return staleFetch.promise;
      }
      if (url.includes('/auth/logout')) {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.includes('/auth/refresh')) {
        return Promise.resolve(jsonResponse(200, { user: { userId: 'user-b' } }));
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const pendingSave = plansApi.saveDraft('plan-a', {
      containers: [],
      expectedVersion: 1,
    });

    await authApi.logout();

    staleFetch.resolve(
      jsonResponse(401, {
        error: { code: 'TOKEN_INVALID', message: 'expired' },
      }),
    );

    let caught: unknown;
    try {
      await pendingSave;
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('STALE_SESSION');
    expect(expiredHandler).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/auth/refresh'))).toBe(false);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/plans/plan-a/draft'))).toHaveLength(1);
  });

  it('does not retry a request under a new session if login occurs while refresh is in flight', async () => {
    const refreshDeferred = createDeferred<Response>();
    const expiredHandler = vi.fn();
    setSessionExpiredHandler(expiredHandler);

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders')) {
        return Promise.resolve(
          jsonResponse(401, { error: { code: 'TOKEN_INVALID', message: 'expired' } }),
        );
      }
      if (url.includes('/auth/refresh')) {
        return refreshDeferred.promise;
      }
      if (url.includes('/auth/login')) {
        return Promise.resolve(jsonResponse(200, { user: { userId: 'user-b' } }));
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const pendingOrders = ordersApi.list();
    // Wait a microtask for /orders 401 -> /auth/refresh to start
    await Promise.resolve();
    await Promise.resolve();

    await authApi.login({ username: 'user_b', password: 'secret' });
    refreshDeferred.resolve(jsonResponse(200, { user: { userId: 'user-a' } }));

    let caught: unknown;
    try {
      await pendingOrders;
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('STALE_SESSION');
    expect(expiredHandler).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/orders'))).toHaveLength(1);
  });

  it('rejects a 200 OK response from a previous session after login switches users', async () => {
    const slowOrders = createDeferred<Response>();

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders')) {
        return slowOrders.promise;
      }
      if (url.includes('/auth/login')) {
        return Promise.resolve(jsonResponse(200, { user: { userId: 'user-b' } }));
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const pendingOrders = ordersApi.list();
    await authApi.login({ username: 'user_b', password: 'secret' });

    slowOrders.resolve(jsonResponse(200, { orders: [{ id: 'ord-a' }], items: [], units: [] }));

    let caught: unknown;
    try {
      await pendingOrders;
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('STALE_SESSION');
  });

  it('retries refresh after a rotation conflict and does not expire the session (R10-P1-5)', async () => {
    const expiredHandler = vi.fn();
    setSessionExpiredHandler(expiredHandler);
    let refreshCalls = 0;
    let ordersCalls = 0;

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders')) {
        ordersCalls += 1;
        if (ordersCalls === 1) {
          return Promise.resolve(
            jsonResponse(401, { error: { code: 'TOKEN_INVALID', message: 'expired' } }),
          );
        }
        return Promise.resolve(jsonResponse(200, { orders: [], items: [], units: [] }));
      }
      if (url.includes('/auth/refresh')) {
        refreshCalls += 1;
        if (refreshCalls === 1) {
          return Promise.resolve(
            jsonResponse(401, {
              error: { code: 'REFRESH_CONFLICT', message: 'rotation in progress' },
            }),
          );
        }
        return Promise.resolve(jsonResponse(200, { user: { userId: 'user-a' } }));
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await ordersApi.list();
    expect(result).toEqual({ orders: [], items: [], units: [] });
    expect(refreshCalls).toBe(2);
    expect(ordersCalls).toBe(2);
    expect(expiredHandler).not.toHaveBeenCalled();
  });

  it('keeps the local session when refresh keeps reporting a rotation conflict (R10-P1-5)', async () => {
    const expiredHandler = vi.fn();
    setSessionExpiredHandler(expiredHandler);
    let refreshCalls = 0;

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders')) {
        return Promise.resolve(
          jsonResponse(401, { error: { code: 'TOKEN_INVALID', message: 'expired' } }),
        );
      }
      if (url.includes('/auth/refresh')) {
        refreshCalls += 1;
        return Promise.resolve(
          jsonResponse(401, {
            error: { code: 'REFRESH_CONFLICT', message: 'rotation in progress' },
          }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let caught: unknown;
    try {
      await ordersApi.list();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('REFRESH_CONFLICT');
    expect(refreshCalls).toBe(3);
    expect(expiredHandler).not.toHaveBeenCalled();
  });

  it('still expires the session on a confirmed REFRESH_EXPIRED response (R10-P1-5)', async () => {
    const expiredHandler = vi.fn();
    setSessionExpiredHandler(expiredHandler);

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/orders')) {
        return Promise.resolve(
          jsonResponse(401, { error: { code: 'TOKEN_INVALID', message: 'expired' } }),
        );
      }
      if (url.includes('/auth/refresh')) {
        return Promise.resolve(
          jsonResponse(401, { error: { code: 'REFRESH_EXPIRED', message: 'session expired' } }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let caught: unknown;
    try {
      await ordersApi.list();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe('TOKEN_INVALID');
    expect(expiredHandler).toHaveBeenCalledTimes(1);
  });
});
