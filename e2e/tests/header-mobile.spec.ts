import { expect, test, type Page } from '@playwright/test';

async function openHelp(page: Page, demo: boolean): Promise<void> {
  const lease = { absoluteExpiresAt: new Date(Date.now() + 45 * 60 * 1000).toISOString() };
  const user = { idUser: 1, firstName: 'Demo', lastName: 'Buyer', email: '' };
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/demo/status') return route.fulfill({ json: { enabled: true } });
    if (pathname === '/api/demo/session') {
      return demo
        ? route.fulfill({ json: { active: true, role: 'USER', user, lease } })
        : route.fulfill({ status: 401, json: {} });
    }
    if (pathname === '/api/demo/cart') return route.fulfill({ json: { items: [], total: 0 } });
    return route.fulfill({ status: 401, json: {} });
  });
  await page.goto('/ayuda');
  if (demo) {
    const { origin } = new URL(page.url());
    await page.context().addCookies([{ name: 'm3d_demo_csrf', value: 'demo.sig', url: origin }]);
    await page.reload();
    await expect(page.locator('#navbar-avatar')).toBeVisible();
  }
}

for (const width of [320, 375, 412, 430]) {
  test(`keeps the signed-in header controls clear of the logo at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openHelp(page, true);
    const logo = (await page.locator('.home-header__logo').boundingBox())!;
    const search = (await page.locator('.home-header__search-mobile').boundingBox())!;
    expect(logo.x + logo.width).toBeLessThanOrEqual(search.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('keeps the full logo for visitors on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openHelp(page, false);
  expect((await page.locator('.home-header__logo').boundingBox())!.width).toBeGreaterThanOrEqual(118);
});
