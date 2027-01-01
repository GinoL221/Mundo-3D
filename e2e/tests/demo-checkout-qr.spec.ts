import { expect, test, type Page, type Route } from '@playwright/test';
import { homeProducts } from '../fixtures/homeProducts.js';

// Opaque fake value: the API is mocked, so it authorizes nothing.
const TOKEN = 'e2e_fake-qr-token_0123456789';

async function pendingQr(page: Page) {
  const product = homeProducts[0];
  const amount = String(product.price);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const lease = { absoluteExpiresAt: new Date(Date.now() + 45 * 60 * 1000).toISOString() };
  const payment = {
    orderId: 102,
    delivery: 'pickup',
    method: 'qr',
    shipping: 0,
    total: product.price,
  };
  let paid = false;
  let submitted: unknown = null;
  const qrRequests: { csrf: string | undefined; body: string | null }[] = [];

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });

    if (pathname === '/api/demo/status') return json({ enabled: true });
    if (pathname === '/api/demo/session') {
      return json({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' },
        lease,
      });
    }
    if (pathname === '/api/demo/cart') {
      return json(
        submitted
          ? { items: [], total: 0 }
          : {
              items: [
                { idProduct: product.idProduct, quantity: 1, unitPrice: product.price, product },
              ],
              total: product.price,
            },
      );
    }
    if (pathname === '/api/demo/orders/checkout/options') return json({ mercadoPago: false });
    if (pathname === '/api/demo/orders/checkout') {
      submitted = request.postDataJSON();
      return json({ ...payment, status: 'pending' }, 201);
    }
    if (pathname === '/api/demo/orders/102') {
      return json({
        idOrder: 102,
        status: paid ? 'PAID' : 'AWAITING_PAYMENT',
        totalAmount: product.price,
        createdAt: '2026-12-26T12:00:00.000Z',
        items: [
          {
            idProduct: product.idProduct,
            productName: product.nameProduct,
            quantity: 1,
            unitPrice: product.price,
            subtotal: product.price,
          },
        ],
      });
    }
    if (pathname === '/api/demo/orders/102/payment') {
      return json({ ...payment, status: paid ? 'approved' : 'pending' });
    }
    if (pathname === '/api/demo/orders/102/payment/qr' && request.method() === 'POST') {
      qrRequests.push({ csrf: request.headers()['x-csrf-token'], body: request.postData() });
      return json({ token: TOKEN, expiresAt });
    }
    return route.continue();
  });

  await page.goto('/');
  const { origin } = new URL(page.url());
  await page.context().addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: origin }]);
  await page.goto('/cart');
  await page.locator('.cart__btn-checkout').click();
  await page.getByRole('radio', { name: /Pago con QR/ }).check();
  await expect(page.locator('#demo-outcome')).toBeHidden();
  await page.getByRole('button', { name: 'Confirmar pedido' }).click();
  await expect(page.getByRole('heading', { name: 'Pago pendiente' })).toBeVisible();
  expect(submitted).toEqual({
    delivery: 'pickup',
    method: 'qr',
    items: [{ productId: product.idProduct, quantity: 1, unitPrice: product.price }],
  });

  await page.getByRole('link', { name: 'Ir a pagar' }).click();
  await expect(page).toHaveURL(/\/order\?id=102$/);
  const walletLink = page.locator('a[href*="/demo-qr#"]');
  await expect(walletLink).toBeVisible();
  await expect(walletLink).toHaveAttribute('href', `${origin}/demo-qr#${TOKEN}`);
  expect(qrRequests).toEqual([{ csrf: 'demo.sig', body: null }]);
  return {
    origin,
    walletLink,
    amount,
    expiresAt,
    product,
    approve: () => {
      paid = true;
    },
  };
}

