import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const PUBLIC_PAGES = [
  'index',
  'products',
  'product',
  'encargos',
  'ayuda',
  'proyecto',
  'legal',
  'login',
  'register',
  'cart',
];

describe('page metadata', () => {
  it('gives every public page its own description of a useful length', () => {
    const descriptions = PUBLIC_PAGES.map(
      (page) =>
        /<Layout[^>]*\sdescription="([^"]+)"/.exec(read(`../pages/${page}.astro`))?.[1] ?? '',
    );
    for (const [index, description] of descriptions.entries()) {
      expect(description.length, PUBLIC_PAGES[index]).toBeGreaterThanOrEqual(50);
      expect(description.length, PUBLIC_PAGES[index]).toBeLessThanOrEqual(160);
    }
    expect(new Set(descriptions).size).toBe(PUBLIC_PAGES.length);
  });

  it('renders one description tag from the shared layout', () => {
    const layout = read('./Layout.astro');
    expect(layout.match(/<meta name="description"/g)).toHaveLength(1);
    expect(layout).toContain('<meta name="description" content={description} />');
  });

  it('serves crawler rules that keep the catalog and its API reachable', () => {
    const rules = read('../../public/robots.txt').trim().split('\n');
    expect(rules).toEqual(['User-agent: *', 'Disallow: /admin/']);
  });
});
