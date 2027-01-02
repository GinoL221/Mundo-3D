import { expect, test, type Page } from '@playwright/test';
import { homeProducts } from '../fixtures/homeProducts.js';

const product = homeProducts[0];
const CARDS = [
  { id: 'aurora-credit', name: 'Crédito Aurora', type: 'credit', lastDigits: '4021' },
  { id: 'litoral-credit', name: 'Crédito Litoral', type: 'credit', lastDigits: '7305' },
  { id: 'aurora-debit', name: 'Débito Aurora', type: 'debit', lastDigits: '1184' },
  { id: 'litoral-debit', name: 'Débito Litoral', type: 'debit', lastDigits: '6650' },
];
const OPTIONS = {
  mercadoPago: false,
  cards: CARDS,
  installmentPlans: [
    { installments: 1, interestRate: 0 },
    { installments: 3, interestRate: 0 },
    { installments: 6, interestRate: 0.15 },
    { installments: 12, interestRate: 0.35 },
  ],
};
const RATES: Record<number, number> = { 1: 0, 3: 0, 6: 0.15, 12: 0.35 };
const money = (value: number) => `$ ${value.toLocaleString('es-AR')}`;
const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

interface Sent {
  path: string;
  body: Record<string, unknown>;
}

/** One order whose payment follows the same rules as the backend. */
async function mockDemo(page: Page, { loseAnswer = false, cards = true } = {}) {
  const total = product.price;
  const sent: Sent[] = [];
  let payment: Record<string, unknown> | null = null;
  const view = { orderId: 102, delivery: 'pickup', method: 'card', shipping: 0, total };
  const open = () => (payment = { ...view, status: 'pending' });
  let lose = loseAnswer;
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Sent['body'];
      sent.push({ path: pathname, body });
    }
    if (pathname === '/api/demo/status') return json({ enabled: true });
    if (pathname === '/api/demo/session') {
      return json({
        active: true,
        role: 'USER',
        user: { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' },
        lease: { absoluteExpiresAt: '2099-01-01T00:00:00Z' },
      });
    }
    if (pathname === '/api/demo/cart') {
      const line = { idProduct: product.idProduct, quantity: 1, unitPrice: total, product };
      return json(payment ? { items: [], total: 0 } : { items: [line], total });
    }
    if (pathname === '/api/demo/orders/checkout/options') {
      return json(cards ? OPTIONS : { mercadoPago: false });
    }
    if (pathname === '/api/demo/orders/checkout') return json(open(), 201);
    if (pathname === '/api/demo/orders/102') {
      const line = { productName: product.nameProduct, quantity: 1, unitPrice: total };
      return json({
        idOrder: 102,
        status: payment?.status === 'approved' ? 'PAID' : 'AWAITING_PAYMENT',
        totalAmount: total,
        createdAt: '2026-12-26T12:00:00.000Z',
        items: [{ idProduct: product.idProduct, ...line, subtotal: total }],
      });
    }
    if (pathname === '/api/demo/orders/102/payment/retry') return json(open());
    if (pathname === '/api/demo/orders/102/payment/card') {
      const { card, outcome } = sent.at(-1)!.body as {
        card: { id: string; installments: number };
        outcome: string;
      };
      const financedTotal = Math.round(total * 100 * (1 + RATES[card.installments]!)) / 100;
      const installmentAmount = Math.round((financedTotal * 100) / card.installments) / 100;
      const chosen = CARDS.find(({ id }) => id === card.id);
      payment = {
        ...view,
        status: outcome,
        card: { ...chosen, installments: card.installments, installmentAmount, financedTotal },
      };
      if (!lose) return json(payment);
      lose = false;
      return route.abort();
    }
    if (pathname === '/api/demo/orders/102/payment') return json(payment);
    return route.continue();
  });
  await page.goto('/');
  await page
    .context()
    .addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: new URL(page.url()).origin }]);
  const payments = () => sent.filter(({ path }) => path.endsWith('/payment/card'));
  return { sent, open, payments, total };
}

