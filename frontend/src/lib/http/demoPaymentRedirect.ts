/** The redirect URL when it is a trusted Mercado Pago checkout over HTTPS, otherwise null. */
export function safeMercadoPagoUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const trustedPage =
      url.host === 'www.mercadopago.com.ar' ||
      (url.host === 'www.mercadopago.com' && url.pathname.startsWith('/mla/checkout/'));
    const trusted =
      url.protocol === 'https:' && trustedPage && url.username === '' && url.password === '';
    return trusted ? url.href : null;
  } catch {
    return null;
  }
}
