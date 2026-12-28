import { afterEach, describe, expect, it, vi } from 'vitest';

const ensureRefreshedMock = vi.fn();
vi.mock('./refreshSingleFlight', () => ({
  ensureRefreshed: ensureRefreshedMock,
}));

function stubCookie(cookie: string) {
  vi.stubGlobal('document', { cookie });
}

function stubCookieJar(initialCookie: string) {
  const cookies = new Map<string, string>();
  for (const part of initialCookie.split('; ').filter(Boolean)) {
    const eqIndex = part.indexOf('=');
    if (eqIndex > 0) {
      cookies.set(part.slice(0, eqIndex), part.slice(eqIndex + 1));
    }
  }
  const writes: string[] = [];
  const doc = {
    get cookie(): string {
      return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    set cookie(value: string) {
      writes.push(value);
      const [pair, ...attrs] = value.split(';').map((s) => s.trim());
      const eqIndex = pair.indexOf('=');
      if (eqIndex <= 0) return;
      const name = pair.slice(0, eqIndex);
      const val = pair.slice(eqIndex + 1);
      if (attrs.some((attr) => /^max-age=0$/i.test(attr))) {
        cookies.delete(name);
      } else {
        cookies.set(name, val);
      }
    },
  };
  vi.stubGlobal('document', doc);
  return { writes, doc };
}

function stubWindowLocation(initialHref = '') {
  const assign = vi.fn((url: string) => {
    win.location.href = url;
  });
  const win = {
    location: {
      href: initialHref,
      assign,
    },
  };
  vi.stubGlobal('window', win);
  return { win, assign };
}

function stubBroadcastChannel() {
  const instances: Array<{
    name: string;
    messages: unknown[];
    closed: boolean;
  }> = [];

  class FakeBroadcastChannel {
    readonly name: string;
    private readonly record: { name: string; messages: unknown[]; closed: boolean };

    constructor(name: string) {
      this.name = name;
      this.record = { name, messages: [], closed: false };
      instances.push(this.record);
    }

    postMessage(message: unknown) {
      this.record.messages.push(message);
    }

    close() {
      this.record.closed = true;
    }
  }

  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  return instances;
}

// Task 3.6 (design.md D6): retries exactly once on 401 after a successful
// refresh, re-running `withCredentials`; on a failed refresh ends the
// session (best-effort logout call) and redirects to /login without
// retrying; never retries a second time; never wraps the refresh call
// itself (guaranteed here by mocking `ensureRefreshed` out of
// `refreshSingleFlight.ts` entirely, so a failure to isolate it would
// surface as an extra unexpected fetch call below).
//
// Deliberately does NOT import `session.service.ts`'s `clearSession()` —
// `config.ts` re-exports `authFetch`, and `session.service.ts` imports
// `config.ts` itself, so routing through it here would recreate exactly
// the import cycle D6 designs `lib/http` to avoid (see apply-progress).
describe('authFetch', () => {
  afterEach(async () => {
    const { resetAuthFetchStateForTests } = await import('./authFetch');
    resetAuthFetchStateForTests();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([
    '/api/demo/orders/checkout',
    '/api/demo/orders/41/payment/retry',
    '/api/demo/orders/41/payment/reconcile',
    '/api/demo/orders/41/payment/qr',
  ])('does not replay %s after refresh replaces the demo identity', async (url) => {
    const { doc } = stubCookieJar('m3d_demo_csrf=old.sig');
    const unauthorized = new Response(null, { status: 401 });
    const fetchMock = vi.fn().mockImplementation((target: string) => {
      if (target.includes('/session/refresh')) {
        doc.cookie = 'm3d_demo_csrf=new.sig';
        return Promise.resolve(new Response('{}', { status: 200 }));
      }
      return Promise.resolve(unauthorized);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { authFetch } = await import('./authFetch');
    await authFetch(url, { method: 'POST' });
    expect(fetchMock.mock.calls.filter(([target]) => target === url)).toHaveLength(1);
  });

  it.each([
    '/api/demo/orders/41/payment/retry',
    '/api/demo/orders/41/payment/reconcile',
    '/api/demo/orders/41/payment/qr',
  ])('replays %s with rotated credentials only for the confirmed buyer', async (url) => {
    const { doc } = stubCookieJar('m3d_demo_csrf=old.sig');
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Buyer' },
      lease: { absoluteExpiresAt: '2027-01-01T12:00:00.000Z' },
    };
    vi.stubGlobal('sessionStorage', { getItem: () => JSON.stringify(session), setItem: vi.fn() });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(() => {
        doc.cookie = 'm3d_demo_csrf=rotated.sig';
        return Promise.resolve(Response.json(session));
      })
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { authFetch } = await import('./authFetch');
    const init = url.endsWith('retry')
      ? { method: 'POST', headers: { 'Idempotency-Key': 'original' }, body: '{}' }
      : { method: 'POST' };
    expect((await authFetch(url, init)).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenNthCalledWith(3, url, {
      ...init,
      credentials: 'include',
      headers: { ...init.headers, 'X-CSRF-Token': 'rotated.sig' },
    });
  });

  it.each([
    '/api/demo/orders/checkout',
    '/api/demo/orders/41/payment/retry',
    '/api/demo/orders/41/payment/reconcile',
    '/api/demo/orders/41/payment/qr',
  ])('guards the initial send of %s during a pending refresh', async (url) => {
    for (const replacement of [false, true]) {
      const { doc } = stubCookieJar('m3d_demo_csrf=old.sig');
      const session = {
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Buyer' },
        lease: { absoluteExpiresAt: '2027-01-01T12:00:00.000Z' },
      };
      let stored = JSON.stringify(session);
      vi.stubGlobal('sessionStorage', {
        getItem: () => stored,
        setItem: (_key: string, value: string) => {
          stored = value;
        },
      });
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      let ready!: () => void;
      const decoding = new Promise<void>((resolve) => {
        ready = resolve;
      });
      let cartReads = 0;
      const fetchMock = vi.fn().mockImplementation((target: string) => {
        if (target.includes('/session/refresh')) {
          return Promise.resolve({
            ok: true,
            json: async () => {
              ready();
              await hold;
              return replacement
                ? { ...session, lease: { absoluteExpiresAt: '2028-01-01T12:00:00.000Z' } }
                : session;
            },
          });
        }
        return Promise.resolve(
          new Response(null, {
            status: target === '/api/demo/cart' && ++cartReads === 1 ? 401 : 200,
          }),
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      const { authFetch } = await import('./authFetch');
      const first = authFetch('/api/demo/cart');
      await decoding;
      const payment = authFetch(url, { method: 'POST' });
      release();
      expect((await payment).status).toBe(replacement ? 401 : 200);
      await first;
      expect(fetchMock.mock.calls.filter(([target]) => target === url)).toHaveLength(
        replacement ? 0 : 1,
      );
      expect(doc.cookie).toBe('m3d_demo_csrf=old.sig');
    }
  });

  it('does not adopt another tab’s cookie while decoding a successful renewal', async () => {
    const { doc } = stubCookieJar('m3d_demo_csrf=old.sig');
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt: '2027-01-01T12:00:00.000Z' },
    };
    const setItem = vi.fn();
    vi.stubGlobal('sessionStorage', { getItem: () => JSON.stringify(session), setItem });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(() => {
        doc.cookie = 'm3d_demo_csrf=renewal.sig';
        return Promise.resolve({
          ok: true,
          json: async () => {
            doc.cookie = 'm3d_demo_csrf=replacement.sig';
            return session;
          },
        });
      })
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/demo/orders/checkout', { method: 'POST' });
    expect(result.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(setItem).not.toHaveBeenCalled();
    expect(doc.cookie).toBe('m3d_demo_csrf=replacement.sig');
  });

  it.each([true, false])(
    'shares a pending renewal without losing its credential (replacement: %s)',
    async (replacement) => {
      const { doc } = stubCookieJar('m3d_demo_csrf=old.sig');
      const session = {
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo' },
        lease: { absoluteExpiresAt: '2027-01-01T12:00:00.000Z' },
      };
      vi.stubGlobal('sessionStorage', {
        getItem: () => JSON.stringify(session),
        setItem: vi.fn(),
        removeItem: vi.fn(),
      });
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      let ready!: () => void;
      const decoding = new Promise<void>((resolve) => {
        ready = resolve;
      });
      let second401!: () => void;
      const secondResponse = new Promise<Response>((resolve) => {
        second401 = () => resolve(new Response(null, { status: 401 }));
      });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockReturnValueOnce(secondResponse)
        .mockImplementationOnce(() => {
          doc.cookie = 'm3d_demo_csrf=renewal.sig';
          return Promise.resolve({
            ok: true,
            json: async () => {
              ready();
              await hold;
              return session;
            },
          });
        })
        .mockResolvedValue(new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const { authFetch } = await import('./authFetch');
      const first = authFetch('/api/demo/orders/checkout', { method: 'POST' });
      const second = authFetch(
        replacement ? '/api/demo/cart' : '/api/demo/orders/41/payment/reconcile',
        { method: replacement ? 'GET' : 'POST' },
      );
      await decoding;
      second401();
      await Promise.resolve();
      if (replacement) doc.cookie = 'm3d_demo_csrf=replacement.sig';
      release();
      const results = await Promise.all([first, second]);
      expect(doc.cookie).toBe(
        replacement ? 'm3d_demo_csrf=replacement.sig' : 'm3d_demo_csrf=renewal.sig',
      );
      expect(results.map((r) => r.status)).toEqual(replacement ? [401, 401] : [200, 200]);
      expect(fetchMock).toHaveBeenCalledTimes(replacement ? 3 : 5);
    },
  );

  it('preserves a replacement during role-switch renewal', async () => {
    const { doc } = stubCookieJar('m3d_demo_csrf=original.sig');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(() => {
        doc.cookie = 'm3d_demo_csrf=renewed.sig';
        return Promise.resolve({
          ok: true,
          json: async () => {
            doc.cookie = 'm3d_demo_csrf=replacement.sig';
            return {};
          },
        });
      });
    vi.stubGlobal('fetch', fetchMock);
    const { switchDemoRole } = await import('./demoSessionClient');
    expect((await switchDemoRole('STAFF')).ok).toBe(false);
    expect(doc.cookie).toBe('m3d_demo_csrf=replacement.sig');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a valid renewal when another request starts during decoding', async () => {
    const { doc } = stubCookieJar('m3d_demo_csrf=original.sig');
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt: '2027-01-01T12:00:00.000Z' },
    };
    vi.stubGlobal('sessionStorage', { getItem: () => JSON.stringify(session), setItem: vi.fn() });
    const { authFetch } = await import('./authFetch');
    let second!: Promise<Response>;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(() => {
        doc.cookie = 'm3d_demo_csrf=renewed.sig';
        return Promise.resolve({
          ok: true,
          json: async () => {
            second = authFetch('/api/demo/cart');
            return session;
          },
        });
      })
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await authFetch('/api/demo/orders/checkout', { method: 'POST' })).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('hydrates a cold tab after a successful rotating refresh', async () => {
    const { doc } = stubCookieJar('m3d_demo_csrf=cold.sig');
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt: '2027-01-01T12:00:00.000Z' },
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(() => {
        doc.cookie = 'm3d_demo_csrf=renewed.sig';
        return Promise.resolve(Response.json(session));
      })
      .mockResolvedValueOnce(Response.json(session));
    vi.stubGlobal('fetch', fetchMock);
    const { hydrateDemoSession } = await import('./demoSessionClient');
    expect(await hydrateDemoSession()).toEqual({ status: 'active', session });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not clear a replacement cookie when a sensitive refresh fails', async () => {
    const { doc } = stubCookieJar('m3d_demo_csrf=old.sig');
    const fetchMock = vi.fn().mockImplementation((target: string) => {
      if (target.includes('/session/refresh')) {
        doc.cookie = 'm3d_demo_csrf=new.sig';
      }
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { authFetch } = await import('./authFetch');
    await authFetch('/api/demo/orders/checkout', { method: 'POST' });
    expect(doc.cookie).toBe('m3d_demo_csrf=new.sig');
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/demo/orders/checkout'),
    ).toHaveLength(1);
  });

  it('does not read demo storage for unrelated requests', async () => {
    stubCookie('m3d_demo_csrf=old.sig');
    const getItem = vi.fn();
    vi.stubGlobal('sessionStorage', { getItem });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    const { authFetch } = await import('./authFetch');
    await authFetch('/api/demo/products', { method: 'GET' });
    expect(getItem).not.toHaveBeenCalled();
  });

  it('retries a cookie-only demo payment when the cookie is unchanged', async () => {
    stubCookie('m3d_demo_csrf=old.sig');
    const fetchMock = vi.fn().mockImplementation((target: string) => {
      if (target.includes('/session/refresh'))
        return Promise.resolve(new Response('{}', { status: 200 }));
      return Promise.resolve(
        new Response(null, {
          status: fetchMock.mock.calls.filter(([url]) => url === target).length === 1 ? 401 : 200,
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/demo/orders/checkout', { method: 'POST' });
    expect(result.status).toBe(200);
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/demo/orders/checkout'),
    ).toHaveLength(2);
  });

  it('passes through untouched on a non-401 response', async () => {
    stubCookie('');
    const ok = new Response(null, { status: 200 });
    const fetchMock = vi.fn().mockResolvedValue(ok);
    vi.stubGlobal('fetch', fetchMock);

    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/products', { method: 'GET' });

    expect(result).toBe(ok);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ensureRefreshedMock).not.toHaveBeenCalled();
  });

  it('retries exactly once on 401 after a successful refresh, re-running withCredentials', async () => {
    stubCookie('m3d_csrf=random.hmac');
    const unauthorized = new Response(null, { status: 401 });
    const retried = new Response(null, { status: 200 });
    const fetchMock = vi.fn().mockResolvedValueOnce(unauthorized).mockResolvedValueOnce(retried);
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(true);

    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/orders/mine', { method: 'GET' });

    expect(result).toBe(retried);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ensureRefreshedMock).toHaveBeenCalledTimes(1);
    const secondCallInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(secondCallInit.credentials).toBe('include');
    expect((secondCallInit.headers as Record<string, string>)['X-CSRF-Token']).toBe('random.hmac');
  });

  it('never retries twice: a 401 on the retried request is returned as-is', async () => {
    stubCookie('');
    const unauthorized = new Response(null, { status: 401 });
    const stillUnauthorized = new Response(null, { status: 401 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(unauthorized)
      .mockResolvedValueOnce(stillUnauthorized);
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(true);

    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/orders/mine', { method: 'GET' });

    expect(result).toBe(stillUnauthorized);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ensureRefreshedMock).toHaveBeenCalledTimes(1);
  });

  it('on a failed refresh for a real session, redirects to /login immediately without waiting on the logout call', async () => {
    // A session existed (m3d_user present) and could not be renewed — that is
    // a genuine expiry, so bouncing to /login is right.
    stubCookie('m3d_user=%7B%22idRole%22%3A2%7D');
    const { win } = stubWindowLocation('');
    const unauthorized = new Response(null, { status: 401 });
    const settles: Array<() => void> = [];
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => Promise.resolve(unauthorized))
      .mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            settles.push(() => resolve(new Response(null, { status: 204 })));
          }),
      );
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(false);

    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/orders/mine', { method: 'GET' });

    // The redirect must not block on the fire-and-forget logout call, which
    // is still in flight at this point (same "never block" spirit as
    // sessionUI.ts's own logout handler).
    expect(win.location.href).toBe('/login');
    expect(result).toBe(unauthorized);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const teardownUrls = fetchMock.mock.calls.slice(1).map(([url]) => String(url));
    expect(teardownUrls.some((u) => u.includes('/api/users/logout'))).toBe(true);
    expect(teardownUrls.some((u) => u.includes('/api/users/refresh/revoke'))).toBe(true);
    for (const [, options] of fetchMock.mock.calls.slice(1)) {
      const init = options as RequestInit;
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('include');
      expect(init.keepalive).toBe(true);
      expect(init.headers).toBeUndefined();
      expect(init.body).toBeUndefined();
    }
    settles.forEach((s) => s());
  });

  // Regression found by the cart e2e, not by any unit test: CartList.astro
  // hydrates the cart on load for EVERY visitor, so a guest browsing /cart
  // issues a credentialed GET, gets 401, fails a refresh it never had a token
  // for — and was then forcibly navigated to /login. A visitor who never
  // logged in must not be bounced anywhere; the caller handles the 401.
  it('does NOT redirect when there was no session to begin with', async () => {
    stubCookie('');
    const { win, assign } = stubWindowLocation('');
    const unauthorized = new Response(null, { status: 401 });
    const fetchMock = vi.fn().mockResolvedValue(unauthorized);
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(false);

    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/cart', { method: 'GET' });

    expect(assign).not.toHaveBeenCalled();
    expect(win.location.href).toBe('');
    expect(result).toBe(unauthorized);
    // No logout call either — there is no session to end.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never calls fetch against the refresh endpoint itself', async () => {
    stubCookie('');
    const unauthorized = new Response(null, { status: 401 });
    const fetchMock = vi.fn().mockResolvedValue(unauthorized);
    vi.stubGlobal('fetch', fetchMock);
    stubWindowLocation('');
    ensureRefreshedMock.mockResolvedValue(false);

    const { authFetch } = await import('./authFetch');
    await authFetch('/api/orders/mine', { method: 'GET' });

    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain('/api/users/refresh');
    }
  });

  it('calls both /api/users/logout and /api/users/refresh/revoke on failed refresh when session exists', async () => {
    stubCookie('m3d_user=%7B%22idRole%22%3A2%7D');
    stubWindowLocation('');
    const unauthorized = new Response(null, { status: 401 });
    const fetchMock = vi.fn().mockResolvedValue(unauthorized);
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(false);

    const { authFetch } = await import('./authFetch');
    await authFetch('/api/orders/mine', { method: 'GET' });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.some((u) => u.includes('/api/users/logout'))).toBe(true);
    expect(urls.some((u) => u.includes('/api/users/refresh/revoke'))).toBe(true);
    for (const [, options] of fetchMock.mock.calls.slice(1)) {
      const init = options as RequestInit;
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('include');
      expect(init.keepalive).toBe(true);
      expect(init.headers).toBeUndefined();
      expect(init.body).toBeUndefined();
    }
  });

  it('expires m3d_user and m3d_csrf cookies synchronously and broadcasts logged-out on BroadcastChannel("m3d-session")', async () => {
    const { writes, doc } = stubCookieJar('m3d_user=%7B%22idRole%22%3A1%7D; m3d_csrf=tok.sig');
    const channels = stubBroadcastChannel();
    const { win, assign } = stubWindowLocation('/admin/products');
    const unauthorized = new Response(null, { status: 401 });
    const fetchMock = vi.fn().mockResolvedValue(unauthorized);
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(false);

    const { authFetch } = await import('./authFetch');
    await authFetch('/api/products/1/stock', { method: 'PATCH' });

    expect(doc.cookie).toBe('');
    expect(writes.some((w) => w.startsWith('m3d_user=; Max-Age=0; path=/'))).toBe(true);
    expect(writes.some((w) => w.startsWith('m3d_csrf=; Max-Age=0; path=/'))).toBe(true);
    expect(channels).toHaveLength(1);
    expect(channels[0]?.name).toBe('m3d-session');
    expect(channels[0]?.messages).toEqual([{ type: 'session-changed', state: 'logged-out' }]);
    expect(channels[0]?.closed).toBe(true);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/login');
    expect(win.location.href).toBe('/login');
  });

  it('terminates session and redirects to /login once when the retried request still returns 401 for an authenticated session', async () => {
    const { doc } = stubCookieJar('m3d_user=%7B%22idRole%22%3A1%7D; m3d_csrf=tok.sig');
    const channels = stubBroadcastChannel();
    const { win, assign } = stubWindowLocation('/admin/products');
    const first401 = new Response(null, { status: 401 });
    const retried401 = new Response(null, { status: 401 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(first401)
      .mockResolvedValueOnce(retried401)
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(true);

    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/products/1/stock', { method: 'PATCH' });

    expect(result).toBe(retried401);
    expect(doc.cookie).toBe('');
    expect(channels).toHaveLength(1);
    expect(channels[0]?.messages).toEqual([{ type: 'session-changed', state: 'logged-out' }]);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/login');
    expect(win.location.href).toBe('/login');
    // 1 initial + 1 retry + 1 logout + 1 refresh/revoke = 4
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const teardownUrls = fetchMock.mock.calls.slice(2).map(([url]) => String(url));
    expect(teardownUrls.some((u) => u.includes('/api/users/logout'))).toBe(true);
    expect(teardownUrls.some((u) => u.includes('/api/users/refresh/revoke'))).toBe(true);
  });

  it('performs teardown and redirect at most once across concurrent 401 calls', async () => {
    stubCookieJar('m3d_user=%7B%22idRole%22%3A1%7D; m3d_csrf=tok.sig');
    const channels = stubBroadcastChannel();
    const { win, assign } = stubWindowLocation('/admin/products');

    let resolveSecondRefresh!: (value: boolean) => void;
    const secondRefreshPromise = new Promise<boolean>((resolve) => {
      resolveSecondRefresh = resolve;
    });
    ensureRefreshedMock.mockResolvedValueOnce(false).mockReturnValueOnce(secondRefreshPromise);

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (String(url).includes('/api/users/')) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const { authFetch } = await import('./authFetch');
    const req1 = authFetch('/api/products/1/stock', { method: 'PATCH' });
    const req2 = authFetch('/api/products/2/stock', { method: 'PATCH' });

    await req1;
    // First request already expired m3d_user and triggered teardown/redirect.
    // Now second request's refresh finishes (also false).
    resolveSecondRefresh(false);
    await req2;

    expect(assign).toHaveBeenCalledTimes(1);
    expect(win.location.href).toBe('/login');
    expect(channels).toHaveLength(1);
    const logoutCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/users/logout'),
    );
    const revokeCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/users/refresh/revoke'),
    );
    expect(logoutCalls).toHaveLength(1);
    expect(revokeCalls).toHaveLength(1);
  });

  it('does NOT expire, broadcast, logout, or redirect for a guest receiving a retried 401', async () => {
    const { writes } = stubCookieJar('');
    const channels = stubBroadcastChannel();
    const { win, assign } = stubWindowLocation('/cart');
    const first401 = new Response(null, { status: 401 });
    const retried401 = new Response(null, { status: 401 });
    const fetchMock = vi.fn().mockResolvedValueOnce(first401).mockResolvedValueOnce(retried401);
    vi.stubGlobal('fetch', fetchMock);
    ensureRefreshedMock.mockResolvedValue(true);

    const { authFetch } = await import('./authFetch');
    const result = await authFetch('/api/cart', { method: 'GET' });

    expect(result).toBe(retried401);
    expect(writes).toHaveLength(0);
    expect(channels).toHaveLength(0);
    expect(assign).not.toHaveBeenCalled();
    expect(win.location.href).toBe('/cart');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
