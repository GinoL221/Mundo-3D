import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cartItems, cartTotal, type CartItem } from './cartState';
import { CartService } from './CartService';
import * as cartHydration from './cartHydration';
import * as cartSync from './cartSync';
import { clearCheckoutAttempt } from './checkoutAttempt';
import {
  demoCheckout,
  demoOrderLinkText,
  demoResultText,
  demoShippingCost,
  fetchDemoCheckoutOptions,
  getUnresolvedDemoChoices,
  safeMercadoPagoUrl,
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
const ITEMS = [{ productId: 1, quantity: 2, unitPrice: 100 }];
const SOLD_OUT: CartItem = {
  productId: 9,
  name: 'Agotada',
  image: '',
  unitPrice: 50,
  quantity: 1,
  availability: 'out_of_stock',
};
const CHOICES: DemoCheckoutChoices = {
  delivery: 'shipping',
  address: 'norte',
  method: 'card',
  outcome: 'rejected',
};
const ORDER: DemoCheckoutOrder = {
  orderId: 101,
  status: 'rejected',
  delivery: 'shipping',
  address: 'norte',
  method: 'card',
  shipping: 3500,
  total: 3700,
};

describe('demoCheckout', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    cartSync.resetCartSync();
    clearCheckoutAttempt();
    fetchMock = vi.fn();
    vi.stubGlobal('localStorage', storageMock());
    vi.stubGlobal('sessionStorage', storageMock());
    vi.stubGlobal('window', { dispatchEvent: vi.fn() });
    vi.stubGlobal('document', { cookie: 'm3d_demo_csrf=demo.sig' });
    vi.stubGlobal('fetch', fetchMock);
    cartItems.set(CART);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('posts the choices and reviewed lines with demo CSRF and an idempotency key, then clears the cart', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));

    const result = await demoCheckout(CHOICES);

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/api/demo/orders/checkout');
    expect(options.method).toBe('POST');
    expect(options.headers['X-CSRF-Token']).toBe('demo.sig');
    expect(options.headers['Idempotency-Key']).toEqual(expect.any(String));
    expect(JSON.parse(options.body)).toEqual({ ...CHOICES, items: ITEMS });
    expect(result).toEqual({ ok: true, order: ORDER });
    expect(cartItems.get()).toEqual([]);
  });

  it('omits the address for pickup and sends an outcome only for card', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, { ...ORDER, status: 'pending', delivery: 'pickup', method: 'cash' }),
    );
    await demoCheckout({
      delivery: 'pickup',
      address: 'norte',
      method: 'cash',
      outcome: 'approved',
    });
    cartItems.set(CART);
    await demoCheckout({ delivery: 'pickup', method: 'mercadopago', outcome: 'approved' });

    cartItems.set(CART);
    await demoCheckout({ delivery: 'pickup', method: 'transfer', outcome: 'approved' });

    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
      delivery: 'pickup',
      method: 'transfer',
      items: ITEMS,
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      delivery: 'pickup',
      method: 'cash',
      items: ITEMS,
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      delivery: 'pickup',
      method: 'mercadopago',
      items: ITEMS,
    });
  });

  it('never sends cash with shipping', async () => {
    const result = await demoCheckout({ delivery: 'shipping', address: 'centro', method: 'cash' });

    expect(result).toMatchObject({ ok: false, unresolved: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cartItems.get()).toEqual(CART);
  });

  it.each([
    ['a lost response', () => Promise.reject(new Error('down'))],
    ['a server error', () => Promise.resolve(jsonResponse(502, {}))],
    ['a malformed success', () => Promise.resolve(jsonResponse(201, { orderId: 'x' }))],
  ])('replays the same key and body after %s', async (_label, failure) => {
    fetchMock.mockImplementationOnce(failure);
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));

    expect(await demoCheckout(CHOICES)).toMatchObject({ ok: false, unresolved: true });
    expect(cartItems.get()).toEqual(CART);
    expect(getUnresolvedDemoChoices()).toEqual(CHOICES);

    await demoCheckout({ delivery: 'pickup', method: 'transfer', outcome: 'approved' });

    const [first, second] = fetchMock.mock.calls.map((call) => call[1]);
    expect(second.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key']);
    expect(second.body).toBe(first.body);
    expect(getUnresolvedDemoChoices()).toBeNull();
  });

  it.each([401, 403, 408, 425, 429])(
    'stays unresolved when a lost response is followed by %i',
    async (status) => {
      fetchMock.mockRejectedValueOnce(new Error('down'));
      fetchMock.mockResolvedValueOnce(jsonResponse(status, { error: 'Esperá' }));
      // A 401 makes authFetch try a session refresh, which fails here.
      if (status === 401) fetchMock.mockResolvedValueOnce(jsonResponse(401, {}));
      fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));
      const changed: DemoCheckoutChoices = { delivery: 'pickup', method: 'transfer' };

      await demoCheckout(CHOICES);
      expect(await demoCheckout(changed)).toEqual({
        ok: false,
        unresolved: true,
        message:
          status === 401
            ? 'Tu sesión demo venció. Iniciá una nueva demo para finalizar la compra.'
            : 'Esperá',
      });
      expect(cartItems.get()).toEqual(CART);
      // A disappeared cookie is a new generation even if the same bytes return.
      document.cookie = 'm3d_demo_csrf=demo.sig';
      if (status === 401) {
        expect(getUnresolvedDemoChoices()).toBeNull();
      } else {
        expect(getUnresolvedDemoChoices()).toEqual(CHOICES);
        await demoCheckout(changed);
      }

      const [first, ...retries] = fetchMock.mock.calls
        .filter(([url]) => String(url).endsWith('/checkout'))
        .map((call) => call[1]);
      expect(retries).toHaveLength(status === 401 ? 1 : 2);
      for (const retry of retries) {
        expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key']);
        expect(retry.body).toBe(first.body);
      }
    },
  );

  it('keeps the cart and starts a new attempt after a definitive rejection', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: 'Sin stock' }));
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));

    expect(await demoCheckout(CHOICES)).toEqual({
      ok: false,
      unresolved: false,
      message: 'Sin stock',
    });
    expect(cartItems.get()).toEqual(CART);
    await demoCheckout(CHOICES);

    const [first, second] = fetchMock.mock.calls.map((call) => call[1]);
    expect(second.headers['Idempotency-Key']).not.toBe(first.headers['Idempotency-Key']);
  });

  it('replays identical lines when the same cart was reordered', async () => {
    const other: CartItem = { ...CART[0], productId: 2, quantity: 1 };
    cartItems.set([...CART, other]);
    fetchMock.mockRejectedValueOnce(new Error('down'));
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));

    await demoCheckout(CHOICES);
    cartItems.set([other, ...CART]);
    await demoCheckout(CHOICES);

    const [first, second] = fetchMock.mock.calls.map((call) => call[1]);
    expect(second.body).toBe(first.body);
    expect(second.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key']);
  });

  it('does not submit a cart that changed while it was being synced', async () => {
    vi.spyOn(cartSync, 'confirmCartSync').mockImplementation(() => {
      cartItems.set([{ ...CART[0], quantity: 3 }]);
      return Promise.resolve(true);
    });

    expect(await demoCheckout(CHOICES)).toMatchObject({ ok: false, unresolved: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshes the cart on CART_CHANGED without resubmitting it', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { code: 'CART_CHANGED' }));
    const hydrate = vi
      .spyOn(cartHydration, 'hydrateFromServer')
      .mockResolvedValue({ ok: true } as Awaited<
        ReturnType<typeof cartHydration.hydrateFromServer>
      >);

    const result = await demoCheckout(CHOICES);

    expect(result).toMatchObject({ ok: false, unresolved: false });
    expect(hydrate).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(getUnresolvedDemoChoices()).toBeNull();
  });

  it('shows the current price on PRICE_CHANGED and waits for a new confirmation', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, {
        code: 'PRICE_CHANGED',
        priceChanges: [{ idProduct: 1, productName: 'X', previousPrice: 100, currentPrice: 130 }],
      }),
    );

    const result = await demoCheckout(CHOICES);

    expect(result).toMatchObject({
      ok: false,
      unresolved: false,
      message: expect.stringMatching(/"X": antes .*100.*, ahora .*130/),
    });
    expect(cartItems.get()[0].unitPrice).toBe(130);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(getUnresolvedDemoChoices()).toBeNull();
  });

  it('buys only what is available and keeps the rest in the cart', async () => {
    cartItems.set([...CART, SOLD_OUT]);
    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));

    expect((await demoCheckout(CHOICES)).ok).toBe(true);

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).items).toEqual(ITEMS);
    expect(cartItems.get()).toEqual([SOLD_OUT]);
  });

  it('keeps an unresolved purchase when the buyer removes a line it did not include', async () => {
    cartItems.set([...CART, SOLD_OUT]);
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await demoCheckout(CHOICES);

    CartService.removeFromCart(SOLD_OUT.productId);
    await cartSync.flushCartSync();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(getUnresolvedDemoChoices()).toEqual(CHOICES);

    fetchMock.mockResolvedValueOnce(jsonResponse(201, ORDER));
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {}));
    expect((await demoCheckout(CHOICES)).ok).toBe(true);

    const [first, retry, saved] = fetchMock.mock.calls;
    expect(retry[1].headers['Idempotency-Key']).toBe(first[1].headers['Idempotency-Key']);
    expect(saved[1].method).toBe('PUT');
    expect(JSON.parse(saved[1].body)).toEqual({ items: [] });
    expect(cartItems.get()).toEqual([]);
  });

  it('explains the prices that changed along with the cart', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { code: 'CART_CHANGED' }));
    vi.spyOn(cartHydration, 'hydrateFromServer').mockResolvedValue({
      ok: true,
      items: CART,
      priceDrifts: [{ name: 'B', oldPrice: 100, newPrice: 130 }],
      syncScheduled: false,
    });

    expect(await demoCheckout(CHOICES)).toMatchObject({
      message: expect.stringMatching(/"B": antes .*100.*, ahora .*130/),
    });
  });

  it('sets aside a product that sold out, so the rest can be bought', async () => {
    cartItems.set([...CART, { ...SOLD_OUT, availability: 'available' }]);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, {
        code: 'INSUFFICIENT_STOCK',
        shortages: [{ idProduct: 9, productName: 'Agotada', requested: 1, available: 0 }],
      }),
    );
    const row = (item: CartItem, availability: string) => ({
      idProduct: item.productId,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      availability,
      product: {
        idProduct: item.productId,
        nameProduct: item.name,
        price: item.unitPrice,
        image: null,
      },
    });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { items: [row(CART[0], 'available'), row(SOLD_OUT, 'out_of_stock')] }),
    );

    expect(await demoCheckout(CHOICES)).toMatchObject({
      ok: false,
      message: expect.stringContaining('"Agotada"'),
    });
    expect(cartTotal.get()).toBe(200);
  });

  it('registers a QR order without outcome or redirect, replaying and clearing once', async () => {
    const order = { ...ORDER, status: 'pending' as const, method: 'qr' as const };
    fetchMock.mockRejectedValueOnce(new Error('down'));
    fetchMock.mockResolvedValueOnce(jsonResponse(201, order));
    const choices: DemoCheckoutChoices = { delivery: 'pickup', method: 'qr', outcome: 'approved' };
    const set = vi.spyOn(cartItems, 'set');

    expect(await demoCheckout(choices)).toMatchObject({ ok: false, unresolved: true });
    expect(cartItems.get()).toEqual(CART);
    expect(await demoCheckout(CHOICES)).toEqual({ ok: true, order });

    const [first, second] = fetchMock.mock.calls.map((call) => call[1]);
    expect(JSON.parse(first.body)).toEqual({ delivery: 'pickup', method: 'qr', items: ITEMS });
    expect(second.body).toBe(first.body);
    expect(second.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key']);
    expect(set.mock.calls).toEqual([[[]]]);
    expect(demoResultText(order)).toContain('ver el QR');
    expect(demoOrderLinkText(order)).toBe('Ir a pagar');
  });

  it('offers the QR only while its payment is pending', () => {
    const order = { ...ORDER, method: 'qr' as const };
    for (const status of ['approved', 'rejected', 'cancelled'] as const) {
      expect(demoResultText({ ...order, status })).not.toContain('QR');
      expect(demoOrderLinkText({ ...order, status })).toBe('Seguir mi pedido');
    }
    const transfer = { ...ORDER, method: 'transfer', status: 'pending' } as const;
    expect(demoOrderLinkText(transfer)).toBe('Seguir mi pedido');
  });

  it('sends an unpaid card order to the gateway', () => {
    const order: DemoCheckoutOrder = { ...ORDER, status: 'pending' };
    expect(demoResultText(order)).toContain('pasarela de prueba');
    expect(demoOrderLinkText(order)).toBe('Ir a pagar');
    expect(demoOrderLinkText({ ...order, status: 'approved' })).toBe('Seguir mi pedido');
  });

  it('charges the fixed shipping only when shipping', () => {
    expect(demoShippingCost('shipping')).toBe(3500);
    expect(demoShippingCost('pickup')).toBe(0);
  });

  it('offers Mercado Pago only when the server says exactly true', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { mercadoPago: true }));
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { mercadoPago: 'true' }));
    fetchMock.mockResolvedValueOnce(jsonResponse(503, {}));
    fetchMock.mockRejectedValueOnce(new Error('down'));

    expect(await fetchDemoCheckoutOptions()).toEqual({ mercadoPago: true });
    for (let i = 0; i < 3; i += 1) {
      expect(await fetchDemoCheckoutOptions()).toEqual({ mercadoPago: false });
    }
    expect(fetchMock.mock.calls[0][0]).toContain('/api/demo/orders/checkout/options');
  });

  it('guards redirect URLs with the shared Mercado Pago rule', () => {
    for (const valid of [
      'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=1',
      'https://www.mercadopago.com/mla/checkout/start?pref_id=1',
    ]) {
      expect(safeMercadoPagoUrl(valid)).toBe(valid);
    }
    for (const url of [
      'http://www.mercadopago.com.ar/x',
      'https://www.mercadopago.com/x',
      'https://www.mercadopago.com.ar.evil.example/x',
      'https://user@www.mercadopago.com/mla/checkout/start',
      undefined,
    ]) {
      expect(safeMercadoPagoUrl(url)).toBeNull();
    }
  });
});
