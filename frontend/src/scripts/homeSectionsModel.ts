import { isPlaceholderImage, type Product } from '../domains/products/adapters/product.adapter';
import {
  resolveMaterialVisual,
  STOREFRONT_MATERIALS,
  type MaterialVisualMeta,
} from '../domains/products/materials';
import type { FilterOption } from '../domains/products/services/product.search.service';

export const UNDER_BUDGET_THRESHOLD = 20000;

export interface HomeCategoryCard {
  id: number | null;
  name: string;
  count: number;
  photos: Product[];
  href: string;
}

export interface HomeMaterialShowcase {
  meta: MaterialVisualMeta;
  count: number;
  sample: Product | null;
  href: string;
}

export interface HomeFranchiseCard {
  id: number;
  name: string;
  count: number;
  thumbs: Product[];
  href: string;
}

export interface HomeSectionsData {
  totalCount: number;
  latestFeatured: Product[];
  latestCompact: Product[];
  categories: HomeCategoryCard[];
  materials: HomeMaterialShowcase[];
  franchises: HomeFranchiseCard[];
  underBudget: Product[];
}

export function formatShortSize(product: Product): string | null {
  if (!product.hasDimensions) return null;
  const parts = [product.height, product.width, product.depth].filter(
    (value) => value && value !== 'no definida' && value !== 'A consultar',
  );
  if (parts.length === 0) return null;
  return parts[0];
}

export function formatPieceCount(count: number): string {
  return count === 1 ? '1 pieza' : `${count} piezas`;
}

export function buildHomeSections(
  products: readonly Product[],
  featuredId: number | undefined,
  categoryOptions: readonly FilterOption[],
  franchiseOptions: readonly FilterOption[],
): HomeSectionsData {
  const candidates =
    products.length > 6 && featuredId != null
      ? products.filter((product) => product.id !== featuredId)
      : [...products];

  // Prioritize newest items first (highest IDs) for "Últimas incorporaciones"
  const sortedNewest = [...candidates].sort((a, b) => b.id - a.id);
  const latestFeatured = sortedNewest.slice(0, 2);
  const latestCompact = sortedNewest.slice(2, 6);

  // Category showcase
  const categoryNameById = new Map<number, string>(categoryOptions.map((c) => [c.id, c.name]));
  const categoryIdByName = new Map<string, number>(
    categoryOptions.map((c) => [c.name.trim().toLowerCase(), c.id]),
  );
  const byCategory = new Map<
    string,
    { id: number | null; name: string; items: Product[]; photos: Product[] }
  >();

  for (const product of products) {
    const resolvedId =
      product.idCategory ?? categoryIdByName.get(product.category.trim().toLowerCase()) ?? null;
    const name =
      (resolvedId != null ? categoryNameById.get(resolvedId) : undefined) ??
      (product.category.trim() || 'Otras');
    const key = resolvedId != null ? `id:${resolvedId}` : `name:${name.toLowerCase()}`;
    let entry = byCategory.get(key);
    if (!entry) {
      entry = { id: resolvedId, name, items: [], photos: [] };
      byCategory.set(key, entry);
    }
    entry.items.push(product);
    if (!isPlaceholderImage(product.image)) {
      entry.photos.push(product);
    }
  }

  const categories: HomeCategoryCard[] = [...byCategory.values()]
    .sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name, 'es'))
    .slice(0, 7)
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      count: entry.items.length,
      photos: entry.photos.slice(0, 4),
      href: entry.id != null ? `/products?idCategory=${entry.id}` : '/products',
    }));

  // Material showcase (always in canonical order: PLA, Resina, PETG, Flex)
  const materials: HomeMaterialShowcase[] = STOREFRONT_MATERIALS.map((meta) => {
    const matching = products.filter((p) => resolveMaterialVisual(p.material).key === meta.key);
    const withPhoto = matching.filter((p) => !isPlaceholderImage(p.image));
    const sample =
      withPhoto.find((p) => p.id !== featuredId) ?? withPhoto[0] ?? matching[0] ?? null;
    return {
      meta,
      count: matching.length,
      sample,
      href: `/products?material=${encodeURIComponent(meta.label)}`,
    };
  });

  // Franchise showcase
  const franchiseById = new Map<number, { name: string; items: Product[]; photos: Product[] }>();
  for (const opt of franchiseOptions) {
    franchiseById.set(opt.id, { name: opt.name, items: [], photos: [] });
  }
  for (const product of products) {
    if (product.idFranchise == null) continue;
    const entry = franchiseById.get(product.idFranchise);
    if (!entry) continue;
    entry.items.push(product);
    if (!isPlaceholderImage(product.image)) {
      entry.photos.push(product);
    }
  }

  const franchises: HomeFranchiseCard[] = [...franchiseById.entries()]
    .filter(([, entry]) => entry.items.length > 0)
    .sort(([, a], [, b]) => b.items.length - a.items.length || a.name.localeCompare(b.name, 'es'))
    .slice(0, 8)
    .map(([id, entry]) => ({
      id,
      name: entry.name,
      count: entry.items.length,
      thumbs: entry.photos.slice(0, 2),
      href: `/products?idFranchise=${id}`,
    }));

  // Affordable pieces (under threshold)
  const underBudget = products
    .filter((product) => product.price > 0 && product.price <= UNDER_BUDGET_THRESHOLD)
    .sort((a, b) => a.price - b.price || b.id - a.id)
    .slice(0, 6);

  return {
    totalCount: products.length,
    latestFeatured,
    latestCompact,
    categories,
    materials,
    franchises,
    underBudget,
  };
}
