import { expect, test } from '@playwright/test';
import { homeProducts } from '../fixtures/homeProducts.js';

for (const scenario of ['reset-409', 'refresh-401', 'renew-401', 'unknown-reload'] as const) {
  test(`explains ${scenario} without sending the purchase into another session`, async ({
    page,
  }) => {
    const product = homeProducts[0];
    const absoluteExpiresAt = new Date(Date.now() + 45 * 60 * 1000).toISOString();
    const submissions: string[] = [];
    const attempts: { key: string; body: string | null; csrf: string }[] = [];
    let refreshes = 0;
    let expired = false;
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (pathname === '/api/demo/status') return json({ enabled: true });
      if (pathname === '/api/demo/session/refresh') {
        refreshes += 1;
        await page
          .context()
          .addCookies([
            { name: 'm3d_demo_csrf', value: 'replacement.sig', url: new URL(page.url()).origin },
          ]);
        if (scenario === 'renew-401')
          return json({
            active: true,
            role: 'USER',
            user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' },
            lease: { absoluteExpiresAt },
          });
        return json({
          active: true,
          role: 'USER',
          user: { idUser: 2, firstName: 'Other' },
          lease: { absoluteExpiresAt: 'replacement' },
        });
      }
      if (pathname === '/api/demo/session') {
        return expired
          ? json({ active: false })
          : json({
              active: true,
              role: 'USER',
              user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' },
              lease: { absoluteExpiresAt },
            });
      }
      if (pathname === '/api/demo/cart' && !expired) {
        return json({
          items: [{ idProduct: product.idProduct, quantity: 1, unitPrice: product.price, product }],
          total: product.price,
        });
      }
      if (pathname === '/api/demo/orders/checkout/options') return json({ mercadoPago: true });
      if (request.method() === 'POST' && pathname.includes('/orders')) {
        submissions.push(pathname);
        attempts.push({
          key: request.headers()['idempotency-key'],
          csrf: request.headers()['x-csrf-token'],
          body: request.postData(),
        });
        if (scenario === 'renew-401' && submissions.length === 2) return json({}, 503);
        expired = scenario !== 'renew-401';
        return json({ code: 'SANDBOX_RESET' }, scenario === 'reset-409' ? 409 : 401);
      }
      if (pathname.endsWith('/cart')) return json({ items: [], total: 0 });
      return json({}, 404);
    });
    await page.goto('/');
    await page
      .context()
      .addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: new URL(page.url()).origin }]);
    if (scenario === 'unknown-reload') {
      await page.evaluate(() => sessionStorage.setItem('m3d_demo_checkout_unverifiable', '1'));
    }
    await page.goto('/cart');
    await page.locator('.cart__btn-checkout').click();
    if (scenario === 'unknown-reload') {
      const notice = page.locator('#demo-checkout-notice');
      await expect(notice).toBeVisible();
      await expect(page.locator('#demo-checkout-notice-orders')).toHaveAttribute('href', '/orders');
      await page.getByRole('button', { name: 'Ya revisé mis pedidos, continuar' }).click();
      await expect(notice).toBeHidden();
      await expect(page.getByRole('button', { name: 'Continuar al pago' })).toBeVisible();
      expect(submissions).toEqual([]);
      return;
    }
    await page.getByRole('radio', { name: /Mercado Pago/ }).check();
    await page.getByRole('button', { name: 'Continuar a Mercado Pago' }).click();
    if (scenario === 'renew-401') {
      await expect(page.locator('#demo-error')).toBeVisible();
      await expect(page.locator('#demo-checkout')).toBeVisible();
      expect(attempts).toHaveLength(2);
      expect(attempts[0].key).toBeTruthy();
      expect(attempts[0].csrf).toBe('demo.sig');
      expect(attempts[1]).toEqual({ ...attempts[0], csrf: 'replacement.sig' });
      expect(refreshes).toBe(1);
      return;
    }
    const notice = page.locator('#demo-checkout-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toBeFocused();
    await expect(page.locator('#demo-notice-text')).not.toContainText('No reenviamos');
    await expect(notice).toContainText('venció');
    await expect(notice).toContainText('No reenviamos');
    await expect(page.locator('#demo-checkout-notice-orders')).toBeHidden();
    await expect(page.locator('#demo-checkout')).toBeHidden();
    await expect(page.locator('.cart__btn-checkout')).toBeHidden();
    expect(submissions).toEqual(['/api/demo/orders/checkout']);
    expect(refreshes).toBe(scenario === 'refresh-401' ? 1 : 0);
  });
}

