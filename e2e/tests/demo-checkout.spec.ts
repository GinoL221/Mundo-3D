import { expect, test, type Page, type Route } from '@playwright/test';
import { homeProducts } from '../fixtures/homeProducts.js';

test('shows shipping before paying and never follows an untrusted payment link on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const product = homeProducts[0];
  let submitted: unknown = null;

  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });

    if (pathname === '/api/demo/status') return json({ enabled: true });
    if (pathname === '/api/demo/session') {
      return json({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' },
        lease: {},
      });
    }
    if (pathname === '/api/demo/cart') {
      return json({
        items: [{ idProduct: product.idProduct, quantity: 1, unitPrice: product.price, product }],
        total: product.price,
      });
    }
    if (pathname === '/api/demo/orders/checkout/options') return json({ mercadoPago: true });
    if (pathname === '/api/demo/orders/checkout') {
      submitted = route.request().postDataJSON();
      return json(
        {
          orderId: 102,
          status: 'pending',
          delivery: 'shipping',
          address: 'norte',
          method: 'mercadopago',
          shipping: 3500,
          total: product.price + 3500,
          redirectUrl: 'https://www.mercadopago.com.ar.example.invalid/pay',
        },
        201,
      );
    }
    return route.continue();
  });

  await page.goto('/');
  await page
    .context()
    .addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: new URL(page.url()).origin }]);
  await page.goto('/cart');
  await page.locator('.cart__btn-checkout').click();
  await expect(page.locator('#demo-lines')).toContainText(`1 × ${product.nameProduct}`);

  await page.getByRole('radio', { name: /Efectivo al retirar/ }).check();
  await page.getByRole('radio', { name: /Envío simulado/ }).check();
  await expect(page.getByRole('radio', { name: /Efectivo al retirar/ })).toBeDisabled();
  await expect(page.getByRole('radio', { name: /Tarjeta/ })).toBeChecked();
  await expect(page.locator('#demo-shipping')).toContainText('3.500');
  await page.getByRole('radio', { name: /Norte/ }).check();
  await page.getByRole('radio', { name: /Mercado Pago/ }).check();
  await page.getByRole('button', { name: 'Continuar a Mercado Pago' }).click();

  await expect(page.getByRole('heading', { name: 'Pago pendiente' })).toBeVisible();
  await expect(page.locator('#demo-result-text')).toContainText('no lo abrimos');
  await expect(page).toHaveURL(/\/cart$/);
  await expect(page.getByRole('link', { name: 'Seguir mi pedido' })).toHaveAttribute(
    'href',
    '/order?id=102',
  );
  expect(submitted).toEqual({
    delivery: 'shipping',
    address: 'norte',
    method: 'mercadopago',
    items: [{ productId: product.idProduct, quantity: 1, unitPrice: product.price }],
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(
    false,
  );
});

test('asks to confirm the demo purchase again when the price changes', async ({ page }) => {
  const product = homeProducts[0];
  const newPrice = product.price + 1000;
  const submitted: { items: unknown }[] = [];

  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });

    if (pathname === '/api/demo/status') return json({ enabled: true });
    if (pathname === '/api/demo/session') {
      return json({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' },
        lease: {},
      });
    }
    if (pathname === '/api/demo/cart') {
      return json({
        items: [{ idProduct: product.idProduct, quantity: 1, unitPrice: product.price, product }],
        total: product.price,
      });
    }
    if (pathname === '/api/demo/orders/checkout/options') return json({ mercadoPago: false });
    if (pathname === '/api/demo/orders/checkout') {
      submitted.push(route.request().postDataJSON());
      if (submitted.length === 1) {
        const change = { previousPrice: product.price, currentPrice: newPrice };
        return json(
          {
            error: 'x',
            code: 'PRICE_CHANGED',
            priceChanges: [
              { idProduct: product.idProduct, productName: product.nameProduct, ...change },
            ],
          },
          409,
        );
      }
      return json(
        {
          orderId: 102,
          status: 'approved',
          delivery: 'pickup',
          method: 'card',
          shipping: 0,
          total: newPrice,
        },
        201,
      );
    }
    return route.continue();
  });

  await page.goto('/');
  await page
    .context()
    .addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: new URL(page.url()).origin }]);
  await page.goto('/cart');
  await page.locator('.cart__btn-checkout').click();

  const amount = (value: number) => value.toLocaleString('es-AR');
  const pay = page.locator('#demo-submit');
  await expect(pay).toContainText(amount(product.price));
  await pay.click();
  await expect(page.locator('#demo-error-text')).toContainText('ahora $');
  await expect(page.locator('#demo-total')).toContainText(amount(newPrice));
  await expect(pay).toContainText(amount(newPrice));
  expect(submitted).toHaveLength(1);

  await pay.click();
  await expect(page.locator('#demo-result')).toBeVisible();
  const line = { productId: product.idProduct, quantity: 1 };
  expect(submitted.map(({ items }) => items)).toEqual([
    [{ ...line, unitPrice: product.price }],
    [{ ...line, unitPrice: newPrice }],
  ]);
});

