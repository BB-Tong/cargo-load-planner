import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  name: string;
  listeners: Array<(event: { data: unknown }) => void> = [];

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }

  addEventListener(type: string, listener: (event: { data: unknown }) => void) {
    if (type === 'message') this.listeners.push(listener);
  }

  postMessage(data: unknown) {
    for (const instance of FakeBroadcastChannel.instances) {
      if (instance !== this && instance.name === this.name) {
        for (const listener of instance.listeners) listener({ data });
      }
    }
  }

  close() {
    FakeBroadcastChannel.instances = FakeBroadcastChannel.instances.filter((i) => i !== this);
  }
}

type Listener = (event: Record<string, unknown>) => void;

function createFakeWindow() {
  const listeners = new Map<string, Set<Listener>>();
  const reload = vi.fn();
  const win = {
    sessionStorage: createMemoryStorage(),
    localStorage: createMemoryStorage(),
    location: { reload },
    addEventListener(type: string, listener: Listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
  };
  return { win, reload };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const userA = {
  userId: 'user-a',
  organizationId: 'org-1',
  username: 'planner_aion',
  displayName: 'AION Plan',
  role: 'LOAD_PLANNER' as const,
  allowedBrands: ['GAC_AION'] as ('GAC_AION' | 'GAC_TRUMPCHI')[],
  mustChangePassword: false,
};

const userB = {
  userId: 'user-b',
  organizationId: 'org-1',
  username: 'planner_trumpchi',
  displayName: 'Trumpchi Plan',
  role: 'LOAD_PLANNER' as const,
  allowedBrands: ['GAC_TRUMPCHI'] as ('GAC_AION' | 'GAC_TRUMPCHI')[],
  mustChangePassword: false,
};

const identityKeyA = 'org-1:user-a:LOAD_PLANNER:GAC_AION';
const identityKeyB = 'org-1:user-b:LOAD_PLANNER:GAC_TRUMPCHI';
const PAGE_SESSION_STORAGE_KEY = 'smartpack:api-page-session';
const PAGE_SESSION_BROADCAST_KEY = 'smartpack:api-page-session-broadcast';
const PAGE_SESSION_CHANNEL_NAME = 'smartpack-api-page-session';

function headerFromInit(init: RequestInit | undefined): Headers {
  return new Headers(init?.headers);
}

describe('page-bound session identity isolation (R4-P0-1)', () => {
  const originalFetch = globalThis.fetch;
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalBroadcastDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel');

  function setGlobalWindow(win: unknown) {
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: win });
  }

  function setGlobalBroadcastChannel(ctor: unknown) {
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      writable: true,
      value: ctor,
    });
  }

  beforeEach(() => {
    vi.resetModules();
    FakeBroadcastChannel.instances = [];
    setGlobalBroadcastChannel(FakeBroadcastChannel);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
    if (originalBroadcastDescriptor) {
      Object.defineProperty(globalThis, 'BroadcastChannel', originalBroadcastDescriptor);
    } else {
      delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    }
    vi.restoreAllMocks();
  });

  it('attaches the page session token only to session-scoped requests and rotates it from server identity responses', async () => {
    const { win, reload } = createFakeWindow();
    setGlobalWindow(win);

    let meToken = 'token-a-refreshed';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/login')) {
        return jsonResponse(200, { user: userA, pageSessionToken: 'token-a' });
      }
      if (url.includes('/auth/me')) {
        return jsonResponse(200, { user: userA, pageSessionToken: meToken });
      }
      if (url.includes('/orders/import-template')) {
        return new Response('order_no,brand_code\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="SmartPack_Orders_Units_Template.csv"',
          },
        });
      }
      if (url.includes('/steps.csv')) {
        return new Response('step,detail\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': "attachment; filename*=UTF-8''steps-%E6%AD%A5%E9%AA%A4.csv",
          },
        });
      }
      if (url.includes('/orders')) {
        return jsonResponse(200, { orders: [], items: [], units: [] });
      }
      return jsonResponse(200, {});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = await import('./client');
    await client.authApi.login({ username: 'planner_aion', password: 'secret' });

    const loginCall = fetchMock.mock.calls[0];
    expect(headerFromInit(loginCall[1] as RequestInit).get(client.PAGE_SESSION_HEADER)).toBeNull();

    await client.ordersApi.list();
    const ordersCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/orders'))!;
    expect(headerFromInit(ordersCall[1] as RequestInit).get(client.PAGE_SESSION_HEADER)).toBe('token-a');

    // R10-P1-6: downloads carry the page session in the dedicated header, never in the URL.
    const templateFile = await client.requestFile('/api/v1/orders/import-template');
    const templateCall = fetchMock.mock.calls.find(([u]) =>
      String(u).includes('/orders/import-template'),
    )!;
    expect(String(templateCall[0])).toBe('/api/v1/orders/import-template');
    expect(String(templateCall[0])).not.toContain('pageSession');
    expect(headerFromInit(templateCall[1] as RequestInit).get(client.PAGE_SESSION_HEADER)).toBe(
      'token-a',
    );
    expect(templateFile.filename).toBe('SmartPack_Orders_Units_Template.csv');

    await client.ordersApi.downloadTemplate();
    const templateDownloadCall = fetchMock.mock.calls
      .filter(([u]) => String(u).includes('/orders/import-template'))
      .at(-1)!;
    expect(String(templateDownloadCall[0])).toBe('/api/v1/orders/import-template');

    const stepsFile = await client.requestFile(
      '/api/v1/plans/plan-1/containers/ctn-1/steps.csv',
    );
    const stepsCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/steps.csv'))!;
    expect(String(stepsCall[0])).toBe('/api/v1/plans/plan-1/containers/ctn-1/steps.csv');
    expect(String(stepsCall[0])).not.toContain('pageSession');
    expect(headerFromInit(stepsCall[1] as RequestInit).get(client.PAGE_SESSION_HEADER)).toBe(
      'token-a',
    );
    expect(stepsFile.filename).toBe('steps-步骤.csv');

    await client.plansApi.downloadStepsCsv('plan-1', 'ctn-1');
    const stepsDownloadCall = fetchMock.mock.calls
      .filter(([u]) => String(u).includes('/steps.csv'))
      .at(-1)!;
    expect(String(stepsDownloadCall[0])).toBe(
      '/api/v1/plans/plan-1/containers/ctn-1/steps.csv',
    );
    expect(headerFromInit(stepsDownloadCall[1] as RequestInit).get(client.PAGE_SESSION_HEADER)).toBe(
      'token-a',
    );

    // R11-P1-4: the active locale is forwarded to the server steps CSV via lang query.
    await client.plansApi.downloadStepsCsv('plan-1', 'ctn-1', 'en');
    const localizedStepsDownloadCall = fetchMock.mock.calls
      .filter(([u]) => String(u).includes('/steps.csv'))
      .at(-1)!;
    expect(String(localizedStepsDownloadCall[0])).toBe(
      '/api/v1/plans/plan-1/containers/ctn-1/steps.csv?lang=en',
    );
    expect(String(localizedStepsDownloadCall[0])).not.toContain('pageSession');
    expect(
      headerFromInit(localizedStepsDownloadCall[1] as RequestInit).get(client.PAGE_SESSION_HEADER),
    ).toBe('token-a');

    const storedAfterLogin = JSON.parse(
      win.sessionStorage.getItem(PAGE_SESSION_STORAGE_KEY) ?? 'null',
    ) as { token?: string; identityKey?: string } | null;
    expect(storedAfterLogin?.token).toBe('token-a');
    expect(storedAfterLogin?.identityKey).toBe(identityKeyA);

    meToken = 'token-a-rotated';
    await client.authApi.me();
    await client.ordersApi.list();
    const lastOrdersCall = fetchMock.mock.calls
      .filter(([u]) => String(u).includes('/orders'))
      .at(-1)!;
    expect(headerFromInit(lastOrdersCall[1] as RequestInit).get(client.PAGE_SESSION_HEADER)).toBe(
      'token-a-rotated',
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('clears both stores and reloads when a business request is rejected for cross-tab identity mismatch', async () => {
    const { win, reload } = createFakeWindow();
    setGlobalWindow(win);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/login')) {
        return jsonResponse(200, { user: userA, pageSessionToken: 'token-a' });
      }
      if (url.includes('/orders') || url.includes('/plans') || url.includes('/master-data') || url.includes('/integration')) {
        return jsonResponse(401, {
          error: { code: 'SESSION_IDENTITY_MISMATCH', message: 'page identity mismatch' },
        });
      }
      return jsonResponse(200, {});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const i18n = await import('../../i18n');
    const { useAuthStore } = await import('../authStore');
    const { useSmartPackStore } = await import('../store');
    const { useStore } = await import('../../state/store');

    await useAuthStore.getState().login('planner_aion', 'secret');
    expect(useAuthStore.getState().status).toBe('authenticated');

    useSmartPackStore.setState({
      hydrated: true,
      orders: [{ id: 'ord-a' } as never],
      plans: [{ id: 'plan-a' } as never],
      currentUserId: 'user-a',
      activeScopeKey: identityKeyA,
    });
    const baseNativePlan = useStore.getState().plan;
    useStore.setState({
      plan: { ...baseNativePlan, id: 'plan-a' },
      past: [baseNativePlan],
    });

    await useSmartPackStore.getState().hydrateAll();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/auth/refresh'))).toBe(false);

    const authAfter = useAuthStore.getState();
    expect(authAfter.status).toBe('unauthenticated');
    expect(authAfter.user).toBeNull();
    expect(authAfter.sessionExpiredNotice).toBe(
      i18n.t('sp.auth.sessionIdentityMismatchNotice'),
    );

    const spAfter = useSmartPackStore.getState();
    expect(spAfter.orders).toEqual([]);
    expect(spAfter.plans).toEqual([]);
    expect(spAfter.currentUserId).toBeNull();
    expect(spAfter.activeScopeKey).toBeNull();
    expect(spAfter.hydrated).toBe(false);

    const nativeAfter = useStore.getState();
    expect(nativeAfter.plan.id).toBe('');
    expect(nativeAfter.past).toEqual([]);
    expect(nativeAfter.future).toEqual([]);

    expect(win.sessionStorage.getItem(PAGE_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('accepts a same-identity refresh rotation and rejects a refresh whose server identity differs from the page binding', async () => {
    const { win, reload } = createFakeWindow();
    setGlobalWindow(win);

    let refreshBody: unknown = { user: userA, pageSessionToken: 'token-a-2' };
    let ordersCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/login')) {
        return jsonResponse(200, { user: userA, pageSessionToken: 'token-a' });
      }
      if (url.includes('/auth/refresh')) {
        return jsonResponse(200, refreshBody);
      }
      if (url.includes('/orders')) {
        ordersCalls += 1;
        if (ordersCalls === 1) {
          return jsonResponse(401, { error: { code: 'TOKEN_INVALID', message: 'expired' } });
        }
        return jsonResponse(200, { orders: [], items: [], units: [] });
      }
      return jsonResponse(200, {});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = await import('./client');
    const { useAuthStore } = await import('../authStore');
    await useAuthStore.getState().login('planner_aion', 'secret');

    await client.ordersApi.list();
    const retried = fetchMock.mock.calls.filter(([u]) => String(u).includes('/orders'));
    expect(retried).toHaveLength(2);
    expect(headerFromInit(retried[1][1] as RequestInit).get(client.PAGE_SESSION_HEADER)).toBe(
      'token-a-2',
    );
    expect(reload).not.toHaveBeenCalled();

    // Second flow: refresh returns a different account while this tab still binds user A.
    refreshBody = { user: userB, pageSessionToken: 'token-b' };
    ordersCalls = 0;
    let caught: unknown;
    try {
      await client.ordersApi.list();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(client.ApiError);
    expect((caught as InstanceType<typeof client.ApiError>).code).toBe('SESSION_IDENTITY_MISMATCH');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/orders'))).toHaveLength(3);
  });

  it('clears stores and reloads when another tab broadcasts an account change or logout, but ignores same-account broadcasts', async () => {
    const { win, reload } = createFakeWindow();
    setGlobalWindow(win);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/login')) {
        return jsonResponse(200, { user: userA, pageSessionToken: 'token-a' });
      }
      return jsonResponse(200, {});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { useAuthStore } = await import('../authStore');
    const { useSmartPackStore } = await import('../store');

    await useAuthStore.getState().login('planner_aion', 'secret');
    useSmartPackStore.setState({ orders: [{ id: 'ord-a' } as never] });
    const otherTab = new FakeBroadcastChannel(PAGE_SESSION_CHANNEL_NAME);

    // Same account change broadcast must not disturb this tab.
    otherTab.postMessage({ type: 'identity-changed', identityKey: identityKeyA });
    expect(reload).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('authenticated');

    // Different identity broadcast simulates another tab signing in as user B.
    otherTab.postMessage({ type: 'identity-changed', identityKey: identityKeyB });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(useSmartPackStore.getState().orders).toEqual([]);
    expect(win.sessionStorage.getItem(PAGE_SESSION_STORAGE_KEY)).toBeNull();

    // Storage-event fallback notifies this tab too.
    await useAuthStore.getState().login('planner_aion', 'secret');
    useSmartPackStore.setState({ orders: [{ id: 'ord-a-again' } as never] });
    win.dispatch('storage', {
      key: PAGE_SESSION_BROADCAST_KEY,
      newValue: JSON.stringify({ type: 'identity-changed', identityKey: identityKeyB }),
    });
    expect(reload).toHaveBeenCalledTimes(2);
    expect(useSmartPackStore.getState().orders).toEqual([]);

    // Logout in another tab also clears this tab.
    await useAuthStore.getState().login('planner_aion', 'secret');
    otherTab.postMessage({ type: 'logout' });
    expect(reload).toHaveBeenCalledTimes(3);
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('keeps each tab page session isolated in its own sessionStorage while sending its own token', async () => {
    const fetchFor = (user: typeof userA, token: string) =>
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/auth/login')) {
          return jsonResponse(200, { user, pageSessionToken: token });
        }
        if (url.includes('/orders')) {
          return jsonResponse(200, { orders: [], items: [], units: [] });
        }
        return jsonResponse(200, {});
      });

    // Tab 1 with its own sessionStorage (no cross-tab transport configured here).
    const tab1 = createFakeWindow();
    setGlobalWindow({
      sessionStorage: tab1.win.sessionStorage,
      localStorage: tab1.win.localStorage,
      location: tab1.win.location,
    });
    const fetchTab1 = fetchFor(userA, 'token-tab-1');
    globalThis.fetch = fetchTab1 as unknown as typeof fetch;
    vi.resetModules();
    const client1 = await import('./client');
    await client1.authApi.login({ username: 'planner_aion', password: 'secret' });
    await client1.ordersApi.list();
    expect(
      headerFromInit(
        fetchTab1.mock.calls.find(([u]) => String(u).includes('/orders'))![1] as RequestInit,
      ).get(client1.PAGE_SESSION_HEADER),
    ).toBe('token-tab-1');

    // Tab 2 is a separate page runtime with a separate sessionStorage.
    const tab2 = createFakeWindow();
    setGlobalWindow({
      sessionStorage: tab2.win.sessionStorage,
      localStorage: tab2.win.localStorage,
      location: tab2.win.location,
    });
    const fetchTab2 = fetchFor(userB, 'token-tab-2');
    globalThis.fetch = fetchTab2 as unknown as typeof fetch;
    vi.resetModules();
    const client2 = await import('./client');
    await client2.authApi.login({ username: 'planner_trumpchi', password: 'secret' });
    await client2.ordersApi.list();
    expect(
      headerFromInit(
        fetchTab2.mock.calls.find(([u]) => String(u).includes('/orders'))![1] as RequestInit,
      ).get(client2.PAGE_SESSION_HEADER),
    ).toBe('token-tab-2');

    expect(tab1.reload).not.toHaveBeenCalled();
    expect(tab2.reload).not.toHaveBeenCalled();
    expect(tab1.win.sessionStorage.getItem(PAGE_SESSION_STORAGE_KEY)).toContain('token-tab-1');
    expect(tab2.win.sessionStorage.getItem(PAGE_SESSION_STORAGE_KEY)).toContain('token-tab-2');
  });
});
