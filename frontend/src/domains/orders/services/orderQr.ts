// Short-lived QR of a pending demo payment. The token only lives in memory and in the link on
// screen; every answer is discarded if the order, the code or the demo session changed meanwhile.
import { API_URL, authFetch } from '../../../config';
import {
  captureDemoPaymentLease,
  fetchDemoPayment,
  isDemoPaymentLeaseCurrent,
  type DemoPayment,
  type DemoPaymentLookup,
} from './demoPayment';

const TOKEN = /^[A-Za-z0-9_-]{1,2048}$/;
const POLL_MS = 3_000;
const TIMEOUT_MS = 10_000;
const MAX_FAILURES = 5;

const FAILED = 'No pudimos generar el código. Probá de nuevo en unos instantes.';
const ERRORS: Record<number, string> = {
  401: 'Tu sesión demo venció. Iniciá una nueva demo para seguir probando.',
  403: 'No pudimos generar el código con esta cuenta. Volvé al rol Comprador y probá de nuevo.',
  404: 'No encontramos el pago de este pedido. Revisalo desde Mis pedidos.',
  409: 'Este pago ya no admite un código nuevo. Tocá «Actualizar estado».',
  429: 'Pediste muchos códigos seguidos. Esperá unos minutos y generá otro.',
};

export type OrderQrState =
  | { phase: 'hidden' | 'loading' | 'checking-expiry' | 'expired' | 'session' }
  // `endsAt` is in this device's clock, which may differ from the server's.
  | { phase: 'active' | 'stalled'; url: string; endsAt: number }
  | { phase: 'error'; message: string };

export type OrderQrResult =
  | { ok: true; token: string; expiresAt: string; remainingMs: number }
  | { ok: false; status?: number; message: string };

function withTimeout<T>(request: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), TIMEOUT_MS);
  });
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
}

export function requestOrderQr(orderId: number): Promise<OrderQrResult> {
  const started = Date.now();
  const failed: OrderQrResult = { ok: false, message: FAILED };
  const request = async (): Promise<OrderQrResult> => {
    try {
      const res = await authFetch(`${API_URL}/api/demo/orders/${orderId}/payment/qr`, {
        method: 'POST',
      });
      if (!res.ok) return { ok: false, status: res.status, message: ERRORS[res.status] ?? FAILED };
      const body = (await res.json()) as {
        token?: unknown;
        expiresAt?: unknown;
        serverNow?: unknown;
      } | null;
      const { token, expiresAt, serverNow } = body ?? {};
      const serverTime = typeof serverNow === 'string' ? Date.parse(serverNow) : NaN;
      const responseTime = Date.parse(res.headers?.get('Date') ?? '');
      const referenceTime = Number.isFinite(serverTime)
        ? serverTime
        : Number.isFinite(responseTime)
          ? responseTime
          : Date.now();
      return typeof token === 'string' &&
        TOKEN.test(token) &&
        typeof expiresAt === 'string' &&
        Number.isFinite(Date.parse(expiresAt))
        ? {
            ok: true,
            token,
            expiresAt,
            remainingMs:
              Date.parse(expiresAt) -
              referenceTime -
              (Number.isFinite(serverTime) || Number.isFinite(responseTime)
                ? Math.max(0, Date.now() - started)
                : 0),
          }
        : failed;
    } catch {
      return failed;
    }
  };
  return withTimeout(request(), failed);
}

/** Time left as minutes and seconds, never negative. */
export function formatTimeLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Quiet zone around the code, in modules. */
export const QR_BORDER = 4;

/** Centered square for the brand mark, on whole modules. `size` includes the quiet zone. */
export function qrMark(size: number): { start: number; side: number } {
  const side = Math.floor((size - 2 * QR_BORDER) * 0.18);
  const even = (size - side) % 2 === 0 ? side : side + 1;
  return { start: (size - even) / 2, side: even };
}

/** SVG path of the dark modules, one unit per module. */
export function qrPath(modules: boolean[][]): string {
  return modules
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
}

// Invalidate an outstanding manual read whenever a newer payment view is committed.
export function createPaymentReadFence() {
  let revision = 0;
  return {
    changed: () => {
      revision++;
    },
    async read<T>(request: Promise<T>, current: () => boolean): Promise<T | undefined> {
      const captured = revision;
      const result = await request;
      return captured === revision && current() ? result : undefined;
    },
  };
}

