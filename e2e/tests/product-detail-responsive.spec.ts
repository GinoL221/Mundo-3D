import { test, expect } from '@playwright/test';

const product = {
  idProduct: 1,
  nameProduct: 'Figura de prueba',
  price: 12500,
  descriptionProduct: 'Una figura lista para compartir.',
  image: null as string | null,
  category: 'Figura',
  material: 'PLA',
  height: 15,
  width: 10,
  depth: 10,
  finish: 'Mate',
  productionTime: 3,
};

async function mockProduct(
  page: import('@playwright/test').Page,
  overrides: Partial<typeof product> = {},
) {
  await page.route('**/api/product/1', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...product, ...overrides }),
    });
  });
}

test('keeps detail bands full width and their content aligned on wide screens', async ({ page }) => {
  await mockProduct(page);
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto('/product?id=1');
  await expect(page.locator('#product-content')).toBeVisible();

  const geometry = await page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Missing element: ${selector}`);
      const { left, right, width } = element.getBoundingClientRect();
      return { left, right, width };
    };
    return {
      topbar: rect('.product-detail__topbar'),
      band: rect('.product-detail__workshop-band'),
      topbarInner: rect('.product-detail__topbar-inner'),
      bandInner: rect('.product-detail__workshop-inner'),
      card: rect('.product-detail__card'),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  for (const band of [geometry.topbar, geometry.band]) {
    expect(band.left).toBeCloseTo(0, 1);
    expect(band.right).toBeCloseTo(1920, 1);
  }
  expect(geometry.card.width).toBeCloseTo(1312, 1);
  expect(geometry.topbarInner).toEqual(geometry.card);
  expect(geometry.bandInner).toEqual(geometry.card);
  expect(geometry.overflow).toBe(false);
});

test('uses a large local photo on desktop', async ({ page }) => {
  await mockProduct(page, { image: 'figura_mario.jpg' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/product?id=1');
  const image = page.locator('#product-img');
  await expect(image).toBeVisible();
  await image.evaluate((img: HTMLImageElement) => img.decode());
  expect(await image.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(/figura_mario-1024.*\.webp/);
});

test('retries the original when a local WebP fails in a cold cache', async ({ page }) => {
  await mockProduct(page, { image: 'figura_mario.jpg' });
  await page.setViewportSize({ width: 1280, height: 900 });
  const image = page.locator('#product-img');
  let blockedPhoto = false;
  await page.route(/figura_mario-.*\.webp/, (route) => {
    // Vite also imports asset URLs as JavaScript modules in development.
    if (route.request().resourceType() !== 'image') return route.continue();
    blockedPhoto = true;
    return route.abort();
  });
  await page.goto('/product?id=1');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(/\/img\/products\/figura_mario\.jpg$/);
  // naturalWidth is density-corrected after a responsive candidate fails in Chromium.
  const pixels = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const bitmap = await createImageBitmap(img);
    const width = bitmap.width;
    bitmap.close();
    return width;
  });
  expect(pixels).toBe(1024);
  expect(blockedPhoto).toBe(true);
  await expect(image).toHaveAttribute('src', '/img/products/figura_mario.jpg');
  await expect(image).not.toHaveAttribute('srcset', /webp/);
  await expect(image).toHaveAttribute('alt', product.nameProduct);
});

test('keeps remote photos unchanged without local candidates', async ({ page }) => {
  const url = 'https://example.org/figura_mario.jpg?version=2';
  await mockProduct(page, { image: url });
  await page.route(url, (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' }));
  await page.goto('/product?id=1');
  await expect(page.locator('#product-img')).toHaveAttribute('src', url);
  await expect(page.locator('#product-img')).not.toHaveAttribute('srcset', /webp/);
});

test('keeps the mobile detail stage stable while the product loads', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  let releaseProduct!: () => void;
  const delayedProduct = new Promise<void>((resolve) => { releaseProduct = resolve; });
  await page.route('**/api/product/1', async (route) => {
    await delayedProduct;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(product) });
  });

  await page.goto('/product?id=1', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#product-loading')).toBeVisible();
  const geometry = () => page.evaluate(() => {
    const rect = (selector: string) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return { top: box.top, left: box.left, width: box.width, height: box.height };
    };
    return {
      card: rect('.product-detail__card'),
      topbar: rect('.product-detail__topbar'),
      band: rect('.product-detail__workshop-band'),
      stage: rect('.product-detail__stage'),
    };
  });
  const loading = await geometry();
  const skeleton = await page.locator('.product-detail__skeleton-image').boundingBox();
  expect(skeleton).not.toBeNull();
  expect(Math.abs(skeleton!.width - skeleton!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(skeleton!.y - loading.card.top)).toBeLessThanOrEqual(1);
  await expect(page.locator('#product-loading')).toHaveAttribute('role', 'status');

  releaseProduct();
  await expect(page.locator('#product-content')).toBeVisible();
  await expect(page.locator('#product-name')).toHaveText(product.nameProduct);
  const loaded = await geometry();
  expect(Math.abs(loading.card.top - loaded.card.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(loading.card.left - loaded.card.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(loading.card.width - loaded.card.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(loading.topbar.height - loaded.topbar.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(loading.stage.top - loaded.stage.top)).toBeLessThanOrEqual(1);
  expect(loading.band.top).toBeGreaterThanOrEqual(812);
});

for (const width of [700, 768, 1280]) {
  test(`keeps the footer out of view while the product loads at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let releaseProduct!: () => void;
    const delayed = new Promise<void>((resolve) => { releaseProduct = resolve; });
    await page.route('**/api/product/1', async (route) => {
      await delayed;
      await route.fulfill({ json: product });
    });
    await page.goto('/product?id=1', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => document.fonts.ready);
    const skeleton = await page.locator('.product-detail__skeleton-image').boundingBox();
    const footer = await page.locator('footer').first().boundingBox();
    expect(footer!.y).toBeGreaterThanOrEqual(900);

    releaseProduct();
    await expect(page.locator('#product-content')).toBeVisible();
    const photo = await page.locator('.product-detail__media').boundingBox();
    for (const side of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(skeleton![side] - photo![side]), side).toBeLessThanOrEqual(3);
    }
  });
}

