import { test, expect, type Page } from '@playwright/test';

// Shared by the hydration-trigger and bounded-race test groups below — each
// needs a fresh, real account (not a shared fixture) since they manipulate
// login/logout and network timing directly.
async function registerFreshUser(
  page: Page,
  label: string,
): Promise<{ email: string; password: string }> {
  const email = `${label}_${Date.now()}@example.com`;
  const password = 'Password123!';

  await page.goto('/register');
  await page.fill('#firstName', label);
  await page.fill('#lastName', 'Test');
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.fill('#confirmPassword', password);
  await page.setInputFiles('#image', {
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from('fake image content'),
  });
  await page.click('#register-btn');
  await expect(page).toHaveURL('/');

  return { email, password };
}

async function waitForLoginHandler(page: Page): Promise<void> {
  await page.locator('#login-form').evaluate(async (form: HTMLFormElement) => {
    const error = form.querySelector<HTMLElement>('#login-error');
    const expectedError = 'Por favor completá todos los campos.';
    const preventNativeNavigation = (event: Event): void => event.preventDefault();
    form.addEventListener('submit', preventNativeNavigation, { capture: true });
    try {
      while (error?.textContent?.trim() !== expectedError) {
        form.requestSubmit();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      form.removeEventListener('submit', preventNativeNavigation, { capture: true });
    }
  });
  await expect(page.locator('#login-error')).toHaveText('Por favor completá todos los campos.');
}

test.describe('Cart E2E Tests - Guest Flow', () => {
  // Clear localStorage cart before each guest test
  test.beforeEach(async ({ page }) => {
    page.on('console', (msg) => console.log(`[Browser Console] ${msg.type()}: ${msg.text()}`));
    await page.goto('/');
    await page.evaluate(() => localStorage.removeItem('cart'));
  });

  test('Empty Cart State', async ({ page }) => {
    await page.goto('/cart');

    const emptyState = page.locator('#cart-items-container .ui-state--empty.ui-state--open');
    await expect(emptyState).toBeVisible();
    await expect(emptyState.locator('img')).toHaveCount(0);
    await expect(emptyState.getByRole('link', { name: 'Ver catálogo' })).toHaveAttribute(
      'href',
      '/products',
    );
    await expect(page.locator('#cart-summary')).toBeHidden();
  });

  test('Add Product to Cart as Guest', async ({ page }) => {
    // Navigate to product 1 details page
    await page.goto('/product?id=1');
    await expect(page.locator('#product-name')).not.toBeEmpty();

    // Click Add to Cart
    await page.click('#add-to-cart-btn');

    // Verify localStorage has the item
    const cart = await page.evaluate(() => {
      const raw = localStorage.getItem('cart');
      return raw ? JSON.parse(raw) : [];
    });
    expect(cart).toHaveLength(1);
    expect(cart[0].productId).toBe(1);
  });

  test('Header Badge Updates', async ({ page }) => {
    // Add product 1 to cart
    await page.goto('/product?id=1');
    await page.click('#add-to-cart-btn');

    const badge = page.locator('#navbar-cart-badge');
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('1');

    // Add product 2 to cart
    await page.goto('/product?id=2');
    await page.click('#add-to-cart-btn');
    await expect(badge).toHaveText('2');
  });

  test('Persisting Items inside Cart View', async ({ page }) => {
    await page.goto('/product?id=1');
    await page.click('#add-to-cart-btn');
    await page.goto('/product?id=2');
    await page.click('#add-to-cart-btn');
    await page.goto('/cart');

    const items = page.locator('.cart__item');
    await expect(items).toHaveCount(2);
    await expect(page.getByRole('heading', { level: 1, name: 'Tu carrito' })).toBeVisible();
    await expect(page.locator('main.ws-page.cart-page')).toBeVisible();
    await expect(page.locator('main.ws-page.cart-page .cart')).toBeVisible();
    await expect(page.locator('#cart-items-container')).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByText(/Env[ií]o:/)).toHaveCount(0);

    const firstItem = items.first();
    const productName = (await firstItem.locator('.cart__item-name').textContent())?.trim() ?? '';
    await expect(firstItem.locator('.cart__item-name a')).toHaveAttribute('href', '/product?id=1');
    await expect(firstItem.locator('.cart__item-remove')).toHaveAccessibleName(
      `Eliminar ${productName} del carrito`,
    );
    await expect(page.locator('#cart-count')).toHaveText('2 piezas');
    await expect(page.locator('.cart__btn-checkout')).toHaveText('Iniciá sesión para finalizar');

    await firstItem.locator('.cart__quantity-increase').click();
    await expect(page.locator('#cart-count')).toHaveText('3 piezas');

    const image = firstItem.locator('.cart__item-image');
    await image.evaluate((element) => {
      const img = element as HTMLImageElement;
      img.src = '/images/does-not-exist.png';
      img.dispatchEvent(new Event('error'));
    });
    await expect(image).toHaveAttribute('src', '/images/illustrations/Otras.svg');

    const totalText = await page.locator('#cart-total').textContent();
    const normalizedTotal = (totalText ?? '')
      .replace(/\./g, '')
      .replace(',', '.')
      .replace(/[^0-9.]/g, '');
    expect(Number.parseFloat(normalizedTotal)).toBeGreaterThan(0);
  });

  test('Update Item Quantity in Cart', async ({ page }) => {
    // Add product 1 twice from the product page (the UI has no dedicated
    // quantity control — re-adding the same product is how quantity is
    // increased, per CartService.addToCart's increment-on-existing logic)
    await page.goto('/product?id=1');
    await page.click('#add-to-cart-btn');
    await page.click('#add-to-cart-btn');

    const badge = page.locator('#navbar-cart-badge');
    await expect(badge).toHaveText('1');

    const cart = await page.evaluate(() => {
      const raw = localStorage.getItem('cart');
      return raw ? JSON.parse(raw) : [];
    });
    expect(cart).toHaveLength(1);
    expect(cart[0].quantity).toBe(2);

    // Go to cart page and verify the rendered quantity and subtotal
    await page.goto('/cart');
    const items = page.locator('.cart__item');
    await expect(items).toHaveCount(1);

    const qtyEl = items.first().locator('.cart__item-qty');
    await expect(qtyEl).toHaveText('2');

    const parseEsArPrice = (value: string | null): number =>
      Number.parseFloat(
        (value ?? '')
          .replace(/\./g, '')
          .replace(',', '.')
          .replace(/[^0-9.]/g, ''),
      );
    const unitPrice = parseEsArPrice(
      await items.first().locator('.cart__item-price').textContent(),
    );
    const subtotal = parseEsArPrice(
      await items.first().locator('.cart__item-subtotal').textContent(),
    );
    expect(subtotal).toBeCloseTo(unitPrice * 2, 2);
  });

  test('Remove Item from Cart', async ({ page }) => {
    // Add product 1 and product 2
    await page.goto('/product?id=1');
    await page.click('#add-to-cart-btn');

    await page.goto('/product?id=2');
    await page.click('#add-to-cart-btn');

    await page.goto('/cart');
    await expect(page.locator('.cart__item')).toHaveCount(2);

    // Remove the first rendered item
    await page.locator('.cart__item').first().locator('.cart__item-remove').click();

    // One item remains, both in the DOM and in localStorage
    await expect(page.locator('.cart__item')).toHaveCount(1);

    const cart = await page.evaluate(() => {
      const raw = localStorage.getItem('cart');
      return raw ? JSON.parse(raw) : [];
    });
    expect(cart).toHaveLength(1);
    expect(cart[0].productId).toBe(2);

    const badge = page.locator('#navbar-cart-badge');
    await expect(badge).toHaveText('1');
  });

  test('Checkout Navigation Guest Redirect', async ({ page }) => {
    // Add product 1
    await page.goto('/product?id=1');
    await page.click('#add-to-cart-btn');

    // Go to cart page and proceed to checkout
    await page.goto('/cart');
    await page.click('.cart__btn-checkout');

    // Verify redirect to login
    await expect(page).toHaveURL('/login');
  });
});

