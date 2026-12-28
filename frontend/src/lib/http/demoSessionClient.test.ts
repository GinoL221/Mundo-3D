import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_URL } from './apiBase';
import {
  checkDemoAvailability,
  endDemoSession,
  ensureDemoRefreshed,
  hydrateDemoSession,
  startDemoSession,
  switchDemoRole,
} from './demoSessionClient';
import { DEMO_CSRF_COOKIE_NAME, DEMO_STORAGE_KEY, type DemoSessionState } from './demoSessionState';

function stubEnv(initialCookie = '') {
  const cookies = new Map<string, string>();
  for (const part of initialCookie.split('; ').filter(Boolean)) {
    const idx = part.indexOf('=');
    if (idx > 0) cookies.set(part.slice(0, idx), part.slice(idx + 1));
  }
  const store = new Map<string, string>();
  const events: CustomEvent[] = [];

  vi.stubGlobal('document', {
    get cookie() {
      return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(value: string) {
      const [pair, ...attrs] = value.split(';').map((s) => s.trim());
      const idx = pair.indexOf('=');
      if (idx <= 0) return;
      const name = pair.slice(0, idx);
      if (attrs.some((a) => /^max-age=0$/i.test(a))) cookies.delete(name);
      else cookies.set(name, pair.slice(idx + 1));
    },
  });
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal('window', {
    dispatchEvent: (e: Event) => events.push(e as CustomEvent),
  });
  return { cookies, store, events };
}

const buyerSession: DemoSessionState = {
  active: true,
  role: 'USER',
  user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: 'demo.buyer@sandbox.invalid' },
  lease: { idleExpiresAt: '2026-11-24T01:00:00.000Z' },
};

