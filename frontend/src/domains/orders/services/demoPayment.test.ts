import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveDemoSession } from '../../../config';
import {
  fetchDemoPayment,
  captureDemoPaymentLease,
  legacyRetrySnapshot,
  clearDemoRetry,
  getUnresolvedDemoRetry,
  payDemoOrder,
  presentDemoPayment,
  reconcileDemoPayment,
  retryDemoPayment,
  retryMethods,
  safeMercadoPagoUrl,
  type DemoPayment,
} from './demoPayment';

const REJECTED: DemoPayment = {
  orderId: 41,
  status: 'rejected',
  delivery: 'shipping',
  address: 'norte',
  method: 'card',
  shipping: 3500,
  total: 8500,
};

const respond = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

describe('demo payment service', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const sent = (call: number) => fetchMock.mock.calls[call] as [string, RequestInit];
  const idempotencyOf = (call: number): string =>
    (sent(call)[1].headers as Record<string, string>)['Idempotency-Key'];

  beforeEach(() => {
    const store = new Map<string, string>();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { cookie: 'm3d_demo_csrf=demo.sig' });
    vi.stubGlobal('sessionStorage', {
      getItem: (name: string) => store.get(name) ?? null,
      setItem: (name: string, value: string) => void store.set(name, value),
      removeItem: (name: string) => void store.delete(name),
    });
    saveDemoSession(
      {
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo', lastName: '', email: '' },
        lease: { absoluteExpiresAt: 'lease-a' },
      },
      'updated',
      { broadcast: false },
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it('reads the payment from the demo route', async () => {
    fetchMock.mockResolvedValue(respond(200, REJECTED));
    expect(await fetchDemoPayment(41)).toEqual({ kind: 'ok', payment: REJECTED });
    expect(sent(0)[0]).toMatch(/\/api\/demo\/orders\/41\/payment$/);
  });

  it('tells a seeded order without payment apart from a failed lookup', async () => {
    fetchMock.mockResolvedValueOnce(respond(404, { code: 'PAYMENT_NOT_FOUND' }));
    expect(await fetchDemoPayment(1)).toEqual({ kind: 'none' });
    fetchMock.mockResolvedValueOnce(respond(403, {}));
    expect(await fetchDemoPayment(1)).toEqual({ kind: 'none' });
    fetchMock.mockResolvedValueOnce(respond(500, {}));
    expect(await fetchDemoPayment(1)).toEqual({ kind: 'unknown' });
    fetchMock.mockResolvedValueOnce(respond(200, { status: 'approved' }));
    expect(await fetchDemoPayment(1)).toEqual({ kind: 'unknown' });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await fetchDemoPayment(1)).toEqual({ kind: 'unknown' });
  });

  it.each([{ key: 'legacy', outcome: 'approved' }, { key: 'legacy' }])(
    'never silently replaces or replays an unbound retry %j',
    async (legacy) => {
      const key = 'm3d_demo_payment_retry_78';
      sessionStorage.setItem(key, JSON.stringify(legacy));
      expect(getUnresolvedDemoRetry(78)).toBeNull();
      fetchMock.mockResolvedValue(respond(200, { matched: false }));
      for (const outcome of ['rejected', 'pending'] as const) {
        expect(await retryDemoPayment(78, { outcome })).toMatchObject({
          ok: false,
          unresolved: true,
          recovery: true,
        });
        expect(
          fetchMock.mock.calls.every((call) => (call[1] as RequestInit).method === 'GET'),
        ).toBe(true);
        expect(sessionStorage.getItem(key)).toBe(JSON.stringify(legacy));
      }
      expect(sent(0)[0]).toContain('/payment/retry-verification');
      expect(idempotencyOf(0)).toBe('legacy');
    },
  );

  it.each([{ key: 'legacy-match', outcome: 'approved' }, { key: 'legacy-match' }])(
    'verifies and replays the exact legacy attempt %j',
    async (legacy) => {
      sessionStorage.setItem('m3d_demo_payment_retry_79', JSON.stringify(legacy));
      fetchMock
        .mockResolvedValueOnce(respond(200, { matched: true }))
        .mockResolvedValueOnce(respond(200, REJECTED));
      expect(await retryDemoPayment(79, { outcome: 'rejected' })).toMatchObject({ ok: true });
      expect(sent(0)[0]).toContain(legacy.outcome ? '?outcome=approved' : '/retry-verification');
      expect(idempotencyOf(0)).toBe(legacy.key);
      expect(idempotencyOf(1)).toBe(legacy.key);
      expect(JSON.parse(sent(1)[1].body as string)).toEqual(
        legacy.outcome ? { outcome: legacy.outcome } : {},
      );
    },
  );

  it.each([{}, { matched: 'true' }, { matched: false }])(
    'never posts on an unconfirmed verification %j',
    async (body) => {
      sessionStorage.setItem('m3d_demo_payment_retry_80', JSON.stringify({ key: 'old' }));
      fetchMock.mockResolvedValueOnce(respond(200, body));
      expect(await retryDemoPayment(80)).toMatchObject({ ok: false, recovery: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sent(0)[1].method).toBe('GET');
    },
  );

  it('does not replay when the lease changes while verification is decoded', async () => {
    sessionStorage.setItem('m3d_demo_payment_retry_82', JSON.stringify({ key: 'old' }));
    let release!: (body: unknown) => void;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    const pending = retryDemoPayment(82);
    await vi.waitFor(() => expect(release).toBeDefined());
    document.cookie = 'm3d_demo_csrf=replacement.sig';
    release({ matched: true });
    expect(await pending).toMatchObject({ ok: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('m3d_demo_payment_retry_82')).toBe(
      JSON.stringify({ key: 'old' }),
    );
  });

  it('requires fresh authorization from the current lease and unchanged record', async () => {
    sessionStorage.setItem('m3d_demo_payment_retry_81', JSON.stringify({ key: 'old' }));
    const binding = captureDemoPaymentLease();
    const stored = legacyRetrySnapshot(81);
    expect(binding).not.toBeNull();
    document.cookie = 'm3d_demo_csrf=replacement.sig';
    expect(
      await retryDemoPayment(81, { outcome: 'approved' }, { binding: binding!, stored }),
    ).toMatchObject({
      ok: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(legacyRetrySnapshot(81)).toBe(stored);
  });

  it('repeats the same request after an inconclusive retry', async () => {
    fetchMock.mockResolvedValueOnce(respond(500, {}));
    expect(await retryDemoPayment(41, { outcome: 'approved' })).toMatchObject({
      ok: false,
      unresolved: true,
    });
    expect(getUnresolvedDemoRetry(41)?.outcome).toBe('approved');

    fetchMock.mockResolvedValueOnce(respond(200, { ...REJECTED, status: 'approved' }));
    expect(await retryDemoPayment(41, { outcome: 'rejected' })).toMatchObject({ ok: true });

    expect(idempotencyOf(1)).toBe(idempotencyOf(0));
    expect(JSON.parse(sent(1)[1].body as string)).toEqual({ outcome: 'approved' });
    expect(sent(1)[0]).toMatch(/\/api\/demo\/orders\/41\/payment\/retry$/);
    expect(getUnresolvedDemoRetry(41)).toBeNull();
  });

  it('repeats the method of an inconclusive retry even if another one is chosen', async () => {
    fetchMock.mockResolvedValueOnce(respond(500, {}));
    await retryDemoPayment(41, { method: 'transfer' });
    expect(getUnresolvedDemoRetry(41)?.method).toBe('transfer');
    fetchMock.mockResolvedValueOnce(respond(200, { ...REJECTED, method: 'transfer' }));
    await retryDemoPayment(41, { method: 'qr' });
    expect(idempotencyOf(1)).toBe(idempotencyOf(0));
    expect(JSON.parse(sent(1)[1].body as string)).toEqual({ method: 'transfer' });
  });

  const CARD = {
    id: 'litoral-credit',
    name: 'Crédito Litoral',
    type: 'credit' as const,
    lastDigits: '7305',
    installments: 6,
    installmentAmount: 1629.17,
    financedTotal: 9775,
  };
  const UNPAID: DemoPayment = { ...REJECTED, status: 'pending' };

  it('pays at the gateway and reads back a lost or refused answer', async () => {
    const request = { card: { id: CARD.id, installments: 6 }, outcome: 'approved' as const };
    const paid: DemoPayment = { ...REJECTED, status: 'approved', card: CARD };
    fetchMock.mockResolvedValueOnce(respond(200, paid));
    expect(await payDemoOrder(41, request)).toEqual({ ok: true, payment: paid });
    expect(sent(0)[0]).toMatch(/\/api\/demo\/orders\/41\/payment\/card$/);
    expect(JSON.parse(sent(0)[1].body as string)).toEqual(request);

    fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(respond(200, paid));
    expect(await payDemoOrder(41, request)).toEqual({ ok: true, payment: paid });
    fetchMock.mockResolvedValueOnce(respond(409, {})).mockResolvedValueOnce(respond(200, paid));
    expect(await payDemoOrder(41, request)).toEqual({ ok: true, payment: paid });

    fetchMock.mockResolvedValueOnce(respond(500, {})).mockResolvedValueOnce(respond(200, UNPAID));
    const unknown = await payDemoOrder(41, request);
    expect(unknown).toMatchObject({ ok: false });
    expect(!unknown.ok && unknown.message).toContain('una sola vez');
    fetchMock.mockResolvedValueOnce(respond(401, {}));
    const expired = await payDemoOrder(41, request);
    expect(!expired.ok && expired.message).toContain('venció');
  });

  it('shows the card and its installments without changing the total', () => {
    const view = presentDemoPayment({ ...REJECTED, card: CARD }, (amount) => `$${amount}`);
    expect(view).toMatchObject({
      methodLabel: 'Crédito Litoral, terminada en 7305',
      planLabel: '6 de $1629.17',
      financedLabel: '$9775',
      totalLabel: '$8500',
      cardGateway: null,
    });
    const single = { ...CARD, installments: 1, installmentAmount: 8500, financedTotal: 8500 };
    expect(presentDemoPayment({ ...REJECTED, card: single }, String).planLabel).toBeUndefined();
    expect(presentDemoPayment(REJECTED, String).methodLabel).toBe('Tarjeta');
  });

  it('sends only an unpaid card order to the gateway', () => {
    const path = (payment: DemoPayment) => presentDemoPayment(payment, String).cardGateway;
    expect(path(UNPAID)).toBe('/demo-pay?id=41');
    expect(path({ ...UNPAID, card: CARD })).toBeNull();
    expect(path({ ...UNPAID, method: 'transfer' })).toBeNull();
    expect(path(REJECTED)).toBeNull();
  });

  it('offers cash only on pickup and nothing else for Mercado Pago', () => {
    expect(retryMethods(REJECTED)).toEqual(['card', 'transfer', 'qr']);
    expect(retryMethods({ ...REJECTED, delivery: 'pickup' })).toContain('cash');
    expect(retryMethods({ ...REJECTED, method: 'mercadopago' })).toEqual([]);
  });

  it('does not reuse an unresolved retry for a replacement lease on the same order', async () => {
    fetchMock.mockResolvedValueOnce(respond(500, {}));
    await retryDemoPayment(41, { outcome: 'approved' });
    const oldKey = idempotencyOf(0);
    document.cookie = 'm3d_demo_csrf=replacement.sig';
    saveDemoSession(
      {
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo', lastName: '', email: '' },
        lease: { absoluteExpiresAt: 'lease-b' },
      },
      'updated',
      { broadcast: false },
    );
    expect(getUnresolvedDemoRetry(41)).toBeNull();
    fetchMock.mockResolvedValueOnce(respond(200, REJECTED));
    await retryDemoPayment(41, { outcome: 'rejected' });
    expect(idempotencyOf(1)).not.toBe(oldKey);
    expect(JSON.parse(sent(1)[1].body as string)).toEqual({ outcome: 'rejected' });
  });

  it('does not authorize persisted retries when lease identity is unknown', async () => {
    fetchMock.mockResolvedValueOnce(respond(500, {}));
    await retryDemoPayment(41, { outcome: 'approved' });
    sessionStorage.setItem(
      'm3d_demo_session',
      JSON.stringify({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo' },
        lease: {},
      }),
    );
    expect(getUnresolvedDemoRetry(41)).toBeNull();
  });

  it('refuses to start a retry or reconciliation without a verified lease', async () => {
    sessionStorage.removeItem('m3d_demo_session');
    expect(await retryDemoPayment(41, { outcome: 'approved' })).toMatchObject({ ok: false });
    expect(await reconcileDemoPayment(41)).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a retry response whose JSON arrives after credential replacement', async () => {
    let release!: (value: unknown) => void;
    const body = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: () => body });
    const result = retryDemoPayment(41, { outcome: 'approved' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    document.cookie = 'm3d_demo_csrf=replacement.sig';
    release({ ...REJECTED, status: 'approved' });
    expect(await result).toMatchObject({ ok: false, unresolved: true });
  });

  it('starts a new attempt after a definitive answer', async () => {
    fetchMock.mockResolvedValueOnce(respond(409, { code: 'PAYMENT_NOT_RETRYABLE', error: 'No' }));
    expect(await retryDemoPayment(41)).toEqual({ ok: false, unresolved: false, message: 'No' });
    fetchMock.mockResolvedValueOnce(respond(200, REJECTED));
    await retryDemoPayment(41);
    expect(idempotencyOf(1)).not.toBe(idempotencyOf(0));
  });

  it('presents totals that include shipping and only links the real provider', () => {
    const view = presentDemoPayment(REJECTED, (amount) => `$${amount}`);
    expect(view).toMatchObject({
      title: 'Pago rechazado',
      deliveryLabel: 'Envío simulado a Norte',
      subtotalLabel: '$5000',
      shippingLabel: '$3500',
      totalLabel: '$8500',
      gatewayUrl: null,
    });
    const url = 'https://www.mercadopago.com.ar/checkout';
    const pending = { ...REJECTED, status: 'pending', method: 'mercadopago' } as const;
    expect(presentDemoPayment({ ...pending, redirectUrl: url }, String).gatewayUrl).toBe(url);
    const global = 'https://www.mercadopago.com/mla/checkout/start?pref_id=1';
    expect(presentDemoPayment({ ...pending, redirectUrl: global }, String).gatewayUrl).toBe(global);
    const outside = 'https://www.mercadopago.com/x';
    expect(presentDemoPayment({ ...pending, redirectUrl: outside }, String).gatewayUrl).toBeNull();
    expect(safeMercadoPagoUrl('https://www.mercadopago.com.ar.evil.invalid/x')).toBeNull();
    expect(safeMercadoPagoUrl('http://www.mercadopago.com.ar/x')).toBeNull();
    expect(safeMercadoPagoUrl('https://user@www.mercadopago.com.ar/x')).toBeNull();
  });

  const HOSTED = { ...REJECTED, method: 'mercadopago', status: 'pending' } as const;

  it('checks the payment with a bare POST and returns the view, even if unchanged', async () => {
    fetchMock.mockResolvedValue(respond(200, HOSTED));
    expect(await reconcileDemoPayment(41)).toEqual({ ok: true, payment: HOSTED });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent(0)[0]).toMatch(/\/api\/demo\/orders\/41\/payment\/reconcile$/);
    expect(sent(0)[1].method).toBe('POST');
    expect(sent(0)[1].body).toBeUndefined();
    expect(new Headers(sent(0)[1].headers).has('Idempotency-Key')).toBe(false);
  });

  it('explains each failed check once, keeping the unresolved retry', async () => {
    fetchMock.mockResolvedValueOnce(respond(500, {}));
    await retryDemoPayment(41);
    const attempt = getUnresolvedDemoRetry(41);
    const cases: [number, RegExp][] = [
      [429, /Esperá/],
      [403, /Comprador/],
      [404, /Mis pedidos/],
      [503, /Probá de nuevo/],
      [200, /Probá de nuevo/],
    ];
    for (const [status, message] of cases) {
      fetchMock.mockResolvedValueOnce(respond(status, {}));
      expect(await reconcileDemoPayment(41)).toEqual({
        ok: false,
        message: expect.stringMatching(message),
      });
    }
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await reconcileDemoPayment(41)).toMatchObject({ ok: false });
    expect(fetchMock).toHaveBeenCalledTimes(cases.length + 2);
    expect(getUnresolvedDemoRetry(41)).toEqual(attempt);
    clearDemoRetry(41);
  });

  it('reports an expired demo session on a check', async () => {
    fetchMock.mockResolvedValue(respond(401, {}));
    expect(await reconcileDemoPayment(41)).toEqual({
      ok: false,
      message: expect.stringMatching(/sesión demo venció/),
    });
  });

  it('gives up on a check after 10 seconds', async () => {
    vi.useFakeTimers();
    fetchMock.mockReturnValue(new Promise(() => {}));
    let settled: unknown;
    void reconcileDemoPayment(41).then((result) => (settled = result));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toMatchObject({ ok: false, message: expect.stringMatching(/tardó/) });
    expect(sent(0)[1].signal?.aborted).toBe(true);
    vi.useRealTimers();
  });

  it('offers the check only for open hosted payments and explains a missing link', () => {
    const present = (payment: DemoPayment) => presentDemoPayment(payment, String);
    expect(present(HOSTED).canCheck).toBe(true);
    expect(present({ ...HOSTED, status: 'rejected' }).canCheck).toBe(true);
    expect(present({ ...HOSTED, status: 'approved' }).canCheck).toBe(false);
    expect(present({ ...HOSTED, status: 'cancelled' }).canCheck).toBe(false);
    expect(present(REJECTED).canCheck).toBe(false);
    expect(present(HOSTED).text).toMatch(/No tenemos un enlace.*Comprobar pago/);
    const unsafe = present({ ...HOSTED, redirectUrl: 'https://evil.invalid/x' });
    expect(unsafe.text).toMatch(/no lo abrimos.*Comprobar pago/);
    expect(unsafe.gatewayUrl).toBeNull();
  });

  it('reads a QR payment and retries it without choosing an outcome', async () => {
    const rejected = { ...REJECTED, method: 'qr' } as const;
    fetchMock.mockResolvedValueOnce(respond(200, rejected));
    expect(await fetchDemoPayment(41)).toEqual({ kind: 'ok', payment: rejected });
    fetchMock.mockResolvedValueOnce(respond(200, { ...rejected, status: 'pending' }));
    expect(await retryDemoPayment(41)).toMatchObject({ ok: true });
    expect(sent(1)[1].body).toBe('{}');
    const view = presentDemoPayment({ ...rejected, status: 'pending' }, String);
    expect(view).toMatchObject({
      methodLabel: 'Pago con QR (simulado)',
      canCheck: false,
      gatewayUrl: null,
    });
    expect(view.text).toMatch(/con QR/);
  });
});
