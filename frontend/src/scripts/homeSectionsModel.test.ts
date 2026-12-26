import { describe, expect, it } from 'vitest';
import { adaptAPIProduct } from '../domains/products/adapters/product.adapter';
import { buildHomeSections, formatPieceCount, formatShortSize } from './homeSectionsModel';

function sampleProduct(id: number, overrides: Record<string, unknown> = {}) {
  return adaptAPIProduct({
    idProduct: id,
    nameProduct: `Pieza ${id}`,
    price: 15000,
    descriptionProduct: `Desc ${id}`,
    image: `pieza-${id}.jpg`,
    idCategory: 1,
    idFranchise: 10,
    category: 'Figuras',
    material: 'PLA',
    height: 18,
    width: 12,
    depth: 10,
    finish: 'Pintado a mano',
    productionTime: 4,
    stock: 3,
    ...overrides,
  });
}

describe('homeSectionsModel', () => {
  it('splits latest incorporations into 2 featured + 4 compact excluding the hero piece when > 6 products exist', () => {
    const products = Array.from({ length: 8 }, (_, idx) =>
      sampleProduct(idx + 1, {
        price: (idx + 1) * 5000,
        material: idx === 0 ? 'Resina' : idx === 1 ? 'PETG' : idx === 2 ? 'Flex' : 'PLA',
      }),
    );

    const data = buildHomeSections(
      products,
      8,
      [{ id: 1, name: 'Figuras' }],
      [{ id: 10, name: 'Marvel' }],
    );

    expect(data.totalCount).toBe(8);
    expect(data.latestFeatured.map((p) => p.id)).toEqual([7, 6]);
    expect(data.latestCompact.map((p) => p.id)).toEqual([5, 4, 3, 2]);
    expect(data.materials.map((m) => [m.meta.label, m.count])).toEqual([
      ['PLA', 5],
      ['Resina', 1],
      ['PETG', 1],
      ['Flex', 1],
    ]);
    expect(data.categories[0]).toMatchObject({
      id: 1,
      name: 'Figuras',
      count: 8,
      href: '/products?idCategory=1',
    });
    expect(data.franchises[0]).toMatchObject({
      id: 10,
      name: 'Marvel',
      count: 8,
      href: '/products?idFranchise=10',
    });
    expect(data.underBudget.map((p) => p.id)).toEqual([1, 2, 3, 4]);
  });

  it('formats piece counts and short sizes cleanly', () => {
    expect(formatPieceCount(1)).toBe('1 pieza');
    expect(formatPieceCount(15)).toBe('15 piezas');
    expect(formatShortSize(sampleProduct(1, { height: 22 }))).toBe('22 cm');
    expect(
      formatShortSize(sampleProduct(1, { height: null, width: null, depth: null })),
    ).toBeNull();
  });
});
