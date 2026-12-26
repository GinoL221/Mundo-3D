import { createHmac } from 'node:crypto';
import { loadDemoMercadoPagoConfig, type DemoMercadoPagoConfig } from '../mercadoPagoConfig';
import { createDemoMercadoPagoProvider, fetchMercadoPagoPayment } from '../mercadoPagoClient';
import { decodeReference, encodeReference, leaseTag } from '../mercadoPagoReference';
import { isValidMercadoPagoSignature } from '../mercadoPagoSignature';

const ENV = {
  DEMO_MERCADOPAGO_MODE: 'test',
  DEMO_MERCADOPAGO_ACCESS_TOKEN: 'TEST-fake-token',
  DEMO_MERCADOPAGO_WEBHOOK_SECRET: 'fake-webhook-secret-for-tests-only-000',
  DEMO_MERCADOPAGO_NOTIFICATION_URL: 'https://api.example.test/api/demo/webhooks/mercadopago',
  DEMO_MERCADOPAGO_RETURN_ORIGIN: 'https://shop.example.test',
};
const config = loadDemoMercadoPagoConfig(ENV) as DemoMercadoPagoConfig;
const lease = { slotId: 's'.repeat(64), leaseId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' };
const input = { ...lease, orderId: 7, attempt: 2, amount: 8500.5, currency: 'ARS' as const };
const INIT = 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=1-abc';

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const mockFetch = (body: unknown, status = 200) =>
  jest.spyOn(globalThis, 'fetch').mockImplementation(async () => reply(body, status));

afterEach(() => jest.restoreAllMocks());

describe('demo MercadoPago config', () => {
  it('is off unless every test-mode setting is present and safe', () => {
    expect(loadDemoMercadoPagoConfig({})).toBeNull();
    for (const key of Object.keys(ENV)) {
      expect(loadDemoMercadoPagoConfig({ ...ENV, [key]: undefined })).toBeNull();
    }
    const unsafe: [string, string][] = [
      ['MODE', 'live'],
      ['ACCESS_TOKEN', 'APP_USR-real-looking'],
      ['ACCESS_TOKEN', 'TEST-with space'],
      ['WEBHOOK_SECRET', 'short'],
      ['NOTIFICATION_URL', 'http://api.example.test/api/demo/webhooks/mercadopago'],
      ['NOTIFICATION_URL', 'https://api.example.test/elsewhere'],
      ['NOTIFICATION_URL', 'https://u:p@api.example.test/api/demo/webhooks/mercadopago'],
      ['RETURN_ORIGIN', 'http://shop.example.test'],
      ['RETURN_ORIGIN', 'https://shop.example.test/path'],
    ];
    for (const [key, value] of unsafe) {
      expect(loadDemoMercadoPagoConfig({ ...ENV, [`DEMO_MERCADOPAGO_${key}`]: value })).toBeNull();
    }
  });
});

describe('demo MercadoPago external reference', () => {
  it('is deterministic, opaque, authenticated and within provider limits', () => {
    const reference = encodeReference(config.secret, input);
    expect(reference).toBe(encodeReference(config.secret, input));
    expect(reference).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(reference).not.toContain(lease.leaseId);
    expect(decodeReference(config.secret, reference)).toEqual({
      orderId: 7,
      attempt: 2,
      tag: leaseTag(config.secret, lease),
    });
    const tampered = (reference.startsWith('A') ? 'B' : 'A') + reference.slice(1);
    expect(decodeReference(config.secret, tampered)).toBeNull();
    expect(decodeReference('another-secret', reference)).toBeNull();
    expect(decodeReference(config.secret, `${reference}=`)).toBeNull();
    expect(decodeReference(config.secret, undefined)).toBeNull();
  });
});

describe('demo MercadoPago provider', () => {
  it('creates an idempotent ARS test preference with a timeout', async () => {
    const fetch = mockFetch({ id: 'pref-1', init_point: INIT, sandbox_init_point: 'https://x' });
    const provider = createDemoMercadoPagoProvider(config);
    await expect(provider.createCheckout(input)).resolves.toEqual({
      reference: 'pref-1',
      redirectUrl: INIT,
    });
    await provider.createCheckout(input);
    await provider.createCheckout({ ...input, attempt: 3 });
    const calls = fetch.mock.calls.map(([url, init]) => ({
      url,
      init: init as RequestInit,
      headers: (init as RequestInit).headers as Record<string, string>,
    }));
    expect(calls[0]!.url).toBe('https://api.mercadopago.com/checkout/preferences');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.redirect).toBe('error');
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.headers.Authorization).toBe('Bearer TEST-fake-token');
    expect(calls[0]!.headers['X-Idempotency-Key']).toBe(calls[1]!.headers['X-Idempotency-Key']);
    expect(calls[0]!.headers['X-Idempotency-Key']).not.toBe(calls[2]!.headers['X-Idempotency-Key']);
    const back = 'https://shop.example.test/order?id=7';
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      items: [{ title: 'Pedido demo #7', quantity: 1, currency_id: 'ARS', unit_price: 8500.5 }],
      external_reference: encodeReference(config.secret, input),
      notification_url: `${ENV.DEMO_MERCADOPAGO_NOTIFICATION_URL}?source_news=webhooks`,
      back_urls: { success: back, pending: back, failure: back },
      auto_return: 'approved',
    });
  });

  it.each([
    'http://www.mercadopago.com.ar/x',
    'https://sandbox.mercadopago.com.ar/x',
    'https://www.mercadopago.com/x',
    'https://www.mercadopago.com.ar.evil.test/x',
    'https://www.mercadopago.com.ar:8443/x',
    'https://user@www.mercadopago.com.ar/x',
    'not a url',
  ])('rejects the redirect %s', async (init_point) => {
    mockFetch({ id: 'pref-1', init_point });
    await expect(createDemoMercadoPagoProvider(config).createCheckout(input)).rejects.toThrow(
      'Mercado Pago',
    );
  });

  it('fails closed on HTTP errors without leaking the response', async () => {
    mockFetch({ message: 'secret detail' }, 401);
    await expect(createDemoMercadoPagoProvider(config).createCheckout(input)).rejects.toThrow(
      /^Mercado Pago request failed with status 401$/,
    );
    await expect(fetchMercadoPagoPayment(config, '12')).rejects.toThrow('status 401');
  });
});