test.describe('Cart E2E Tests - Authenticated Flow', () => {
  test.beforeEach(async ({ page }) => {
    page.on('console', (msg) => console.log(`[Browser Console] ${msg.type()}: ${msg.text()}`));
    await page.goto('/');
    await page.evaluate(() => localStorage.removeItem('cart'));
  });

  test('Checkout Navigation Authenticated Success', async ({ page }) => {
    // Global setup resets the database, so create a valid session instead of
    // relying on the persisted storage state from a previous database state.
    await registerFreshUser(page, 'Checkout');
    await page.evaluate(() => localStorage.removeItem('cart'));

    // Add product 1. Wait for the product fetch to resolve (which is what
    // attaches the click listener to #add-to-cart-btn) before clicking —
    // the button exists in the static markup immediately, but clicking it
    // before hydration finishes is a no-op and silently leaves the cart
    // empty, which was causing this test to flake.
    await page.goto('/product?id=1');
    await expect(page.locator('#product-name')).not.toBeEmpty();
    const addToCartPut = page.waitForResponse(
      (res) => res.url().includes('/api/cart') && res.request().method() === 'PUT',
    );
    await page.click('#add-to-cart-btn');
    await expect(async () => {
      const cart = await page.evaluate(() => localStorage.getItem('cart'));
      expect(cart).toContain('"productId":1');
    }).toPass();
    // Cart-page hydration now reads server state (cart-authority), so the
    // add must actually land server-side before navigating away — Astro has
    // no ClientRouter, so navigation is a full page load that resets
    // cartSync.ts's module state, and the pagehide-triggered flush racing
    // the cart page's GET is a real, accepted, client-unsolvable race
    // (design.md) if this PUT hasn't landed yet.
    const addToCartPutResponse = await addToCartPut;
    expect(addToCartPutResponse.ok()).toBeTruthy();

    // Go to cart page and click checkout
    await page.goto('/cart');
    await expect(page.locator('.cart__item')).toHaveCount(1);

    // Checkout is now a real POST /api/orders — no dialog, redirects to the
    // order-detail page (order-checkout spec, "CartService.checkout() becomes
    // genuinely async").
    await page.click('.cart__btn-checkout');
    await expect(page).toHaveURL(/\/order\?id=\d+/);

    // Verify cart was cleared
    const cart = await page.evaluate(() => {
      const raw = localStorage.getItem('cart');
      return raw ? JSON.parse(raw) : [];
    });
    expect(cart).toHaveLength(0);
  });
});