const ORDER = {
  idOrder: 102,
  status: 'AWAITING_PAYMENT',
  // Includes shipping; the single piece is 5000.
  totalAmount: 8500,
  createdAt: '2026-12-26T12:00:00.000Z',
  // The backend records simulated shipping as an order line without a product.
  items: [
    { idProduct: 1, productName: 'Pieza demo', quantity: 1, unitPrice: 5000, subtotal: 5000 },
    { idProduct: null, productName: 'Envío', quantity: 1, unitPrice: 3500, subtotal: 3500 },
  ],
};
// Seeded orders have neither a shipping line nor a payment record.
const SEEDED_ORDER = { ...ORDER, totalAmount: 5000, items: [ORDER.items[0]] };

const PAYMENT = {
  orderId: 102,
  status: 'rejected',
  delivery: 'shipping',
  address: 'norte',
  method: 'card',
  shipping: 3500,
  total: 8500,
};

async function mockDemoOrder(
  page: Page,
  answer: (route: Route, pathname: string) => unknown,
  lease = () => '2027-01-01T00:00:00Z',
) {
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (pathname === '/api/demo/status') return json({ enabled: true });
    if (pathname === '/api/demo/session') {
      return json({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' },
        lease: { absoluteExpiresAt: lease() },
      });
    }
    if (pathname === '/api/demo/cart') return json({ items: [], total: 0 });
    return answer(route, pathname);
  });
  await page.goto('/');
  await page
    .context()
    .addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: new URL(page.url()).origin }]);
}

const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

test('retries a rejected payment on the same order until it is approved', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  let payment: Record<string, unknown> = PAYMENT;
  let status = 'AWAITING_PAYMENT';
  const retries: { idempotency: string; csrf: string; body: unknown }[] = [];
  const posts: string[] = [];

  await mockDemoOrder(page, (route, pathname) => {
    const request = route.request();
    if (request.method() === 'POST') posts.push(pathname);
    if (pathname === '/api/demo/orders/102') return route.fulfill({ json: { ...ORDER, status } });
    if (pathname === '/api/demo/orders/mine') {
      return route.fulfill({
        json: { orders: [{ ...ORDER, status }], total: 1, page: 1, pageSize: 10, totalPages: 1 },
      });
    }
    if (pathname === '/api/demo/orders/102/payment') return route.fulfill({ json: payment });
    if (pathname === '/api/demo/orders/102/payment/retry') {
      const headers = request.headers();
      retries.push({
        idempotency: headers['idempotency-key'] ?? '',
        csrf: headers['x-csrf-token'] ?? '',
        body: request.postDataJSON(),
      });
      if (retries.length === 1) return route.fulfill({ status: 500, json: {} });
      payment = { ...PAYMENT, status: 'approved' };
      status = 'PAID';
      return route.fulfill({ json: payment });
    }
    return route.continue();
  });

  await page.goto('/orders');
  await expect(page.locator('.order-row-total')).toContainText('8.500');
  await page.getByRole('link', { name: 'Ver detalle' }).click();

  await expect(page.getByRole('heading', { name: 'Pago rechazado' })).toBeVisible();
  await expect(page.locator('#order-payment')).toContainText('Envío simulado a Norte');
  await expect(page.locator('#order-subtotal')).toContainText('5.000');
  await expect(page.locator('#order-shipping')).toContainText('3.500');
  await expect(page.locator('#order-total')).toHaveText(/^\$\s8\.500/);
  expect(await overflows(page)).toBe(false);

  const retry = page.getByRole('button', { name: /Reintentar pago/ });
  await retry.click();
  await expect(page.locator('#order-payment-error')).toContainText('No pudimos confirmar');
  await expect(page.getByRole('radio', { name: 'Pago aprobado' })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Pago aprobado' })).toBeDisabled();
  await retry.click();

  await expect(page.getByRole('heading', { name: 'Pago aprobado' })).toBeFocused();
  await expect(page.locator('#order-status')).toHaveText('Confirmado (demo)');
  await expect(retry).toBeHidden();
  expect(retries).toHaveLength(2);
  expect(retries[0]).toMatchObject({ csrf: 'demo.sig', body: { outcome: 'approved' } });
  expect(retries[0].idempotency).not.toBe('');
  expect(retries[1]).toEqual(retries[0]);
  expect(posts.every((path) => path === '/api/demo/orders/102/payment/retry')).toBe(true);
});

