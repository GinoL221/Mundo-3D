import { API_URL } from './apiBase';
import {
  clearDemoSession,
  demoCredentialGeneration,
  getDemoSession,
  recordDemoRefresh,
  isValidDemoSession,
  persistDemoSession,
  readDemoCsrfToken,
  saveDemoSession,
  type DemoRole,
  type DemoSessionState,
} from './demoSessionState';

export type StartDemoSessionResult =
  | { ok: true; session: DemoSessionState }
  | {
      ok: false;
      reason: 'disabled' | 'busy' | 'rate-limit' | 'error';
      retryAfterSeconds?: number;
    };

export type SwitchDemoRoleResult =
  | { ok: true; session: DemoSessionState }
  | { ok: false; reason: 'disabled' | 'expired' | 'forbidden' | 'error' };

export type HydrateDemoSessionResult =
  | { status: 'inactive' }
  | { status: 'active'; session: DemoSessionState }
  | { status: 'expired' }
  | { status: 'disabled' }
  | { status: 'error' };

type DemoRefreshResult = 'refreshed' | 'rejected' | 'transient';
const DEMO_REFRESH_TIMEOUT_MS = 10_000;
const DEMO_HYDRATION_TIMEOUT_MS = 10_000;
let demoRefreshInFlight: Promise<DemoRefreshResult> | null = null;
let refreshGeneration = 0;
let confirmedGeneration: number | undefined;

export function pendingDemoRefresh(): Promise<number> | null {
  const started = refreshGeneration;
  // This is a first send, not a replay. A failed renewal alone says nothing
  // about whether the unchanged credential can serve this request.
  return demoRefreshInFlight?.then(() => started) ?? null;
}

let hydrationVersion = 0;
let demoHydrateInFlight: Promise<HydrateDemoSessionResult> | null = null;

function refreshDemoSession(): Promise<DemoRefreshResult> {
  if (demoRefreshInFlight) return demoRefreshInFlight;
  const version = hydrationVersion;
  const generation = demoCredentialGeneration();
  refreshGeneration = generation;
  confirmedGeneration = undefined;
  const previous = getDemoSession();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEMO_REFRESH_TIMEOUT_MS);
  demoRefreshInFlight = (async (): Promise<DemoRefreshResult> => {
    try {
      const res = await fetch(`${API_URL}/api/demo/session/refresh`, {
        method: 'POST',
        credentials: 'include',
        signal: controller.signal,
      });
      if (!res.ok) return res.status === 401 || res.status === 403 ? 'rejected' : 'transient';
      // Set-Cookie is applied before fetch resolves. A later change cannot be
      // attributed to this response, even when its body describes our lease.
      const responseCookie = readDemoCsrfToken();
      try {
        const body: unknown = await res.json();
        if (responseCookie !== readDemoCsrfToken()) {
          demoCredentialGeneration();
          return 'transient';
        }
        if (version === hydrationVersion && isValidDemoSession(body)) {
          recordDemoRefresh(generation, previous, body);
          confirmedGeneration = demoCredentialGeneration();
          persistDemoSession(body);
        }
      } catch {
        if (controller.signal.aborted) return 'transient';
        // A successful response may not have a usable session body.
      }
      return 'refreshed';
    } catch {
      return 'transient';
    }
  })().finally(() => {
    clearTimeout(timeout);
    demoRefreshInFlight = null;
  });
  return demoRefreshInFlight;
}

export async function ensureDemoRefreshed(canStart?: () => boolean): Promise<boolean> {
  // Join before checking the cookie: a renewal may already have set it while
  // its body is still being validated. Each caller checks again before replay.
  if (!demoRefreshInFlight && canStart && !canStart()) return false;
  return (await refreshDemoSession()) === 'refreshed';
}

// A refresh can set cookies. Wait for completion or cancellation before the next mutation.
function invalidateHydration(): Promise<DemoRefreshResult> | null {
  hydrationVersion += 1;
  return demoRefreshInFlight;
}

