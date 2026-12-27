import { PinoLogger } from '../logging/PinoLogger';

const TRUST_MS = 60 * 60_000;
const REFRESH_MS = 30 * 60_000;
const RETRY_MS = 60_000;

const logger = new PinoLogger();

interface Identity {
  id?: unknown;
  site_id?: unknown;
  tags?: unknown;
}

// The token prefix proves nothing, so only a positively tagged test account passes.
function isTestSeller(identity: unknown, sellerId: string): boolean {
  const { id, site_id, tags } = (identity ?? {}) as Identity;
  return (
    Number.isSafeInteger(id) &&
    String(id) === sellerId &&
    site_id === 'MLA' &&
    Array.isArray(tags) &&
    tags.includes('test_user')
  );
}

/**
 * Cached proof that the token belongs to the configured test seller. One check runs
 * at a time, failures wait before retrying, and nothing is trusted past its expiry.
 */
export function createSellerVerification(sellerId: string, readIdentity: () => Promise<unknown>) {
  let trustedUntil = 0;
  let nextCheckAt = 0;
  let pending: Promise<void> | null = null;

  const check = async (): Promise<void> => {
    let failure: 'identity_mismatch' | 'request_failed' | null;
    try {
      failure = isTestSeller(await readIdentity(), sellerId) ? null : 'identity_mismatch';
    } catch {
      failure = 'request_failed';
    }
    const now = Date.now();
    trustedUntil = failure ? 0 : now + TRUST_MS;
    nextCheckAt = now + (failure ? RETRY_MS : REFRESH_MS);
    if (failure) {
      logger.warn(
        { event: 'demo_mercadopago_seller_unverified', reason: failure },
        'Demo Mercado Pago test seller is not verified',
      );
    }
  };
  const refresh = (): void => {
    if (pending || Date.now() < nextCheckAt) return;
    pending = check().finally(() => {
      pending = null;
    });
  };
  const trusted = (): boolean => Date.now() < trustedUntil;

  return {
    isVerified(): boolean {
      refresh();
      return trusted();
    },
    async verify(): Promise<boolean> {
      refresh();
      if (!trusted()) await pending;
      return trusted();
    },
  };
}
