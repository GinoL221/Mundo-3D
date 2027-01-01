import { expect, test, type Page } from '@playwright/test';

type Availability = 'available' | 'out_of_stock' | 'unavailable';

const line = (
  idProduct: number,
  nameProduct: string,
  price: number,
  quantity: number,
  availability: Availability,
) => ({
  idCart: idProduct,
  idUser: 1,
  idProduct,
  quantity,
  unitPrice: price,
  status: 'ACTIVE',
  hasPriceDrift: false,
  availability,
  product: { idProduct, nameProduct, price, image: null },
});

const SERVER_ITEMS = [
  line(1, 'Maceta Groot', 1500, 2, 'available'),
  line(2, 'Busto Batman', 4000, 1, 'out_of_stock'),
  line(3, 'Llavero Escudo', 900, 1, 'unavailable'),
];

const localRow = (productId: number, name: string, unitPrice: number, quantity: number) => ({
  productId,
  name,
  image: '',
  unitPrice,
  quantity,
});

async function mockApi(page: Page, orders: unknown[] = []): Promise<unknown[]> {
  const orderBodies: unknown[] = [];
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (status: number, body: unknown) => route.fulfill({ status, json: body });
    if (pathname === '/api/demo/status') return json(404, { message: 'Not found' });
    if (pathname === '/api/cart') return json(200, { items: SERVER_ITEMS, total: 3000 });
    if (pathname === '/api/products') {
      return json(200, {
        products: [
          { idProduct: 1, nameProduct: 'Maceta Groot', price: 1500, stock: 5 },
          { idProduct: 2, nameProduct: 'Busto Batman', price: 4000, stock: 0 },
        ],
      });
    }
    if (pathname === '/api/orders') {
      orderBodies.push(route.request().postDataJSON());
      const next = orders.shift() as { status: number; body: unknown };
      return json(next.status, next.body);
    }
    return json(404, { error: 'Not Found' });
  });
  return orderBodies;
}

async function openCart(page: Page, loggedIn: boolean, rows: unknown[]): Promise<void> {
  const origin = new URL(test.info().project.use.baseURL ?? 'http://localhost:4321').origin;
  if (loggedIn) {
    const user = { idUser: 1, firstName: 'Ana', lastName: 'Paz', idRole: 2 };
    await page.context().addCookies([
      { name: 'm3d_user', value: encodeURIComponent(JSON.stringify(user)), url: origin },
      { name: 'm3d_csrf', value: 'random.hmac', url: origin },
    ]);
  }
  await page.addInitScript((cart) => {
    if (!sessionStorage.getItem('seeded')) localStorage.setItem('cart', JSON.stringify(cart));
    sessionStorage.setItem('seeded', '1');
  }, rows);
  await page.goto('/cart');
}

async function expectSeparatedCart(page: Page): Promise<void> {
  const buyable = page.locator('#cart-items-container .cart__item');
  const unavailable = page.locator('#cart-unavailable .cart__item');
  await expect(unavailable).toHaveCount(2);
  await expect(buyable).toHaveCount(1);
  await expect(unavailable.nth(0)).toContainText('Sin stock');
  await expect(unavailable.nth(1)).toContainText('Ya no está disponible');
  await expect(unavailable.locator('.cart__stepper')).toHaveCount(0);
  await expect(unavailable.nth(0).getByRole('link', { name: 'Busto Batman' })).toBeVisible();
  await expect(unavailable.nth(1).getByRole('link')).toHaveCount(0);
  await expect(page.locator('#cart-total')).toContainText('3.000');
  await expect(page.locator('#cart-count')).toHaveText('2 piezas');
}

for (const width of [375, 1280]) {
  test(`separates what cannot be bought and explains a new price at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockApi(page);
    await openCart(page, true, [localRow(1, 'Maceta Groot', 1200, 2)]);

    await expectSeparatedCart(page);
    await expect(page.locator('#cart-price-drift')).toContainText(
      /"Maceta Groot": antes .*1\.200.*, ahora .*1\.500/,
    );
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test('checks a guest cart against the catalogue and lets the guest remove a line', async ({
  page,
}) => {
  await mockApi(page);
  await openCart(page, false, [
    localRow(1, 'Maceta Groot', 1500, 2),
    localRow(2, 'Busto Batman', 4000, 1),
    localRow(3, 'Llavero Escudo', 900, 1),
  ]);

  await expectSeparatedCart(page);
  await page.getByRole('button', { name: 'Eliminar Llavero Escudo del carrito' }).click();
  await expect(page.locator('#cart-unavailable .cart__item')).toHaveCount(1);

  await page.getByRole('button', { name: 'Eliminar Maceta Groot del carrito' }).click();
  await expect(page.locator('#cart-unavailable')).toBeVisible();
  await expect(page.locator('#cart-unavailable-note')).toBeHidden();
  await expect(page.locator('#cart-summary')).toBeHidden();
});

test('asks to confirm again when the price changes while buying', async ({ page }) => {
  const bodies = await mockApi(page, [
    {
      status: 409,
      body: {
        error: 'x',
        code: 'PRICE_CHANGED',
        priceChanges: [
          { idProduct: 1, productName: 'Maceta Groot', previousPrice: 1500, currentPrice: 1700 },
        ],
      },
    },
    { status: 201, body: { idOrder: 41, totalAmount: 3400 } },
  ]);
  await openCart(page, true, [localRow(1, 'Maceta Groot', 1200, 2)]);
  await expectSeparatedCart(page);
  await expect(page.locator('#cart-price-drift')).toBeVisible();

  const buy = page.getByRole('button', { name: 'Finalizar compra' });
  await buy.click();
  await expect(page.locator('#checkout-error')).toContainText(
    /no creamos el pedido.*antes .*1\.500.*, ahora .*1\.700/s,
  );
  await expect(page.locator('#cart-total')).toContainText('3.400');
  await expect(page.locator('#cart-price-drift')).toBeHidden();
  expect(bodies).toEqual([{ items: [{ productId: 1, quantity: 2, unitPrice: 1500 }] }]);

  await buy.click();
  await expect(page).toHaveURL(/\/order\?id=41/);
  expect(bodies[1]).toEqual({ items: [{ productId: 1, quantity: 2, unitPrice: 1700 }] });
  const left = await page.evaluate(() => JSON.parse(localStorage.getItem('cart') ?? '[]'));
  expect(left.map((row: { productId: number }) => row.productId)).toEqual([2, 3]);
});
