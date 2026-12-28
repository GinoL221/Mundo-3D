import { createHmac } from 'node:crypto';
import { DemoCheckoutProviderRejection } from '../../../domain/ports/DemoCheckoutPorts';
import { PinoLogger } from '../../logging/PinoLogger';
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
  DEMO_MERCADOPAGO_TEST_SELLER_ID: '4242',
};
const SELLER = { id: 4242, site_id: 'MLA', tags: ['normal', 'test_user'] };
const ME = 'https://api.mercadolibre.com/users/me';
const config = loadDemoMercadoPagoConfig(ENV) as DemoMercadoPagoConfig;
const lease = { slotId: 's'.repeat(64), leaseId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' };
const input = {
  ...lease,
  orderId: 7,
  attempt: 2,
  amount: 8500.5,
  currency: 'ARS' as const,
  startsAt: '2026-12-26T12:00:00.000Z',
  expiresAt: '2026-12-26T12:10:00.000Z',
};
const INIT = 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=1-abc';

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
// No test may reach the network: every fetch is answered here.
const mockFetch = (body: unknown, status = 200, identity: () => Response = () => reply(SELLER)) =>
  jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (url) => (url === ME ? identity() : reply(body, status)));
const settled = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => jest.restoreAllMocks());

describe('demo MercadoPago config', () => {
  it('is off unless every test-mode setting is present and safe', () => {
    expect(loadDemoMercadoPagoConfig({})).toBeNull();
    for (const key of Object.keys(ENV)) {
      expect(loadDemoMercadoPagoConfig({ ...ENV, [key]: undefined })).toBeNull();
    }
    const unsafe: [string, string][] = [
      ['MODE', 'live'],
      ['ACCESS_TOKEN', 'OTHER-token'],
      ['TEST_SELLER_ID', '0'],
      ['TEST_SELLER_ID', '42a'],
      ['TEST_SELLER_ID', ' 4242'],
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
    expect(
      loadDemoMercadoPagoConfig({ ...ENV, DEMO_MERCADOPAGO_ACCESS_TOKEN: 'APP_USR-fake-token' }),
    ).toMatchObject({ sellerId: '4242' });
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

describe('demo MercadoPago test seller verification', () => {
  const rejected: [string, () => Response][] = [
    ['another seller', () => reply({ ...SELLER, id: 4243 })],
    ['a text id', () => reply({ ...SELLER, id: '4242' })],
    ['another site', () => reply({ ...SELLER, site_id: 'MLB' })],
    ['a normal account', () => reply({ ...SELLER, tags: ['normal'] })],
    ['no tags', () => reply({ ...SELLER, tags: undefined })],
    ['tags as text', () => reply({ ...SELLER, tags: 'test_user' })],
    ['an HTTP error', () => reply(SELLER, 401)],
    ['an empty body', () => reply(null)],
    ['an unreadable body', () => new Response('secret detail')],
  ];

  describe.each(['TEST-fake-token', 'APP_USR-fake-token'])('with %s', (accessToken) => {
    it.each(rejected)('stays off for %s without leaking it', async (_name, identity) => {
      const warn = jest.spyOn(PinoLogger.prototype, 'warn').mockImplementation(() => undefined);
      const fetch = mockFetch({ id: 'pref-1', init_point: INIT }, 200, identity);
      const provider = createDemoMercadoPagoProvider({ ...config, accessToken });
      expect(provider.isEnabled()).toBe(false);
      await expect(provider.verify()).resolves.toBe(false);
      expect(provider.isEnabled()).toBe(false);
      await expect(provider.createCheckout(input)).rejects.toThrow(
        /^Mercado Pago test seller is not verified$/,
      );
      // Nothing was submitted, so the attempt can be retried.
      await expect(provider.createCheckout(input)).rejects.toBeInstanceOf(
        DemoCheckoutProviderRejection,
      );
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([ME]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/fake-token|secret detail|4242|4243/);
    });
  });

  it('enables only after one bounded authenticated check', async () => {
    const fetch = mockFetch({});
    const provider = createDemoMercadoPagoProvider(config);
    expect(provider.isEnabled()).toBe(false);
    expect(provider.isEnabled()).toBe(false);
    await settled();
    expect(provider.isEnabled()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(ME);
    expect(init).toMatchObject({
      redirect: 'error',
      headers: { Authorization: 'Bearer TEST-fake-token' },
    });
    expect(init!.method).toBeUndefined();
    expect(init!.signal).toBeInstanceOf(AbortSignal);
  });

  it('refreshes the cached result and expires it', async () => {
    let now = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    jest.spyOn(PinoLogger.prototype, 'warn').mockImplementation(() => undefined);
    let identity = () => reply(SELLER);
    const fetch = mockFetch({}, 200, () => identity());
    const provider = createDemoMercadoPagoProvider(config);
    await provider.verify();

    now += 31 * 60_000;
    expect(provider.isEnabled()).toBe(true);
    await settled();
    expect(fetch).toHaveBeenCalledTimes(2);

    identity = () => reply(SELLER, 500);
    now += 61 * 60_000;
    expect(provider.isEnabled()).toBe(false);
    await settled();
    expect(provider.isEnabled()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(3);

    identity = () => reply(SELLER);
    now += 61_000;
    await expect(provider.verify()).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4);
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
    const calls = fetch.mock.calls.slice(1).map(([url, init]) => ({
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
      expires: true,
      expiration_date_from: '2026-12-26T12:00:00.000+00:00',
      expiration_date_to: '2026-12-26T12:10:00.000+00:00',
    });
    expect(calls[1]!.init.body).toBe(calls[0]!.init.body);
  });

  const failure = (status: number, body: unknown = {}) => {
    mockFetch(body, status);
    return createDemoMercadoPagoProvider(config)
      .createCheckout(input)
      .catch((error: unknown) => error);
  };

  it.each([400, 401, 403, 422])('reports HTTP %i as an explicit rejection', async (status) => {
    await expect(failure(status)).resolves.toBeInstanceOf(DemoCheckoutProviderRejection);
  });

  it.each([408, 409, 429, 500, 503, 200])('leaves HTTP %i ambiguous', async (status) => {
    const error = await failure(status);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DemoCheckoutProviderRejection);
  });

  it('accepts the documented global checkout redirect', async () => {
    const init_point = 'https://www.mercadopago.com/mla/checkout/start?pref_id=1-abc';
    mockFetch({ id: 'pref-1', init_point });
    await expect(createDemoMercadoPagoProvider(config).createCheckout(input)).resolves.toEqual({
      reference: 'pref-1',
      redirectUrl: init_point,
    });
  });

  it.each([
    'https://www.mercadopago.com/mlb/checkout/start',
    'https://www.mercadopago.com/mla/checkout/../x',
    'https://www.mercadopago.com/mla/checkout',
    'http://www.mercadopago.com/mla/checkout/start',
    'https://mercadopago.com/mla/checkout/start',
    'https://user:pass@www.mercadopago.com/mla/checkout/start',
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

  it('sanitizes transport and parsing errors', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('secret detail'));
    await expect(fetchMercadoPagoPayment(config, '12')).rejects.toThrow(
      /^Mercado Pago request failed$/,
    );
    fetch.mockRejectedValue(new Error('secret detail'));
    await expect(fetchMercadoPagoPayment(config, '12')).rejects.toThrow(
      /^Mercado Pago request failed$/,
    );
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