for (const ordering of ['before', 'after'] as const) {
  test(`reset hides a same-lease cart hydrated ${ordering} the reset response`, async ({
    page,
  }) => {
    const product = homeProducts[0];
    const absoluteExpiresAt = new Date(Date.now() + 45 * 60 * 1000).toISOString();
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt },
    };
    let releaseCart!: () => void;
    let releaseCheckout!: () => void;
    const cartGate = new Promise<void>((resolve) => {
      releaseCart = resolve;
    });
    const checkoutGate = new Promise<void>((resolve) => {
      releaseCheckout = resolve;
    });
    let submissions = 0;
    await page.route('**/api/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (pathname === '/api/demo/status') return json({ enabled: true });
      if (pathname === '/api/demo/session') return json(session);
      if (pathname === '/api/demo/cart') {
        await cartGate;
        return json({
          items: [{ idProduct: product.idProduct, quantity: 2, unitPrice: product.price, product }],
          total: product.price * 2,
        });
      }
      if (pathname === '/api/demo/orders/checkout/options') return json({ mercadoPago: true });
      if (pathname === '/api/demo/orders/checkout' && route.request().method() === 'POST') {
        submissions += 1;
        await checkoutGate;
        return json({ code: 'SANDBOX_RESET' }, 409);
      }
      return json({}, 404);
    });
    await page.goto('/');
    await page
      .context()
      .addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: new URL(page.url()).origin }]);
    await page.evaluate(
      ({ session, product }) => {
        sessionStorage.setItem('m3d_demo_session', JSON.stringify(session));
        localStorage.setItem(
          'm3d_demo_cart',
          JSON.stringify([
            {
              productId: product.idProduct,
              name: product.nameProduct,
              image: product.image ?? '',
              unitPrice: product.price,
              quantity: 1,
            },
          ]),
        );
      },
      { session, product },
    );
    await page.goto('/cart');
    await page.locator('.cart__btn-checkout').click();
    await page.getByRole('button', { name: 'Continuar al pago' }).click();
    await expect.poll(() => submissions).toBe(1);
    if (ordering === 'before') {
      releaseCart();
      await expect(page.locator('.cart__item-qty')).toHaveText('2');
    }
    releaseCheckout();
    await expect(page.locator('#demo-checkout-notice')).toContainText('venció');
    await expect(page.locator('.cart__btn-checkout')).toBeHidden();
    if (ordering === 'after') {
      releaseCart();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const cart = JSON.parse(localStorage.getItem('m3d_demo_cart') ?? '[]') as {
              quantity: number;
            }[];
            return cart[0]?.quantity;
          }),
        )
        .toBe(2);
      await expect(page.locator('#demo-checkout-notice')).toContainText('venció');
      await expect(page.locator('.cart__btn-checkout')).toBeHidden();
    }
    expect(submissions).toBe(1);
  });
}

