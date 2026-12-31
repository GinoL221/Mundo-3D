import { expect, test, type Page } from '@playwright/test';
import { homeProducts, installHomeProductFixtures } from '../fixtures/homeProducts.js';

const jsonHeaders = {
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
};

async function openHome(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
}

test.describe('Home product loading', () => {
  test('downloads a mobile hero variant without the original or a hidden avatar', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await installHomeProductFixtures(page);
    const images: string[] = [];
    page.on('request', (r) => {
      if (r.resourceType() === 'image') images.push(r.url());
    });
    await openHome(page);
    const hero = page.locator('#home-cover-img');
    await expect(hero).toBeVisible();
    await hero.evaluate((img: HTMLImageElement) => img.decode());
    expect(await hero.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(/figura_mario-480.*\.webp/);
    expect(images.some((url) => /figura_mario\.jpg|default-avatar\.png/.test(url))).toBe(false);
    await expect(page.locator('link[rel="icon"][type="image/png"]')).toHaveAttribute('sizes', '64x64');
  });

  test('reserves mobile hero geometry while the live featured product loads', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    let releaseProducts: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      releaseProducts = resolve;
    });
    const imageRequests: string[] = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'image') imageRequests.push(request.url());
    });
    await page.route('**/api/products', async (route) => {
      await pending;
      await route.fulfill({
        headers: jsonHeaders,
        body: JSON.stringify({
          products: homeProducts.map((product) =>
            product.idProduct === 106
              ? { ...product, material: 'PLA', height: 12, finish: 'Mate', productionTime: 3 }
              : product,
          ),
        }),
      });
    });
    await openHome(page);
    await expect(page.locator('#home-featured-loading')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const before = await page.evaluate(() => ({
      title: document.querySelector('#home-hero-title')!.getBoundingClientRect().top,
      action: document.querySelector('#home-hero-actions')!.getBoundingClientRect().top,
      header: document.querySelector('.home-header')!.getBoundingClientRect().bottom,
    }));
    const loadingImageRequests = [...imageRequests];
    releaseProducts();
    await expect(page.locator('.hero-specimen__name')).toHaveText('Fixture Reserve');
    const after = await page.evaluate(() => ({
      title: document.querySelector('#home-hero-title')!.getBoundingClientRect().top,
      action: document.querySelector('#home-hero-actions')!.getBoundingClientRect().top,
    }));
    expect(before.title).toBeGreaterThanOrEqual(before.header);
    expect(Math.abs(after.title - before.title)).toBeLessThanOrEqual(2);
    expect(Math.abs(after.action - before.action)).toBeLessThanOrEqual(10);
    await expect(page.locator('#home-cover-img')).toHaveAttribute('src', /figura_mario\.jpg/);
    await expect(page.locator('#home-cover-img')).toHaveAttribute('fetchpriority', 'high');
    expect(loadingImageRequests.some((url) => url.includes('soporte_maceta_groot.jpg'))).toBe(false);
  });

  test('renders routed product success in existing content regions', async ({ page }) => {
    let catalogRequestCount = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/products') catalogRequestCount += 1;
    });
    await installHomeProductFixtures(page);
    await openHome(page);

    await expect(page.locator('#home-products-content')).toBeVisible();
    await expect(page.locator('#home-featured-grid .home-feat')).toHaveCount(2);
    await expect(page.locator('#home-product-grid .home-product-card')).toHaveCount(4);
    await expect(page.locator('.hero-specimen__name')).toHaveText('Fixture Reserve');
    await expect(page.locator('#home-hero-primary-cta')).toHaveAttribute('href', '/product?id=106');
    await expect(page.locator('.hero-specimen__category')).toContainText('Figura');
    await expect.poll(() => catalogRequestCount).toBe(1);
  });

  test('renders existing empty states for an empty catalog', async ({ page }) => {
    await page.route('**/api/products/latest', (route) => route.fulfill({ status: 404 }));
    await page.route('**/api/products', (route) =>
      route.fulfill({ headers: jsonHeaders, body: JSON.stringify({ products: [] }) }),
    );
    await openHome(page);

    await expect(page.locator('#home-products-container').getByRole('status')).toContainText(
      'Todavía no hay piezas en el catálogo.',
    );
    await expect(page.locator('#home-featured-content').getByRole('status')).toContainText(
      'Todavía no hay una pieza destacada.',
    );
  });

  test('retries the catalog after an error', async ({ page }) => {
    let attempts = 0;
    await page.route('**/api/products/latest', (route) => route.fulfill({ status: 500 }));
    await page.route('**/api/products', (route) => {
      attempts += 1;
      return attempts === 1
        ? route.fulfill({ status: 500 })
        : route.fulfill({ headers: jsonHeaders, body: JSON.stringify({ products: homeProducts }) });
    });
    await openHome(page);
    await page.locator('#home-products-state .home-state__retry').click();
    await expect(page.locator('.hero-specimen__name')).toHaveText('Fixture Reserve');
    await expect(page.locator('#home-cover-img')).toBeVisible();
    await expect(page.locator('#home-products-content')).toBeVisible();
  });

  test('renders existing error states for unsuccessful product requests', async ({ page }) => {
    await page.route('**/api/products/latest', (route) => route.fulfill({ status: 500 }));
    await page.route('**/api/products', (route) => route.fulfill({ status: 500 }));
    await openHome(page);

    await expect(page.locator('#home-products-container').getByRole('alert')).toContainText(
      'No se pudo cargar',
    );
    await expect(page.locator('#home-featured-content').getByRole('alert')).toContainText(
      'No se pudo cargar la pieza destacada',
    );
    await expect(page.locator('.home-state__retry')).toHaveCount(1);
  });
});
