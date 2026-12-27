import {
  DemoCheckoutProviderRejection,
  type DemoCheckoutProviderPort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { DemoMercadoPagoConfig } from './mercadoPagoConfig';
import { encodeReference } from './mercadoPagoReference';
import { createSellerVerification } from './mercadoPagoSeller';

const API = 'https://api.mercadopago.com';
const IDENTITY_URL = 'https://api.mercadolibre.com/users/me';
const TIMEOUT_MS = 8000;
// Client errors that may follow, or race with, an accepted request.
const AMBIGUOUS_STATUSES = new Set([408, 409, 425, 429]);

export interface MercadoPagoPayment {
  id?: unknown;
  live_mode?: unknown;
  collector_id?: unknown;
  status?: unknown;
  currency_id?: unknown;
  transaction_amount?: unknown;
  external_reference?: unknown;
}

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

export interface DemoMercadoPagoProvider extends DemoCheckoutProviderPort {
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
