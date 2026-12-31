import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cartItems, type CartItem } from './cartState';
import { CartService } from './CartService';
import * as cartSync from './cartSync';
import * as continuity from './cartContinuity';
import {
  clearCheckoutAttempt,
  getPendingCheckoutKey,
  startCheckoutAttempt,
} from './checkoutAttempt';
import {
  demoCheckout,
  demoResultText,
  getDemoInterruption,
  getDemoLease,
  getOrphanedDemoNotice,
  getUnresolvedDemoChoices,
  acknowledgeUnverifiableDemoAttempt,
  createInterruptedCartGuard,
  getUnverifiableDemoNotice,
  type DemoCheckoutChoices,
  type DemoCheckoutOrder,
} from './demoCheckout';

function storageMock() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
}

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) };
}

const CART: CartItem[] = [{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 2 }];
const CHOICES: DemoCheckoutChoices = { delivery: 'pickup', method: 'card', outcome: 'pending' };
const ORDER: DemoCheckoutOrder = {
  orderId: 101,
  status: 'pending',
  delivery: 'pickup',
  method: 'mercadopago',
  shipping: 0,
  total: 200,
};

function startLease(allocatedAt: string): void {
  document.cookie = 'm3d_demo_csrf=demo.sig';
  sessionStorage.setItem(
    'm3d_demo_session',
    JSON.stringify({
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { allocatedAt },
    }),
  );
}