export function createOrderQr({
  origin,
  isVisible,
  onChange,
  onSettled,
}: {
  origin: string;
  isVisible: () => boolean;
  onChange: (state: OrderQrState) => void;
  onSettled: (payment: DemoPayment) => void;
}) {
  let state: OrderQrState = { phase: 'hidden' };
  let orderId: number | null = null;
  let lease: ReturnType<typeof captureDemoPaymentLease> = null;
  // Bumped whenever the code on screen stops being the one being asked about.
  let run = 0;
  let failures = 0;
  let checking = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  // Timers pause while a device sleeps, so the code's end is also kept as a wall-clock time.
  let deadline = Infinity;

  const cancel = (): void => {
    run++;
    checking = false;
    clearTimeout(pollTimer);
    clearTimeout(expiryTimer);
  };
  const set = (next: OrderQrState): void => {
    state = next;
    onChange(next);
  };
  const end = (next: OrderQrState): void => {
    cancel();
    set(next);
  };

  const sessionLost = (): boolean => {
    if (isDemoPaymentLeaseCurrent(lease)) return false;
    end({ phase: 'session' });
    return true;
  };

  const schedule = (delay: number): void => {
    clearTimeout(pollTimer);
    if (state.phase === 'active' && isVisible()) pollTimer = setTimeout(() => void check(), delay);
  };

  /** Reads the payment; a definitive status closes the code. */
  async function check(): Promise<void> {
    const id = orderId;
    if (checking || id === null || sessionLost()) return;
    if (state.phase === 'active' && Date.now() >= deadline) return expire();
    const current = run;
    checking = true;
    const lookup = await withTimeout<DemoPaymentLookup>(fetchDemoPayment(id), { kind: 'unknown' });
    if (current !== run) return;
    checking = false;
    if (sessionLost()) return;
    if (lookup.kind === 'ok' && lookup.payment.orderId === id) {
      failures = 0;
      if (lookup.payment.status !== 'pending') {
        end({ phase: 'hidden' });
        onSettled(lookup.payment);
        return;
      }
    } else if (++failures >= MAX_FAILURES && state.phase === 'active') {
      set({ ...state, phase: 'stalled' });
      return;
    }
    schedule(POLL_MS);
  }

  // An earlier poll can have captured pending before the code was consumed. Discard it
  // and take one fresh, bounded read after expiry; do not issue another QR meanwhile.
  async function finalCheck(): Promise<void> {
    if (state.phase !== 'checking-expiry' || !isVisible() || checking) return;
    const id = orderId;
    if (id === null || sessionLost()) return;
    const current = run;
    checking = true;
    const lookup = await withTimeout<DemoPaymentLookup>(fetchDemoPayment(id), { kind: 'unknown' });
    if (current !== run) return;
    checking = false;
    if (sessionLost()) return;
    if (
      lookup.kind === 'ok' &&
      lookup.payment.orderId === id &&
      lookup.payment.status !== 'pending'
    ) {
      end({ phase: 'hidden' });
      onSettled(lookup.payment);
    } else {
      end({ phase: 'expired' });
    }
  }

  function expire(): void {
    cancel();
    set({ phase: 'checking-expiry' });
    void finalCheck();
  }

  async function generate(): Promise<void> {
    cancel();
    const id = orderId;
    if (id === null || sessionLost()) return;
    const current = run;
    failures = 0;
    set({ phase: 'loading' });
    const result = await requestOrderQr(id);
    if (current !== run || sessionLost()) return;
    if (!result.ok) {
      set({ phase: 'error', message: result.message });
      if (result.status === 409) await check();
      return;
    }
    const ttl = result.remainingMs;
    if (ttl <= 0) return expire();
    deadline = Date.now() + ttl;
    expiryTimer = setTimeout(expire, ttl);
    set({
      phase: 'active',
      url: `${origin}/demo-qr#${result.token}`,
      endsAt: deadline,
    });
    schedule(POLL_MS);
  }

  return {
    /** Keeps the code already on screen for the same order. */
    show(id: number): void {
      if (id !== orderId || state.phase === 'hidden' || state.phase === 'session') {
        orderId = id;
        lease = captureDemoPaymentLease();
        void generate();
      } else if (state.phase === 'stalled') {
        failures = 0;
        set({ ...state, phase: 'active' });
        schedule(POLL_MS);
      }
    },
    renew(): void {
      if (state.phase !== 'loading' && state.phase !== 'checking-expiry') void generate();
    },
    visibilityChanged(): void {
      if (!isVisible()) clearTimeout(pollTimer);
      else if (state.phase === 'active') schedule(0);
      else if (state.phase === 'checking-expiry') void finalCheck();
    },
    checkSession(): void {
      if (state.phase !== 'hidden' && state.phase !== 'session') sessionLost();
    },
    stop(): void {
      end({ phase: 'hidden' });
    },
  };
}
