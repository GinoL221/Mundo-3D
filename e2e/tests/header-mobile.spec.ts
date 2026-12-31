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
    await expect(page.locator('#navbar-greeting')).toHaveText('Cuenta demo');
  }
}

for (const width of [320, 375, 412, 430]) {
  test(`keeps the signed-in header controls clear of the logo at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openHelp(page, true);
    const logo = (await page.locator('.home-header__logo').boundingBox())!;
    const search = (await page.locator('.home-header__search-mobile').boundingBox())!;
    expect(logo.width).toBeGreaterThanOrEqual(118);
    expect(logo.x + logo.width).toBeLessThanOrEqual(search.x);
    await expect(page.locator('#navbar-cart-trigger')).toBeVisible();
    await expect(page.locator('#navbar-avatar')).toBeHidden();
    await expect(page.locator('#theme-toggle')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  });
}

test('moves account and theme into the menu and restores desktop controls', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openHelp(page, true);
  const menu = page.locator('#home-primary-navigation');
  await page.locator('#home-menu-toggle').click();
  await expect(menu.locator('#navbar-avatar')).toBeVisible();
  const account = menu.getByRole('button', { name: 'Cuenta demo' });
  await expect(account).toBeFocused();
  await expect(menu.locator('#navbar-greeting')).toBeVisible();
  await account.click();
  for (const text of ['Mi perfil', 'Mis pedidos', 'Mis encargos', 'Cerrar sesión']) {
    await expect(menu.getByText(text, { exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(account).toBeFocused();
  await expect(account).toHaveAttribute('aria-expanded', 'false');
  const theme = menu.locator('#theme-toggle');
  await theme.click();
  await expect(theme).toHaveAttribute('title', 'Tema: claro');
  await page.keyboard.press('Escape');
  await expect(page.locator('#home-menu-toggle')).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('.home-header__utility #navbar-avatar')).toBeVisible();
  await expect(page.locator('.home-header__utility #theme-toggle')).toBeVisible();
  await expect(page.locator('#theme-toggle')).toHaveAttribute('title', 'Tema: claro');
});

test('keeps the full logo for visitors on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openHelp(page, false);
  await page.locator('#home-menu-toggle').click();
  await expect(page.getByRole('link', { name: 'Ingresar', exact: true })).toBeFocused();
  await expect(page.locator('#home-primary-navigation #theme-toggle')).toBeVisible();
  await expect(page.locator('#navbar-avatar')).toBeHidden();
  expect((await page.locator('.home-header__logo').boundingBox())!.width).toBeGreaterThanOrEqual(
    118,
  );
});