test('switches a rejected payment to another method on the same order', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  let payment: Record<string, unknown> = { ...PAYMENT, delivery: 'pickup', address: undefined };
  const bodies: unknown[] = [];
  await mockDemoOrder(page, (route, path) => {
    if (path === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
    if (path.endsWith('/payment')) return route.fulfill({ json: payment });
    if (path.endsWith('/payment/retry')) {
      bodies.push(route.request().postDataJSON());
      payment = { ...payment, method: 'cash', status: 'pending' };
      return route.fulfill({ json: payment });
    }
    return route.continue();
  });
  await page.goto('/order?id=102');
  const methods = page.getByRole('group', { name: '¿Cómo querés pagar?' });
  await expect(methods.getByRole('radio', { name: 'Tarjeta' })).toBeChecked();
  await expect(methods.getByRole('radio')).toHaveCount(4);
  await expect(page.locator('#order-payment-outcome')).toBeVisible();
  await methods.getByRole('radio', { name: 'Efectivo al retirar' }).check();
  await expect(page.locator('#order-payment-outcome')).toBeHidden();
  expect(await overflows(page)).toBe(false);
  await page.locator('#order-payment-submit').click();
  await expect(page.getByRole('heading', { name: 'Pago pendiente' })).toBeFocused();
  await expect(page.locator('#order-method')).toHaveText('Efectivo al retirar');
  expect(bodies).toEqual([{ method: 'cash' }]);
});

