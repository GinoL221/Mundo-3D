import { expect, test, type Page } from '@playwright/test';
import { homeProducts } from '../fixtures/homeProducts.js';

const user = { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' };
const surfaces = [
  { name: 'home', path: '/', add: '.home-product-card__add' },
  { name: 'catalog', path: '/products', add: '.product-card__add' },
] as const;

async function mockApi(page: Page, demo = false): Promise<void> {
  const lease = { absoluteExpiresAt: new Date(Date.now() + 45 * 60 * 1000).toISOString() };
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/demo/status') return route.fulfill({ json: { enabled: demo } });
    if (demo && pathname === '/api/demo/session') {
      return route.fulfill({ json: { active: true, role: 'USER', user, lease } });
    }
    if (pathname.endsWith('/cart')) {
      return route.request().method() === 'GET'
        ? route.fulfill({ json: { items: [], total: 0 } })
        : route.fulfill({ status: 500, json: {} });
    }
    if (pathname === '/api/products/latest') return route.fulfill({ json: homeProducts[0] });
    if (pathname === '/api/products' || pathname === '/api/demo/products') {
      return route.fulfill({ json: { products: homeProducts } });
    }
    if (pathname === '/api/products/search') {
      const pagination = { page: 1, pageSize: 18, totalItems: homeProducts.length, totalPages: 1 };
      return route.fulfill({ json: { products: homeProducts, pagination } });
    }
    // A 401 on any other demo route would end the mocked session.
    return route.fulfill({ status: demo ? 404 : 401, json: {} });
  });
}

async function signInDemo(page: Page): Promise<void> {
  const { origin } = new URL(page.url());
  await page.context().addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: origin }]);
  await page.reload();
  await expect(page.locator('#navbar-greeting')).toHaveText('Cuenta demo');
}

const notice = (page: Page) => page.locator('.cart-notice__card');
const noticeText = (page: Page) => page.locator('.cart-notice__text');
const headerBox = async (page: Page) => (await page.locator('.home-header').boundingBox())!;

