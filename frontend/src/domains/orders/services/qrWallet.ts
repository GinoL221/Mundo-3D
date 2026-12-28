// Standalone wallet for a simulated QR payment. It holds no session: the single-use token from
// the link is its only authority, so this module must not import `config` or anything session-bound.

export type QrOutcome = 'approved' | 'rejected';

export interface QrPreview {
  orderId: number;
  /** Decimal ARS. */
  amount: string;
  expiresAt: string;
  serverNow?: string;
}

export type QrWalletState =
  | { phase: 'loading' | 'missing' | 'unavailable' | 'invalid' | 'expired' }
  | { phase: 'ready'; preview: QrPreview; throttled?: boolean }
  // `unknown`: the decision was sent and may or may not have been applied.
  | { phase: 'sending' | 'unknown' | QrOutcome; preview: QrPreview };

const TOKEN = /^[\w.~-]{1,2048}$/;
const TIMEOUT_MS = 15_000;

/** Reads the token from the fragment and removes it from the address before anything else runs. */
export function takeQrToken(
  location: Pick<Location, 'hash' | 'pathname' | 'search'>,
  history: Pick<History, 'state' | 'replaceState'>,
): string | null {
  const { hash, pathname, search } = location;
  if (!hash) return null;
  history.replaceState(history.state, '', pathname + search);
  const token = hash.slice(1);
  return TOKEN.test(token) ? token : null;
}

export function formatQrAmount(amount: string): string {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(
    Number(amount),
  );
}

function isPreview(value: unknown): value is QrPreview {
  if (typeof value !== 'object' || value === null) return false;
  const preview = value as Record<string, unknown>;
  return (
    Number.isInteger(preview.orderId) &&
    typeof preview.amount === 'string' &&
    /^\d+(\.\d{1,2})?$/.test(preview.amount) &&
    typeof preview.expiresAt === 'string' &&
    Number.isFinite(Date.parse(preview.expiresAt))
  );
}

/** A 4xx other than a timeout or rate limit: the code itself is no longer usable. */
const isSpent = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 429;

export function createQrWallet({
  apiUrl,
  token,
  onChange,
}: {
  apiUrl: string;
  token: string | null;
  onChange: (state: QrWalletState) => void;
}) {
  let state: QrWalletState = { phase: 'loading' };
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let deadline: number | null = null;

  const set = (next: QrWalletState): void => {
    state = next;
    if (next.phase !== 'ready') clearTimeout(expiry);
    onChange(next);
  };

  const post = async (path: 'preview' | 'resolve', body: object) => {
    const res = await fetch(`${apiUrl}/api/demo/qr/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json: unknown = res.ok ? await res.json() : null;
    return { status: res.status, ok: res.ok, json };
  };

  const hasExpired = (): boolean => deadline !== null && performance.now() >= deadline;

  const offer = (preview: QrPreview, throttled?: boolean): void => {
    if (hasExpired()) return set({ phase: 'expired' });
    clearTimeout(expiry);
    if (deadline !== null) {
      expiry = setTimeout(
        () => offer(preview, throttled),
        Math.min(deadline - performance.now(), 2_147_483_647),
      );
    }
    set(throttled ? { phase: 'ready', preview, throttled } : { phase: 'ready', preview });
  };

  return {
    /** Read-only, so the person may repeat it after a failure. */
    async load(): Promise<void> {
      if (!token) return set({ phase: 'missing' });
      set({ phase: 'loading' });
      try {
        const res = await post('preview', { token });
        if (isSpent(res.status)) return set({ phase: 'invalid' });
        if (res.ok && isPreview(res.json)) {
          const serverTime =
            typeof res.json.serverNow === 'string' ? Date.parse(res.json.serverNow) : NaN;
          deadline = Number.isFinite(serverTime)
            ? performance.now() + Date.parse(res.json.expiresAt) - serverTime
            : null;
          return offer(res.json);
        }
      } catch {
        // Reported below as unavailable.
      }
      set({ phase: 'unavailable' });
    },

    /** Only ever called from an explicit tap; never repeated on its own. */
    async resolve(outcome: QrOutcome): Promise<void> {
      if (state.phase !== 'ready') return;
      const { preview } = state;
      if (hasExpired()) return set({ phase: 'expired' });
      set({ phase: 'sending', preview });
      try {
        const res = await post('resolve', { token, outcome });
        // Rate limiting rejects before the code is consumed.
        if (res.status === 429) return offer(preview, true);
        if (isSpent(res.status)) return set({ phase: 'invalid' });
        const status = (res.json as { status?: unknown } | null)?.status;
        if (res.ok && status === outcome) return set({ phase: outcome, preview });
      } catch {
        // The request may have reached the server.
      }
      set({ phase: 'unknown', preview });
    },
  };
}