test('lets the buyer cancel an unpaid order after confirming', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  let status = 'AWAITING_PAYMENT';
  let cancels = 0;
  await mockDemoOrder(page, (route, path) => {
    if (path === '/api/demo/orders/102') return route.fulfill({ json: { ...ORDER, status } });
    if (path.endsWith('/payment'))
      return route.fulfill({
        json: { ...PAYMENT, status: status === 'CANCELLED' ? 'cancelled' : 'rejected' },
      });
    if (path === '/api/demo/orders/102/cancel') {
      cancels += 1;
      if (cancels === 1)
        return route.fulfill({ status: 409, json: { code: 'PAYMENT_IN_PROGRESS' } });
      status = 'CANCELLED';
      return route.fulfill({ json: { ...ORDER, status } });
    }
    return route.continue();
  });
  await page.goto('/order?id=102');
  const open = page.locator('#order-cancel-open');
  const dialog = page.getByRole('dialog', { name: '¿Cancelar este pedido?' });
  await open.click();
  await expect(dialog.getByRole('button', { name: 'Volver' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  expect(cancels).toBe(0);
  expect(await overflows(page)).toBe(false);

  await open.click();
  await dialog.getByRole('button', { name: 'Cancelar pedido' }).click();
  await expect(page.locator('#order-cancel-error')).toContainText('todavía no se cerró');
  await expect(open).toBeEnabled();

  await open.click();
  await dialog.getByRole('button', { name: 'Cancelar pedido' }).click();
  await expect(page.locator('#order-cancel-done')).toBeFocused();
  await expect(page.locator('#order-cancel-done')).toContainText('El pedido está cancelado');
  await expect(page.locator('#order-payment-title')).toHaveText('Pedido cancelado');
  await expect(open).toBeHidden();
  await expect(page.locator('#order-payment-submit')).toBeHidden();
  expect(cancels).toBe(2);
});

test('trusts the order, not a lost answer, after cancelling', async ({ page }) => {
  let status = 'AWAITING_PAYMENT';
  await mockDemoOrder(page, (route, path) => {
    if (path === '/api/demo/orders/102') return route.fulfill({ json: { ...ORDER, status } });
    if (path.endsWith('/payment'))
      return route.fulfill({
        json: { ...PAYMENT, status: status === 'CANCELLED' ? 'cancelled' : 'rejected' },
      });
    if (path.endsWith('/payment/retry')) return route.fulfill({ status: 500, json: {} });
    if (path.endsWith('/cancel')) {
      status = 'CANCELLED';
      return route.abort();
    }
    return route.continue();
  });
  await page.goto('/order?id=102');
  await page.locator('#order-payment-submit').click();
  await expect(page.locator('#order-payment-error')).toBeVisible();
  await page.locator('#order-cancel-open').click();
  const dialog = page.getByRole('dialog', { name: '¿Cancelar este pedido?' });
  await dialog.getByRole('button', { name: 'Cancelar pedido' }).click();
  await expect(page.locator('#order-cancel-done')).toHaveText(/El pedido está cancelado/);
  await expect(page.locator('#order-payment-error')).toBeHidden();
  await expect(page.locator('#order-cancel-error')).toBeHidden();
});

test('offers no cash with shipping and no switch away from Mercado Pago', async ({ page }) => {
  let payment: Record<string, unknown> = PAYMENT;
  await mockDemoOrder(page, (route, path) => {
    if (path === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
    if (path.endsWith('/payment')) return route.fulfill({ json: payment });
    return route.continue();
  });
  await page.goto('/order?id=102');
  const methods = page.locator('#order-payment-method');
  await expect(methods.getByRole('radio')).toHaveCount(3);
  await expect(methods.getByText('Efectivo al retirar')).toBeHidden();
  payment = { ...PAYMENT, method: 'mercadopago' };
  await page.reload();
  await expect(page.locator('#order-payment-submit')).toBeVisible();
  await expect(methods).toBeHidden();
  await expect(page.locator('#order-payment-outcome')).toBeHidden();
});

test('refreshes a pending payment without trusting the URL or an unsafe link', async ({ page }) => {
  let payment: Record<string, unknown> = {
    ...PAYMENT,
    status: 'pending',
    method: 'mercadopago',
    redirectUrl: 'https://www.mercadopago.com.ar.example.invalid/pay',
  };
  await mockDemoOrder(page, (route, pathname) => {
    if (pathname === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
    if (pathname === '/api/demo/orders/102/payment') return route.fulfill({ json: payment });
    return route.continue();
  });

  await page.goto('/order?id=102&status=approved&collection_status=approved');
  await expect(page.getByRole('heading', { name: 'Pago pendiente' })).toBeVisible();
  await expect(page.locator('#order-payment-text')).toContainText('no lo abrimos');
  const gateway = page.getByRole('button', { name: 'Ir a Mercado Pago' });
  await expect(gateway).toBeHidden();
  await expect(page.getByRole('button', { name: /Reintentar pago/ })).toBeHidden();

  payment = { ...payment, redirectUrl: 'https://www.mercadopago.com.ar/pay' };
  const refresh = page.getByRole('button', { name: 'Actualizar estado' });
  await refresh.click();
  await expect(gateway).toBeVisible();
  const destination = 'https://www.mercadopago.com.ar/pay';
  await page.route('https://www.mercadopago.com.ar/**', (route) => route.fulfill({ status: 204 }));
  const navigation = page.waitForRequest(destination);
  await gateway.click();
  expect((await navigation).isNavigationRequest()).toBe(true);

  payment = { ...PAYMENT, status: 'approved' };
  await refresh.click();
  await expect(page.getByRole('heading', { name: 'Pago aprobado' })).toBeVisible();
  await expect(refresh).toBeHidden();
});

test('checks a hosted payment without a link and prevents overlapping actions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const payment = { ...PAYMENT, method: 'mercadopago', status: 'pending' };
  const path = '/api/demo/orders/102/payment/reconcile';
  const posts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await mockDemoOrder(page, async (route, pathname) => {
    const request = route.request();
    if (request.method() === 'POST') posts.push(pathname);
    if (pathname === '/api/demo/orders/102') {
      return route.fulfill({ json: posts.length === 2 ? { ...ORDER, status: 'PAID' } : ORDER });
    }
    if (pathname === '/api/demo/orders/102/payment') return route.fulfill({ json: payment });
    if (pathname !== path) return route.continue();
    expect(request.headers()['x-csrf-token']).toBe('demo.sig');
    expect(request.headers()['idempotency-key']).toBeUndefined();
    expect(request.postData()).toBeNull();
    await gate;
    if (posts.length === 1) return route.fulfill({ status: 429, json: {} });
    return route.fulfill({ json: { ...payment, status: 'approved' } });
  });
  await page.goto('/order?id=102');
  const check = page.locator('#order-payment-check');
  await expect(check).toBeVisible();
  await expect(page.locator('#order-payment-gateway')).toBeHidden();
  expect(await overflows(page)).toBe(false);
  await check.click();
  await expect(check).toBeDisabled();
  await expect(page.locator('#order-payment-refresh')).toBeDisabled();
  release();
  await expect(page.locator('#order-payment-error')).toBeVisible();
  await check.click();
  await expect(page.locator('#order-payment-title')).toHaveText('Pago aprobado');
  await expect(page.locator('#order-status')).toHaveText('Confirmado (demo)');
  await expect(check).toBeHidden();
  expect(posts).toEqual([path, path]);
});

test('locks payment actions until a refused retry finishes recovery', async ({ page }) => {
  const rejected = { ...PAYMENT, method: 'mercadopago' };
  let recovering = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await mockDemoOrder(page, async (route, path) => {
    if (path === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
    if (path.endsWith('/payment/retry')) {
      recovering = true;
      return route.fulfill({ status: 409, json: { code: 'PAYMENT_NOT_RETRYABLE' } });
    }
    if (path.endsWith('/payment')) {
      if (recovering) await held;
      return route.fulfill({ json: rejected });
    }
    return route.continue();
  });
  await page.goto('/order?id=102');
  const check = page.locator('#order-payment-check');
  const retry = page.locator('#order-payment-submit');
  await expect(check).toBeEnabled();
  const recovery = page.waitForRequest('**/orders/102/payment');
  await retry.click();
  await recovery;
  try {
    await expect(check).toBeDisabled();
    await expect(retry).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.locator('#order-payment-error')).toBeVisible();
  await expect(check).toBeEnabled();
  await expect(retry).toBeEnabled();
});

test('locks payment actions through a successful retry order refresh', async ({ page }) => {
  const payment = { ...PAYMENT, method: 'mercadopago' };
  let retrying = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await mockDemoOrder(page, async (route, path) => {
    if (path === '/api/demo/orders/102') {
      if (retrying) await held;
      return route.fulfill({ json: ORDER });
    }
    if (path.endsWith('/payment')) return route.fulfill({ json: payment });
    if (path.endsWith('/payment/retry')) {
      retrying = true;
      return route.fulfill({ json: { ...payment, status: 'pending' } });
    }
    return route.continue();
  });
  await page.goto('/order?id=102');
  const check = page.locator('#order-payment-check');
  await expect(check).toBeEnabled();
  const refresh = page.waitForRequest('**/orders/102');
  await page.locator('#order-payment-submit').click();
  await refresh;
  try {
    await expect(check).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.locator('#order-payment-title')).toHaveText('Pago pendiente');
  await expect(check).toBeEnabled();
});

for (const action of ['retry', 'reconcile'] as const) {
  test(`blocks the first ${action} after demo replacement`, async ({ page }) => {
    const payment = {
      ...PAYMENT,
      method: 'mercadopago',
      status: action === 'retry' ? 'rejected' : 'pending',
      redirectUrl: 'https://www.mercadopago.com.ar/pay',
    };
    const posts: string[] = [];
    await mockDemoOrder(page, (route, path) => {
      if (route.request().method() === 'POST') posts.push(path);
      if (path === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
      if (path.endsWith('/payment')) return route.fulfill({ json: payment });
      return route.fulfill({ json: payment });
    });
    await page.goto('/order?id=102');
    const button = page.locator(
      action === 'retry' ? '#order-payment-submit' : '#order-payment-check',
    );
    await expect(button).toBeVisible();
    await page
      .context()
      .addCookies([{ name: 'm3d_demo_csrf', value: 'new.sig', url: new URL(page.url()).origin }]);
    await button.click();
    await expect(page.locator('#order-payment-error')).toContainText('cambió o venció');
    await expect(page.locator('#order-payment-gateway')).toBeHidden();
    expect(posts).toEqual([]);
  });
}

test('ignores a retry response and gateway link after the reviewed lease changes', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await mockDemoOrder(page, async (route, path) => {
    if (path === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
    if (path.endsWith('/payment'))
      return route.fulfill({ json: { ...PAYMENT, method: 'mercadopago' } });
    if (path.endsWith('/payment/retry')) {
      await held;
      return route.fulfill({
        json: {
          ...PAYMENT,
          method: 'mercadopago',
          status: 'pending',
          redirectUrl: 'https://www.mercadopago.com.ar/pay',
        },
      });
    }
    return route.continue();
  });
  await page.goto('/order?id=102');
  await expect(page.locator('#order-payment-submit')).toBeVisible();
  const sent = page.waitForRequest('**/orders/102/payment/retry');
  await page.locator('#order-payment-submit').click();
  await sent;
  try {
    await page
      .context()
      .addCookies([{ name: 'm3d_demo_csrf', value: 'new.sig', url: new URL(page.url()).origin }]);
  } finally {
    release();
  }
  await expect(page.locator('#order-payment-error')).toContainText('cambió o venció');
  await expect(page.locator('#order-payment-gateway')).toBeHidden();
  await expect(page).toHaveURL(/\/order\?id=102/);
});

test('replacement demo does not replay the old retry key or outcome on the same order', async ({
  page,
}) => {
  let lease = '2027-01-01T00:00:00Z';
  const retries: { key: string; body: unknown }[] = [];
  await mockDemoOrder(
    page,
    (route, path) => {
      if (path === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
      if (path.endsWith('/payment')) return route.fulfill({ json: PAYMENT });
      if (path.endsWith('/payment/retry')) {
        retries.push({
          key: route.request().headers()['idempotency-key'],
          body: route.request().postDataJSON(),
        });
        return route.fulfill({ status: 500, json: {} });
      }
      return route.continue();
    },
    () => lease,
  );
  await page.goto('/order?id=102');
  await page.getByRole('radio', { name: 'Pago aprobado' }).check();
  await page.locator('#order-payment-submit').click();
  await expect(page.locator('#order-payment-error')).toBeVisible();
  lease = '2027-01-02T00:00:00Z';
  await page
    .context()
    .addCookies([{ name: 'm3d_demo_csrf', value: 'new.sig', url: new URL(page.url()).origin }]);
  await page.reload();
  await page.getByRole('radio', { name: 'Pago rechazado' }).check();
  await page.locator('#order-payment-submit').click();
  await expect(page.locator('#order-payment-error')).toBeVisible();
  expect(retries).toHaveLength(2);
  expect(retries[1].key).not.toBe(retries[0].key);
  expect(retries[0].body).toEqual({ method: 'card', outcome: 'approved' });
  expect(retries[1].body).toEqual({ method: 'card', outcome: 'rejected' });
});

test('requires a fresh session check to open a rendered gateway', async ({ page }) => {
  await mockDemoOrder(page, (route, path) =>
    route.fulfill({
      json: path.endsWith('/payment')
        ? {
            ...PAYMENT,
            method: 'mercadopago',
            status: 'pending',
            redirectUrl: 'https://www.mercadopago.com.ar/pay',
          }
        : ORDER,
    }),
  );
  await page.goto('/order?id=102');
  const gateway = page.locator('#order-payment-gateway');
  await expect(gateway).toBeVisible();
  expect(await gateway.getAttribute('href')).toBeNull();
  await page
    .context()
    .addCookies([{ name: 'm3d_demo_csrf', value: 'new.sig', url: new URL(page.url()).origin }]);
  await gateway.click();
  await expect(page.locator('#order-payment-error')).toContainText('cambió o venció');
  await expect(gateway).toBeHidden();
});

test('shows seeded order without payment controls when session metadata is incomplete', async ({
  page,
}) => {
  await mockDemoOrder(
    page,
    (route) => route.fulfill({ json: SEEDED_ORDER }),
    () => '',
  );
  const loaded = page.waitForResponse('**/api/demo/orders/102');
  await page.goto('/order?id=102');
  expect((await loaded).status()).toBe(200);
  await expect(page.locator('#order-error')).toBeHidden();
  await expect(page.locator('#order-total')).toContainText('5.000');
  await expect(page.locator('#order-payment')).toBeHidden();
});

test('keeps a seeded order without payment record readable', async ({ page }) => {
  await mockDemoOrder(page, (route, pathname) => {
    if (pathname === '/api/demo/orders/102') {
      return route.fulfill({ json: SEEDED_ORDER });
    }
    if (pathname === '/api/demo/orders/102/payment') {
      return route.fulfill({ status: 404, json: { code: 'PAYMENT_NOT_FOUND' } });
    }
    return route.continue();
  });

  const missing = page.waitForResponse('**/api/demo/orders/102/payment');
  await page.goto('/order?id=102');
  expect((await missing).status()).toBe(404);
  await expect(page.locator('#order-total')).toContainText('5.000');
  await expect(page.locator('#order-payment')).toBeHidden();
  await expect(page.locator('#order-error')).toBeHidden();
});

test('withdraws the fresh retry choice when the payment becomes pending', async ({ page }) => {
  const rejected = { ...PAYMENT, method: 'mercadopago' };
  const posts: string[] = [];
  await mockDemoOrder(page, (route, path) => {
    if (route.request().method() === 'POST') posts.push(path);
    if (path.endsWith('/retry-verification')) return route.fulfill({ json: { matched: false } });
    if (path.endsWith('/reconcile'))
      return route.fulfill({ json: { ...rejected, status: 'pending' } });
    return route.fulfill({ json: path.endsWith('/payment') ? rejected : ORDER });
  });
  await page.evaluate(() =>
    sessionStorage.setItem('m3d_demo_payment_retry_102', JSON.stringify({ key: 'old-key' })),
  );
  await page.goto('/order?id=102');
  await page.locator('#order-payment-submit').click();
  const fresh = page.locator('#order-payment-fresh');
  await expect(fresh).toBeVisible();
  await page.locator('#order-payment-check').click();
  await expect(page.locator('#order-payment-title')).toHaveText('Pago pendiente');
  await expect(fresh).toBeHidden();
  expect(posts).toEqual(['/api/demo/orders/102/payment/reconcile']);
});

for (const matched of [true, false]) {
  test(`recovers a legacy retry when verification is ${matched}`, async ({ page }) => {
    const posts: { key: string; body: unknown }[] = [];
    const checks: string[] = [];
    await mockDemoOrder(page, (route, path) => {
      if (path === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
      if (path.endsWith('/payment')) return route.fulfill({ json: PAYMENT });
      if (path.endsWith('/retry-verification')) {
        checks.push(route.request().url());
        expect(route.request().headers()['idempotency-key']).toBe('legacy-key');
        return route.fulfill({ json: { matched } });
      }
      if (path.endsWith('/payment/retry')) {
        posts.push({
          key: route.request().headers()['idempotency-key'],
          body: route.request().postDataJSON(),
        });
        return route.fulfill({ json: { ...PAYMENT, status: 'approved' } });
      }
      return route.continue();
    });
    await page.evaluate(() =>
      sessionStorage.setItem(
        'm3d_demo_payment_retry_102',
        JSON.stringify({ key: 'legacy-key', outcome: 'pending' }),
      ),
    );
    await page.goto('/order?id=102');
    const submit = page.locator('#order-payment-submit');
    const approved = page.locator('input[name="outcome"][value="approved"]');
    await expect(approved).toBeDisabled();
    await expect(approved).toBeHidden();
    await expect(submit).toHaveText('Recuperar el pago anterior');
    await submit.click();
    if (!matched) {
      await expect(page.locator('#order-payment-error')).toContainText('Revisá');
      expect(posts).toHaveLength(0);
      await page.reload();
      await page.locator('#order-payment-submit').click();
      await expect(page.locator('#order-payment-fresh')).toBeVisible();
      await expect(submit).toBeHidden();
      await expect(approved).toBeEnabled();
      await page.locator('input[name="outcome"][value="rejected"]').check();
      expect(posts).toHaveLength(0);
      await page.locator('#order-payment-fresh').evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    }
    await expect(page.locator('#order-payment-title')).toHaveText('Pago aprobado');
    await expect(page.locator('#order-payment-error')).toBeHidden();
    expect(checks[0]).toContain('outcome=pending');
    expect(posts).toHaveLength(1);
    if (matched) expect(posts[0]).toEqual({ key: 'legacy-key', body: { outcome: 'pending' } });
    else {
      expect(posts[0].key).not.toBe('legacy-key');
      expect(posts[0].body).toEqual({ method: 'card', outcome: 'rejected' });
    }
  });
}

test('restores the ordinary retry when the saved attempt changes before a fresh payment', async ({
  page,
}) => {
  const posts: string[] = [];
  await mockDemoOrder(page, (route, pathname) => {
    if (route.request().method() === 'POST') posts.push(pathname);
    if (pathname === '/api/demo/orders/102') return route.fulfill({ json: ORDER });
    if (pathname === '/api/demo/orders/102/payment') return route.fulfill({ json: PAYMENT });
    if (pathname.endsWith('/retry-verification'))
      return route.fulfill({ json: { matched: false } });
    return route.continue();
  });
  await page.evaluate(() =>
    sessionStorage.setItem('m3d_demo_payment_retry_102', JSON.stringify({ key: 'legacy-key' })),
  );
  await page.goto('/order?id=102');
  const submit = page.locator('#order-payment-submit');
  const fresh = page.locator('#order-payment-fresh');
  await submit.click();
  await expect(fresh).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Tarjeta' })).toBeFocused();

  await page.evaluate(() => sessionStorage.removeItem('m3d_demo_payment_retry_102'));
  await fresh.click();
  await expect(fresh).toBeHidden();
  await expect(submit).toBeEnabled();
  await expect(submit).toContainText('Reintentar pago');
  await expect(submit).toBeFocused();
  await expect(page.locator('#order-payment-error')).toContainText('cambió');
  expect(posts).toEqual([]);
});

test('does not ask for demo payments outside the demo', async ({ page }) => {
  const asked: string[] = [];
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    asked.push(pathname);
    if (pathname === '/api/orders/102') {
      return route.fulfill({ json: SEEDED_ORDER });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/order?id=102');
  await expect(page.locator('#order-total')).toContainText('5.000');
  await expect(page.locator('#order-payment')).toBeHidden();
  expect(asked.filter((path) => path.includes('payment'))).toEqual([]);
});