describe('demo checkout recovery', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const posts = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/checkout'));

  beforeEach(() => {
    cartSync.resetCartSync();
    clearCheckoutAttempt();
    fetchMock = vi.fn();
    vi.stubGlobal('localStorage', storageMock());
    vi.stubGlobal('sessionStorage', storageMock());
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      location: { port: '' },
    });
    vi.stubGlobal('document', { cookie: '', addEventListener: vi.fn() });
    vi.stubGlobal('fetch', fetchMock);
    startLease('A');
    cartItems.set(CART);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps an interrupted lease hidden across later cart arrays but allows a replacement', () => {
    const guard = createInterruptedCartGuard();
    const lease = getDemoLease();
    guard.interrupt(lease);
    expect(guard.isInterrupted()).toBe(true);
    cartItems.set([{ ...CART[0], quantity: 3 }]);
    expect(guard.isInterrupted()).toBe(true);
    document.cookie = 'm3d_demo_csrf=replacement.sig';
    startLease('B');
    expect(guard.isInterrupted()).toBe(false);
  });

  it('preserves the demo warning when a registered checkout clears its key', () => {
    sessionStorage.setItem('m3d_demo_checkout_unverifiable', '1');
    document.cookie = 'm3d_user=x';
    startCheckoutAttempt();
    clearCheckoutAttempt();
    expect(getUnverifiableDemoNotice()).not.toBeNull();
    expect(getPendingCheckoutKey()).toBeNull();
  });

  it('preserves an unmarked unknown-lease demo warning before a registered attempt replaces its key', async () => {
    sessionStorage.removeItem('m3d_demo_session');
    fetchMock.mockRejectedValueOnce(new Error('down'));
    expect(await demoCheckout(CHOICES)).toMatchObject({ ok: false, unresolved: true });
    const demoKey = getPendingCheckoutKey();
    expect(demoKey).toBeTruthy();
    expect(sessionStorage.getItem('m3d_demo_checkout_unverifiable')).toBeNull();

    vi.resetModules();
    document.cookie = 'm3d_user=x';
    const attempts = await import('./checkoutAttempt');
    const registeredKey = attempts.startCheckoutAttempt();
    expect(registeredKey).not.toBe(demoKey);
    expect(attempts.getPendingCheckoutKey()).toBe(registeredKey);
    expect(sessionStorage.getItem('m3d_demo_checkout_unverifiable')).toBe('1');
    attempts.clearCheckoutAttempt();
    expect(attempts.getPendingCheckoutKey()).toBeNull();
    vi.resetModules();
    const reloaded = await import('./demoCheckout');
    startLease('B');
    (await import('./cartState')).cartItems.set(CART);
    expect(reloaded.getUnverifiableDemoNotice()).toMatchObject({ ordersLink: true });
    expect(await reloaded.demoCheckout(CHOICES)).toMatchObject({ ok: false, unresolved: true });
    expect(posts()).toHaveLength(1);
  });

  it('does not acknowledge on a changed lease or clear a registered attempt', () => {
    sessionStorage.setItem('m3d_demo_checkout_unverifiable', '1');
    const reviewed = getDemoLease();
    document.cookie = 'm3d_user=x';
    const key = startCheckoutAttempt();
    expect(acknowledgeUnverifiableDemoAttempt(reviewed)).toBe(false);
    expect(getPendingCheckoutKey()).toBe(key);
    expect(getUnverifiableDemoNotice()).not.toBeNull();
  });

  it('acknowledges a demo warning without clearing a registered checkout key', () => {
    document.cookie = 'm3d_user=x';
    const key = startCheckoutAttempt();
    startLease('B');
    sessionStorage.setItem('m3d_demo_checkout_unverifiable', '1');
    expect(acknowledgeUnverifiableDemoAttempt(getDemoLease())).toBe(true);
    expect(getPendingCheckoutKey()).toBe(key);
    expect(getUnverifiableDemoNotice()).toBeNull();
  });

  it('never submits once the demo ended, so nothing reaches a registered session', async () => {
    document.cookie = 'm3d_user=x';

    expect(await demoCheckout(CHOICES)).toMatchObject({ ok: false, unresolved: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cartItems.get()).toEqual(CART);
  });

  it('does not replay an unresolved attempt into a different lease', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));
    await demoCheckout(CHOICES);

    startLease('B');
    expect(getUnresolvedDemoChoices()).toBeNull();
    await demoCheckout({ delivery: 'pickup', method: 'transfer' });

    const [first, second] = posts().map((call) => call[1]);
    expect(second.headers['Idempotency-Key']).not.toBe(first.headers['Idempotency-Key']);
    expect(JSON.parse(second.body).method).toBe('transfer');
  });

  it('does not replay a same-page attempt after the shared cookie changes', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await demoCheckout(CHOICES);
    document.cookie = 'm3d_demo_csrf=replacement.sig';
    expect(getUnresolvedDemoChoices()).toBeNull();
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));
    await demoCheckout({ delivery: 'pickup', method: 'transfer' });
    const [first, second] = posts().map((call) => call[1]);
    expect(second.headers['Idempotency-Key']).not.toBe(first.headers['Idempotency-Key']);
    expect(JSON.parse(second.body).method).toBe('transfer');
  });

  it('keeps the attempt and its choices for the same lease', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await demoCheckout(CHOICES);

    startLease('A');
    expect(getUnresolvedDemoChoices()).toEqual(CHOICES);
  });

  it('explains an expiry and leaves the cart that replaced the demo one alone', async () => {
    const registered = [{ ...CART[0], productId: 9 }];
    const lease = getDemoLease();
    fetchMock.mockImplementationOnce(() => {
      // Expiry and reset while the request is in the air.
      document.cookie = '';
      cartItems.set(registered);
      return Promise.resolve(jsonResponse(201, ORDER));
    });

    const result = await demoCheckout(CHOICES);

    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('venció') });
    expect(cartItems.get()).toEqual(registered);
    expect(getDemoInterruption(lease, result, false)).toEqual({
      message: expect.stringContaining('No reenviamos'),
      ordersLink: false,
    });
  });

  it('does not match a known lease to an unknown lease', () => {
    const known = getDemoLease();
    sessionStorage.removeItem('m3d_demo_session');
    expect(getDemoInterruption(known, null, false)).not.toBeNull();
  });

  it('expires a reset checkout without modifying the cart', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { code: 'SANDBOX_RESET' }));
    const result = await demoCheckout(CHOICES);
    expect(result).toMatchObject({
      ok: false,
      expired: true,
      message: expect.stringContaining('venció'),
    });
    expect(cartItems.get()).toEqual(CART);
  });

  it('does not clear a replacement cart when a successful response arrives', async () => {
    const replacement = [{ ...CART[0], productId: 9 }];
    fetchMock.mockImplementationOnce(() => {
      cartItems.set(replacement);
      return Promise.resolve(jsonResponse(201, ORDER));
    });
    expect(await demoCheckout(CHOICES)).toMatchObject({ ok: true });
    expect(cartItems.get()).toEqual(replacement);
  });

  it.each(['local', 'other tab'])(
    'keeps identical lines after a new buyer edit (%s)',
    async (source) => {
      localStorage.setItem('m3d_demo_cart', JSON.stringify(CART));
      CartService.loadCartFromStorage();
      fetchMock.mockImplementationOnce(() => {
        if (source === 'local') {
          CartService.removeFromCart(1);
          CartService.addToCart({ id: 1, name: 'X', image: 'a.jpg', price: 100 }, 2);
        } else {
          localStorage.setItem('m3d_demo_cart_edit', 'another-tab-edit');
          CartService.loadCartFromStorage();
        }
        return Promise.resolve(jsonResponse(201, ORDER));
      });
      expect(await demoCheckout(CHOICES)).toMatchObject({ ok: true });
      expect(cartItems.get()).toEqual(CART);
      expect(JSON.parse(localStorage.getItem('m3d_demo_cart') ?? '[]')).toEqual(CART);
      expect(cartSync.hasPendingSync()).toBe(source === 'local');
    },
  );

  it('clears the ordered rows even when the same cart was republished mid-request', async () => {
    const discard = vi.spyOn(cartSync, 'discardPendingSync');
    fetchMock.mockImplementationOnce(() => {
      cartItems.set(CART.map((item) => ({ ...item })));
      return Promise.resolve(jsonResponse(201, ORDER));
    });
    expect(await demoCheckout(CHOICES)).toMatchObject({ ok: true });
    expect(cartItems.get()).toEqual([]);
    expect(discard).toHaveBeenCalled();
  });

  it.each(['rejected', 'interrupted'] as const)(
    'does not restore demo rows into the cart that follows after a %s sync',
    async (failure) => {
      const own = [{ ...CART[0], productId: 9 }];
      fetchMock.mockImplementationOnce(() => {
        document.cookie = 'm3d_user=x';
        cartItems.set(own);
        return failure === 'rejected'
          ? Promise.resolve(jsonResponse(400, {}))
          : Promise.reject(new Error('down'));
      });
      expect(await cartSync.syncToBackend([{ ...CART[0], quantity: 3 }], CART)).toBe(false);
      expect(cartItems.get()).toEqual(own);
      expect(localStorage.getItem('cart')).toBeNull();
      expect(window.dispatchEvent).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'cart-sync-error' }),
      );
    },
  );

  describe('renewal in another tab', () => {
    const expiry = '2030-01-01T00:00:00Z';
    const session = jsonResponse(200, {
      active: true,
      role: 'USER',
      user: { idUser: 1 },
      lease: { absoluteExpiresAt: expiry },
    });
    const puts = () => fetchMock.mock.calls.filter(([, init]) => init.method === 'PUT');
    const rotate = () => {
      document.cookie = 'm3d_demo_csrf=rotated.sig';
    };
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(continuity, 'captureCartIdentity').mockReturnValue({
        expiry,
        userId: 1,
        role: 'USER',
      });
      localStorage.setItem('m3d_demo_cart', JSON.stringify(CART));
      CartService.loadCartFromStorage();
    });
    afterEach(() => vi.useRealTimers());

    it('keeps an unsent edit across an unavailable probe and hydration', async () => {
      CartService.updateQuantity(1, 3);
      rotate();
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          url.endsWith('/session') ? jsonResponse(503, {}) : jsonResponse(200, { items: [] }),
        ),
      );
      expect(await cartSync.flushCartSync()).toBe(false);
      await CartService.hydrateFromServer();
      expect(cartItems.get()).toEqual([{ ...CART[0], quantity: 3 }]);
      expect(cartSync.hasPendingSync()).toBe(true);
      expect(puts()).toHaveLength(0);
    });

    it('cannot confirm a failed probe until the quantity reaches the server', async () => {
      CartService.updateQuantity(1, 3);
      rotate();
      fetchMock
        .mockResolvedValueOnce(jsonResponse(503, {}))
        .mockResolvedValueOnce(jsonResponse(503, {}));
      expect(await cartSync.flushCartSync()).toBe(false);
      expect(await cartSync.confirmCartSync()).toBe(false);
      expect(puts()).toHaveLength(0);
      fetchMock.mockResolvedValueOnce(session).mockResolvedValueOnce(jsonResponse(200, {}));
      expect(await cartSync.confirmCartSync()).toBe(true);
      expect(puts()).toHaveLength(1);
      expect(JSON.parse(puts()[0][1].body).items).toEqual([{ productId: 1, quantity: 3 }]);
    });

    it('does not keep the old edit queued after a confirmed replacement', async () => {
      CartService.updateQuantity(1, 3);
      rotate();
      fetchMock.mockResolvedValueOnce(
        jsonResponse(200, {
          active: true,
          role: 'USER',
          user: { idUser: 1 },
          lease: { absoluteExpiresAt: 'other' },
        }),
      );
      expect(await cartSync.flushCartSync()).toBe(false);
      expect(cartSync.hasPendingSync()).toBe(false);
      expect(puts()).toHaveLength(0);
    });

    it('adds the first product after idle renewal only after verification', async () => {
      rotate();
      fetchMock.mockResolvedValueOnce(session).mockResolvedValueOnce(jsonResponse(200, {}));
      CartService.addToCart({ id: 5, name: 'Nueva', image: 'n.jpg', price: 50 });
      expect(cartItems.get()).toEqual(CART);
      await vi.advanceTimersByTimeAsync(350);
      expect(cartItems.get().map((i) => i.productId)).toEqual([1, 5]);
      expect(puts()).toHaveLength(1);
      expect(JSON.parse(puts()[0][1].body).items).toEqual([
        { productId: 1, quantity: 2 },
        { productId: 5, quantity: 1 },
      ]);
    });

    it('reports a delayed add only once it is in the cart', async () => {
      rotate();
      fetchMock.mockResolvedValueOnce(session).mockResolvedValueOnce(jsonResponse(200, {}));
      const onAdded = vi.fn(() => cartItems.get().map((i) => i.productId));
      CartService.addToCart({ id: 5, name: 'Nueva', image: 'n.jpg', price: 50 }, 1, onAdded);
      expect(onAdded).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(350);
      expect(onAdded).toHaveBeenCalledTimes(1);
      expect(onAdded).toHaveReturnedWith([1, 5]);
    });

    it('never reports an add that is dropped', async () => {
      rotate();
      fetchMock.mockResolvedValue(jsonResponse(503, {}));
      const onAdded = vi.fn();
      CartService.addToCart({ id: 5, name: 'Nueva', image: 'n.jpg', price: 50 }, 1, onAdded);
      await vi.advanceTimersByTimeAsync(350);
      expect(cartItems.get()).toEqual(CART);
      expect(onAdded).not.toHaveBeenCalled();
    });
  });

  describe('when the demo ended without notice', () => {
    const own = [{ ...CART[0], productId: 9 }];
    const added = { id: 5, name: 'Nueva', image: 'n.jpg', price: 50 };
    const savedIds = () =>
      (JSON.parse(localStorage.getItem('cart') ?? '[]') as CartItem[]).map((i) => i.productId);

    beforeEach(() => {
      vi.useFakeTimers();
      fetchMock.mockResolvedValue(jsonResponse(200, {}));
      localStorage.setItem('m3d_demo_cart', JSON.stringify(CART));
      localStorage.setItem('cart', JSON.stringify(own));
      CartService.loadCartFromStorage();
      document.cookie = `m3d_user=${encodeURIComponent('{"idRole":2}')}`;
    });
    afterEach(() => vi.useRealTimers());

    it('merges only the guest cart on login after silent demo expiry', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { items: [] }));
      const result = await CartService.hydrateFromServer({ mergeLocal: true });
      expect(result.items).toEqual(own);
      expect(savedIds()).toEqual([9]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [url, init] = fetchMock.mock.calls[1];
      expect(String(url)).toMatch(/\/api\/cart$/);
      expect(init.method).toBe('PUT');
      expect(JSON.parse(init.body).items).toEqual([{ productId: 9, quantity: 2 }]);
    });

    it('adds a product to the regular cart without the demo rows', async () => {
      CartService.addToCart(added);
      expect(savedIds()).toEqual([9, 5]);
      await cartSync.flushCartSync();
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toMatch(/\/api\/cart$/);
      expect(JSON.parse(init.body).items.map((i: CartItem) => i.productId)).toEqual([9, 5]);
    });

    it('shows the regular cart instead of applying an edit made on demo rows', () => {
      CartService.removeFromCart(1);
      expect(CartService.updateQuantity(1, 3)).toBe(false);
      expect(cartItems.get()).toEqual(own);
      expect(savedIds()).toEqual([9]);
    });
  });

  it('does not send a pending demo edit to the session that follows', async () => {
    CartService.loadCartFromStorage();
    CartService.addToCart({ id: 5, name: 'Nueva', image: 'n.jpg', price: 50 });
    document.cookie = `m3d_user=${encodeURIComponent('{"idRole":2}')}`;
    expect(await cartSync.flushCartSync()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not clear a replacement cart after a reset response', async () => {
    const replacement = [{ ...CART[0], productId: 9 }];
    fetchMock.mockImplementationOnce(() => {
      document.cookie = 'm3d_demo_csrf=other.sig';
      cartItems.set(replacement);
      return Promise.resolve(jsonResponse(409, { code: 'SANDBOX_RESET' }));
    });
    expect(await demoCheckout(CHOICES)).toMatchObject({ ok: false });
    expect(cartItems.get()).toEqual(replacement);
  });

  it('keeps a reviewed purchase across a verified same-session CSRF rotation', async () => {
    const state = {
      ...JSON.parse(sessionStorage.getItem('m3d_demo_session')!),
      lease: { absoluteExpiresAt: 'end' },
    };
    sessionStorage.setItem('m3d_demo_session', JSON.stringify(state));
    const review = getDemoLease();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, {}))
      .mockImplementationOnce(() => {
        document.cookie = 'm3d_demo_csrf=rotated.sig';
        return Promise.resolve(jsonResponse(200, state));
      })
      .mockResolvedValueOnce(jsonResponse(201, ORDER));
    expect(await demoCheckout(CHOICES, review)).toEqual({ ok: true, order: ORDER });
    const [first, retry] = posts().map((call) => call[1]);
    expect(retry.headers['X-CSRF-Token']).toBe('rotated.sig');
    expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key']);
    expect(retry.body).toBe(first.body);
  });

  it('does not refresh a replacement session after a late 401', async () => {
    fetchMock.mockImplementationOnce(() => {
      document.cookie = 'm3d_demo_csrf=other.sig';
      return Promise.resolve(jsonResponse(401, {}));
    });
    await demoCheckout(CHOICES);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows an initially cookie-only review to hydrate without changing credentials', () => {
    sessionStorage.removeItem('m3d_demo_session');
    const review = getDemoLease();
    startLease('A');
    expect(getDemoInterruption(review, null, false)).toBeNull();
  });

  it('recovers a persisted attempt with the same absolute expiry after reload', async () => {
    sessionStorage.setItem(
      'm3d_demo_session',
      JSON.stringify({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo' },
        lease: { allocatedAt: 'start', absoluteExpiresAt: 'end' },
      }),
    );
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await demoCheckout(CHOICES);
    sessionStorage.setItem(
      'm3d_demo_session',
      JSON.stringify({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo' },
        lease: { absoluteExpiresAt: 'end' },
      }),
    );
    vi.resetModules();
    const reloaded = await import('./demoCheckout');
    (await import('./cartState')).cartItems.set(CART);
    expect(reloaded.getUnresolvedDemoChoices()).toBeNull();
    const session = JSON.parse(sessionStorage.getItem('m3d_demo_session')!) as unknown;
    fetchMock.mockResolvedValueOnce(jsonResponse(200, session));
    await (await import('../../../config')).hydrateDemoSession();
    expect(reloaded.getUnresolvedDemoChoices()).toEqual(CHOICES);
  });

  it('blocks stale storage before hydration but allows a new purchase after a verified replacement', async () => {
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt: 'old' },
    };
    sessionStorage.setItem('m3d_demo_session', JSON.stringify(session));
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await demoCheckout(CHOICES);
    document.cookie = 'm3d_demo_csrf=new.sig';
    vi.resetModules();
    const reloaded = await import('./demoCheckout');
    (await import('./cartState')).cartItems.set(CART);
    const fresh = { delivery: 'pickup', method: 'transfer' } as const;
    expect(await reloaded.demoCheckout(fresh)).toMatchObject({ ok: false });
    expect(posts()).toHaveLength(1);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { ...session, lease: { absoluteExpiresAt: 'new' } }),
    );
    await (await import('../../../config')).hydrateDemoSession();
    expect(reloaded.getUnresolvedDemoChoices()).toBeNull();
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));
    expect(await reloaded.demoCheckout(fresh)).toMatchObject({ ok: true });
    const [first, second] = posts().map((call) => call[1]);
    expect(second.headers['Idempotency-Key']).not.toBe(first.headers['Idempotency-Key']);
    expect(JSON.parse(second.body).method).toBe('transfer');
  });

  it('does not reuse a stored unknown-lease attempt after module reload', async () => {
    sessionStorage.removeItem('m3d_demo_session');
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await demoCheckout(CHOICES);
    const first = posts()[0][1];
    vi.resetModules();
    const reloaded = await import('./demoCheckout');
    const reloadedCart = await import('./cartState');
    reloadedCart.cartItems.set(CART);
    expect(reloaded.getUnresolvedDemoChoices()).toBeNull();
    expect(JSON.stringify(sessionStorage.getItem('m3d_demo_checkout_choices'))).not.toContain(
      'demo.sig',
    );
    expect(first.headers['Idempotency-Key']).toBeDefined();
    const result = await reloaded.demoCheckout({ delivery: 'pickup', method: 'transfer' });
    expect(result).toMatchObject({
      ok: false,
      unresolved: true,
      message: expect.stringContaining('Mis pedidos'),
    });
    expect(posts()).toHaveLength(1);
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt: 'end' },
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(200, session));
    await (await import('../../../config')).hydrateDemoSession();
    expect(reloaded.getUnresolvedDemoChoices()).toBeNull();
    expect(reloaded.getUnverifiableDemoNotice()).toMatchObject({ ordersLink: true });
    expect(await reloaded.demoCheckout(CHOICES)).toMatchObject({ ok: false, unresolved: true });
    expect(posts()).toHaveLength(1);
  });

  it.each(['hydration', 'cart edit'] as const)(
    'warns after reload when %s invalidates an unknown-lease attempt',
    async (path) => {
      sessionStorage.removeItem('m3d_demo_session');
      fetchMock.mockRejectedValueOnce(new Error('down'));
      await demoCheckout(CHOICES);
      vi.resetModules();
      const reloaded = await import('./demoCheckout');
      const state = await import('./cartState');
      state.cartItems.set(CART);
      startLease('A');
      if (path === 'hydration') {
        fetchMock.mockResolvedValueOnce(
          jsonResponse(200, {
            items: [
              {
                idProduct: 1,
                quantity: 2,
                unitPrice: 100,
                product: { idProduct: 1, nameProduct: 'X', price: 100, image: 'a.jpg' },
              },
            ],
            total: 200,
          }),
        );
        expect((await (await import('./cartHydration')).hydrateFromServer()).ok).toBe(true);
      } else {
        const changed = [{ ...CART[0], quantity: 1 }];
        state.cartItems.set(changed);
        (await import('./cartSync')).scheduleSync(changed, CART);
      }
      expect(reloaded.getUnverifiableDemoNotice()).toMatchObject({ ordersLink: true });
      expect(await reloaded.demoCheckout({ delivery: 'pickup', method: 'transfer' })).toMatchObject(
        {
          ok: false,
          unresolved: true,
          message: expect.stringContaining('Mis pedidos'),
        },
      );
      expect(posts()).toHaveLength(1);
      (await import('./cartSync')).resetCartSync();
      vi.resetModules();
      const again = await import('./demoCheckout');
      (await import('./cartState')).cartItems.set(CART);
      expect(again.getUnverifiableDemoNotice()).toMatchObject({ ordersLink: true });
      expect(again.acknowledgeUnverifiableDemoAttempt(again.getDemoLease())).toBe(true);
      expect(again.getUnverifiableDemoNotice()).toBeNull();
      fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));
      expect(await again.demoCheckout({ delivery: 'pickup', method: 'transfer' })).toMatchObject({
        ok: true,
      });
      expect(posts()).toHaveLength(2);
      expect(posts()[1][1].headers['Idempotency-Key']).not.toBe(
        posts()[0][1].headers['Idempotency-Key'],
      );
      expect(JSON.parse(posts()[1][1].body).method).toBe('transfer');
      (await import('./cartSync')).resetCartSync();
    },
  );

  it('keeps the same lease across the actual start and hydration response shapes', () => {
    const state = { active: true, role: 'USER', user: { idUser: 1, firstName: 'Demo' } };
    sessionStorage.setItem(
      'm3d_demo_session',
      JSON.stringify({ ...state, lease: { allocatedAt: 'start', absoluteExpiresAt: 'end' } }),
    );
    const lease = getDemoLease();
    sessionStorage.setItem(
      'm3d_demo_session',
      JSON.stringify({ ...state, lease: { absoluteExpiresAt: 'end' } }),
    );
    expect(getDemoInterruption(lease, null, false)).toBeNull();
  });

  it('interrupts an open review when the shared demo cookie changes', async () => {
    const lease = getDemoLease();
    document.cookie = 'm3d_demo_csrf=other.sig';
    expect(getDemoInterruption(lease, null, false)).not.toBeNull();
    expect(await demoCheckout(CHOICES, lease)).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('closes an open step without a result when the lease changes', () => {
    const lease = getDemoLease();
    expect(getDemoInterruption(lease, null, false)).toBeNull();

    startLease('B');
    expect(getDemoInterruption(lease, null, false)).toMatchObject({ ordersLink: false });
  });

  it('keeps an explanation when a failure leaves the cart empty', () => {
    const lease = getDemoLease();
    const failed = { ok: false, unresolved: false, message: 'Tu carrito había cambiado.' } as const;

    expect(getDemoInterruption(lease, failed, true)).toEqual({
      message: failed.message,
      ordersLink: false,
    });
    expect(getDemoInterruption(lease, { ...failed, unresolved: true }, true)).toEqual({
      message: expect.stringContaining('Mis pedidos'),
      ordersLink: true,
    });
    expect(getDemoInterruption(lease, failed, false)).toBeNull();
  });

  it('points to the orders when an unresolved attempt finds its cart emptied', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await demoCheckout(CHOICES);
    expect(getOrphanedDemoNotice()).toBeNull();

    cartItems.set([]);
    expect(getOrphanedDemoNotice()).toMatchObject({ ordersLink: true });

    startLease('B');
    expect(getOrphanedDemoNotice()).toBeNull();
  });

  it('gives a next step for a pending hosted payment without a link', () => {
    expect(demoResultText(ORDER)).toContain('Actualizar estado');
    expect(
      demoResultText({ ...ORDER, redirectUrl: 'https://www.mercadopago.com.ar/pay' }),
    ).toContain('Te estamos llevando');
    expect(demoResultText({ ...ORDER, redirectUrl: 'https://evil.example/pay' })).toContain(
      'no lo abrimos',
    );
    expect(demoResultText({ ...ORDER, method: 'cash' })).toContain('cuando lo retires');
    expect(demoResultText({ ...ORDER, status: 'approved' })).toContain('pago simulado');
  });
});
