import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchDemoPayment,
  getUnresolvedDemoRetry,
  presentDemoPayment,
  retryDemoPayment,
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

  it('repeats the same request after an inconclusive retry', async () => {
    fetchMock.mockResolvedValueOnce(respond(500, {}));
    expect(await retryDemoPayment(41, 'approved')).toMatchObject({ ok: false, unresolved: true });
    expect(getUnresolvedDemoRetry(41)?.outcome).toBe('approved');

    fetchMock.mockResolvedValueOnce(respond(200, { ...REJECTED, status: 'approved' }));
    expect(await retryDemoPayment(41, 'rejected')).toMatchObject({ ok: true });

    expect(idempotencyOf(1)).toBe(idempotencyOf(0));
    expect(JSON.parse(sent(1)[1].body as string)).toEqual({ outcome: 'approved' });
    expect(sent(1)[0]).toMatch(/\/api\/demo\/orders\/41\/payment\/retry$/);
    expect(getUnresolvedDemoRetry(41)).toBeNull();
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
});
