import { PinoLogger } from '../../logging/PinoLogger';
import { loadDemoMercadoPagoConfig, type DemoMercadoPagoConfig } from '../mercadoPagoConfig';
import { createDemoMercadoPagoProvider } from '../mercadoPagoClient';
import { encodeReference } from '../mercadoPagoReference';

const config = loadDemoMercadoPagoConfig({
  DEMO_MERCADOPAGO_MODE: 'test',
  DEMO_MERCADOPAGO_ACCESS_TOKEN: 'TEST-fake-token',
  DEMO_MERCADOPAGO_WEBHOOK_SECRET: 'fake-webhook-secret-for-tests-only-000',
  DEMO_MERCADOPAGO_NOTIFICATION_URL: 'https://api.example.test/api/demo/webhooks/mercadopago',
  DEMO_MERCADOPAGO_RETURN_ORIGIN: 'https://shop.example.test',
  DEMO_MERCADOPAGO_TEST_SELLER_ID: '4242',
}) as DemoMercadoPagoConfig;
const SELLER = { id: 4242, site_id: 'MLA', tags: ['test_user'] };
const ME = 'https://api.mercadolibre.com/users/me';
const input = { slotId: 'slot-1', leaseId: 'lease-1', orderId: 7, attempt: 2, amount: 24.5 };
const reference = encodeReference(config.secret, input);

const payment = (over: Record<string, unknown> = {}) => ({
  id: 123,
  collector_id: 4242,
  live_mode: false,
  status: 'approved',
  currency_id: 'ARS',
  transaction_amount: '24.50',
  external_reference: reference,
  ...over,
});
const page = (results: unknown[], total = results.length, offset = 0, limit = 50) => ({
  paging: { total, limit, offset },
  results,
});
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// No test may reach the network: every fetch is answered here.
const mockSearch = (search: (offset: number) => Response, identity: unknown = SELLER) =>
  jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (url) =>
      url === ME
        ? reply(identity)
        : search(Number(new URL(String(url)).searchParams.get('offset'))),
    );
const search = () => createDemoMercadoPagoProvider(config).searchPayments(input);

afterEach(() => jest.restoreAllMocks());

describe('demo MercadoPago payment search', () => {
  it('asks for the exact reference with a bounded authenticated request', async () => {
    const fetch = mockSearch(() => reply(page([payment()])));
    await expect(search()).resolves.toEqual([{ status: 'approved', reference: '123' }]);
    const [url, init] = fetch.mock.calls[1]!;
    expect(url).toBe(
      `https://api.mercadopago.com/v1/payments/search?external_reference=${reference}&limit=50&offset=0`,
    );
    expect(init).toMatchObject({
      redirect: 'error',
      headers: { Authorization: 'Bearer TEST-fake-token' },
    });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([24.5, '24.5', '24.50'])('accepts the amount %p', async (transaction_amount) => {
    mockSearch(() => reply(page([payment({ transaction_amount })])));
    await expect(search()).resolves.toHaveLength(1);
  });

  it('maps every known status and accepts a text payment id', async () => {
    const statuses = ['approved', 'rejected', 'cancelled', 'pending', 'in_process', 'authorized'];
    mockSearch(() =>
      reply(page(statuses.map((status, i) => payment({ status, id: String(i + 1) })))),
    );
    const found = await search();
    expect(found.map((p) => p.status)).toEqual([
      'approved',
      'rejected',
      'rejected',
      'pending',
      'pending',
      'pending',
    ]);
    expect(found.map((p) => p.reference)).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('returns empty only for a complete empty page', async () => {
    mockSearch(() => reply(page([])));
    await expect(search()).resolves.toEqual([]);
  });

  it('collects every page', async () => {
    const fetch = mockSearch((offset) => reply(page([payment({ id: offset + 1 })], 2, offset, 1)));
    await expect(search()).resolves.toEqual([
      { status: 'approved', reference: '1' },
      { status: 'approved', reference: '2' },
    ]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('fails closed after a bounded number of pages', async () => {
    const fetch = mockSearch((offset) => reply(page([payment({ id: offset + 1 })], 10, offset, 1)));
    await expect(search()).rejects.toThrow(/^Mercado Pago search returned an untrusted result$/);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it.each<[string, unknown]>([
    ['no body', null],
    ['no paging', { results: [] }],
    ['no results', { paging: { total: 0, limit: 50, offset: 0 } }],
    ['text totals', { paging: { total: '0', limit: 50, offset: 0 }, results: [] }],
    ['a negative total', page([], -1)],
    ['too many results', page([], 151)],
    ['a missing result', page([], 1)],
    ['an extra result', page([payment()], 0)],
    ['another offset', page([payment()], 1, 1)],
    ['a zero limit', page([], 0, 0, 0)],
    ['an oversized limit', page([], 0, 0, 51)],
    ['a repeated payment', page([payment(), payment()])],
    ['a null result', page([null])],
    ['a missing id', page([payment({ id: undefined })])],
    ['an unsafe id', page([payment({ id: 2 ** 53 })])],
    ['a non-numeric id', page([payment({ id: 'abc' })])],
    ['live mode', page([payment({ live_mode: true })])],
    ['missing live_mode', page([payment({ live_mode: undefined })])],
    ['another collector', page([payment({ collector_id: 4243 })])],
    ['a text collector', page([payment({ collector_id: '4242' })])],
    ['another currency', page([payment({ currency_id: 'USD' })])],
    ['an unknown status', page([payment({ status: 'refunded' })])],
    ['a forged reference', page([payment({ external_reference: 'slot-1' })])],
    [
      'another attempt',
      page([
        payment({ external_reference: encodeReference(config.secret, { ...input, attempt: 1 }) }),
      ]),
    ],
    [
      'another lease',
      page([
        payment({
          external_reference: encodeReference(config.secret, { ...input, leaseId: 'lease-2' }),
        }),
      ]),
    ],
    ['another amount', page([payment({ transaction_amount: '24.51' })])],
    ['one bad result among good ones', page([payment(), payment({ id: 2, status: 'x' })])],
  ])('rejects %s', async (_name, body) => {
    mockSearch(() => reply(body));
    await expect(search()).rejects.toThrow(/^Mercado Pago search returned an untrusted result$/);
  });

  it.each([
    '24.500',
    '24.',
    '.5',
    ' 24.50',
    '024.50',
    '2.45e1',
    '0x18',
    '-24.50',
    '0',
    '',
    0,
    -24.5,
    24.499999,
    null,
  ])('rejects the amount %p', async (transaction_amount) => {
    mockSearch(() => reply(page([payment({ transaction_amount })])));
    await expect(search()).rejects.toThrow('untrusted result');
  });

  it('rejects a total that changes between pages', async () => {
    mockSearch((offset) => reply(page([payment({ id: offset + 1 })], 2 + offset, offset, 1)));
    await expect(search()).rejects.toThrow('untrusted result');
  });

  it('fails without leaking the provider response', async () => {
    mockSearch(() => reply({ message: 'secret detail' }, 500));
    await expect(search()).rejects.toThrow(/^Mercado Pago request failed with status 500$/);
  });

  it('does not search for an unverified seller', async () => {
    jest.spyOn(PinoLogger.prototype, 'warn').mockImplementation(() => undefined);
    const fetch = mockSearch(() => reply(page([])), { ...SELLER, tags: [] });
    await expect(search()).rejects.toThrow(/^Mercado Pago test seller is not verified$/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