for (const trigger of ['quantity', 'submit', 'silent'] as const) {
  test(`gives a registered buyer their own cart when the demo ends (${trigger})`, async ({
    page,
  }) => {
    const [demoProduct, ownProduct] = homeProducts;
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt: new Date(Date.now() + 45 * 60 * 1000).toISOString() },
    };
    const row = (product: (typeof homeProducts)[number]) => ({
      items: [{ idProduct: product.idProduct, quantity: 1, unitPrice: product.price, product }],
      total: product.price,
    });
    const stored = (product: (typeof homeProducts)[number]) => ({
      productId: product.idProduct,
      name: product.nameProduct,
      image: product.image ?? '',
      unitPrice: product.price,
      quantity: 1,
    });
    let expired = false;
    const ownWrites: string[] = [];
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (pathname === '/api/demo/status') return json({ enabled: true });
      if (pathname.startsWith('/api/demo/') && expired) return json({}, 401);
      if (pathname === '/api/demo/session') return json(session);
      if (pathname === '/api/demo/orders/checkout/options') return json({ mercadoPago: false });
      if (pathname === '/api/demo/cart') return json(row(demoProduct));
      if (pathname === '/api/cart') {
        if (request.method() !== 'GET') ownWrites.push(request.postData() ?? '');
        return json(row(ownProduct));
      }
      return json({}, 404);
    });
    await page.goto('/');
    const url = new URL(page.url()).origin;
    await page.context().addCookies([
      { name: 'm3d_demo_csrf', value: 'demo.sig', url },
      { name: 'm3d_user', value: encodeURIComponent(JSON.stringify({ idRole: 2 })), url },
    ]);
    await page.evaluate(
      (own) => localStorage.setItem('cart', JSON.stringify([own])),
      stored(ownProduct),
    );
    await page.goto('/cart');
    const name = page.locator('.cart__item-link');
    await expect(name).toHaveText(demoProduct.nameProduct);

    if (trigger === 'submit') {
      await page.locator('.cart__btn-checkout').click();
      // Expire at submission, not while the dialog is loading payment options.
      const pay = page.getByRole('button', { name: 'Continuar al pago' });
      await expect(pay).toBeVisible();
      await expect(pay).toBeEnabled();
      expired = true;
      await pay.click();
      await expect(page.locator('#demo-checkout-notice')).toContainText('No reenviamos');
    } else {
      expired = true;
      if (trigger === 'silent') await page.context().clearCookies({ name: 'm3d_demo_csrf' });
      await page.locator('.cart__quantity-increase').click();
    }

    await expect(name).toHaveText(ownProduct.nameProduct);
    await expect(page.locator('.cart__btn-checkout')).toBeVisible();
    // Outlives the 300 ms sync debounce and the rejected request behind it.
    await page.waitForTimeout(1000);
    await expect(name).toHaveText(ownProduct.nameProduct);
    await expect(page.locator('.cart__item-qty')).toHaveText('1');
    const saved = await page.evaluate(() => localStorage.getItem('cart'));
    expect(JSON.parse(saved ?? '[]')).toMatchObject([{ productId: ownProduct.idProduct }]);
    expect(ownWrites).toEqual([]);
  });
}

