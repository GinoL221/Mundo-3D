import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { homeProducts, installHomeProductFixtures } from '../fixtures/homeProducts.js';

const jsonHeaders = {
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
};

async function openHome(page: Page, width: number, height: number): Promise<void> {
  await installHomeProductFixtures(page);
  await page.setViewportSize({ width, height });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.home-product-card').first()).toBeVisible();
}

async function openNonHome(page: Page, width: number, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/proyecto', { waitUntil: 'domcontentloaded' });
}

function expectSharedShell(page: Page): Promise<void[]> {
  return Promise.all([
    expect(page.locator('body')).toHaveClass(/home-shell/),
    expect(page.locator('.home-header')).toBeVisible(),
    expect(page.locator('.home-footer')).toBeVisible(),
    expect(page.locator('#header-catalog-search')).toHaveAttribute('name', 'search'),
    expect(page.getByPlaceholder('Búsqueda próximamente')).toHaveCount(0),
    expect(page.locator('.navbar')).toHaveCount(0),
    expect(page.locator('.footer')).toHaveCount(0),
  ]);
}

test.describe('Home responsive remediation evidence', () => {
  test('renders 4 columns at 1024px and falls back to 2 columns at 860px and 600px with zero overflow', async ({
    page,
  }) => {
    await openHome(page, 1024, 800);

    const desktop = await page.locator('#home-product-grid').evaluate((grid) => ({
      columns: getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }));
    expect(desktop.columns).toBe(4);
    expect(desktop.overflow).toBe(false);

    for (const [width, minCardWidth] of [
      [860, 280],
      [600, 240],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      const metrics = await page.locator('#home-product-grid').evaluate((grid) => {
        const card = grid.querySelector<HTMLElement>('.home-product-card');
        return {
          columns: getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,
          cardWidth: card?.getBoundingClientRect().width ?? 0,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      expect(metrics.columns).toBe(2);
      expect(metrics.cardWidth).toBeGreaterThanOrEqual(minCardWidth);
      expect(metrics.overflow).toBe(false);
    }
  });

  test('uses the shared visual shell on a non-Home route at 1920px', async ({ page }) => {
    await openNonHome(page, 1920);
    await expectSharedShell(page);

    const widths = await page
      .locator('.home-header__inner, .ws-wrap, .home-footer__inner')
      .evaluateAll((containers) =>
        containers.map((container) => container.getBoundingClientRect().width),
      );
    expect(widths.length).toBeGreaterThanOrEqual(3);
    expect(widths.every((width) => width > 0 && width <= 1440)).toBe(true);

    const hasNoOverflow = await page
      .locator('html')
      .evaluate((element) => element.scrollWidth <= window.innerWidth);
    expect(hasNoOverflow).toBe(true);
  });

  test('uses the responsive shared shell on a non-Home route below 1024px', async ({ page }) => {
    await openNonHome(page, 800);
    await expectSharedShell(page);
    const hasNoOverflow = await page
      .locator('html')
      .evaluate((element) => element.scrollWidth <= window.innerWidth);
    expect(hasNoOverflow).toBe(true);
  });

  test('keeps the 1023/1024 navigation boundary in portrait orientation', async ({ page }) => {
    await openHome(page, 1023, 1024);
    await expect(page.locator('#home-menu-toggle')).toBeVisible();
    await expect(page.locator('#home-primary-navigation')).toBeHidden();

    await openHome(page, 1024, 1024);
    await expect(page.locator('#home-menu-toggle')).toBeHidden();
    await expect(page.locator('#home-primary-navigation')).toBeVisible();
  });

  test('observes the existing Home loading state before its product request settles', async ({
    page,
  }) => {
    let releaseProducts: (() => void) | undefined;
    const productsPending = new Promise<void>((resolve) => {
      releaseProducts = resolve;
    });

    await page.route('**/api/products/latest', (route) =>
      route.fulfill({ headers: jsonHeaders, body: JSON.stringify(homeProducts[0]) }),
    );
    await page.route('**/api/products', async (route) => {
      await productsPending;
      await route.fulfill({
        headers: jsonHeaders,
        body: JSON.stringify({ products: homeProducts }),
      });
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#home-loading-msg')).toBeVisible();

    releaseProducts?.();
    await expect(page.locator('#home-featured-grid .home-feat')).toHaveCount(2);
    await expect(page.locator('#home-product-grid .home-product-card')).toHaveCount(4);
  });

  test('keeps the hero cover, title, and primary CTA visible above the fold at 390x844', async ({
    page,
  }) => {
    await openHome(page, 390, 844);

    const metrics = await page.evaluate(() => {
      const hero = document.querySelector<HTMLElement>('.home-cover');
      const title = document.querySelector<HTMLElement>('#home-hero-title');
      const primaryCta = document.querySelector<HTMLElement>('#home-hero-primary-cta');
      const plate = document.querySelector<HTMLElement>('.home-plate');
      return {
        heroHeight: hero?.getBoundingClientRect().height ?? 0,
        titleTop: title?.getBoundingClientRect().top ?? Infinity,
        ctaTop: primaryCta?.getBoundingClientRect().top ?? Infinity,
        plateTop: plate?.getBoundingClientRect().top ?? Infinity,
      };
    });

    expect(metrics.heroHeight).toBeGreaterThan(0);
    expect(metrics.titleTop).toBeLessThan(844);
    expect(metrics.plateTop).toBeLessThan(844);
    expect(metrics.ctaTop).toBeLessThan(844);
  });

  test('documents 44px as a local product policy distinct from the WCAG AA minimum', async () => {
    const policy = await readFile(
      new URL(
        '../../openspec/changes/archive/2026-09-07-home-responsive-system/research.md',
        import.meta.url,
      ),
      'utf8',
    );

    expect(policy).toContain('24x24` CSS pixels is the SC 2.5.8 Level AA minimum');
    expect(policy).toContain('44x44` is the SC 2.5.5 Level AAA target');
    expect(policy).toContain('A local `44x44` policy is stricter guidance');
  });
});