test.describe('Cart E2E Tests - Guest-to-Account Merge on Login', () => {
  test.beforeEach(({ page }) => {
    page.on('console', (msg) => console.log(`[Browser Console] ${msg.type()}: ${msg.text()}`));
  });

  test('Guest cart merges with an existing account cart item on login', async ({ page }) => {
    const email = `merge_${Date.now()}@example.com`;
    const password = 'Password123!';

    // Register a fresh account (auto-logs in) so this test doesn't depend
    // on any other test's account state.
    await page.goto('/register');
    await page.fill('#firstName', 'Merge');
    await page.fill('#lastName', 'Test');
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.fill('#confirmPassword', password);
    await page.setInputFiles('#image', {
      name: 'avatar.png',
      mimeType: 'image/png',
      buffer: Buffer.from('fake image content'),
    });
    await page.click('#register-btn');
    await expect(page).toHaveURL('/');

    // While still logged in, add product 2 — a real, server-synced item —
    // to the account's cart. This is the merge target already living on the
    // server before the guest ever logs in.
    await page.goto('/product?id=2');
    await expect(page.locator('#product-name')).not.toBeEmpty();
    const accountCartPut = page.waitForResponse(
      (res) => res.url().includes('/api/cart') && res.request().method() === 'PUT',
    );
    await page.click('#add-to-cart-btn');
    await accountCartPut;

    // Log out and clear the local cart, so product 2 now lives only
    // server-side, tied to the account.
    await page.locator('#navbar-user-menu-trigger').click();
    await expect(page.locator('#navbar-user-menu')).toBeVisible();
    await page.locator('#navbar-logout').click();
    await expect(page).toHaveURL('/login');
    await page.evaluate(() => localStorage.removeItem('cart'));

    // Add a DIFFERENT product to the cart as a guest (no session).
    await page.goto('/product?id=1');
    await expect(page.locator('#product-name')).not.toBeEmpty();
    await page.click('#add-to-cart-btn');
    await expect(async () => {
      const cart = await page.evaluate(() => localStorage.getItem('cart'));
      expect(cart).toContain('"productId":1');
    }).toPass();

    // Log back in with the same account. This is the guest-to-account merge
    // trigger (cart-hydration spec: "Guest-to-Account Cart Merge on Login").
    await page.goto('/login');
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.click('#login-btn');
    await expect(page).toHaveURL('/');

    // The union of the guest's local item (product 1) and the account's
    // pre-existing server item (product 2) must both render on the cart
    // page — the core regression this change fixes. Without the merge, the
    // guest-to-server GET would silently drop one side of the union.
    await page.goto('/cart');
    await expect(page.locator('.cart__item')).toHaveCount(2);
  });

  test('Guest cart merges into the new account server cart on registration', async ({ page }) => {
    const email = `merge_reg_${Date.now()}@example.com`;
    const password = 'Password123!';

    // Start as a guest with a clean local cart and add product 1.
    await page.goto('/');
    await page.evaluate(() => localStorage.removeItem('cart'));

    await page.goto('/product?id=1');
    await expect(page.locator('#product-name')).not.toBeEmpty();
    await page.click('#add-to-cart-btn');
    await expect(page.locator('#navbar-cart-badge')).toHaveText('1');
    await expect(async () => {
      const cart = await page.evaluate(() => localStorage.getItem('cart'));
      expect(cart).toContain('"productId":1');
    }).toPass();

    // Register a fresh account without a profile image.
    await page.goto('/register');
    await page.fill('#firstName', 'RegMerge');
    await page.fill('#lastName', 'Test');
    await page.fill('#email', email);
    await page.fill('#password', password);
    await page.fill('#confirmPassword', password);

    await page.click('#register-btn');
    await expect(page).toHaveURL('/');

    // Clear localStorage cart so /cart must hydrate from the server — proving
    // the guest item persisted to the new account's server cart.
    await page.evaluate(() => localStorage.removeItem('cart'));
    await page.goto('/cart');
    await expect(page.locator('.cart__item')).toHaveCount(1);
    await expect(page.locator('.cart__item').first().locator('.cart__item-name a')).toHaveAttribute(
      'href',
      '/product?id=1',
    );
  });
});