for (const change of [
  'ended elsewhere',
  'started elsewhere',
  'cold renewal',
  'workshop',
  'renewed elsewhere',
  'renewed before focus',
  'replaced elsewhere',
] as const) {
  test(`shows only the cart of the current session (${change})`, async ({ page }) => {
    const [demoProduct, ownProduct] = homeProducts;
    const csrf = (value: string) => ({
      name: 'm3d_demo_csrf',
      value,
      url: new URL(page.url()).origin,
    });
    const session = {
      active: true,
      role: 'USER',
      user: { idUser: 1, firstName: 'Demo' },
      lease: { absoluteExpiresAt: new Date(Date.now() + 45 * 60 * 1000).toISOString() },
    };
    const row = (product: (typeof homeProducts)[number]) => ({
      items: [{ idProduct: product.idProduct, quantity: 1, unitPrice: product.price, product }],
      total: product.price,
    });
    let renewed = change !== 'cold renewal';
    const demoWrites: string[] = [];
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
      if (pathname === '/api/demo/status') return json({ enabled: true });
      if (pathname === '/api/demo/session/refresh') {
        await page.context().addCookies([csrf('renewed.sig')]);
        renewed = true;
        return json(session);
      }
      if (pathname.startsWith('/api/demo/') && !renewed) return json({}, 401);
      if (pathname === '/api/demo/session') return json(session);
      if (pathname === '/api/demo/orders/checkout/options') return json({ mercadoPago: false });
      if (pathname === '/api/demo/cart') {
        if (request.method() !== 'GET') demoWrites.push(request.postData() ?? '');
        return json(row(demoProduct));
      }
      if (pathname === '/api/cart') return json(row(ownProduct));
      return json({}, 404);
    });
    await page.goto('/');
    const announce = (reason: string) =>
      page.evaluate((reason) => {
        const channel = new BroadcastChannel('m3d-demo-session');
        channel.postMessage({ type: 'demo-session-changed', reason, senderId: 'other-tab' });
        channel.close();
      }, reason);
    const idRole = change === 'workshop' ? 1 : 2;
    await page.context().addCookies([
      csrf('demo.sig'),
      {
        name: 'm3d_user',
        value: encodeURIComponent(JSON.stringify({ idRole })),
        url: new URL(page.url()).origin,
      },
    ]);
    await page.goto('/cart');
    const name = page.locator('.cart__item-link');
    const checkout = page.locator('.cart__btn-checkout');
    if (change !== 'cold renewal') await expect(name).toHaveText(demoProduct.nameProduct);

    if (change === 'renewed elsewhere' || change === 'renewed before focus') {
      await page.locator('.cart__quantity-increase').click();
      await page.context().addCookies([csrf('rotated.sig')]);
      if (change === 'renewed before focus') await expect.poll(() => demoWrites.length).toBe(1);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect.poll(() => demoWrites.length).toBe(1);
      expect(JSON.parse(demoWrites[0]).items).toEqual([
        { productId: demoProduct.idProduct, quantity: 2 },
      ]);
      await expect(page.locator('.cart__item-qty')).toHaveText('2');
      await expect(checkout).toBeVisible();
      return;
    }
    if (change === 'replaced elsewhere') {
      session.lease.absoluteExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await page.context().addCookies([csrf('other.sig')]);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(checkout).toBeHidden();
      await page.locator('#navbar-cart-trigger').click();
      const remove = page.locator('.mini-cart__remove');
      if (await remove.isVisible()) await remove.click();
      await expect(page.locator('.mini-cart__name')).toHaveCount(0);
      await expect(remove).toHaveCount(0);
      await expect(page.locator('.cart__item-link')).toHaveCount(0);
      await expect(checkout).toBeHidden();
      await page.waitForTimeout(500);
      expect(demoWrites).toEqual([]);
      return;
    }
    if (change === 'workshop') {
      await checkout.click();
      await expect(page.locator('#demo-checkout')).toBeVisible();
      await page.context().clearCookies({ name: 'm3d_demo_csrf' });
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.locator('#demo-checkout')).toBeHidden();
      await expect(page.locator('#cart-operational-notice')).toBeVisible();
      await expect(page.locator('#cart-container')).toBeHidden();
      await expect(name).toHaveCount(0);
      return;
    }
    if (change !== 'cold renewal') {
      await announce('ended');
      await expect(name).toHaveText(ownProduct.nameProduct);
    }
    if (change === 'started elsewhere') {
      await page.context().addCookies([csrf('second.sig')]);
      await announce('started');
    }
    if (change !== 'ended elsewhere') {
      await expect(name).toHaveText(demoProduct.nameProduct);
      await page.locator('.cart__quantity-increase').click();
      await expect(page.locator('.cart__item-qty')).toHaveText('2');
      await expect.poll(() => demoWrites.length).toBeGreaterThan(0);
      for (const body of demoWrites) {
        expect(JSON.parse(body).items).toEqual([{ productId: demoProduct.idProduct, quantity: 2 }]);
      }
    }
    await expect(checkout).toBeVisible();
  });
}
