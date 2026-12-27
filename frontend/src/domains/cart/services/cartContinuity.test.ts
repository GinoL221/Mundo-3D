import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureCartIdentity, verifyCartIdentity } from './cartContinuity';
import {
  demoCredentialGeneration,
  getDemoSession,
  hasLiveDemoLease,
  isDemoSessionActive,
} from '../../../config';

vi.mock('../../../config', () => ({
  API_URL: 'https://api.example.test',
  demoCredentialGeneration: vi.fn(),
  getDemoSession: vi.fn(),
  hasLiveDemoLease: vi.fn(),
  isDemoSessionActive: vi.fn(),
}));

const identity = { expiry: '2030-01-01T00:00:00Z', userId: 3, role: 'USER' };
const session = {
  active: true as const,
  role: 'USER' as const,
  user: { idUser: 3, firstName: 'Demo', lastName: '', email: '' },
  lease: { absoluteExpiresAt: identity.expiry },
};

beforeEach(() => {
  vi.mocked(demoCredentialGeneration).mockReturnValue(4);
  vi.mocked(getDemoSession).mockReturnValue(session);
  vi.mocked(hasLiveDemoLease).mockReturnValue(true);
  vi.mocked(isDemoSessionActive).mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('cart identity continuity', () => {
  it('captures only a live buyer identity, not cached metadata alone', () => {
    expect(captureCartIdentity()).toEqual(identity);
    vi.mocked(hasLiveDemoLease).mockReturnValue(false);
    expect(captureCartIdentity()).toBeNull();
    vi.mocked(hasLiveDemoLease).mockReturnValue(true);
    vi.mocked(getDemoSession).mockReturnValue({ ...session, role: 'STAFF' });
    expect(captureCartIdentity()).toBeNull();
    vi.mocked(getDemoSession).mockReturnValue({ ...session, user: { ...session.user, idUser: 0 } });
    expect(captureCartIdentity()).toBeNull();
    vi.mocked(isDemoSessionActive).mockReturnValue(false);
    expect(captureCartIdentity()).toBeNull();
  });

  it('proves matching identity with one credentialed no-store GET', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => session });
    vi.stubGlobal('fetch', fetchMock);
    expect(await verifyCartIdentity(identity, 4)).toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.test/api/demo/session',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it.each([
    { ...session, user: { ...session.user, idUser: 4 } },
    { ...session, role: 'STAFF' },
    { ...session, lease: { absoluteExpiresAt: 'different' } },
    { ...session, active: false },
    { ...session, user: { idUser: '3' } },
    null,
  ])('rejects replacement or malformed response %#', async (body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => body }));
    expect(await verifyCartIdentity(identity, 4)).toBe(false);
  });

  it('rejects HTTP and network failures and malformed JSON', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ ok: true, json: () => Promise.reject(new Error('json')) });
    vi.stubGlobal('fetch', fetchMock);
    expect(await verifyCartIdentity(identity, 4)).toBe(false);
    expect(await verifyCartIdentity(identity, 4)).toBe(false);
    expect(await verifyCartIdentity(identity, 4)).toBe(false);
  });

  it('rejects generation changes before dispatch and while JSON is parsed', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => {
        vi.mocked(demoCredentialGeneration).mockReturnValue(5);
        return session;
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await verifyCartIdentity(identity, 3)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await verifyCartIdentity(identity, 4)).toBe(false);
  });

  it('bounds a stalled response body', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: () => new Promise(() => {}) }),
    );
    const result = verifyCartIdentity(identity, 4);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe(false);
  });
});