test.describe('Cart E2E Tests - Login Redirect Bounded Race', () => {
  test('redirect still fires when GET /api/cart never resolves (design.md: HYDRATION_REDIRECT_TIMEOUT_MS = 1500)', async ({
    page,
  }) => {
    // Register (auto-logs in), then log out so the next login goes through
    // LoginForm.astro's real submit handler.
    const { email, password } = await registerFreshUser(page, 'Stall');
    await page.locator('#navbar-user-menu-trigger').click();
    await page.locator('#navbar-logout').click();
    await expect(page).toHaveURL('/login');
    await waitForLoginHandler(page);

    // A GET /api/cart that never resolves is the worst case the bounded
    // race exists for. Only GET is intercepted — the login POST itself, and
    // any incidental PUT, are unaffected.
    await page.route('**/api/cart', async (route) => {
      if (route.request().method() === 'GET') {
        await new Promise(() => {}); // never resolves
      } else {
        await route.continue();
      }
    });

    await page.fill('#email', email);
    await page.fill('#password', password);

    const cartGetStarted = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        request.method() === 'GET' &&
        url.pathname === '/api/cart' &&
        request.frame() === page.mainFrame()
      );
    }).then(() => performance.now());
    const homeNavigationStarted = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        url.pathname === '/'
      );
    }).then(() => performance.now());

    await page.click('#login-btn');
    const [cartGetStartedAt, homeNavigationStartedAt] = await Promise.all([
      cartGetStarted,
      homeNavigationStarted,
      page.waitForURL('/', { timeout: 4000 }),
    ]).then(([cartStarted, homeStarted]) => [cartStarted, homeStarted]);
    const elapsedMs = homeNavigationStartedAt - cartGetStartedAt;

    // Measure only the interval from the actual hydration GET to the
    // redirect navigation request; field entry, login, and document loading
    // are outside this contract.
    expect(elapsedMs).toBeGreaterThanOrEqual(1400);
    expect(elapsedMs).toBeLessThan(3500);
  });

  test('redirect proceeds quickly when GET /api/cart fails fast, without waiting out the timeout', async ({
    page,
  }) => {
    const { email, password } = await registerFreshUser(page, 'FastFail');
    await page.locator('#navbar-user-menu-trigger').click();
    await page.locator('#navbar-logout').click();
    await expect(page).toHaveURL('/login');
    await waitForLoginHandler(page);

    // Unlike the stall test above (GET never resolves), this GET resolves
    // immediately with a server error — hydrateFromServer() should settle
    // on its own well before the 1500ms cap, so the redirect must not wait
    // for the remainder of the timeout (cart-hydration spec: "Failing GET
    // on login still redirects").
    await page.route('**/api/cart', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ status: 500, body: '{}' });
      } else {
        await route.continue();
      }
    });

    // Prevent native form navigation while polling an empty submission. The
    // validation error appears only after the bundled submit handler is installed.
    await page.locator('#login-form').evaluate((form: HTMLFormElement) => {
      form.addEventListener('submit', (event) => event.preventDefault(), { capture: true });
    });
    await expect
      .poll(async () => {
        await page.locator('#login-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
        return page.locator('#login-error').textContent();
      })
      .toBe('Por favor completá todos los campos.');

    await page.fill('#email', email);
    await page.fill('#password', password);

    const cartFailureObserved = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.status() === 500 &&
        response.request().method() === 'GET' &&
        url.pathname === '/api/cart' &&
        response.request().frame() === page.mainFrame()
      );
    }).then(() => performance.now());
    const homeNavigationStarted = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame() &&
        url.pathname === '/'
      );
    }).then(() => performance.now());

    await page.click('#login-btn');
    const [cartFailureObservedAt, homeNavigationStartedAt] = await Promise.all([
      cartFailureObserved,
      homeNavigationStarted,
      page.waitForURL('/', { timeout: 4000 }),
    ]).then(([failureAt, navigationAt]) => [failureAt, navigationAt]);
    const elapsedMs = homeNavigationStartedAt - cartFailureObservedAt;

    // Well under the unchanged 1500ms cap: measure only from observing the
    // failed hydration response to the redirect navigation request.
    expect(elapsedMs).toBeLessThan(1000);
  });
});

