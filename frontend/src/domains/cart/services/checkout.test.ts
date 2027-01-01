import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkout } from './checkout';
import { cartItems, cartTotal, type CartItem } from './cartState';
import { discardPendingSync, flushCartSync, hasPendingSync, resetCartSync } from './cartSync';
import { clearCheckoutAttempt } from './checkoutAttempt';
import { CartService } from './CartService';

function createLocalStorageMock() {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => (key in store ? store[key] : null)),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
}

function stubCookie(cookie: string) {
  vi.stubGlobal('document', { cookie });
}

const LOGGED_IN_COOKIE = `m3d_user=${encodeURIComponent(JSON.stringify({ idRole: 2 }))}; m3d_csrf=random.hmac`;

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

function seedCart(items: CartItem[]) {
  cartItems.set(items);
}

function serverCart(idProduct: number, quantity: number) {
  const product = { idProduct, nameProduct: 'X', price: 100, image: null };
  return { items: [{ idProduct, quantity, unitPrice: 100, product }], total: 100 * quantity };
}

const SAMPLE_ORDER_DTO = {
  idOrder: 41,
  idUser: 7,
  status: 'AWAITING_PAYMENT',
  items: [
    {
      idOrderItem: 88,
      idProduct: 12,
      productName: 'Maceta Groot',
      quantity: 2,
      unitPrice: 1500,
      subtotal: 3000,
    },
  ],
  totalAmount: 3000,
  createdAt: '2026-08-28T14:03:11.000Z',
  paymentReference: 'MANUAL-41-9f2c1a',
};

