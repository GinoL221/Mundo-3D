import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQrWallet, formatQrAmount, takeQrToken, type QrWalletState } from './qrWallet';

const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const PREVIEW = {
  orderId: 41,
  amount: '8500.50',
  expiresAt: '2026-12-27T12:05:00.000Z',
  serverNow: '2026-12-27T12:00:00.000Z',
};

const respond = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

describe('QR wallet fragment', () => {
  const visit = (hash: string) => {
    const replaceState = vi.fn();
    const token = takeQrToken(
      { hash, pathname: '/demo-qr', search: '' },
      { state: null, replaceState },
    );
    return { token, replaceState };
  };

  it('returns the token and strips the fragment before returning', () => {
    const { token, replaceState } = visit('#Ab_9-x.y~z');
    expect(token).toBe('Ab_9-x.y~z');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/demo-qr');
  });

  it.each(['#two words', '#a%20b', '#a/b', `#${'a'.repeat(2049)}`])(
    'rejects %s but still strips it',
    (hash) => {
      const { token, replaceState } = visit(hash);
      expect(token).toBeNull();
      expect(replaceState).toHaveBeenCalledTimes(1);
    },
  );

  it('leaves a clean address alone', () => {
    const { token, replaceState } = visit('');
    expect(token).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('QR wallet', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let states: QrWalletState[];

  const wallet = (token: string | null = 'tok') =>
    createQrWallet({ apiUrl: 'https://api.test', token, onChange: (state) => states.push(state) });
  const last = () => states.at(-1)!;
  const ready = async () => {
    fetchMock.mockResolvedValueOnce(respond(200, PREVIEW));
    const instance = wallet();
    await instance.load();
    return instance;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    states = [];
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('previews with an anonymous, uncached POST and never resolves by itself', async () => {
    await ready();
    expect(last()).toEqual({ phase: 'ready', preview: PREVIEW });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/demo/qr/preview');
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'tok' }),
    });
  });

  it('asks for a new scan without a token and sends nothing', async () => {
    await wallet(null).load();
    expect(last().phase).toBe('missing');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['approved', 'rejected'] as const)('reports %s only when confirmed', async (outcome) => {
    const instance = await ready();
    fetchMock.mockResolvedValueOnce(respond(200, { status: outcome }));
    await instance.resolve(outcome);
    expect(last().phase).toBe(outcome);
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/demo/qr/resolve');
    expect(JSON.parse(init.body as string)).toEqual({ token: 'tok', outcome });
  });

  it('sends one request for a double tap and none after the answer', async () => {
    const instance = await ready();
    fetchMock.mockResolvedValueOnce(respond(200, { status: 'approved' }));
    await Promise.all([instance.resolve('approved'), instance.resolve('rejected')]);
    await instance.resolve('rejected');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(last().phase).toBe('approved');
  });

  it.each([
    ['a server error', () => Promise.resolve(respond(500, {}))],
    ['a lost connection', () => Promise.reject(new Error('offline'))],
    ['another outcome', () => Promise.resolve(respond(200, { status: 'rejected' }))],
    ['a malformed body', () => Promise.resolve(respond(200, {}))],
  ])('never claims success or retries after %s', async (_name, answer) => {
    const instance = await ready();
    fetchMock.mockImplementationOnce(answer);
    await instance.resolve('approved');
    expect(last().phase).toBe('unknown');
    await instance.resolve('approved');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(last().phase).toBe('unknown');
  });

  it('lets the person decide again when rate limited', async () => {
    const instance = await ready();
    fetchMock.mockResolvedValueOnce(respond(429, {}));
    await instance.resolve('approved');
    expect(last()).toEqual({ phase: 'ready', preview: PREVIEW, throttled: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('locks a spent or unknown code, on preview and on resolve', async () => {
    fetchMock.mockResolvedValueOnce(respond(410, {}));
    await wallet().load();
    expect(last().phase).toBe('invalid');

    const instance = await ready();
    fetchMock.mockResolvedValueOnce(respond(409, {}));
    await instance.resolve('approved');
    expect(last().phase).toBe('invalid');
  });

  it.each([
    { ...PREVIEW, amount: '1.000,00' },
    { ...PREVIEW, orderId: '41' },
    { ...PREVIEW, expiresAt: 'soon' },
    null,
  ])('offers a manual retry for an unreadable preview %j', async (body) => {
    fetchMock.mockResolvedValueOnce(respond(200, body));
    const instance = wallet();
    await instance.load();
    expect(last().phase).toBe('unavailable');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(respond(200, PREVIEW));
    await instance.load();
    expect(last().phase).toBe('ready');
  });

  it.each([undefined, '2026-12-27T12:00:00.000Z'])(
    'keeps a fresh code actionable when the phone is six minutes fast (serverNow: %s)',
    async (serverNow) => {
      vi.setSystemTime(NOW + 360_000);
      fetchMock.mockResolvedValueOnce(respond(200, { ...PREVIEW, serverNow }));
      const instance = wallet();
      await instance.load();
      expect(last().phase).toBe('ready');
      fetchMock.mockResolvedValueOnce(respond(200, { status: 'approved' }));
      await instance.resolve('approved');
      expect(last().phase).toBe('approved');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('expires on time and refuses to send afterwards', async () => {
    const instance = await ready();
    await vi.advanceTimersByTimeAsync(299_999);
    expect(last().phase).toBe('ready');
    await vi.advanceTimersByTimeAsync(1);
    expect(last().phase).toBe('expired');
    await instance.resolve('approved');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('checks expiry at the tap when the timer was throttled', async () => {
    const instance = await ready();
    vi.spyOn(performance, 'now').mockReturnValue(300_000);
    await instance.resolve('approved');
    vi.restoreAllMocks();
    expect(last().phase).toBe('expired');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'invalid'])(
    'leaves expiry to the server without a valid server time: %s',
    async (serverNow) => {
      fetchMock.mockResolvedValueOnce(respond(200, { ...PREVIEW, serverNow }));
      const instance = wallet();
      await instance.load();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(last().phase).toBe('ready');
      fetchMock.mockResolvedValueOnce(respond(410, {}));
      await instance.resolve('approved');
      expect(last().phase).toBe('invalid');
    },
  );

  it('retains the original server-relative deadline after a 429', async () => {
    const instance = await ready();
    await vi.advanceTimersByTimeAsync(240_000);
    fetchMock.mockResolvedValueOnce(respond(429, {}));
    await instance.resolve('approved');
    expect(last().phase).toBe('ready');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last().phase).toBe('expired');
  });

  it('formats pesos', () => {
    expect(formatQrAmount('8500.50').replace(/\s/g, ' ')).toBe('$ 8.500,50');
  });
});