test('keeps the category label readable and describes the loaded product', async ({ page }) => {
  await mockProduct(page);
  await page.goto('/product?id=1');
  await expect(page.locator('#product-content')).toBeVisible();
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', product.descriptionProduct);
  for (const theme of ['light', 'dark']) {
    const ratio = await page.evaluate((selected) => {
      document.documentElement.setAttribute('data-theme', selected);
      const luminance = (color: string) => {
        const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map((value) => {
          const c = Number(value) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const text = luminance(getComputedStyle(document.querySelector('#product-kicker')!).color);
      const back = luminance(getComputedStyle(document.querySelector('.product-detail__stage')!).backgroundColor);
      return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
    }, theme);
    expect(ratio, theme).toBeGreaterThanOrEqual(4.5);
  }
});

test('preserves not-found and retry states after loading', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/product');
  await expect(page.locator('#product-error')).toBeVisible();
  await expect(page.locator('#product-error-title')).toHaveText('Producto no encontrado');
  await expect(page.locator('#product-retry-btn')).toBeHidden();

  let attempts = 0;
  await page.route('**/api/product/1', async (route) => {
    attempts += 1;
    await route.fulfill(attempts === 1
      ? { status: 500, contentType: 'application/json', body: '{}' }
      : { status: 200, contentType: 'application/json', body: JSON.stringify(product) });
  });
  await page.goto('/product?id=1');
  await expect(page.locator('#product-error')).toBeVisible();
  await expect(page.locator('#product-error')).toHaveAttribute('role', 'alert');
  await page.locator('#product-retry-btn').click();
  await expect(page.locator('#product-name')).toHaveText(product.nameProduct);
  await expect(page.locator('#product-content')).toBeVisible();
  expect(attempts).toBe(2);
});

test('keeps share in the responsive top utility row and cart actions focused', async ({ page }) => {
  await mockProduct(page);

  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/product?id=1');
    await expect(page.locator('#product-content')).toBeVisible();

    const utilityRow = page.locator('.product-detail__utility-row');
    const back = utilityRow.locator('.product-detail__back-link');
    const share = utilityRow.locator('#share-product-btn');
    await expect(utilityRow).toBeVisible();
    await expect(utilityRow.locator(':scope > *')).toHaveCount(2);
    await expect(back).toHaveText(/Volver al catálogo/);
    await expect(share).toContainText('Compartir');

    const layout = await utilityRow.evaluate((row) => {
      const back = row.querySelector('.product-detail__back-link') as HTMLElement;
      const share = row.querySelector('#share-product-btn') as HTMLElement;
      const rowRect = row.getBoundingClientRect();
      const backRect = back.getBoundingClientRect();
      const shareRect = share.getBoundingClientRect();
      const style = getComputedStyle(share);
      return {
        domOrder: Boolean(back.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING),
        sameRow: Math.abs(backRect.top - shareRect.top) < 2,
        shareRightAligned: Math.abs(rowRect.right - shareRect.right) < 2,
        shareHeight: shareRect.height,
        shareWidth: shareRect.width,
        rowWidth: rowRect.width,
        paddingLeft: Number.parseFloat(style.paddingLeft),
        paddingRight: Number.parseFloat(style.paddingRight),
        textContained: share.scrollWidth <= share.clientWidth,
        noPageOverflow:
          document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      };
    });

    expect(layout.domOrder).toBe(true);
    expect(layout.sameRow).toBe(true);
    expect(layout.shareRightAligned).toBe(true);
    expect(layout.shareHeight).toBeGreaterThanOrEqual(44);
    expect(layout.shareWidth).toBeLessThan(Math.min(220, layout.rowWidth * 0.5));
    expect(layout.paddingLeft).toBeGreaterThanOrEqual(16);
    expect(layout.paddingRight).toBeGreaterThanOrEqual(16);
    expect(layout.textContained).toBe(true);
    expect(layout.noPageOverflow).toBe(true);

    const actions = page.locator('.product-detail__actions');
    await expect(actions.locator(':scope > *')).toHaveCount(2);
    await expect(actions.locator(':scope > #add-to-cart-btn')).toHaveCount(1);
    await expect(actions.locator(':scope > a[href="/cart"]')).toHaveCount(1);
    await expect(actions.locator('#share-product-btn')).toHaveCount(0);
  }
});

test('replaces optimistic success when an authenticated cart sync is rejected', async ({
  page,
}) => {
  await mockProduct(page);
  await page.route('**/api/cart', async (route) => {
    await route.fulfill({ status: 409, contentType: 'application/json', body: '{}' });
  });
  await page.goto('/');
  await page.evaluate(() => {
    document.cookie = `m3d_user=${encodeURIComponent(JSON.stringify({ idRole: 2 }))}; path=/`;
    localStorage.removeItem('cart');
  });

  await page.goto('/product?id=1');
  const button = page.locator('#add-to-cart-btn');
  const status = page.locator('#cart-status');
  await expect(page.locator('#product-content')).toBeVisible();
  await button.click();
  await expect(status).toHaveText('Figura de prueba se agregó al carrito.');
  await expect(button).toBeDisabled();

  await expect(status).toHaveAttribute('role', 'alert');
  await expect(status).toHaveText('No se pudo sincronizar el carrito con el servidor.');
  await expect(button).toBeEnabled();
  await expect(button).toHaveText('Agregar al carrito');
  await page.waitForTimeout(2100);
  await expect(status).toHaveText('No se pudo sincronizar el carrito con el servidor.');
});

test('stores the rendered fallback image for placeholder and failed product images', async ({
  page,
}) => {
  await mockProduct(page);
  await page.goto('/product?id=1');
  await page.locator('#add-to-cart-btn').click();
  let image = await page.evaluate(() => JSON.parse(localStorage.getItem('cart') ?? '[]')[0]?.image);
  expect(image).toBe('/images/illustrations/Figura.svg');

  await page.unroute('**/api/product/1');
  await mockProduct(page, { image: 'broken.png' });
  await page.route('**/img/products/broken.png', async (route) => {
    await route.fulfill({ status: 404, body: '' });
  });
  await page.evaluate(() => localStorage.removeItem('cart'));
  await page.goto('/product?id=1');
  const detailImage = page.locator('#product-img');
  await expect(detailImage).toHaveAttribute('src', '/images/illustrations/Otras.svg');
  await expect(detailImage).toHaveAttribute('alt', 'Ilustración genérica para Figura de prueba');
  await page.locator('#add-to-cart-btn').click();

  image = await page.evaluate(() => JSON.parse(localStorage.getItem('cart') ?? '[]')[0]?.image);
  expect(image).toBe('/images/illustrations/Otras.svg');
});