describe('checkout', () => {
  let localStorageMock: ReturnType<typeof createLocalStorageMock>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetCartSync();
    clearCheckoutAttempt();
    cartItems.set([]);
    localStorageMock = createLocalStorageMock();
    fetchMock = vi.fn();

    vi.stubGlobal('localStorage', localStorageMock);
    vi.stubGlobal('window', { dispatchEvent: vi.fn() });
    vi.stubGlobal(
      'CustomEvent',
      class {
        type: string;
        detail: unknown;
        constructor(type: string, params?: { detail?: unknown }) {
          this.type = type;
          this.detail = params?.detail;
        }
      },
    );
    vi.stubGlobal('fetch', fetchMock);
    stubCookie('');
  });

  afterEach(() => {
    discardPendingSync();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns UNAUTHENTICATED without calling fetch when there is no session', async () => {
    stubCookie('');
    seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);

    const result = await checkout();

    expect(result).toEqual({ ok: false, code: 'UNAUTHENTICATED', message: expect.any(String) });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cartItems.get()).toHaveLength(1);
  });

  it('awaits flushCartSync() before issuing POST /api/orders (fixes the never-awaited flush bug)', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    // addToCart schedules a pending debounce burst that flushCartSync() must
    // resolve before checkout() is allowed to hit /api/orders.
    CartService.addToCart({ id: 7, name: 'Figura', image: 'a.jpg', price: 100 });

    let resolveCartPut!: (value: { ok: boolean }) => void;
    const cartPutPromise = new Promise<{ ok: boolean }>((resolve) => {
      resolveCartPut = resolve;
    });
    fetchMock.mockImplementationOnce(() => cartPutPromise);
    fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

    const checkoutPromise = checkout();

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    // The flushed PUT /api/cart has not resolved yet, so the orders POST
    // must not have fired.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/cart');

    resolveCartPut({ ok: true });
    const result = await checkoutPromise;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain('/api/orders');
    expect(result.ok).toBe(true);
  });

  it('does not clear the local cart when the server rejects with INSUFFICIENT_STOCK', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([
      { productId: 12, name: 'Maceta Groot', image: 'a.jpg', unitPrice: 1500, quantity: 3 },
    ]);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, {
        error: 'Stock insuficiente para uno o más productos',
        code: 'INSUFFICIENT_STOCK',
        shortages: [{ idProduct: 12, productName: 'Maceta Groot', requested: 3, available: 1 }],
      }),
    );

    const result = await checkout();

    expect(result).toEqual({
      ok: false,
      code: 'INSUFFICIENT_STOCK',
      message: 'Stock insuficiente para uno o más productos',
      shortages: [{ idProduct: 12, productName: 'Maceta Groot', requested: 3, available: 1 }],
    });
    expect(cartItems.get()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not clear the local cart on EMPTY_CART either', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: 'El carrito está vacío', code: 'EMPTY_CART' }),
    );

    const result = await checkout();

    expect(result).toEqual({
      ok: false,
      code: 'EMPTY_CART',
      message: 'El carrito está vacío',
      shortages: undefined,
    });
    expect(cartItems.get()).toHaveLength(1);
  });

  it('clears the local cart WITHOUT scheduling a background sync on success', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([
      { productId: 12, name: 'Maceta Groot', image: 'a.jpg', unitPrice: 1500, quantity: 2 },
    ]);
    fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

    const result = await checkout();

    expect(result).toEqual({ ok: true, idOrder: 41, totalAmount: 3000 });
    expect(cartItems.get()).toEqual([]);
    expect(hasPendingSync()).toBe(false);
    // Only the orders POST fired — no redundant PUT /api/cart [] was scheduled.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends the Idempotency-Key header and credentials on the POST /api/orders call', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);
    fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

    await checkout();

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/orders');
    expect(options.method).toBe('POST');
    expect(options.credentials).toBe('include');
    expect(options.headers['X-CSRF-Token']).toBe('random.hmac');
    expect(typeof options.headers['Idempotency-Key']).toBe('string');
    expect(options.headers['Idempotency-Key'].length).toBeGreaterThan(0);
  });

  it('retries transparently after a 401 triggers a successful refresh (authFetch, task 3.9)', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, {})) // initial POST /api/orders, expired access token
      .mockResolvedValueOnce(jsonResponse(200, {})) // POST /api/users/refresh succeeds
      .mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO)); // retried POST

    const result = await checkout();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toContain('/api/users/refresh');
    expect(result).toEqual({ ok: true, idOrder: 41, totalAmount: 3000 });
  });

  it('reuses the SAME idempotency key on a NETWORK-failure retry of the same attempt', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

    const first = await checkout();
    expect(first).toEqual({ ok: false, code: 'NETWORK', message: expect.any(String) });
    expect(cartItems.get()).toHaveLength(1);

    await checkout();

    const firstKey = fetchMock.mock.calls[0][1].headers['Idempotency-Key'];
    const secondKey = fetchMock.mock.calls[1][1].headers['Idempotency-Key'];
    expect(firstKey).toBe(secondKey);
  });

  it('issues a FRESH idempotency key for a genuinely new attempt after a definitive 4xx rejection', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: 'vacío', code: 'EMPTY_CART' }));
    fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

    await checkout();
    await checkout();

    const firstKey = fetchMock.mock.calls[0][1].headers['Idempotency-Key'];
    const secondKey = fetchMock.mock.calls[1][1].headers['Idempotency-Key'];
    expect(firstKey).not.toBe(secondKey);
  });

  it('maps HTTP 401 after failed refresh to UNAUTHENTICATED with a Spanish message', async () => {
    stubCookie(LOGGED_IN_COOKIE);
    seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { error: 'Unauthorized' }))
      .mockResolvedValueOnce(jsonResponse(401, {}));

    const result = await checkout();

    expect(result).toEqual({
      ok: false,
      code: 'UNAUTHENTICATED',
      message: expect.stringMatching(/sesión/i),
    });
    expect(cartItems.get()).toHaveLength(1);
  });

  describe('cart confirmation before the order', () => {
    const FIGURE = { id: 7, name: 'Figura', image: 'a.jpg', price: 100 };

    function urls(): string[] {
      return fetchMock.mock.calls.map((call) => String(call[0]).replace(/^.*\/api/, '/api'));
    }

    it('creates no order when the server rejects the cart', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      CartService.addToCart(FIGURE);
      fetchMock.mockResolvedValueOnce(jsonResponse(400, {}));

      const result = await checkout();

      expect(result).toEqual({ ok: false, code: 'CART_SYNC', message: expect.any(String) });
      expect(urls()).toEqual(['/api/cart']);
      expect(cartItems.get()).toEqual([]);
    });

    it('creates no order when the cart request fails, and sends the cart again on retry', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      CartService.addToCart(FIGURE);
      fetchMock.mockRejectedValueOnce(new Error('network down'));

      const result = await checkout();

      expect(result).toEqual({ ok: false, code: 'CART_SYNC', message: expect.any(String) });
      expect(urls()).toEqual(['/api/cart']);
      expect(cartItems.get()).toHaveLength(1);

      fetchMock.mockResolvedValueOnce(jsonResponse(200, {}));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      expect((await checkout()).ok).toBe(true);
      expect(urls()).toEqual(['/api/cart', '/api/cart', '/api/orders']);
    });

    it('waits for a cart request that was already in flight', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      let resolvePut!: (value: unknown) => void;
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => (resolvePut = resolve)));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      CartService.addToCart(FIGURE);
      void flushCartSync();

      const pending = checkout();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(urls()).toEqual(['/api/cart']);

      resolvePut(jsonResponse(200, {}));
      expect((await pending).ok).toBe(true);
      expect(urls()).toEqual(['/api/cart', '/api/orders']);
    });

    it('sends the final cart again when two cart requests overlapped', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      fetchMock.mockResolvedValue(jsonResponse(200, {}));
      CartService.addToCart(FIGURE);
      void flushCartSync();
      CartService.updateQuantity(7, 3);
      void flushCartSync();
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          url.includes('/api/orders') ? jsonResponse(201, SAMPLE_ORDER_DTO) : jsonResponse(200, {}),
        ),
      );

      expect((await checkout()).ok).toBe(true);

      expect(urls()).toEqual(['/api/cart', '/api/cart', '/api/cart', '/api/orders']);
      expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
        items: [{ productId: 7, quantity: 3 }],
      });
    });

    it('asks to confirm again after a change made while the cart was being confirmed', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      CartService.addToCart(FIGURE);
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      await checkout();

      let resolvePut!: (value: unknown) => void;
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => (resolvePut = resolve)));
      fetchMock.mockResolvedValueOnce(jsonResponse(200, {}));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      const pending = checkout();
      await new Promise((resolve) => setTimeout(resolve, 0));
      CartService.updateQuantity(7, 5);
      resolvePut(jsonResponse(200, {}));

      expect(await pending).toMatchObject({ ok: false, code: 'CART_CHANGED' });
      expect(urls()).toEqual(['/api/cart', '/api/cart', '/api/cart']);
      expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
        items: [{ productId: 7, quantity: 5 }],
      });

      expect((await checkout()).ok).toBe(true);
      expect(JSON.parse(fetchMock.mock.calls[3][1].body).items).toMatchObject([
        { productId: 7, quantity: 5 },
      ]);
    });

    it('orders exactly the visible cart, and shows the stored one when they differ', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 }]);
      fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: 'x', code: 'CART_CHANGED' }));
      fetchMock.mockResolvedValueOnce(jsonResponse(200, serverCart(2, 3)));

      const result = await checkout();

      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        items: [{ productId: 1, quantity: 1, unitPrice: 100 }],
      });
      expect(result).toEqual({ ok: false, code: 'CART_CHANGED', message: expect.any(String) });
      expect(cartItems.get()).toMatchObject([{ productId: 2, quantity: 3 }]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('shows the current price on PRICE_CHANGED without ordering or retrying', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      seedCart([{ productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 2 }]);
      const priceChanges = [
        { idProduct: 1, productName: 'X', previousPrice: 100, currentPrice: 80 },
      ];
      fetchMock.mockResolvedValueOnce(
        jsonResponse(409, { error: 'x', code: 'PRICE_CHANGED', priceChanges }),
      );

      const result = await checkout();

      expect(result).toMatchObject({
        ok: false,
        code: 'PRICE_CHANGED',
        lines: [
          expect.stringContaining('no creamos el pedido'),
          expect.stringMatching(/"X": antes .*100.*, ahora .*80/),
          expect.stringContaining('volvé a confirmar'),
        ],
      });
      expect(cartTotal.get()).toBe(160);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('buys only what is available and keeps the rest in the cart', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      const base = { name: 'X', image: '', unitPrice: 100, quantity: 1 };
      const soldOut: CartItem = { ...base, productId: 2, availability: 'out_of_stock' };
      const archived: CartItem = { ...base, productId: 3, availability: 'unavailable' };
      seedCart([{ ...base, productId: 1, availability: 'available' }, soldOut, archived]);
      expect(cartTotal.get()).toBe(100);
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

      expect((await checkout()).ok).toBe(true);

      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        items: [{ productId: 1, quantity: 1, unitPrice: 100 }],
      });
      expect(cartItems.get()).toEqual([soldOut, archived]);
    });

    it('never overwrites the server cart after hydration failed to read it', async () => {
      stubCookie(LOGGED_IN_COOKIE);
      seedCart([{ productId: 7, name: 'Figura', image: 'a.jpg', unitPrice: 100, quantity: 2 }]);
      fetchMock.mockResolvedValueOnce(jsonResponse(503, {}));
      await CartService.hydrateFromServer();
      fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: 'vacío', code: 'EMPTY_CART' }));

      expect(await checkout()).toMatchObject({ ok: false, code: 'EMPTY_CART' });
      expect(urls()).toEqual(['/api/cart', '/api/orders']);
    });
  });

  describe('order committed but response lost', () => {
    const CART: CartItem[] = [
      { productId: 1, name: 'X', image: 'a.jpg', unitPrice: 100, quantity: 1 },
    ];
    const keyOf = (call: number): string =>
      fetchMock.mock.calls[call][1].headers['Idempotency-Key'];

    beforeEach(() => {
      stubCookie(LOGGED_IN_COOKIE);
      vi.stubGlobal('sessionStorage', createLocalStorageMock());
      seedCart(CART);
    });

    it('replays with the same key after a 5xx and never sends the cart again', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(502, {}));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

      const first = await checkout();
      expect(first).toEqual({ ok: false, code: 'NETWORK', message: expect.any(String) });
      expect(cartItems.get()).toEqual(CART);
      expect(await checkout()).toEqual({ ok: true, idOrder: 41, totalAmount: 3000 });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(keyOf(1)).toBe(keyOf(0));
    });

    it('replays with the same key after a success response that cannot be read', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () => Promise.reject(new Error('truncated')),
      });
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

      expect(await checkout()).toMatchObject({ ok: false, code: 'NETWORK' });
      expect(cartItems.get()).toEqual(CART);
      expect((await checkout()).ok).toBe(true);
      expect(keyOf(1)).toBe(keyOf(0));
    });

    it('replays with the same key after a page reload', async () => {
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      await checkout();

      vi.stubGlobal('window', {
        dispatchEvent: vi.fn(),
        addEventListener: vi.fn(),
        location: { port: '' },
      });
      vi.stubGlobal('document', { cookie: LOGGED_IN_COOKIE, addEventListener: vi.fn() });
      vi.resetModules();
      const reloadedState = await import('./cartState');
      const reloaded = await import('./checkout');
      reloadedState.cartItems.set(CART);

      expect((await reloaded.checkout()).ok).toBe(true);
      expect(keyOf(1)).toBe(keyOf(0));
    });

    it('keeps the key when a retry is rate limited, because the first request may have committed', async () => {
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      fetchMock.mockResolvedValueOnce(jsonResponse(429, { error: 'Demasiados intentos' }));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));

      await checkout();
      expect(await checkout()).toMatchObject({ ok: false, message: 'Demasiados intentos' });
      await checkout();

      expect(keyOf(2)).toBe(keyOf(0));
    });

    it('does not replay the old order for an identical cart added later from another tab', async () => {
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      await checkout();
      fetchMock.mockResolvedValueOnce(jsonResponse(200, serverCart(1, 1)));
      await CartService.hydrateFromServer();
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      await checkout();

      expect(keyOf(2)).not.toBe(keyOf(0));
    });

    it('does not bring back an ordered cart when the buyer logs in again', async () => {
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      await checkout();
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { items: [], total: 0 }));

      const result = await CartService.hydrateFromServer({ mergeLocal: true });

      expect(result).toMatchObject({ ok: true, items: [], syncScheduled: false });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('starts a new attempt when the buyer changes the cart, even back to the same contents', async () => {
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      await checkout();

      CartService.updateQuantity(1, 2);
      CartService.updateQuantity(1, 1);
      fetchMock.mockResolvedValueOnce(jsonResponse(200, {}));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      expect((await checkout()).ok).toBe(true);

      expect(fetchMock.mock.calls[1][0]).toContain('/api/cart');
      expect(keyOf(2)).not.toBe(keyOf(0));
    });
  });

  describe('what the buyer confirmed', () => {
    const A: CartItem = { productId: 1, name: 'A', image: '', unitPrice: 100, quantity: 1 };
    const B: CartItem = { productId: 2, name: 'B', image: '', unitPrice: 100, quantity: 1 };
    const row = (item: CartItem, price: number, availability: CartItem['availability']) => ({
      idProduct: item.productId,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      availability,
      product: { idProduct: item.productId, nameProduct: item.name, price, image: null },
    });
    const calls = (path: string) =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path));

    beforeEach(() => stubCookie(LOGGED_IN_COOKIE));

    it('keeps an unresolved purchase when the buyer removes a line it did not include', async () => {
      seedCart([A, { ...B, availability: 'unavailable' }]);
      fetchMock.mockRejectedValueOnce(new Error('network down'));
      await checkout();

      CartService.removeFromCart(2);
      await flushCartSync();
      expect(cartItems.get()).toEqual([A]);
      // Saving the cart now would bring back the line that may be ordered.
      expect(calls('/api/cart')).toHaveLength(0);

      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      fetchMock.mockResolvedValueOnce(jsonResponse(200, {}));
      expect((await checkout()).ok).toBe(true);

      const keys = calls('/api/orders').map(([, init]) => init.headers['Idempotency-Key']);
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      // Once the purchase is settled, the removal reaches the server.
      expect(calls('/api/cart').map(([, init]) => JSON.parse(init.body))).toEqual([{ items: [] }]);
    });

    it('does not order at a price that replaced the confirmed one while the cart was saving', async () => {
      seedCart([A]);
      CartService.updateQuantity(1, 2);
      let saved: (value: unknown) => void = () => {};
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => (saved = resolve)));
      fetchMock.mockResolvedValue(jsonResponse(201, SAMPLE_ORDER_DTO));

      const pending = checkout();
      await Promise.resolve();
      cartItems.set([{ ...A, quantity: 2, unitPrice: 120 }]);
      saved(jsonResponse(200, {}));

      expect(await pending).toMatchObject({ ok: false, code: 'CART_CHANGED' });
      expect(calls('/api/orders')).toHaveLength(0);
    });

    it('explains the prices that changed along with the cart', async () => {
      seedCart([A, { ...B, availability: 'out_of_stock' }]);
      fetchMock.mockResolvedValueOnce(jsonResponse(409, { code: 'CART_CHANGED' }));
      fetchMock.mockResolvedValueOnce(
        jsonResponse(200, { items: [row(A, 100, 'available'), row(B, 130, 'available')] }),
      );

      const result = await checkout();

      expect(result).toMatchObject({ ok: false, code: 'CART_CHANGED' });
      expect(!result.ok && result.lines?.join(' ')).toMatch(/"B": antes .*100.*, ahora .*130/);
    });

    it('sets aside a product that sold out, so the rest can be bought', async () => {
      seedCart([A, B]);
      fetchMock.mockResolvedValueOnce(
        jsonResponse(409, {
          code: 'INSUFFICIENT_STOCK',
          shortages: [{ idProduct: 2, productName: 'B', requested: 1, available: 0 }],
        }),
      );
      fetchMock.mockResolvedValueOnce(
        jsonResponse(200, { items: [row(A, 100, 'available'), row(B, 100, 'out_of_stock')] }),
      );

      expect(await checkout()).toMatchObject({ code: 'INSUFFICIENT_STOCK' });
      expect(cartTotal.get()).toBe(100);

      fetchMock.mockResolvedValueOnce(jsonResponse(201, SAMPLE_ORDER_DTO));
      expect((await checkout()).ok).toBe(true);
      expect(JSON.parse(calls('/api/orders')[1][1].body).items).toEqual([
        { productId: 1, quantity: 1, unitPrice: 100 },
      ]);
      expect(cartItems.get()).toMatchObject([{ productId: 2, availability: 'out_of_stock' }]);
    });
  });
});
