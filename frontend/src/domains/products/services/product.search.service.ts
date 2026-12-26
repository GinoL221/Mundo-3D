import { API_URL, apiFetch, readBackendSleepingInfo } from '../../../config';
import type { APIProduct, ProductSearchPage } from '../adapters/product.adapter';
import { resolveMaterialVisual } from '../materials';

// Storefront catalog grid uses 4 columns on wide desktop and 2 columns on
// tablet/mobile; 16-24 works cleanly, keeping 18 for API pagination parity.
export const CATALOG_PAGE_SIZE = 18;
export const CLIENT_FILTER_FETCH_SIZE = 50;

// Public, unauthenticated search endpoint (product-catalog-search spec) —
// no `withCredentials`, unlike order.service.ts's buyer-scoped calls.
export interface ProductSearchCriteria {
  search?: string;
  idCategory?: number;
  idFranchise?: number;
  material?: string;
  maxPrice?: number;
  page?: number;
  pageSize?: number;
}

export function applyClientCatalogFilters(
  products: readonly APIProduct[],
  criteria: Pick<ProductSearchCriteria, 'material' | 'maxPrice'>,
  page = 1,
  pageSize = CATALOG_PAGE_SIZE,
): ProductSearchPage {
  const targetMaterial = criteria.material?.trim()
    ? resolveMaterialVisual(criteria.material).key
    : null;
  const maxPrice =
    typeof criteria.maxPrice === 'number' &&
    Number.isFinite(criteria.maxPrice) &&
    criteria.maxPrice > 0
      ? criteria.maxPrice
      : null;

  const filtered = products.filter((product) => {
    if (targetMaterial && resolveMaterialVisual(product.material).key !== targetMaterial) {
      return false;
    }
    if (maxPrice !== null && product.price > maxPrice) {
      return false;
    }
    return true;
  });

  const total = filtered.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const safePage = totalPages === 0 ? 1 : Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;

  return {
    products: filtered.slice(offset, offset + pageSize),
    page: safePage,
    pageSize,
    total,
    totalPages,
  };
}

export type FetchProductSearchResult =
  | { ok: true; page: ProductSearchPage }
  | { ok: false; reason: 'network' | 'server' }
  | { ok: false; reason: 'sleeping'; wakeUrl: string | null };

/**
 * `GET /api/products/search` — builds a query string with only the
 * defined/non-empty criteria members, mirroring order.service.ts's
 * `fetchMyOrders`. Blank/whitespace-only `search` is trimmed away entirely
 * so a plain filter-only request never sends `search=`.
 *
 * Deliberately plain `fetch`, not `authFetch` (design.md D6, task 3.10):
 * this is the public, unauthenticated search endpoint noted above — it
 * sends no credentials and can never 401.
 */
export async function fetchProductSearch(
  criteria: ProductSearchCriteria,
): Promise<FetchProductSearchResult> {
  const params = new URLSearchParams();
  const trimmedSearch = criteria.search?.trim();
  if (trimmedSearch) params.set('search', trimmedSearch);
  if (criteria.idCategory !== undefined) params.set('idCategory', String(criteria.idCategory));
  if (criteria.idFranchise !== undefined) params.set('idFranchise', String(criteria.idFranchise));
  if (criteria.page !== undefined) params.set('page', String(criteria.page));
  if (criteria.pageSize !== undefined) params.set('pageSize', String(criteria.pageSize));
  const query = params.toString();

  let res: Response;
  try {
    res = await apiFetch(`${API_URL}/api/products/search${query ? `?${query}` : ''}`);
  } catch {
    return { ok: false, reason: 'network' };
  }

  if (!res.ok) {
    const sleeping = await readBackendSleepingInfo(res);
    if (sleeping) {
      return { ok: false, reason: 'sleeping', wakeUrl: sleeping.wakeUrl };
    }
    return { ok: false, reason: 'server' };
  }

  const page = (await res.json()) as ProductSearchPage;
  return { ok: true, page };
}

export interface FilterOption {
  id: number;
  name: string;
}

interface CategoryDTO {
  idCategory: number;
  nameCategory: string;
}

interface FranchiseDTO {
  idFranchise: number;
  nameFranchise: string;
}

/**
 * One `Promise.all` over the existing public `GET /categories` and
 * `GET /franchises` endpoints — no new backend work needed (design.md
 * "Dependencies"). Falls back to empty arrays on any failure so the grid
 * still renders with the dropdowns left empty rather than blocking the
 * whole page on a filter-options failure.
 *
 * Both calls are deliberately plain `fetch`, not `authFetch` (design.md D6,
 * task 3.10): both are public, no-credentials reads that cannot 401.
 */
export async function fetchFilterOptions(): Promise<{
  categories: FilterOption[];
  franchises: FilterOption[];
}> {
  try {
    const [categoriesRes, franchisesRes] = await Promise.all([
      apiFetch(`${API_URL}/api/categories`),
      apiFetch(`${API_URL}/api/franchises`),
    ]);

    if (!categoriesRes.ok || !franchisesRes.ok) {
      return { categories: [], franchises: [] };
    }

    const categoriesData = (await categoriesRes.json()) as CategoryDTO[];
    const franchisesData = (await franchisesRes.json()) as FranchiseDTO[];

    return {
      categories: categoriesData.map((c) => ({ id: c.idCategory, name: c.nameCategory })),
      franchises: franchisesData.map((f) => ({ id: f.idFranchise, name: f.nameFranchise })),
    };
  } catch {
    return { categories: [], franchises: [] };
  }
}