describe('demo MercadoPago signature', () => {
  const now = 1_700_000_000_000;
  const sign = (ts: number, id = 'abc1', requestId = 'req-1') =>
    `ts=${ts},v1=${createHmac('sha256', config.secret)
      .update(`id:${id};request-id:${requestId};ts:${ts};`)
      .digest('hex')}`;
  const check = (signature: unknown, dataId: unknown = 'ABC1', requestId: unknown = 'req-1') =>
    isValidMercadoPagoSignature(config.secret, { signature, requestId, dataId, now });

  it('accepts a fresh signature in milliseconds or seconds', () => {
    expect(check(sign(now))).toBe(true);
    expect(check(sign(now / 1000))).toBe(true);
  });

  it('rejects tampered, stale, future or incomplete notifications', () => {
    const good = sign(now);
    expect(check(sign(now - 16 * 60_000))).toBe(false);
    expect(check(sign(now + 16 * 60_000))).toBe(false);
    expect(check(good, 'abc2')).toBe(false);
    expect(check(good, 'abc1', 'req-2')).toBe(false);
    expect(check(good, null)).toBe(false);
    expect(check(good, ['abc1'])).toBe(false);
    expect(check(good, 'abc1', null)).toBe(false);
    expect(check(undefined)).toBe(false);
    expect(check(`ts=${now},v1=zz`)).toBe(false);
    expect(check(`${good.slice(0, -1)}${good.endsWith('0') ? '1' : '0'}`)).toBe(false);
  });
});
