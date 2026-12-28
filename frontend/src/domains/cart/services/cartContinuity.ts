import {
  API_URL,
  demoCredentialGeneration,
  getDemoSession,
  hasLiveDemoLease,
  isDemoSessionActive,
} from '../../../config';

export interface CartIdentity {
  readonly expiry: string;
  readonly userId: number;
  readonly role: string;
}

export function captureCartIdentity(): CartIdentity | null {
  if (!isDemoSessionActive() || !hasLiveDemoLease()) return null;
  const session = getDemoSession();
  const expiry = session?.lease?.absoluteExpiresAt;
  const userId = session?.user?.idUser;
  if (
    session?.role !== 'USER' ||
    !expiry ||
    !Number.isSafeInteger(userId) ||
    !userId ||
    userId < 0
  ) {
    return null;
  }
  return { expiry, userId, role: session.role };
}

export async function verifyCartIdentity(
  identity: CartIdentity,
  generation: number,
  onUnavailable?: () => void,
): Promise<boolean> {
  if (generation !== demoCredentialGeneration()) return false;
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<false>((resolve) => {
      timeout = setTimeout(() => {
        onUnavailable?.();
        controller.abort();
        resolve(false);
      }, 10_000);
    });
    const check = async (): Promise<boolean> => {
      const response = await fetch(`${API_URL}/api/demo/session`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status !== 401 && response.status !== 403) onUnavailable?.();
        return false;
      }
      const body: unknown = await response.json();
      if (generation !== demoCredentialGeneration() || !body || typeof body !== 'object')
        return false;
      if (
        !('active' in body) ||
        body.active !== true ||
        !('role' in body) ||
        body.role !== identity.role
      )
        return false;
      if (
        !('user' in body) ||
        !body.user ||
        typeof body.user !== 'object' ||
        !('idUser' in body.user) ||
        typeof body.user.idUser !== 'number' ||
        body.user.idUser !== identity.userId
      )
        return false;
      if (
        !('lease' in body) ||
        !body.lease ||
        typeof body.lease !== 'object' ||
        !('absoluteExpiresAt' in body.lease)
      )
        return false;
      return body.lease.absoluteExpiresAt === identity.expiry;
    };
    return await Promise.race([check(), deadline]);
  } catch {
    onUnavailable?.();
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