test('leads with the wallet button on a phone and keeps the QR folded', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { walletLink } = await pendingQr(page);
  const code = page.getByRole('img', { name: /QR/i });
  const other = page.getByText('Pagar desde otro dispositivo');

  await expect(page.getByRole('link', { name: 'Abrir billetera simulada' })).toBeVisible();
  await expect(code).toBeHidden();
  const [button, toggle] = await Promise.all([walletLink.boundingBox(), other.boundingBox()]);
  expect(button!.y).toBeLessThan(toggle!.y);

  await other.click();
  await expect(code).toBeVisible();
  // Polling must not fold the code the buyer just opened.
  await page.waitForResponse('**/api/demo/orders/102/payment');
  await expect(code).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(code).toBeVisible();
  await expect(other).toBeHidden();
});

test('shows the brand mark centered in the code, small enough to keep it readable', async ({
  page,
}) => {
  await pendingQr(page);
  const code = page.getByRole('img', { name: /QR/i });
  await expect(code).toBeVisible();
  const mark = await code.evaluate(async (svg: SVGSVGElement) => {
    const plate = svg.querySelector('rect')!.getBBox();
    const image = svg.querySelector('image')!;
    const logo = new Image();
    logo.src = image.href.baseVal;
    await logo.decode();
    const logoBox = image.getBBox();
    return {
      size: svg.viewBox.baseVal.width,
      plate: { x: plate.x, y: plate.y, side: plate.width, height: plate.height },
      logo: { center: logoBox.x + logoBox.width / 2, side: logoBox.width },
      fill: getComputedStyle(svg.querySelector('rect')!).fill,
    };
  });
  expect(mark.plate.height).toBe(mark.plate.side);
  expect(mark.plate.x * 2 + mark.plate.side).toBe(mark.size);
  expect(mark.plate.y).toBe(mark.plate.x);
  expect(mark.plate.side).toBeLessThanOrEqual((mark.size - 8) * 0.18 + 1);
  expect(mark.logo.center).toBeCloseTo(mark.size / 2, 3);
  expect(mark.logo.side).toBeLessThan(mark.plate.side);
  expect(mark.logo.side).toBeGreaterThan(0);
  expect(mark.fill).toBe('rgb(255, 255, 255)');
});

test('clears manual payment feedback when the buyer session changes mid-read', async ({ page }) => {
  await pendingQr(page);
  await page.route(
    '**/api/demo/orders/102/payment',
    async (route) => {
      await page.context().clearCookies();
      await route.fallback();
    },
    { times: 1 },
  );
  await page.locator('#order-payment-refresh').click();
  await expect(page.locator('#order-payment-error')).toContainText(
    'Tu sesión demo cambió o venció',
  );
  await expect(page.locator('#order-payment-status')).toBeEmpty();
  await expect(page.locator('#order-payment-refresh')).toBeHidden();
});

test('ignores a late pending order badge after QR approval', async ({ page }) => {
  const { approve } = await pendingQr(page);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let captured!: () => void;
  const waiting = new Promise<void>((resolve) => {
    captured = resolve;
  });
  let delayed = true;
  await page.route('**/api/demo/orders/102', async (route) => {
    if (!delayed) return route.fallback();
    delayed = false;
    captured();
    await hold;
    return route.fulfill({
      json: {
        idOrder: 102,
        status: 'AWAITING_PAYMENT',
        totalAmount: 24500,
        createdAt: '2026-12-26T12:00:00.000Z',
        items: [],
      },
    });
  });
  await page.locator('#order-payment-refresh').click();
  await waiting;
  approve();
  await expect(page.locator('#order-status')).toHaveText('Confirmado (demo)');
  const late = page.waitForResponse('**/api/demo/orders/102');
  release();
  await (await late).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(await page.locator('#order-status').textContent()).toBe('Confirmado (demo)');
});

