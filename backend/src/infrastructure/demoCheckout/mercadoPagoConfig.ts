export interface DemoMercadoPagoConfig {
  accessToken: string;
  secret: string;
  notificationUrl: string;
  returnOrigin: string;
}

export const DEMO_MERCADOPAGO_WEBHOOK_PATH = '/webhooks/mercadopago';

const MIN_SECRET_LENGTH = 32;

function httpsUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Test mode only. Anything missing or unexpected leaves the provider off. */
export function loadDemoMercadoPagoConfig(env: NodeJS.ProcessEnv): DemoMercadoPagoConfig | null {
  const accessToken = env.DEMO_MERCADOPAGO_ACCESS_TOKEN ?? '';
  const secret = env.DEMO_MERCADOPAGO_WEBHOOK_SECRET ?? '';
  const notificationUrl = env.DEMO_MERCADOPAGO_NOTIFICATION_URL ?? '';
  const returnOrigin = env.DEMO_MERCADOPAGO_RETURN_ORIGIN ?? '';
  const notification = httpsUrl(notificationUrl);

  const complete =
    env.DEMO_MERCADOPAGO_MODE === 'test' &&
    /^TEST-[A-Za-z0-9_-]+$/.test(accessToken) &&
    secret.length >= MIN_SECRET_LENGTH &&
    notification?.pathname === `/api/demo${DEMO_MERCADOPAGO_WEBHOOK_PATH}` &&
    !notification.search &&
    !notification.hash &&
    httpsUrl(returnOrigin)?.origin === returnOrigin;

  return complete ? { accessToken, secret, notificationUrl, returnOrigin } : null;
}