test.describe('Cart E2E Tests - Hydration Trigger Scope', () => {
  test('cart-page load renders a server-only item even with a stale/empty local cart', async ({
    page,
  }) => {
    await registerFreshUser(page, 'CartTrig');

    // Add a real, server-synced item while logged in.
    await page.goto('/product?id=1');
    await expect(page.locator('#product-name')).not.toBeEmpty();
    const put = page.waitForResponse(
      (r) => r.url().includes('/api/cart') && r.request().method() === 'PUT',
    );
    await page.click('#add-to-cart-btn');
    await put;

    // Simulate a second device/fresh session for the same account: the
    // local cart is empty, so only server-side hydration can produce the
    // item (cart-hydration spec: "Cart-page load triggers hydration"). If
    // the hydration call were ever deleted, this would render nothing.
    await page.evaluate(() => localStorage.removeItem('cart'));
    await page.goto('/cart');
    await expect(page.locator('.cart__item')).toHaveCount(1);
  });

  test('navigating to a non-cart page never issues GET /api/cart', async ({ page }) => {
    await registerFreshUser(page, 'NoTrigger');

    const cartGetRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/cart') && req.method() === 'GET')
        cartGetRequests.push(req.url());
    });

    // Home and product pages both call CartService.loadCartFromStorage()
    // (localStorage only) — neither is one of hydration's two triggers
    // (login, cart-page load), so neither should ever call GET /api/cart.
    await page.goto('/');
    await page.goto('/product?id=1');
    await expect(page.locator('#product-name')).not.toBeEmpty();

    expect(cartGetRequests).toHaveLength(0);
  });

  test('a price change since adding the item renders one notice per drifted item', async ({
    page,
  }) => {
    await registerFreshUser(page, 'PriceDrift');

    // Two real, server-synced items with their real current prices.
    await page.goto('/product?id=1');
    await expect(page.locator('#product-name')).not.toBeEmpty();
    let put = page.waitForResponse(
      (r) => r.url().includes('/api/cart') && r.request().method() === 'PUT',
    );
    await page.click('#add-to-cart-btn');
    await put;

    await page.goto('/product?id=2');
    await expect(page.locator('#product-name')).not.toBeEmpty();
    put = page.waitForResponse(
      (r) => r.url().includes('/api/cart') && r.request().method() === 'PUT',
    );
    await page.click('#add-to-cart-btn');
    await put;

    // Fake a price drift on both locally-cached items — hydration compares
    // this against the server's actual current price for each product.
    await page.evaluate(() => {
      const items = JSON.parse(localStorage.getItem('cart') ?? '[]');
      for (const item of items) item.unitPrice += 100;
      localStorage.setItem('cart', JSON.stringify(items));
    });

    await page.goto('/cart');
    await expect(page.locator('#cart-price-drift .alert__text')).toHaveCount(2);
  });
});
