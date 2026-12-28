import { describe, expect, it } from 'vitest';
import { safeMercadoPagoUrl } from './demoPaymentRedirect';

describe('safeMercadoPagoUrl', () => {
  it.each([
    'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=1',
    'https://www.mercadopago.com/mla/checkout/start?pref_id=1',
  ])('accepts %s', (url) => {
    expect(safeMercadoPagoUrl(url)).toBe(url);
  });

  it.each([
    'http://www.mercadopago.com.ar/x',
    'http://www.mercadopago.com/mla/checkout/start',
    'ftp://www.mercadopago.com/mla/checkout/start',
    'javascript:alert(1)',
    'https://mercadopago.com.ar/x',
    'https://mercadopago.com/mla/checkout/start',
    'https://sandbox.mercadopago.com/mla/checkout/start',
    'https://www.mercadopago.com.ar.evil.example/x',
    'https://www.mercadopago.com.evil.example/mla/checkout/start',
    'https://www.mercadopago.com./mla/checkout/start',
    'https://www.mercadopago.com.br/mla/checkout/start',
    'https://user@www.mercadopago.com.ar/x',
    'https://user@www.mercadopago.com/mla/checkout/start',
    'https://:secret@www.mercadopago.com/mla/checkout/start',
    'https://www.mercadopago.com@evil.example/mla/checkout/start',
    'https://www.mercadopago.com.ar:8443/x',
    'https://www.mercadopago.com:8443/mla/checkout/start',
    'https://www.mercadopago.com/',
    'https://www.mercadopago.com/x',
    'https://www.mercadopago.com/mla/checkout',
    'https://www.mercadopago.com/mla/checkout-evil/start',
    'https://www.mercadopago.com/MLA/checkout/start',
    'https://www.mercadopago.com/mlb/checkout/start',
    'https://www.mercadopago.com/x/mla/checkout/start',
    'https://www.mercadopago.com/mla/checkout/../start',
    'https://www.mercadopago.com/mla/checkout/%2e%2e/start',
    'https://www.mercadopago.com/x?next=/mla/checkout/start',
    '//www.mercadopago.com.ar/x',
    '/mla/checkout/start',
    '',
    undefined,
  ])('rejects %s', (url) => {
    expect(safeMercadoPagoUrl(url)).toBeNull();
  });
});