test('pays a demo order from a session-less phone and updates the desktop order', async ({
  page,
  browser,
}) => {
  const { origin, walletLink, amount, expiresAt, product, approve } = await pendingQr(page);
  await expect(page.getByRole('img', { name: /QR/i })).toBeVisible();
  await expect(page.getByText('Pagar desde otro dispositivo')).toBeHidden();
  // Survives only if the order updates in place, without a navigation or reload.
  await page.evaluate(() => document.body.setAttribute('data-e2e-same-document', 'true'));

  const phone = await browser.newContext({
    baseURL: origin,
    viewport: { width: 375, height: 812 },
  });
  try {
    const phoneRequests: { path: string; body: unknown; credentials: string[] }[] = [];
    await phone.route('**/api/**', async (route: Route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const headers = await request.allHeaders();
      phoneRequests.push({
        path: `${request.method()} ${pathname}`,
        body: request.postDataJSON(),
        credentials: ['cookie', 'authorization', 'x-csrf-token'].filter((name) => name in headers),
      });
      if (pathname === '/api/demo/qr/preview') {
        return route.fulfill({ json: { orderId: 102, amount, expiresAt } });
      }
      if (pathname === '/api/demo/qr/resolve') {
        approve();
        return route.fulfill({ json: { status: 'approved' } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    expect(await phone.cookies()).toEqual([]);

    const wallet = await phone.newPage();
    await wallet.goto((await walletLink.getAttribute('href'))!);
    await expect(wallet.getByRole('heading', { name: 'Revisá el pago simulado' })).toBeVisible();
    await expect(wallet).toHaveURL(`${origin}/demo-qr`);
    await expect(wallet.locator('[data-qr="order"]')).toHaveText('N.º 102');
    await expect(wallet.locator('[data-qr="amount"]')).toHaveText(
      new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(product.price),
    );
    // Opening the link only previews: nothing is paid until the explicit tap.
    expect(phoneRequests.map(({ path }) => path)).toEqual(['POST /api/demo/qr/preview']);
    await expect(page.locator('#order-payment-title')).toHaveText('Pago pendiente');

    await wallet.getByRole('button', { name: 'Confirmar pago simulado' }).click();
    await expect(wallet.getByRole('heading', { name: 'Pago simulado confirmado' })).toBeVisible();

    await expect(page.locator('#order-payment-title')).toHaveText('Pago aprobado');
    await expect(page.locator('#order-status')).toHaveText('Confirmado (demo)');
    await expect(walletLink).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-e2e-same-document', 'true');

    expect(phoneRequests).toEqual([
      { path: 'POST /api/demo/qr/preview', body: { token: TOKEN }, credentials: [] },
      {
        path: 'POST /api/demo/qr/resolve',
        body: { token: TOKEN, outcome: 'approved' },
        credentials: [],
      },
    ]);
    expect(await phone.cookies()).toEqual([]);
    expect(
      await wallet.evaluate(
        () => localStorage.length + sessionStorage.length + document.cookie.length,
      ),
    ).toBe(0);
  } finally {
    await phone.close();
  }
});

test('centers the payment until it is settled, then shows the order summary', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { approve } = await pendingQr(page);
  const code = page.getByRole('img', { name: /QR/i });
  const heading = page.getByRole('heading', { level: 1 });

  await expect(heading).toHaveText('Pagá tu pedido');
  await expect(page.locator('#order-pay-total')).toHaveText(/\$/);
  await expect(page.locator('#order-qr-expiry')).toHaveText(/El código vence en [45]:\d\d\./);
  const [qr, summary] = await Promise.all([
    code.boundingBox(),
    page.locator('.order-detail__summary').boundingBox(),
  ]);
  const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
  expect(Math.abs(qr!.x + qr!.width / 2 - viewportWidth / 2)).toBeLessThan(2);
  expect(qr!.width).toBeGreaterThanOrEqual(300);
  expect(qr!.y + qr!.height).toBeLessThan(900);
  expect(summary!.y).toBeGreaterThan(qr!.y + qr!.height);

  approve();
  await expect(heading).toHaveText('Resumen de tu pedido');
  await expect(page.locator('#order-payment-title')).toBeFocused();
  await expect(page.locator('#order-pay')).toBeHidden();
});