export async function checkDemoAvailability(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/api/demo/status`, { method: 'GET' });
    if (!res.ok) return false;
    const body = (await res.json()) as { enabled?: unknown };
    return body?.enabled === true;
  } catch {
    return false;
  }
}

export async function startDemoSession(): Promise<StartDemoSessionResult> {
  try {
    const res = await fetch(`${API_URL}/api/demo/session`, {
      method: 'POST',
      credentials: 'include',
    });
    if (res.status === 404) return { ok: false, reason: 'disabled' };
    if (res.status === 503) {
      const body: unknown = await res.json();
      if (
        !body ||
        typeof body !== 'object' ||
        !('code' in body) ||
        body.code !== 'DEMO_SANDBOX_BUSY'
      ) {
        return { ok: false, reason: 'error' };
      }
      const retryRaw = Number.parseInt(res.headers.get('Retry-After') ?? '', 10);
      const retryAfterSeconds = Number.isFinite(retryRaw) && retryRaw > 0 ? retryRaw : 30;
      return { ok: false, reason: 'busy', retryAfterSeconds };
    }
    if (res.status === 429) return { ok: false, reason: 'rate-limit' };
    if (!res.ok) return { ok: false, reason: 'error' };
    const body: unknown = await res.json();
    if (!isValidDemoSession(body)) return { ok: false, reason: 'error' };
    saveDemoSession(body, 'started');
    return { ok: true, session: body };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

async function requestHydration(stale: () => boolean): Promise<{ res: Response; body: unknown }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEMO_HYDRATION_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_URL}/api/demo/session`, {
      method: 'GET',
      credentials: 'include',
      signal: controller.signal,
    });
    const body: unknown = res.ok && !stale() ? await res.json() : undefined;
    return { res, body };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchHydrateDemoSession(): Promise<HydrateDemoSessionResult> {
  const version = hydrationVersion;
  let generation = demoCredentialGeneration();
  const stale = () => version !== hydrationVersion || generation !== demoCredentialGeneration();
  try {
    let { res, body } = await requestHydration(stale);
    if (stale()) return { status: 'inactive' };
    if (res.status === 401) {
      const refresh = await refreshDemoSession();
      // A cold tab has no previous lease to compare. Only a fresh GET may
      // hydrate the new generation; never grant replay rights to old actions.
      if (refresh === 'refreshed') generation = demoCredentialGeneration();
      if (stale()) return { status: 'inactive' };
      if (refresh === 'transient') return { status: 'error' };
      if (refresh === 'rejected') {
        clearDemoSession('expired');
        return { status: 'expired' };
      }
      ({ res, body } = await requestHydration(stale));
    }
    if (stale()) return { status: 'inactive' };
    if (res.status === 404) {
      clearDemoSession('disabled');
      return { status: 'disabled' };
    }
    if (res.status === 401) {
      clearDemoSession('expired');
      return { status: 'expired' };
    }
    if (res.status === 429 || res.status >= 500) return { status: 'error' };
    if (!res.ok) return { status: 'inactive' };
    if (stale() || !isValidDemoSession(body)) return { status: 'inactive' };
    if (!readDemoCsrfToken()) return { status: 'inactive' };
    saveDemoSession(body, 'updated', { broadcast: false });
    return { status: 'active', session: body };
  } catch {
    return { status: 'error' };
  }
}

export function hydrateDemoSession(): Promise<HydrateDemoSessionResult> {
  if (!readDemoCsrfToken()) {
    persistDemoSession(null);
    return Promise.resolve({ status: 'inactive' });
  }
  if (demoHydrateInFlight) return demoHydrateInFlight;
  demoHydrateInFlight = fetchHydrateDemoSession().finally(() => {
    demoHydrateInFlight = null;
  });
  return demoHydrateInFlight;
}

export async function switchDemoRole(role: DemoRole): Promise<SwitchDemoRoleResult> {
  // Bind the action before waiting. A failed renewal may leave a new tab's
  // credential in the cookie jar, which must never receive this role change.
  const pendingRefresh = demoRefreshInFlight;
  let generation = pendingRefresh ? refreshGeneration : demoCredentialGeneration();
  if (pendingRefresh) {
    const coldAtStart = !getDemoSession()?.lease?.absoluteExpiresAt;
    const result = await pendingRefresh;
    if (
      coldAtStart &&
      result === 'refreshed' &&
      confirmedGeneration !== undefined &&
      generation === refreshGeneration
    ) {
      generation = confirmedGeneration;
    }
    if (generation !== demoCredentialGeneration()) return { ok: false, reason: 'expired' };
  }
  if (demoRefreshInFlight) return { ok: false, reason: 'error' };
  hydrationVersion += 1;
  const send = (): Promise<Response> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = readDemoCsrfToken();
    if (token) headers['X-CSRF-Token'] = token;
    return fetch(`${API_URL}/api/demo/session/role`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ role }),
    });
  };
  const cold = !getDemoSession()?.lease?.absoluteExpiresAt;
  const sameSession = () => generation === demoCredentialGeneration();
  try {
    let res = await send();
    if (res.status === 401) {
      const refreshed = await ensureDemoRefreshed(sameSession);
      if (
        refreshed &&
        cold &&
        generation === refreshGeneration &&
        confirmedGeneration !== undefined
      ) {
        generation = confirmedGeneration;
      }
      if (!sameSession()) return { ok: false, reason: 'expired' };
      if (!refreshed) {
        clearDemoSession('expired');
        return { ok: false, reason: 'expired' };
      }
      res = await send();
    }
    if (!res.ok && !sameSession()) return { ok: false, reason: 'expired' };
    if (res.status === 404) {
      clearDemoSession('disabled');
      return { ok: false, reason: 'disabled' };
    }
    if (res.status === 401) {
      clearDemoSession('expired');
      return { ok: false, reason: 'expired' };
    }
    if (res.status === 403) return { ok: false, reason: 'forbidden' };
    if (!res.ok) return { ok: false, reason: 'error' };
    const body: unknown = await res.json();
    if (!isValidDemoSession(body)) return { ok: false, reason: 'error' };
    saveDemoSession(body, 'role-changed');
    return { ok: true, session: body };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

export async function endDemoSession(): Promise<void> {
  const pendingRefresh = invalidateHydration();
  if (pendingRefresh) await pendingRefresh;
  const token = readDemoCsrfToken();
  try {
    const headers: Record<string, string> = {};
    if (token) headers['X-CSRF-Token'] = token;
    await fetch(`${API_URL}/api/demo/session`, {
      method: 'DELETE',
      credentials: 'include',
      keepalive: true,
      headers,
    });
  } catch {
    // Best-effort: local demo state is cleared in finally.
  } finally {
    clearDemoSession('ended');
  }
}