test('chooses the card on a separate gateway and returns to the paid order', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { sent, payments, total } = await mockDemo(page);
  await page.goto('/cart');
  await page.locator('.cart__btn-checkout').click();
  await expect(page.getByRole('radio', { name: /Tarjeta de crédito o débito/ })).toBeChecked();
  await expect(page.getByRole('radio', { name: /Aurora|cuotas|aprobado/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continuar al pago' }).click();

  await expect(page).toHaveURL(/\/demo-pay\?id=102$/);
  await expect(page.getByRole('heading', { name: 'Elegí cómo pagar' })).toBeFocused();
  expect(sent.at(-1)!.body).toMatchObject({ method: 'card', outcome: 'pending' });
  await expect(page.locator('#gateway-total')).toHaveText(money(total));
  await expect(page.locator('#gateway-submit')).toHaveText(`Pagar ${money(total)}`);
  await page.getByRole('radio', { name: /^3 cuotas/ }).check();
  await expect(page.locator('#gateway-plan')).toContainText('sin interés');
  await expect(page.locator('#gateway-financed-row')).toBeHidden();
  await page.getByRole('radio', { name: /Crédito Litoral/ }).check();
  await page.getByRole('radio', { name: /^6 cuotas/ }).check();
  const financed = money(Math.round(total * 115) / 100);
  await expect(page.locator('#gateway-financed')).toHaveText(financed);
  await expect(page.locator('#gateway-total')).toHaveText(money(total));
  expect(await overflows(page)).toBe(false);

  await page.getByRole('button', { name: 'Pagar en 6 cuotas' }).click();
  await expect(page.getByRole('heading', { name: 'Pago aprobado' })).toBeFocused();
  expect(payments().map(({ body }) => body)).toEqual([
    { card: { id: 'litoral-credit', installments: 6 }, outcome: 'approved' },
  ]);
  await page.getByRole('link', { name: 'Volver a mi pedido' }).click();
  await expect(page.locator('#order-method')).toHaveText('Crédito Litoral, terminada en 7305');
  await expect(page.locator('#order-financed')).toHaveText(financed);
  await expect(page.locator('#order-total')).toHaveText(money(total));
  await expect(page.getByRole('link', { name: 'Ir a pagar' })).toBeHidden();
  expect(await overflows(page)).toBe(false);
});

test('leaves without paying, comes back and tries another card after a rejection', async ({
  page,
}) => {
  const { open, payments } = await mockDemo(page);
  open();
  await page.goto('/demo-pay?id=102');
  await page.getByRole('link', { name: 'Salir sin pagar' }).click();
  await expect(page.getByRole('heading', { name: 'Pago pendiente' })).toBeVisible();
  await page.getByRole('link', { name: 'Ir a pagar' }).click();

  await page.getByRole('radio', { name: /^12 cuotas/ }).check();
  await page.getByRole('radio', { name: 'Pago rechazado' }).check();
  await page.locator('#gateway-submit').click();
  await expect(page.getByRole('heading', { name: 'Pago rechazado' })).toBeFocused();
  await expect(page.locator('#gateway-plan')).toContainText('12 de');
  await page.getByRole('button', { name: 'Probar con otra tarjeta' }).click();

  await expect(page.getByRole('radio', { name: 'Pago aprobado' })).toBeChecked();
  await page.getByRole('radio', { name: /^12 cuotas/ }).check();
  await page.getByRole('radio', { name: /Débito Aurora/ }).check();
  await expect(page.locator('#gateway-installments')).toBeHidden();
  await expect(page.locator('#gateway-plan-row')).toBeHidden();
  await page.getByRole('button', { name: /^Pagar \$/ }).click();
  await expect(page.getByRole('heading', { name: 'Pago aprobado' })).toBeFocused();
  expect(payments().map(({ body }) => body.card)).toEqual([
    { id: 'aurora-credit', installments: 12 },
    { id: 'aurora-debit', installments: 1 },
  ]);
});

test('opens the gateway again when a rejected order is retried with a card', async ({ page }) => {
  const { open } = await mockDemo(page);
  Object.assign(open(), { status: 'rejected' });
  await page.goto('/order?id=102');
  await page.locator('#order-payment-submit').click();
  await expect(page).toHaveURL(/\/demo-pay\?id=102$/);
  await expect(page.getByRole('heading', { name: 'Elegí cómo pagar' })).toBeVisible();
});

test('reads the result back when the answer is lost, paying once', async ({ page }) => {
  const { open, payments } = await mockDemo(page, { loseAnswer: true });
  open();
  await page.goto('/demo-pay?id=102');
  await page.locator('#gateway-submit').click();
  await expect(page.getByRole('heading', { name: 'Pago aprobado' })).toBeFocused();
  expect(payments()).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Pago aprobado' })).toBeVisible();
  await expect(page.locator('#gateway-form')).toBeHidden();
});

test('explains what cannot be paid and sends nothing', async ({ page }) => {
  const { open, payments } = await mockDemo(page, { cards: false });
  for (const query of ['', '?id=abc', '?id=0']) {
    await page.goto(`/demo-pay${query}`);
    await expect(page.getByRole('heading', { name: 'No encontramos este pago' })).toBeVisible();
  }
  open();
  await page.goto('/demo-pay?id=102');
  await expect(page.getByRole('button', { name: 'Volver a intentar' })).toBeVisible();
  await expect(page.locator('#gateway-form')).toBeHidden();
  Object.assign(open(), { status: 'rejected' });
  await page.goto('/demo-pay?id=102');
  await page.getByRole('button', { name: 'Probar con otra tarjeta' }).click();
  await expect(page.getByRole('button', { name: 'Volver a intentar' })).toBeVisible();
  await expect(page.locator('#gateway-form')).toBeHidden();
  // Only the form needs the cards: a settled or different payment is still explained.
  Object.assign(open(), { status: 'approved' });
  await page.getByRole('button', { name: 'Volver a intentar' }).click();
  await expect(page.getByRole('heading', { name: 'Pago aprobado' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Volver a intentar' })).toBeHidden();
  Object.assign(open(), { method: 'transfer' });
  await page.goto('/demo-pay?id=102');
  await expect(
    page.getByRole('heading', { name: 'Este pedido no se paga con tarjeta' }),
  ).toBeVisible();
  expect(payments()).toEqual([]);
});

test('stops when the demo changes before paying', async ({ page }) => {
  const { open, payments } = await mockDemo(page);
  open();
  await page.goto('/demo-pay?id=102');
  await expect(page.locator('#gateway-submit')).toBeVisible();
  await page
    .context()
    .addCookies([{ name: 'm3d_demo_csrf', value: 'new.sig', url: new URL(page.url()).origin }]);
  await page.locator('#gateway-submit').click();
  await expect(page.getByRole('heading', { name: 'Tu sesión demo cambió' })).toBeVisible();
  await expect(page.locator('#gateway-form')).toBeHidden();
  expect(payments()).toEqual([]);
});
