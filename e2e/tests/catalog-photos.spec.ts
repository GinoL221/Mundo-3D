import { expect, test, type Page } from '@playwright/test';
import { homeProducts } from '../fixtures/homeProducts.js';

const items = homeProducts;

async function openCatalog(page: Page, products: readonly unknown[] = items): Promise<string[]> {
  const images: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'image') images.push(request.url());
  });
  await page.route('**/api/products/search*', (route) =>
    route.fulfill({
      json: { products, pagination: { page: 1, pageSize: 18, totalItems: products.length, totalPages: 1 } },
    }),
  );
  await page.goto('/products');
  await expect(page.locator('#product-grid-container .product-card')).toHaveCount(products.length);
  return images;
}

test('serves small catalog photos on a phone and prioritizes only the first row', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const requested = await openCatalog(page);
  const photos = page.locator('#product-grid-container .product-card__category-img');
  const first = photos.first();
  await first.evaluate((img: HTMLImageElement) => img.decode());

  expect(await first.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(/-480.*\.webp/);
  expect(requested.filter((url) => /\/img\/products\/.*\.jpg/.test(url))).toEqual([]);
  const priorities = await photos.evaluateAll((all) =>
    (all as HTMLImageElement[]).map((img) => [img.loading, img.getAttribute('fetchpriority')]),
  );
  expect(priorities.slice(0, 2)).toEqual([['eager', 'high'], ['eager', 'high']]);
  expect(priorities.slice(2).every(([loading, hint]) => loading === 'lazy' && !hint)).toBe(true);
  // The cart keeps the catalog value, never a generated variant.
  await expect(page.locator('.product-card__add').first()).toHaveAttribute(
    'data-product-image',
    String(items[0].image),
  );
});

test('falls back to the illustration when a catalog photo is missing', async ({ page }) => {
  await page.route('**/img/products/broken.png', (route) => route.fulfill({ status: 404, body: '' }));
  await openCatalog(page, [{ ...items[0], image: 'broken.png' }]);
  const photo = page.locator('.product-card__category-img').first();
  await expect(photo).toHaveAttribute('src', '/images/illustrations/Otras.svg');
  await expect(photo).toHaveClass(/product-card__category-img--pixelart/);
});

test('keeps the catalog search text clear of its icon', async ({ page }) => {
  await openCatalog(page);
  const gap = await page.locator('#product-search-input').evaluate((input) => {
    const icon = document.querySelector('.product-search__field-icon')!.getBoundingClientRect();
    return input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft) - icon.right;
  });
  expect(gap).toBeGreaterThanOrEqual(4);
});