describe('demoSessionClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('checks availability via GET /api/demo/status and handles 404/network honestly', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ enabled: true }), { status: 200 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockRejectedValueOnce(new Error('offline')),
    );
    await expect(checkDemoAvailability()).resolves.toBe(true);
    await expect(checkDemoAvailability()).resolves.toBe(false);
    await expect(checkDemoAvailability()).resolves.toBe(false);
  });

  it('starts demo session and distinguishes 404 disabled, 503 busy (Retry-After), and 429', async () => {
    const { store } = stubEnv();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(buyerSession), { status: 201 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ code: 'DEMO_SANDBOX_BUSY' }), {
            status: 503,
            headers: { 'Retry-After': '45' },
          }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 429 })),
    );

    await expect(startDemoSession()).resolves.toEqual({ ok: true, session: buyerSession });
    expect(store.has(DEMO_STORAGE_KEY)).toBe(true);
    await expect(startDemoSession()).resolves.toEqual({ ok: false, reason: 'disabled' });
    await expect(startDemoSession()).resolves.toEqual({
      ok: false,
      reason: 'busy',
      retryAfterSeconds: 45,
    });
    await expect(startDemoSession()).resolves.toEqual({ ok: false, reason: 'rate-limit' });
  });

  it('does not report a proxy 503 as occupied slots', async () => {
    stubEnv();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'waking' }), { status: 503 })),
    );
    await expect(startDemoSession()).resolves.toEqual({ ok: false, reason: 'error' });
  });

  it.each([429, 503])('keeps the demo session on a transient refresh %s', async (status) => {
    const { cookies, store, events } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
    store.set(DEMO_STORAGE_KEY, JSON.stringify(buyerSession));
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(new Response(null, { status })),
    );
    await expect(hydrateDemoSession()).resolves.toEqual({ status: 'error' });
    expect(cookies.get(DEMO_CSRF_COOKIE_NAME)).toBe('demo.tok');
    expect(store.get(DEMO_STORAGE_KEY)).toBe(JSON.stringify(buyerSession));
    expect(events).toEqual([]);
  });

  it('hydrates active demo session, refreshes on 401, and clears on unrecoverable expiry or 404', async () => {
    const { cookies } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(buyerSession), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(buyerSession), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(hydrateDemoSession()).resolves.toEqual({
      status: 'active',
      session: buyerSession,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 })));
    await expect(hydrateDemoSession()).resolves.toEqual({ status: 'disabled' });
    expect(cookies.has(DEMO_CSRF_COOKIE_NAME)).toBe(false);
  });

  it('times out a stalled retry GET after a successful refresh without clearing the session', async () => {
    vi.useFakeTimers();
    const { cookies, store, events } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
    const retrySession = { ...buyerSession, role: 'STAFF' as const };
    store.set(DEMO_STORAGE_KEY, JSON.stringify(buyerSession));
    let retrySignal: AbortSignal | undefined;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(retrySession), { status: 200 }))
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        retrySignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          retrySignal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      })
      .mockResolvedValueOnce(new Response(JSON.stringify(retrySession), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    try {
      const hydration = hydrateDemoSession();
      let settled = false;
      void hydration.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        `${API_URL}/api/demo/session`,
        `${API_URL}/api/demo/session/refresh`,
        `${API_URL}/api/demo/session`,
      ]);
      expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST', 'GET']);
      expect(fetchMock.mock.calls.every(([, init]) => init?.credentials === 'include')).toBe(true);
      expect(retrySignal).toBeDefined();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(retrySignal?.aborted).toBe(false);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(retrySignal?.aborted).toBe(true);
      await expect(hydration).resolves.toEqual({ status: 'error' });
      expect(cookies.get(DEMO_CSRF_COOKIE_NAME)).toBe('demo.tok');
      expect(store.get(DEMO_STORAGE_KEY)).toBe(JSON.stringify(retrySession));
      expect(events).toEqual([]);
      await expect(hydrateDemoSession()).resolves.toEqual({
        status: 'active',
        session: retrySession,
      });
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([200, 401])(
    'ignores an in-flight hydration %s once explicit exit begins',
    async (status) => {
      const { events } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
      let resolveGet!: (res: Response) => void;
      const fetchMock = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveGet = resolve;
            }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);
      const hydration = hydrateDemoSession();
      await endDemoSession();
      const response = new Response(null, { status });
      const readBody = vi.spyOn(response, 'json');
      resolveGet(response);
      await expect(hydration).resolves.toEqual({ status: 'inactive' });
      expect(readBody).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(events.map((event) => event.detail.reason)).toEqual(['ended']);
    },
  );

  it.each(['exit', 'role'] as const)(
    'cancels a stalled refresh before %s sends its request',
    async (action) => {
      vi.useFakeTimers();
      const { cookies, store, events } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
      store.set(DEMO_STORAGE_KEY, JSON.stringify(buyerSession));
      const staffSession = { ...buyerSession, role: 'STAFF' };
      const requests: string[] = [];
      let releaseRefresh!: (response: Response) => void;
      const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
        if (requests.length === 0) {
          requests.push('refresh');
          return new Promise<Response>((resolve, reject) => {
            releaseRefresh = resolve;
            init?.signal?.addEventListener(
              'abort',
              () => {
                requests.push('abort');
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true },
            );
          });
        }
        requests.push(init?.method ?? 'GET');
        return Promise.resolve(
          action === 'exit'
            ? new Response(null, { status: 204 })
            : new Response(JSON.stringify(staffSession), { status: 200 }),
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      const refresh = ensureDemoRefreshed();
      const transition = action === 'exit' ? endDemoSession() : switchDemoRole('STAFF');
      try {
        await vi.advanceTimersByTimeAsync(9_999);
        expect(requests).toEqual(['refresh']);
        await vi.advanceTimersByTimeAsync(1);
        expect(requests).toEqual(['refresh', 'abort', action === 'exit' ? 'DELETE' : 'POST']);
        await expect(refresh).resolves.toBe(false);
        if (action === 'exit') {
          await expect(transition).resolves.toBeUndefined();
          expect(cookies.has(DEMO_CSRF_COOKIE_NAME)).toBe(false);
          expect(store.has(DEMO_STORAGE_KEY)).toBe(false);
          expect(events.map((event) => event.detail.reason)).toEqual(['ended']);
        } else {
          await expect(transition).resolves.toEqual({ ok: true, session: staffSession });
          expect(cookies.get(DEMO_CSRF_COOKIE_NAME)).toBe('demo.tok');
          expect(store.get(DEMO_STORAGE_KEY)).toBe(JSON.stringify(staffSession));
          expect(events.map((event) => event.detail.reason)).toEqual(['role-changed']);
        }
      } finally {
        releaseRefresh(new Response(null, { status: 503 }));
        await Promise.all([refresh, transition]);
        vi.useRealTimers();
      }
    },
  );

  it('does not switch another demo when an earlier refresh discovers a replacement', async () => {
    const { cookies } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=before.sig`);
    let transition!: ReturnType<typeof switchDemoRole>;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => {
        document.cookie = `${DEMO_CSRF_COOKIE_NAME}=renewed.sig; path=/`;
        return {
          ok: true,
          json: async () => {
            transition = switchDemoRole('STAFF');
            document.cookie = `${DEMO_CSRF_COOKIE_NAME}=replacement.sig; path=/`;
            return buyerSession;
          },
        };
      })
      .mockResolvedValueOnce(Response.json(buyerSession));
    vi.stubGlobal('fetch', fetchMock);
    expect(await ensureDemoRefreshed()).toBe(false);
    expect(await transition).toEqual({ ok: false, reason: 'expired' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cookies.get(DEMO_CSRF_COOKIE_NAME)).toBe('replacement.sig');
  });

  it('sends a queued cart read after an unrelated 503 with unchanged credentials', async () => {
    stubEnv(`${DEMO_CSRF_COOKIE_NAME}=original.sig`);
    const { authFetch } = await import('./authFetch');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const refresh = ensureDemoRefreshed();
    const read = authFetch('/api/demo/cart');
    expect(await refresh).toBe(false);
    expect((await read).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/demo/cart',
      expect.objectContaining({ headers: { 'X-CSRF-Token': 'original.sig' } }),
    );
  });

  it('checks the credential at dispatch after the pending renewal settles', async () => {
    stubEnv(`${DEMO_CSRF_COOKIE_NAME}=original.sig`);
    const { authFetch } = await import('./authFetch');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const refresh = ensureDemoRefreshed();
    const read = authFetch('/api/demo/cart');
    await refresh;
    document.cookie = `${DEMO_CSRF_COOKIE_NAME}=replacement.sig; path=/`;
    expect((await read).status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('switches a cold tab with the verified cookie of an already running renewal', async () => {
    stubEnv(`${DEMO_CSRF_COOKIE_NAME}=before.sig`);
    let transition!: ReturnType<typeof switchDemoRole>;
    const staff = { ...buyerSession, role: 'STAFF' };
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => {
        document.cookie = `${DEMO_CSRF_COOKIE_NAME}=renewed.sig; path=/`;
        return {
          ok: true,
          json: async () => {
            transition = switchDemoRole('STAFF');
            return buyerSession;
          },
        };
      })
      .mockResolvedValueOnce(Response.json(staff));
    vi.stubGlobal('fetch', fetchMock);
    expect(await ensureDemoRefreshed()).toBe(true);
    expect(await transition).toEqual({ ok: true, session: staff });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      `${API_URL}/api/demo/session/role`,
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-CSRF-Token': 'renewed.sig' }),
      }),
    );
  });

  it('deduplicates concurrent demo refreshes via single-flight POST /api/demo/session/refresh', async () => {
    stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const p1 = ensureDemoRefreshed();
    const p2 = ensureDemoRefreshed();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_URL}/api/demo/session/refresh`,
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    );
    resolveFetch(new Response(JSON.stringify(buyerSession), { status: 200 }));
    await expect(Promise.all([p1, p2])).resolves.toEqual([true, true]);
  });

  it('switches demo role via POST /api/demo/session/role with CSRF, emits role-changed, retries once on 401, and handles 403/401', async () => {
    const { cookies, events } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.r1`);
    const staffSession: DemoSessionState = {
      ...buyerSession,
      role: 'STAFF',
      user: {
        idUser: 2,
        firstName: 'Demo',
        lastName: 'Staff',
        email: 'demo.staff@sandbox.invalid',
      },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(async () => {
        document.cookie = `${DEMO_CSRF_COOKIE_NAME}=demo.r2; path=/`;
        return new Response(JSON.stringify(buyerSession), { status: 200 });
      })
      .mockResolvedValueOnce(new Response(JSON.stringify(staffSession), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(switchDemoRole('STAFF')).resolves.toEqual({ ok: true, session: staffSession });
    expect(events.at(-1)?.detail).toEqual({ reason: 'role-changed' });
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${API_URL}/api/demo/session/role`,
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'demo.r2' },
        body: JSON.stringify({ role: 'STAFF' }),
      }),
    );
    await expect(switchDemoRole('USER')).resolves.toEqual({ ok: false, reason: 'forbidden' });
    await expect(switchDemoRole('USER')).resolves.toEqual({ ok: false, reason: 'expired' });
    expect(cookies.has(DEMO_CSRF_COOKIE_NAME)).toBe(false);
  });

  it('does not broadcast to BroadcastChannel during hydrateDemoSession (prevents cross-tab loops)', async () => {
    stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
    const postMessage = vi.fn();
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        postMessage = postMessage;
        close = vi.fn();
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(buyerSession), { status: 200 })),
    );

    await expect(hydrateDemoSession()).resolves.toEqual({
      status: 'active',
      session: buyerSession,
    });
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('distinguishes transient 5xx/network errors from definitive inactive and skips persisting if ended in flight', async () => {
    const { cookies, store } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.tok`);
    store.set(DEMO_STORAGE_KEY, JSON.stringify(buyerSession));

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 500 })));
    await expect(hydrateDemoSession()).resolves.toEqual({ status: 'error' });
    expect(store.has(DEMO_STORAGE_KEY)).toBe(true);
    expect(cookies.has(DEMO_CSRF_COOKIE_NAME)).toBe(true);

    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('network down')));
    await expect(hydrateDemoSession()).resolves.toEqual({ status: 'error' });
    expect(store.has(DEMO_STORAGE_KEY)).toBe(true);

    let resolveFetch!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
    const pending = hydrateDemoSession();
    cookies.delete(DEMO_CSRF_COOKIE_NAME);
    store.delete(DEMO_STORAGE_KEY);
    resolveFetch(new Response(JSON.stringify(buyerSession), { status: 200 }));
    await expect(pending).resolves.toEqual({ status: 'inactive' });
    expect(store.has(DEMO_STORAGE_KEY)).toBe(false);
  });

  it('keeps m3d_demo_csrf cookie intact until DELETE /api/demo/session is sent and clears local state even on network error', async () => {
    const { cookies, store } = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.exit`);
    store.set(DEMO_STORAGE_KEY, JSON.stringify(buyerSession));
    let csrfCookieDuringDelete: string | undefined;
    const fetchMock = vi.fn().mockImplementation(async () => {
      csrfCookieDuringDelete = cookies.get(DEMO_CSRF_COOKIE_NAME);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await endDemoSession();

    expect(csrfCookieDuringDelete).toBe('demo.exit');
    expect(cookies.has(DEMO_CSRF_COOKIE_NAME)).toBe(false);
    expect(store.has(DEMO_STORAGE_KEY)).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      `${API_URL}/api/demo/session`,
      expect.objectContaining({
        method: 'DELETE',
        credentials: 'include',
        keepalive: true,
        headers: { 'X-CSRF-Token': 'demo.exit' },
      }),
    );

    const env2 = stubEnv(`${DEMO_CSRF_COOKIE_NAME}=demo.err`);
    env2.store.set(DEMO_STORAGE_KEY, JSON.stringify(buyerSession));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')));
    await endDemoSession();
    expect(env2.cookies.has(DEMO_CSRF_COOKIE_NAME)).toBe(false);
    expect(env2.store.has(DEMO_STORAGE_KEY)).toBe(false);
  });
});
