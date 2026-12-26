export interface APIProduct {
  idProduct: number;
  nameProduct: string;
  price: number;
  descriptionProduct: string | null;
  image: string | null;
  idCategory?: number | null;
  idFranchise?: number | null;
  category?: string;
  material?: string | null;
  height?: number | null;
  width?: number | null;
  depth?: number | null;
  finish?: string | null;
  productionTime?: number | null;
  stock?: number;
}

export interface Product {
  id: number;
  name: string;
  price: number;
  description: string;
  image: string;
  idCategory?: number;
  idFranchise?: number;
  category: string;
  material: string;
  height: string;
  width: string;
  depth: string;
  hasDimensions: boolean;
  finish: string;
  productionTime: string;
  stock?: number | null;
}

export const CATEGORY_IMAGES: Record<string, string> = {
  Figura: 'Figura',
  Busto: 'Busto',
  Llavero: 'Llavero',
  Máscara: 'Mascara',
  Otras: 'Otras',
};

export function getCategoryImg(categoryName: string): string {
  return CATEGORY_IMAGES[categoryName] || 'Otras';
}

export function isPlaceholderImage(imageFilename: string | null | undefined): boolean {
  return (
    !imageFilename ||
    imageFilename === 'productoSinImagen.png' ||
    imageFilename === 'productoSinImagen.svg'
  );
}

function formatDimensions(
  height?: number | null,
  width?: number | null,
  depth?: number | null,
): { height: string; width: string; depth: string; hasDimensions: boolean } {
  const hasAnyDimension = height != null || width != null || depth != null;

  if (!hasAnyDimension) {
    return {
      height: 'A consultar',
      width: 'A consultar',
      depth: 'A consultar',
      hasDimensions: false,
    };
  }

  return {
    height: height != null ? `${height} cm` : 'no definida',
    width: width != null ? `${width} cm` : 'no definida',
    depth: depth != null ? `${depth} cm` : 'no definida',
    hasDimensions: true,
  };
}

export function adaptAPIProduct(apiProduct: APIProduct): Product {
  const dimensions = formatDimensions(apiProduct.height, apiProduct.width, apiProduct.depth);

  return {
    id: apiProduct.idProduct,
    name: apiProduct.nameProduct,
    price: apiProduct.price,
    description: apiProduct.descriptionProduct || '',
    image: apiProduct.image || '',
    ...(typeof apiProduct.idCategory === 'number' && Number.isFinite(apiProduct.idCategory)
      ? { idCategory: apiProduct.idCategory }
      : {}),
    ...(typeof apiProduct.idFranchise === 'number' && Number.isFinite(apiProduct.idFranchise)
      ? { idFranchise: apiProduct.idFranchise }
      : {}),
    category: apiProduct.category || 'Otras',
    material: apiProduct.material || 'A consultar',
    height: dimensions.height,
    width: dimensions.width,
    depth: dimensions.depth,
    hasDimensions: dimensions.hasDimensions,
    finish: apiProduct.finish || 'A consultar',
    productionTime: apiProduct.productionTime ? `${apiProduct.productionTime} días` : 'A consultar',
    ...(typeof apiProduct.stock === 'number' && Number.isFinite(apiProduct.stock)
      ? { stock: apiProduct.stock }
      : {}),
  };
}

export function formatProductDimensionsSummary(
  product: Pick<Product, 'hasDimensions' | 'height' | 'width' | 'depth'>,
): string {
  if (!product.hasDimensions) {
    return 'A consultar';
  }

  return `Alto: ${product.height} · Ancho: ${product.width} · Profundidad: ${product.depth}`;
}

export function adaptAPIProducts(apiProducts: APIProduct[]): Product[] {
  return apiProducts.map(adaptAPIProduct);
}

// `GET /api/products/search` response envelope (product-catalog-search spec,
// "Response Envelope and Empty Results") — mirrors
// backend/src/application/use-cases/SearchProductsUseCase.ts's
// `ProductSearchPageDTO` exactly. `APIProduct` already covers every field
// the storefront cards render, so it is reused as-is here.
export interface ProductSearchPage {
  products: APIProduct[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
