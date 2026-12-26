import type { DemoCheckoutProviderPort } from '../../domain/ports/DemoCheckoutPorts';
import type { DemoMercadoPagoConfig } from './mercadoPagoConfig';
import { encodeReference } from './mercadoPagoReference';

const API = 'https://api.mercadopago.com';
const REDIRECT_ORIGIN = 'https://www.mercadopago.com.ar';
const TIMEOUT_MS = 8000;

export interface MercadoPagoPayment {
  id?: unknown;
  live_mode?: unknown;
  status?: unknown;
  currency_id?: unknown;
  transaction_amount?: unknown;
  external_reference?: unknown;
}

// Errors carry the status only: provider bodies and credentials must not reach the logs.
async function call<T>(
  config: DemoMercadoPagoConfig,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${config.accessToken}`,
    },
  });
  if (!response.ok) {
    throw new Error(`Mercado Pago request failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

function safeRedirect(value: unknown): string {
  if (typeof value === 'string' && URL.canParse(value)) {
    const url = new URL(value);
    if (url.origin === REDIRECT_ORIGIN && !url.username && !url.password) return url.href;
  }
  throw new Error('Mercado Pago returned an unexpected redirect');
}

export function fetchMercadoPagoPayment(
  config: DemoMercadoPagoConfig,
  paymentId: string,
): Promise<MercadoPagoPayment> {
  return call<MercadoPagoPayment>(config, `/v1/payments/${encodeURIComponent(paymentId)}`);
}

export function createDemoMercadoPagoProvider(
  config: DemoMercadoPagoConfig,
): DemoCheckoutProviderPort {
  return {
    isEnabled: () => true,
    async createCheckout(input) {
      const reference = encodeReference(config.secret, input);
      const back = `${config.returnOrigin}/order?id=${input.orderId}`;
      const preference = await call<{ id?: unknown; init_point?: unknown }>(
        config,
        '/checkout/preferences',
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
