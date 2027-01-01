import { test, expect } from '@playwright/test';

// Real click-through for product-catalog-search (design.md "Testing
// Strategy" / tasks.md 5.1-5.2), mirroring order-history.spec.ts's
// precedent of a genuine click-through rather than a code-inspection
// smoke test. Uses the real seeded catalog (26 products, backend/src/
// database/data/products.json) for search/filter assertions. The storefront
// requests pageSize=18 (divisible by both 3 desktop and 2 mobile/tablet
// columns), rendering 18 cards on page 1 and 8 on page 2. The pagination
// test below keeps its targeted mock to exercise a deterministic 2-page
// filtered search flow with a real rendered `<a>` click.
test.describe('Product Search & Filter E2E', () => {
  test.beforeEach(({ page }) => {
    page.on('console', (msg) => console.log(`[Browser Console] ${msg.type()}: ${msg.text()}`));
  });

  for (const width of [375, 1367]) {
    test(`catalog keeps only the filter search at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/products/?search=Totoro');

      await expect(page.locator('.home-header__search')).toHaveCount(0);
      await expect(page.locator('.home-header__search-mobile')).toHaveCount(0);
      await expect(page.locator('#product-search-input')).toBeVisible();
      await expect(page.locator('#product-search-input')).toHaveValue('Totoro');
      await expect(page.locator('#navbar-cart-trigger')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      if (width < 1024) {
        const logo = (await page.locator('.home-header__logo').boundingBox())!;
        const cart = (await page.locator('#navbar-cart-trigger').boundingBox())!;
        expect(logo.x + logo.width).toBeLessThanOrEqual(cart.x);
        await page.locator('#home-menu-toggle').click();
        await expect(page.locator('#home-primary-navigation')).toBeVisible();
      }
    });
  }

  test('home keeps the desktop search and submits to the catalog', async ({ page }) => {
    await page.setViewportSize({ width: 1367, height: 800 });
    await page.goto('/');
    const search = page.locator('#header-catalog-search');
    await expect(search).toBeVisible();
    await search.fill('Totoro');
    await search.press('Enter');
    await expect(page).toHaveURL(/\/products\/?\?search=Totoro/);
    await expect(page.locator('#product-search-input')).toHaveValue('Totoro');
  });

  test('home keeps the mobile search link', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/');
    const search = page.locator('.home-header__search-mobile');
    await expect(search).toBeVisible();
    await search.click();
    await expect(page).toHaveURL(/\/products\/?$/);
    await expect(page.locator('#product-search-input')).toBeVisible();
  });

  test('typing a search term and submitting filters the grid to matching products only', async ({ page }) => {
    await page.goto('/products');
    await expect(page.locator('#product-grid-container .product-card')).toHaveCount(18);

    await page.fill('#product-search-input', 'Llavero');
    await page.click('#product-search-form button[type="submit"]');

    await expect(page).toHaveURL(/\/products\?search=Llavero/);
    await expect(page.locator('#product-grid-container .product-card')).toHaveCount(3);

    const names = await page.locator('.product-card-name').allTextContents();
    for (const name of names) {
      expect(name.toLowerCase()).toContain('llavero');
    }
  });

  test('picking a category narrows the grid to that category only', async ({ page }) => {
    await page.goto('/products');

    await page.selectOption('#product-search-category', { label: 'Llavero' });
    await page.click('#product-search-form button[type="submit"]');

    await expect(page).toHaveURL(/\/products\?idCategory=\d+/);
    await expect(page.locator('#product-grid-container .product-card')).toHaveCount(3);

    const names = await page.locator('.product-card-name').allTextContents();
    for (const name of names) {
      expect(name.toLowerCase()).toContain('llavero');
    }
  });

  test('a direct navigation with query params pre-applies the search/filter state without interaction', async ({
    page,
  }) => {
    await page.goto('/products?search=Llavero');

    await expect(page.locator('#product-search-input')).toHaveValue('Llavero');
    await expect(page.locator('#product-grid-container .product-card')).toHaveCount(3);
  });

  test('clicking "Siguiente" navigates to the next page, preserving the active search term in the URL', async ({
    page,
  }) => {
    // Only one seeded product matches "goku", so mock a 2-page filtered search
    // response to exercise a deterministic next-page `<a>` click with search
    // query preservation.
    await page.route('**/api/products/search*', async (route) => {
      const url = new URL(route.request().url());
      const requestedPage = Number(url.searchParams.get('page') || '1');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          products: [
            {
              idProduct: requestedPage,
              nameProduct: `Producto Goku ${requestedPage}`,
              price: 100,
              descriptionProduct: null,
              image: null,
              category: 'Otras',
            },
          ],
          page: requestedPage,
          pageSize: 1,
          total: 2,
          totalPages: 2,
        }),
      });
    });

    await page.goto('/products?search=goku');
    await expect(page.locator('#product-search-next')).toBeVisible();

    await page.click('#product-search-next');

    await expect(page).toHaveURL(/\/products\?.*page=2/);
    const url = new URL(page.url());
    expect(url.searchParams.get('search')).toBe('goku');
    expect(url.searchParams.get('page')).toBe('2');
    await expect(page.locator('.product-card-name')).toHaveText('Producto Goku 2');
  });
});
