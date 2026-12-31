import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveDemoSession } from '../../../config';
import {
  createOrderQr,
  createPaymentReadFence,
  formatTimeLeft,
  qrMark,
  qrPath,
  requestOrderQr,
  type OrderQrState,
} from './orderQr';

const ORIGIN = 'https://demo.invalid';
const TOKEN = 'abc_DEF-123';
const PENDING = {
  orderId: 41,
  status: 'pending',
  delivery: 'pickup',
  method: 'qr',
  shipping: 0,
  total: 5000,
};

const respond = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});
const code = (ttl = 60_000, token = TOKEN) =>
  respond(200, { token, expiresAt: new Date(Date.now() + ttl).toISOString() });

const login = (lease: string) => {
  document.cookie = `m3d_demo_csrf=${lease}.sig`;
  saveDemoSession(
    {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo', lastName: '', email: '' },
      lease: { absoluteExpiresAt: lease },
    },
    'updated',
    { broadcast: false },
  );
};

describe('order QR', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let states: OrderQrState[];
  let settled: unknown[];
  let visible: boolean;
  let store: Map<string, string>;

  const create = () =>
    createOrderQr({
      origin: ORIGIN,
      isVisible: () => visible,
      onChange: (state) => states.push(state),
      onSettled: (payment) => settled.push(payment),
    });
  const phase = () => states.at(-1)?.phase;
  const gets = () =>
    fetchMock.mock.calls.filter((call) => (call[1] as RequestInit).method === 'GET').length;
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    store = new Map();
    states = [];
    settled = [];
    visible = true;
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { cookie: '' });
    vi.stubGlobal('sessionStorage', {
      getItem: (name: string) => store.get(name) ?? null,
      setItem: (name: string, value: string) => void store.set(name, value),
      removeItem: (name: string) => void store.delete(name),
    });
    login('lease-a');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks for a code with a bodyless CSRF POST and never stores the token', async () => {
    fetchMock.mockResolvedValue(code());
    expect(await requestOrderQr(41)).toMatchObject({ ok: true, token: TOKEN });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/demo\/orders\/41\/payment\/qr$/);
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get('X-CSRF-Token')).toBe('lease-a.sig');
    expect([...store.values()].join()).not.toContain(TOKEN);
  });

  it.each(['a.b', 'a/b', 'a#b', '', 'x'.repeat(2049)])('rejects the token %j', async (token) => {
    fetchMock.mockResolvedValue(code(60_000, token));
    expect(await requestOrderQr(41)).toMatchObject({ ok: false });
  });

  it('gives up on a code request that never answers', async () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    const qr = create();
    qr.show(41);
    await wait(10_000);
    expect(phase()).toBe('error');
  });

  it('links the wallet by fragment and settles once when the payment is approved', async () => {
    fetchMock.mockResolvedValueOnce(code());
    fetchMock.mockResolvedValueOnce(respond(200, PENDING));
    fetchMock.mockResolvedValueOnce(respond(200, { ...PENDING, status: 'approved' }));
    const qr = create();
    qr.show(41);
    await wait(0);
    expect(states.at(-1)).toMatchObject({ phase: 'active', url: `${ORIGIN}/demo-qr#${TOKEN}` });
    qr.show(41);
    await wait(6_000);
    expect(settled).toEqual([{ ...PENDING, status: 'approved' }]);
    expect(phase()).toBe('hidden');
    await wait(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('polls only while visible and stops at expiry, then renews on request', async () => {
    fetchMock.mockResolvedValueOnce(code(10_000));
    fetchMock.mockResolvedValue(respond(200, PENDING));
    const qr = create();
    qr.show(41);
    await wait(3_000);
    expect(gets()).toBe(1);
    visible = false;
    qr.visibilityChanged();
    await wait(3_000);
    expect(gets()).toBe(1);
    visible = true;
    qr.visibilityChanged();
    await wait(0);
    expect(gets()).toBe(2);
    await wait(4_000);
    expect(phase()).toBe('expired');
    const count = gets();
    await wait(30_000);
    expect(gets()).toBe(count);
    fetchMock.mockResolvedValueOnce(code());
    qr.renew();
    await wait(0);
    expect(phase()).toBe('active');
  });

  it.each([
    ['on return', (qr: ReturnType<typeof create>) => (qr.visibilityChanged(), wait(0))],
    ['on the next poll', () => wait(3_000)],
  ])('withdraws a code that expired while the device slept: %s', async (_when, wake) => {
    fetchMock.mockResolvedValueOnce(code()).mockResolvedValue(respond(200, PENDING));
    const qr = create();
    qr.show(41);
    await wait(0);
    expect(phase()).toBe('active');
    // Timers stop during sleep; the wall clock does not.
    vi.setSystemTime(Date.now() + 61_000);
    await wake(qr);
    expect(states.map((state) => state.phase).slice(-2)).toEqual(['checking-expiry', 'expired']);
    expect(gets()).toBe(1);
    expect(settled).toEqual([]);
  });

  it('stops after five failed checks and resumes when the order is shown again', async () => {
    fetchMock.mockResolvedValueOnce(code(600_000));
    fetchMock.mockResolvedValue(respond(500, {}));
    const qr = create();
    qr.show(41);
    await wait(60_000);
    expect(gets()).toBe(5);
    expect(phase()).toBe('stalled');
    qr.show(41);
    await wait(3_000);
    expect(gets()).toBe(6);
  });

  it('stops on a replaced session without attaching to it', async () => {
    fetchMock.mockResolvedValueOnce(code());
    const qr = create();
    qr.show(41);
    await wait(0);
    login('lease-b');
    qr.checkSession();
    expect(phase()).toBe('session');
    await wait(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores answers that arrive after the order was stopped or replaced', async () => {
    let release!: (value: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    fetchMock.mockResolvedValueOnce(code(60_000, 'second'));
    const qr = create();
    qr.show(41);
    qr.show(42);
    await wait(0);
    release(code(60_000, 'first'));
    await wait(0);
    expect(states.at(-1)).toMatchObject({ url: `${ORIGIN}/demo-qr#second` });
    qr.stop();
    await wait(30_000);
    expect(phase()).toBe('hidden');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not settle with the payment of another order', async () => {
    fetchMock.mockResolvedValueOnce(code());
    fetchMock.mockResolvedValue(respond(200, { ...PENDING, orderId: 7, status: 'approved' }));
    const qr = create();
    qr.show(41);
    await wait(3_000);
    expect(settled).toEqual([]);
  });

  it('settles at once when the server says the payment is no longer pending', async () => {
    fetchMock.mockResolvedValueOnce(respond(409, {}));
    fetchMock.mockResolvedValueOnce(respond(200, { ...PENDING, status: 'rejected' }));
    const qr = create();
    qr.show(41);
    await wait(0);
    expect(settled).toEqual([{ ...PENDING, status: 'rejected' }]);
  });

  it('discards a pending manual refresh that returns after a poll settles', async () => {
    const fence = createPaymentReadFence();
    let release!: (value: typeof PENDING) => void;
    const pending = new Promise<typeof PENDING>((resolve) => (release = resolve));
    const rendered: string[] = [];
    const manual = async () => {
      const payment = await fence.read(pending, () => true);
      if (payment) rendered.push(payment.status);
    };
    const refresh = manual();
    fence.changed();
    rendered.push('approved');
    release(PENDING);
    await refresh;
    expect(rendered).toEqual(['approved']);
  });

  it('discards a manual read when the original lease is replaced', async () => {
    const fence = createPaymentReadFence();
    let current = true;
    let release!: (value: typeof PENDING) => void;
    const pending = new Promise<typeof PENDING>((resolve) => (release = resolve));
    const read = fence.read(pending, () => current);
    current = false;
    release(PENDING);
    expect(await read).toBeUndefined();
  });

  it('checks once after expiry even when an older pending read is still in flight', async () => {
    let release!: (value: unknown) => void;
    fetchMock.mockResolvedValueOnce(code(4_000));
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    fetchMock.mockResolvedValueOnce(respond(200, { ...PENDING, status: 'approved' }));
    const qr = create();
    qr.show(41);
    await wait(4_000);
    expect(gets()).toBe(2);
    expect(settled).toEqual([{ ...PENDING, status: 'approved' }]);
    release(respond(200, PENDING));
    await wait(0);
    expect(phase()).toBe('hidden');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('bounds the final expiry read and ignores a late answer', async () => {
    let release!: (value: unknown) => void;
    fetchMock.mockResolvedValueOnce(code(1_000));
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const qr = create();
    qr.show(41);
    await wait(1_000);
    expect(phase()).toBe('checking-expiry');
    qr.renew();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await wait(10_000);
    expect(phase()).toBe('expired');
    release(respond(200, { ...PENDING, status: 'approved' }));
    await wait(0);
    expect(settled).toEqual([]);
  });

  it('defers the final read while hidden and ignores it after pagehide', async () => {
    let release!: (value: unknown) => void;
    fetchMock.mockResolvedValueOnce(code(1_000));
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const qr = create();
    qr.show(41);
    await wait(0);
    visible = false;
    qr.visibilityChanged();
    await wait(1_000);
    expect(phase()).toBe('checking-expiry');
    expect(gets()).toBe(0);
    visible = true;
    qr.visibilityChanged();
    expect(gets()).toBe(1);
    qr.stop();
    release(respond(200, { ...PENDING, status: 'approved' }));
    await wait(0);
    expect(phase()).toBe('hidden');
    expect(settled).toEqual([]);
  });

  it('never applies a final read after session replacement', async () => {
    let release!: (value: unknown) => void;
    fetchMock.mockResolvedValueOnce(code(1_000));
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const qr = create();
    qr.show(41);
    await wait(1_000);
    login('lease-b');
    release(respond(200, { ...PENDING, status: 'approved' }));
    await wait(0);
    expect(phase()).toBe('session');
    expect(settled).toEqual([]);
  });

  it('never renews an old displayed code with a replacement lease', async () => {
    fetchMock.mockResolvedValueOnce(code());
    const qr = create();
    qr.show(41);
    await wait(0);
    login('lease-b');
    qr.renew();
    await wait(0);
    expect(phase()).toBe('session');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses serverNow for expiry when the browser clock is six minutes ahead', async () => {
    const serverNow = Date.now() - 360_000;
    fetchMock.mockResolvedValueOnce({
      ...respond(200, {
        token: TOKEN,
        expiresAt: new Date(serverNow + 60_000).toISOString(),
        serverNow: new Date(serverNow).toISOString(),
      }),
    });
    fetchMock.mockResolvedValue(respond(200, PENDING));
    const qr = create();
    qr.show(41);
    await wait(0);
    expect(phase()).toBe('active');
    await wait(59_000);
    expect(phase()).toBe('active');
  });

  it('draws one square per dark module', () => {
    expect(
      qrPath([
        [true, false],
        [false, true],
      ]),
    ).toBe('M0 0h1v1h-1zM1 1h1v1h-1z');
  });
});

describe('qrMark', () => {
  it.each([29, 53, 85, 93])('covers whole centered modules of a %i-module code', (size) => {
    const { start, side } = qrMark(size);
    expect(start * 2 + side).toBe(size);
    expect(Number.isInteger(start)).toBe(true);
    expect(side).toBeLessThanOrEqual((size - 8) * 0.18 + 1);
  });
});

describe('formatTimeLeft', () => {
  it.each([
    [272_000, '4:32'],
    [59_001, '1:00'],
    [5_000, '0:05'],
    [-1, '0:00'],
  ])('shows %i ms as %s', (ms, text) => {
    expect(formatTimeLeft(ms)).toBe(text);
  });
});
