import {
  DemoCheckoutProviderRejection,
  type DemoCheckoutOutcome,
  type DemoCheckoutProviderPort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { DemoMercadoPagoConfig } from './mercadoPagoConfig';
import {
  amountInCents,
  readMercadoPagoPayment,
  type MercadoPagoPayment,
} from './mercadoPagoPayment';
import { encodeReference, type DemoLease } from './mercadoPagoReference';
import { createSellerVerification } from './mercadoPagoSeller';

const API = 'https://api.mercadopago.com';
const IDENTITY_URL = 'https://api.mercadolibre.com/users/me';
const TIMEOUT_MS = 8000;
// Client errors that may follow, or race with, an accepted request.
const AMBIGUOUS_STATUSES = new Set([408, 409, 425, 429]);
// A reference belongs to one attempt, so more results than this are not credible.
const SEARCH_PAGE_SIZE = 50;
const SEARCH_MAX_PAGES = 3;

// Errors carry the status at most: provider bodies and credentials must not reach the logs.
async function call<T>(
  config: DemoMercadoPagoConfig,
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const failed = (): never => {
    throw new Error('Mercado Pago request failed');
  };
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${config.accessToken}`,
    },
  }).catch(failed);
  if (!response.ok) {
    const { status } = response;
    const message = `Mercado Pago request failed with status ${status}`;
    if (status >= 400 && status < 500 && !AMBIGUOUS_STATUSES.has(status)) {
      throw new DemoCheckoutProviderRejection(message);
    }
    throw new Error(message);
  }
  return (await response.json().catch(failed)) as T;
}

// The `.com` host is shared by every country, so only the Argentine checkout path passes.
function safeRedirect(value: unknown): string {
  if (typeof value === 'string' && URL.canParse(value)) {
    const url = new URL(value);
    const trusted =
      url.origin === 'https://www.mercadopago.com.ar' ||
      (url.origin === 'https://www.mercadopago.com' && url.pathname.startsWith('/mla/checkout/'));
    if (trusted && !url.username && !url.password) return url.href;
  }
  throw new Error('Mercado Pago returned an unexpected redirect');
}

// Mercado Pago documents these dates with a numeric offset rather than `Z`.
const offsetDate = (iso: string): string => iso.replace(/Z$/, '+00:00');

export function fetchMercadoPagoPayment(
  config: DemoMercadoPagoConfig,
  paymentId: string,
): Promise<MercadoPagoPayment> {
  return call<MercadoPagoPayment>(config, `${API}/v1/payments/${encodeURIComponent(paymentId)}`);
}

type PaymentSearch = DemoLease & { orderId: number; attempt: number; amount: number };

interface FoundPayment {
  status: DemoCheckoutOutcome;
  /** The provider's payment id. */
  reference: string;
}

interface SearchPage {
  paging?: { total?: unknown; limit?: unknown; offset?: unknown };
  results?: unknown;
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const untrustedSearch = (): never => {
  throw new Error('Mercado Pago search returned an untrusted result');
};

// Either every payment of the reference, all of them trusted, or an error: never a partial list.
async function searchByReference(
  config: DemoMercadoPagoConfig,
  input: PaymentSearch,
): Promise<readonly FoundPayment[]> {
  const reference = encodeReference(config.secret, input);
  const expected = amountInCents(input.amount);
  const found = new Map<string, FoundPayment>();
  let total: number | undefined;

  for (let requests = 0; requests < SEARCH_MAX_PAGES; requests += 1) {
    const query = new URLSearchParams({
      external_reference: reference,
      limit: String(SEARCH_PAGE_SIZE),
      offset: String(found.size),
    });
    const page = await call<SearchPage | null>(config, `${API}/v1/payments/search?${query}`);
    const { paging, results } = page ?? {};
    const { total: count, limit, offset } = paging ?? {};
    if (
      !isCount(count) ||
      count > SEARCH_PAGE_SIZE * SEARCH_MAX_PAGES ||
      count !== (total ?? count) ||
      !isCount(limit) ||
      limit < 1 ||
      limit > SEARCH_PAGE_SIZE ||
      offset !== found.size ||
      !Array.isArray(results) ||
      results.length !== Math.min(limit, count - found.size)
    ) {
      return untrustedSearch();
    }
    total = count;

    for (const result of results as unknown[]) {
      const payment = (result ?? {}) as MercadoPagoPayment;
      const read = readMercadoPagoPayment(config, payment);
      const id = typeof payment.id === 'number' ? String(payment.id) : payment.id;
      if (
        read.rejection !== null ||
        read.cents !== expected ||
        payment.external_reference !== reference ||
        (typeof payment.id === 'number' && !Number.isSafeInteger(payment.id)) ||
        typeof id !== 'string' ||
        !/^\d{1,20}$/.test(id) ||
        found.has(id)
      ) {
        return untrustedSearch();
      }
      found.set(id, { status: read.status, reference: id });
    }
    if (found.size === total) return [...found.values()];
  }
  return untrustedSearch();
}

export interface DemoMercadoPagoProvider extends DemoCheckoutProviderPort {
  /** Rejects unless the provider's answer is complete and trusted; empty means no payments. */
  searchPayments(input: PaymentSearch): Promise<readonly FoundPayment[]>;
  /** Resolves once the test seller check is known, starting it if needed. */
  verify(): Promise<boolean>;
}

export function createDemoMercadoPagoProvider(
  config: DemoMercadoPagoConfig,
): DemoMercadoPagoProvider {
  const seller = createSellerVerification(config.sellerId, () => call(config, IDENTITY_URL));
  return {
    isEnabled: () => seller.isVerified(),
    verify: () => seller.verify(),
    async searchPayments(input) {
      if (!(await seller.verify())) throw new Error('Mercado Pago test seller is not verified');
      return searchByReference(config, input);
    },
    async createCheckout(input) {
      if (!(await seller.verify())) {
        throw new DemoCheckoutProviderRejection('Mercado Pago test seller is not verified');
      }
      const reference = encodeReference(config.secret, input);
      const back = `${config.returnOrigin}/order?id=${input.orderId}`;
      const preference = await call<{ id?: unknown; init_point?: unknown }>(
        config,
        `${API}/checkout/preferences`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': reference },
          body: JSON.stringify({
            items: [
              {
                title: `Pedido demo #${input.orderId}`,
                quantity: 1,
                currency_id: input.currency,
                unit_price: input.amount,
              },
            ],
            external_reference: reference,
            notification_url: `${config.notificationUrl}?source_news=webhooks`,
            back_urls: { success: back, pending: back, failure: back },
            auto_return: 'approved',
            expires: true,
            expiration_date_from: offsetDate(input.startsAt),
            expiration_date_to: offsetDate(input.expiresAt),
          }),
        },
      );
      if (typeof preference.id !== 'string' || !preference.id) {
        throw new Error('Mercado Pago returned no preference id');
      }
      return { reference: preference.id, redirectUrl: safeRedirect(preference.init_point) };
    },
  };
}