for (const width of [375, 1280]) {
  for (const surface of surfaces) {
    test(`confirms a quick add on ${surface.name} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 812 });
      const images: string[] = [];
      page.on('request', (request) => {
        if (request.resourceType() === 'image') images.push(request.url());
      });
      await mockApi(page);
      await page.goto(surface.path);
      const live = page.locator('[data-cart-notice-live]');
      await expect(live).toHaveAttribute('aria-live', 'polite');
      await expect(live).toBeEmpty();
      await expect(notice(page)).toBeHidden();

      const add = page.locator(surface.add).first();
      const name = (await add.getAttribute('aria-label'))!.replace(
        /^Agregar (.*) al carrito$/,
        '$1',
      );
      await expect(add.locator('svg use')).toHaveAttribute('href', '#i-cart');
      await expect(page.locator('#i-cart')).toHaveCount(1);
      await add.scrollIntoViewIfNeeded();
      const scrollBefore = await page.evaluate(() => window.scrollY);
      const heightBefore = await page.evaluate(() => document.documentElement.scrollHeight);
      await add.click();

      await expect(notice(page)).toBeVisible();
      await expect(add).toHaveClass(/is-added/);
      await expect(add.locator('svg')).toBeVisible();
      await expect(noticeText(page)).toHaveText(`Agregaste ${name}`);
      await expect(live).toContainText(`Agregaste ${name}`);
      await expect(notice(page).getByRole('link', { name: 'Ver carrito' })).toHaveAttribute(
        'href',
        '/cart',
      );
      const photo = notice(page).locator('img');
      await photo.evaluate((img: HTMLImageElement) => img.decode());
      expect(await photo.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(
        /-480.*\.webp/,
      );
      expect(images.filter((url) => /\/img\/products\/.*\.jpg/.test(url))).toEqual([]);

      // No layout shift and no stolen focus.
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(heightBefore);
      expect(await page.evaluate(() => !!document.activeElement?.closest('.cart-notice'))).toBe(
        false,
      );

      await expect.poll(() => notice(page).evaluate((el) => el.getAnimations().length)).toBe(0);
      const box = (await notice(page).boundingBox())!;
      const header = await headerBox(page);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
      expect(box.y - (header.y + header.height)).toBeLessThanOrEqual(16);
      if (width < 640) {
        expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThanOrEqual(2);
      } else {
        const cart = (await page.locator('#navbar-cart-trigger').boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
        expect(box.y - (header.y + header.height)).toBeLessThanOrEqual(16);
        expect(Math.abs(box.x + box.width - (cart.x + cart.width))).toBeLessThanOrEqual(2);
      }

      await notice(page).getByRole('button', { name: 'Cerrar aviso' }).click();
      await expect(notice(page)).toBeHidden();
    });
  }
}

for (const surface of [...surfaces, { name: 'wide home', path: '/', add: '.home-feat__add' }]) {
  test(`restarts quick-add feedback on ${surface.name}`, async ({ page }) => {
    await page.clock.install();
    await mockApi(page);
    await page.goto(surface.path);
    const add = page.locator(surface.add).first();
    await add.click();
    await expect(add).toHaveClass(/is-added/);
    if (surface.name === 'wide home') await expect(add).toContainText('Agregado al carrito');
    await page.clock.runFor(900);
    await add.click();
    await page.clock.runFor(700);
    await expect(add).toHaveClass(/is-added/);
    if (surface.name === 'wide home') await expect(add).toContainText('Agregado al carrito');
    await expect(add.locator('svg')).toBeVisible();
    await page.clock.runFor(1000);
    await expect(add).not.toHaveClass(/is-added/);
    if (surface.name === 'wide home') await expect(add).toContainText('Agregar al carrito');
  });
}

for (const surface of surfaces) {
  test(`clears active quick-add feedback immediately on sync error on ${surface.name}`, async ({ page }) => {
    await page.clock.install();
    await mockApi(page);
    await page.goto(surface.path);
    const selector = surface.name === 'home' ? '.home-product-card__add, .home-feat__add' : surface.add;
    const buttons = page.locator(selector);
    await buttons.nth(1).waitFor();
    if (surface.name === 'home') await page.locator('.home-product-card__add').first().waitFor();
    const result = await buttons.evaluateAll((elements: HTMLButtonElement[]) => {
      const wide = elements.find((button) => button.matches('.home-feat__add'));
      const compact = elements.find((button) => button.matches('.home-product-card__add'));
      const selected = wide && compact ? [wide, compact] : elements.slice(0, 2);
      selected.forEach((button) => button.click());
      const before = selected.map((button) => button.classList.contains('is-added'));
      window.dispatchEvent(new CustomEvent('cart-sync-error', { detail: { message: 'Error de prueba' } }));
      return {
        before,
        after: selected.map((button) => button.classList.contains('is-added')),
        labels: selected.map((button) => button.querySelector('.home-feat__add-label')?.textContent),
      };
    });
    expect(result.before).toEqual([true, true]);
    expect(result.after).toEqual([false, false]);
    expect(result.labels.filter(Boolean)).not.toContain('Agregado al carrito');
    await expect(noticeText(page)).toHaveText('Error de prueba');

    // A timer from before the error must not cancel a later successful add.
    await page.clock.runFor(900);
    const next = buttons.first();
    await next.click();
    await page.clock.runFor(700);
    await expect(next).toHaveClass(/is-added/);
    await page.clock.runFor(1000);
    await expect(next).not.toHaveClass(/is-added/);
  });
}

test('keeps one notice and replaces it with the next product', async ({ page }) => {
  await mockApi(page);
  await page.goto('/products');
  const add = page.locator('.product-card__add');
  await add.nth(0).click();
  await add.nth(1).click();
  await expect(page.locator('.cart-notice__card:visible')).toHaveCount(1);
  await expect(noticeText(page)).toHaveText(`Agregaste ${homeProducts[1].nameProduct}`);
  await expect(notice(page).locator('img')).toHaveCount(1);
});

test('announces both rapid adds while showing only the latest notice', async ({ page }) => {
  await mockApi(page);
  await page.goto('/products');
  const add = page.locator('.product-card__add');
  await add.nth(1).waitFor();
  await add.evaluateAll((buttons: HTMLButtonElement[]) => {
    buttons[0].click();
    buttons[1].click();
  });
  const first = `Agregaste ${homeProducts[0].nameProduct}`;
  const second = `Agregaste ${homeProducts[1].nameProduct}`;
  await expect(noticeText(page)).toHaveText(second);
  await expect(page.locator('[data-cart-notice-live]')).toHaveText(`${first}. ${second}`);
});

test('announces a catalog add once', async ({ page }) => {
  await mockApi(page);
  await page.goto('/products');
  await page.locator('.product-card__add').first().click();
  const name = homeProducts[0].nameProduct;
  await expect(page.locator('[data-cart-notice-live]')).toHaveText(`Agregaste ${name}`);
  // The product grid is a live region too, but it only changes with the search.
  const announced = page.locator('[aria-live]:not(:has(.product-card__add))');
  await expect(announced.filter({ hasText: name })).toHaveCount(1);
});

test('closes with Escape only from inside and returns focus to the add button', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto('/products');
  const add = page.locator('.product-card__add').first();
  await add.click();
  await expect(add).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(notice(page)).toBeVisible();

  await notice(page).getByRole('link', { name: 'Ver carrito' }).focus();
  await page.keyboard.press('Escape');
  await expect(notice(page)).toBeHidden();
  await expect(add).toBeFocused();
});

test('hides by itself and waits while hovered or focused', async ({ page }) => {
  await page.clock.install();
  await mockApi(page);
  await page.goto('/products');
  await page.locator('.product-card__add').first().click();
  await expect(notice(page)).toBeVisible();

  await notice(page).hover();
  await page.clock.runFor(10_000);
  await expect(notice(page)).toBeVisible();

  await notice(page).getByRole('link', { name: 'Ver carrito' }).focus();
  await page.mouse.move(0, 400);
  await page.clock.runFor(10_000);
  await expect(notice(page)).toBeVisible();

  await page.locator('#product-search-input').focus();
  await page.clock.runFor(4_000);
  await expect(notice(page)).toBeVisible();
  await page.clock.runFor(3_000);
  await expect(notice(page)).toBeHidden();
});

test('replaces the success claim when the cart sync fails', async ({ page }) => {
  await mockApi(page, true);
  await page.goto('/ayuda');
  await signInDemo(page);
  await page.goto('/');
  // The session is client state: the home has to finish restoring it before the add.
  await expect(page.locator('#navbar-avatar')).toBeVisible();
  await page.locator('.home-product-card__add').first().click();

  const error = 'No se pudo sincronizar el carrito con el servidor.';
  await expect(noticeText(page)).toHaveText(error);
  await expect(page.locator('[data-cart-notice-live]')).toHaveText(error);
  await expect(notice(page)).not.toContainText('Agregaste');
  await expect(notice(page).locator('img')).toBeHidden();
});

for (const width of [375, 1280]) {
  test(`keeps the header on top while the demo bar scrolls away at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 700 });
    await mockApi(page, true);
    await page.goto('/ayuda');
    await signInDemo(page);
    const bar = page.locator('#demo-session-bar');
    await expect(bar).toBeVisible();

    await page.mouse.wheel(0, 900);
    await expect.poll(async () => (await bar.boundingBox())!.y).toBeLessThan(-100);
    expect((await headerBox(page)).y).toBe(0);
    await expect(page.locator('#navbar-cart-trigger')).toBeInViewport();
  });

  test(`keeps anchor targets below the header at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    // Instant scrolling, so positions are final when they are read.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockApi(page);
    await page.goto('/legal#privacidad');
    const header = await headerBox(page);
    await expect
      .poll(async () => (await page.locator('#privacidad').boundingBox())!.y)
      .toBeGreaterThanOrEqual(header.height);
    expect((await headerBox(page)).y).toBe(0);

    // Focusing the header itself must not scroll the page.
    const scroll = await page.evaluate(() => window.scrollY);
    await page.locator('.home-header__logo').focus();
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);

    // Keyboard focus moving to a control behind the header brings it into view below it.
    const link = page.locator('#privacidad a, footer a').first();
    await link.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 10));
    await link.focus();
    await expect
      .poll(async () => (await link.boundingBox())!.y)
      .toBeGreaterThanOrEqual(header.height);
  });
}

test('scrolls a mobile menu that is taller than the screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 260 });
  await mockApi(page);
  await page.goto('/legal#privacidad');
  await page.locator('.home-header__menu-toggle').click();
  const last = page.locator('.home-header__account-section a').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  const menu = (await page.locator('.home-header__primary').boundingBox())!;
  expect(menu.y + menu.height).toBeLessThanOrEqual(260);
});
