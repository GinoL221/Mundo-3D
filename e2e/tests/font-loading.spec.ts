import { createHash } from 'node:crypto';
import { expect, test, type Browser } from '@playwright/test';

const fontAssets = [
  {
    path: '/fonts/chivo/chivo-latin.woff2',
    sha256: '499c79a165e69a65cd2e1823c1a1ae822d7d5a09d2b10b5a8b831fdb15f2ff45',
  },
  {
    path: '/fonts/chivo/chivo-latin-ext.woff2',
    sha256: '737fd7c57fc4dd52cf5738f1c0a6726a54c5860dfbc0560bce72299b8dda32e5',
  },
] as const;

const fontWeights = [400, 500, 600, 700, 900] as const;

const spanishSample = 'Mundo 3D: comisión, diseño, niño, €';
const frontendOrigin = `http://localhost:${process.env.M3D_E2E_FRONTEND_PORT}`;

async function blockGoogleFonts(browser: Browser) {
  const context = await browser.newContext();
  const attemptedFonts: string[] = [];
  await context.route(/^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//, async (route) => {
    attemptedFonts.push(route.request().url());
    await route.abort();
  });
  return { context, attemptedFonts };
}

test.describe('self-hosted Chivo', () => {
  test('loads local latin subsets and all incumbent weights without Google Fonts', async ({ browser }) => {
    const { context, attemptedFonts } = await blockGoogleFonts(browser);
    const page = await context.newPage();
    try {
      await page.goto(`${frontendOrigin}/`, { waitUntil: 'domcontentloaded' });
      const loaded = await page.evaluate(
        async ({ sample, weights }) => {
          await document.fonts.ready;
          const results = await Promise.all(
            weights.map(async (weight) => {
              const faces = await document.fonts.load(`${weight} 16px "Chivo"`, sample);
              return { weight, faces: faces.map((face) => ({ family: face.family, status: face.status })) };
            }),
          );
          return results;
        },
        { sample: spanishSample, weights: [...fontWeights] },
      );

      expect(attemptedFonts).toEqual([]);
      for (const entry of loaded) {
        expect(entry.faces.length, `weight ${entry.weight} should resolve to a real face`).toBeGreaterThan(0);
        expect(entry.faces.every((face) => face.status === 'loaded')).toBe(true);
      }

      for (const asset of fontAssets) {
        const response = await page.request.get(`${frontendOrigin}${asset.path}`);
        expect(response.ok()).toBe(true);
        expect(response.headers()['content-type']).toMatch(/font\/woff2/i);
        const bytes = await response.body();
        expect(bytes.subarray(0, 4).toString('ascii')).toBe('wOF2');
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256);
      }
    } finally {
      await context.close();
    }
  });

  test('rejects local font loading when local font requests fail instead of accepting fallback', async ({ browser }) => {
    const { context, attemptedFonts } = await blockGoogleFonts(browser);
    await context.route('**/fonts/chivo/*.woff2', (route) => route.abort());
    const page = await context.newPage();
    try {
      await page.goto(`${frontendOrigin}/`, { waitUntil: 'domcontentloaded' });
      const result = await page.evaluate(
        async ({ sample, weights }) => {
          const outcomes = await Promise.all(
            weights.map(async (weight) => {
              try {
                const faces = await document.fonts.load(`${weight} 16px "Chivo"`, sample);
                return { rejected: false, count: faces.length };
              } catch {
                return { rejected: true, count: 0 };
              }
            }),
          );
          return outcomes;
        },
        { sample: spanishSample, weights: [...fontWeights] },
      );

      expect(attemptedFonts).toEqual([]);
      expect(result.every((outcome) => outcome.rejected)).toBe(true);
    } finally {
      await context.close();
    }
  });
});
