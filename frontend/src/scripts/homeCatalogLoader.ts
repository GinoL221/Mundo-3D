import { getSessionUser, isOperationalRole } from '../config';
import { CartService } from '../domains/cart/services/CartService';
import {
  getCategoryImg,
  isPlaceholderImage,
  type Product,
} from '../domains/products/adapters/product.adapter';
import { resolveMaterialVisual } from '../domains/products/materials';
import {
  fetchFilterOptions,
  type FilterOption,
} from '../domains/products/services/product.search.service';
import {
  fetchFeaturedProduct,
  fetchProducts,
  selectLatestPhotoProduct,
  type FetchProductsResult,
} from '../domains/products/services/product.service';
import { setCatalogPhoto } from '../lib/catalogPhoto';
import { showCartNotice } from './cartNotice';
import { resolveImageUrl } from '../lib/imageUrl';
import {
  buildHomeSections,
  formatPieceCount,
  formatShortSize,
  type HomeCategoryCard,
  type HomeFranchiseCard,
  type HomeMaterialShowcase,
} from './homeSectionsModel';

const SVG_NS = 'http://www.w3.org/2000/svg';
const formatPrice = (price: number): string => `$ ${new Intl.NumberFormat('es-AR').format(price)}`;

function createUseSvg(
  document: Document,
  symbolId: string,
  size: number,
  className?: string,
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', symbolId);
  svg.appendChild(use);
  return svg;
}

function setProductImage(
  img: HTMLImageElement,
  product: Product,
  placeholderClass: string,
  slot: 'hero' | 'card',
): void {
  const catImg = getCategoryImg(product.category);
  const showIllustration = () => {
    img.src = `/images/illustrations/${catImg}.svg`;
    img.alt = `${product.name} (sin foto disponible)`;
    img.classList.add(placeholderClass);
  };
  if (isPlaceholderImage(product.image)) {
    showIllustration();
  } else {
    setCatalogPhoto(img, resolveImageUrl(product.image, 'products'), slot, showIllustration);
    img.alt = product.name;
    if (typeof img.classList?.remove === 'function') {
      img.classList.remove(placeholderClass);
    }
  }
}

function setPlateCell(container: ParentNode, selector: string, value: string | null): boolean {
  const cell = container.querySelector<HTMLElement>(selector);
  if (!cell) return false;
  if (!value || value === 'A consultar') {
    cell.hidden = true;
    cell.remove();
    return false;
  }
  const dd = cell.querySelector('dd');
  if (dd) dd.textContent = value;
  return true;
}

function wireQuickAddButton(button: HTMLButtonElement, product: Product, isWide: boolean): void {
  if (isOperationalRole(getSessionUser())) {
    button.style.display = 'none';
    return;
  }
  const outOfStock = typeof product.stock === 'number' && product.stock <= 0;
  if (outOfStock) {
    button.disabled = true;
    button.setAttribute('aria-label', `${product.name} — sin stock`);
    const label = button.querySelector('.home-feat__add-label');
    if (label) label.textContent = 'Sin stock';
    return;
  }

  button.setAttribute('aria-label', `Agregar ${product.name} al carrito`);
  button.addEventListener('click', () => {
    CartService.addToCart(
      {
        id: product.id,
        name: product.name,
        image: product.image,
        price: product.price,
      },
      1,
      () => {
        showCartNotice(product, button);
        button.classList.add('is-added');
        const label = button.querySelector('.home-feat__add-label');
        if (isWide && label) {
          label.textContent = 'Agregado al carrito';
        }
        window.setTimeout(() => {
          button.classList.remove('is-added');
          if (isWide && label) {
            label.textContent = 'Agregar al carrito';
          }
        }, 1200);
      },
    );
  });
}

function createCompactCard(
  cardTemp: HTMLTemplateElement,
  product: Product,
  featuredId: number | undefined,
): DocumentFragment {
  const clone = cardTemp.content.cloneNode(true) as DocumentFragment;
  const mediaLink = clone.querySelector<HTMLAnchorElement>('.home-product-card__media-link');
  const titleLink = clone.querySelector<HTMLAnchorElement>('.home-product-card__title-link');
  const img = clone.querySelector<HTMLImageElement>('.home-product-card__image');
  const matWrap = clone.querySelector<HTMLElement>('.m3d-mat');
  const matUse = clone.querySelector<SVGUseElement>('.m3d-mat__icon use');
  const matLabel = clone.querySelector<HTMLElement>('.m3d-mat__label');
  const sizeEl = clone.querySelector<HTMLElement>('.home-product-card__size');
  const priceEl = clone.querySelector<HTMLElement>('.home-product-card__price');
  const addBtn = clone.querySelector<HTMLButtonElement>('.home-product-card__add');

  const href = `/product?id=${product.id}`;
  if (mediaLink) {
    mediaLink.href = href;
    mediaLink.setAttribute('aria-label', `${product.name} — ${formatPrice(product.price)}`);
  }
  if (titleLink) {
    titleLink.href = href;
    titleLink.textContent = product.name;
  }
  if (img) {
    setProductImage(
      img,
      product,
      'home-product-card__image--placeholder',
      product.id === featuredId ? 'hero' : 'card',
    );
  }

  const mat = resolveMaterialVisual(product.material);
  if (matWrap?.style && typeof matWrap.style.setProperty === 'function') {
    matWrap.style.setProperty('--mat-color', mat.colorVar);
  }
  if (matUse) {
    matUse.setAttribute('href', mat.symbolId);
  }
  if (matLabel) {
    matLabel.textContent = mat.label;
  }

  const shortSize = formatShortSize(product);
  if (sizeEl) {
    sizeEl.textContent = shortSize ?? product.category;
  }
  if (priceEl) {
    priceEl.textContent = formatPrice(product.price);
  }
  if (addBtn) {
    wireQuickAddButton(addBtn, product, false);
  }

  return clone;
}

function createWideFeaturedCard(
  template: HTMLTemplateElement,
  product: Product,
  featuredId: number | undefined,
): DocumentFragment {
  const clone = template.content.cloneNode(true) as DocumentFragment;
  const titleLink = clone.querySelector<HTMLAnchorElement>('.home-feat__title-link');
  const mediaLink = clone.querySelector<HTMLAnchorElement>('.home-feat__media');
  const img = clone.querySelector<HTMLImageElement>('.home-feat__image');
  const matWrap = clone.querySelector<HTMLElement>('.m3d-mat');
  const matUse = clone.querySelector<SVGUseElement>('.m3d-mat__icon use');
  const matLabel = clone.querySelector<HTMLElement>('.m3d-mat__label');
  const sizeRow = clone.querySelector<HTMLElement>('.home-feat__spec-size');
  const finishRow = clone.querySelector<HTMLElement>('.home-feat__spec-finish');
  const timeRow = clone.querySelector<HTMLElement>('.home-feat__spec-time');
  const priceEl = clone.querySelector<HTMLElement>('.home-feat__price');
  const actionsWrap = clone.querySelector<HTMLElement>('.home-feat__actions');
  const addBtn = clone.querySelector<HTMLButtonElement>('.home-feat__add');

  const href = `/product?id=${product.id}`;
  if (titleLink) {
    titleLink.href = href;
    titleLink.textContent = product.name;
  }
  if (mediaLink) {
    mediaLink.href = href;
    mediaLink.setAttribute('aria-label', `Ver ${product.name}`);
  }
  if (img) {
    setProductImage(
      img,
      product,
      'home-product-card__image--placeholder',
      product.id === featuredId ? 'hero' : 'card',
    );
  }

  const mat = resolveMaterialVisual(product.material);
  if (matWrap?.style && typeof matWrap.style.setProperty === 'function') {
    matWrap.style.setProperty('--mat-color', mat.colorVar);
  }
  if (matUse) matUse.setAttribute('href', mat.symbolId);
  if (matLabel) matLabel.textContent = mat.label;

  const shortSize = formatShortSize(product);
  if (sizeRow) {
    if (shortSize) {
      const val = sizeRow.querySelector('.home-feat__spec-value');
      if (val) val.textContent = shortSize;
    } else {
      sizeRow.remove();
    }
  }
  if (finishRow) {
    if (product.finish && product.finish !== 'A consultar') {
      const val = finishRow.querySelector('.home-feat__spec-value');
      if (val) val.textContent = product.finish;
    } else {
      finishRow.remove();
    }
  }
  if (timeRow) {
    if (product.productionTime && product.productionTime !== 'A consultar') {
      const val = timeRow.querySelector('.home-feat__spec-value');
      if (val) val.textContent = `Producción ${product.productionTime}`;
    } else {
      timeRow.remove();
    }
  }

  if (priceEl) priceEl.textContent = formatPrice(product.price);
  if (actionsWrap && isOperationalRole(getSessionUser())) {
    actionsWrap.style.display = 'none';
  }
  if (addBtn) {
    wireQuickAddButton(addBtn, product, true);
  }

  return clone;
}

function renderCategories(
  document: Document,
  sectionEl: HTMLElement | null,
  gridEl: HTMLElement | null,
  categories: readonly HomeCategoryCard[],
): void {
  if (!sectionEl || !gridEl) return;
  if (categories.length === 0) {
    sectionEl.hidden = true;
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const cat of categories) {
    const link = document.createElement('a');
    link.className = 'home-cat';
    link.href = cat.href;

    const media = document.createElement('span');
    const useQuad = cat.photos.length >= 4;
    media.className = useQuad ? 'home-cat__media home-cat__quad' : 'home-cat__media';

    const chosen = useQuad ? cat.photos.slice(0, 4) : cat.photos.slice(0, 1);
    if (chosen.length > 0) {
      for (const p of chosen) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        setCatalogPhoto(img, resolveImageUrl(p.image, 'products'), 'card');
        img.alt = '';
        media.appendChild(img);
      }
    } else {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = `/images/illustrations/${getCategoryImg(cat.name)}.svg`;
      img.alt = '';
      media.appendChild(img);
    }

    const name = document.createElement('span');
    name.className = 'home-cat__name';
    name.textContent = cat.name;

    const count = document.createElement('span');
    count.className = 'home-cat__count';
    count.textContent = formatPieceCount(cat.count);

    link.append(media, name, count);
    fragment.appendChild(link);
  }

  gridEl.replaceChildren(fragment);
  sectionEl.hidden = false;
}

function renderMaterials(
  document: Document,
  gridEl: HTMLElement | null,
  materials: readonly HomeMaterialShowcase[],
): void {
  if (!gridEl || materials.length === 0) return;

  const darkColors: Record<string, string> = {
    pla: 'var(--mat-pla-dark)',
    resina: 'var(--mat-resina-dark)',
    petg: 'var(--mat-petg-dark)',
    flex: 'var(--mat-flex-dark)',
  };

  const [featured, ...others] = materials;
  const fragment = document.createDocumentFragment();

  const buildMedia = (item: HomeMaterialShowcase, className: string): HTMLElement => {
    const wrap = document.createElement('div');
    wrap.className = `home-mat-media ${className}`;
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    if (item.sample && !isPlaceholderImage(item.sample.image)) {
      setCatalogPhoto(img, resolveImageUrl(item.sample.image, 'products'), 'card');
      img.alt = `${item.sample.name} en ${item.meta.label}`;
    } else {
      img.src = '/images/illustrations/Figura.svg';
      img.alt = `Pieza en ${item.meta.label}`;
    }
    wrap.appendChild(img);
    return wrap;
  };

  const buildCopy = (item: HomeMaterialShowcase, isFeatured: boolean): HTMLElement => {
    const copy = document.createElement('div');
    copy.className = 'home-mat-copy';

    const tag = document.createElement('span');
    tag.className = 'home-mtag';
    tag.textContent =
      item.count > 0
        ? `${item.meta.processLabel} · ${formatPieceCount(item.count)}`
        : item.meta.processLabel;

    const heading = document.createElement('h3');
    heading.className = 'home-mat-title';
    heading.style.setProperty('--mat-color', darkColors[item.meta.key] ?? item.meta.colorVar);
    heading.append(
      createUseSvg(document, item.meta.symbolId, isFeatured ? 34 : 26, 'home-mat-title__icon'),
      document.createTextNode(item.meta.label),
    );

    const desc = document.createElement('p');
    desc.textContent = item.meta.summary;

    const link = document.createElement('a');
    link.className = 'home-mat-link';
    link.href = item.href;
    const ctaText = isFeatured
      ? `Ver piezas en ${item.meta.label}`
      : item.count > 0
        ? `Ver ${formatPieceCount(item.count)}`
        : `Ver ${item.meta.label}`;
    link.append(document.createTextNode(ctaText), createUseSvg(document, '#i-arrow', 18));

    copy.append(tag, heading, desc, link);
    return copy;
  };

  // Left featured PLA column
  const plaCol = document.createElement('div');
  plaCol.className = 'home-pla';
  plaCol.append(buildMedia(featured, 'home-pla__media'), buildCopy(featured, true));
  fragment.appendChild(plaCol);

  // Right stacked rows (Resina, PETG, Flex)
  const rowsCol = document.createElement('div');
  rowsCol.className = 'home-mrows';
  others.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'home-mrow';
    const mediaClass =
      index === 0 ? 'home-mrow__media home-mrow__media--portrait' : 'home-mrow__media';
    row.append(buildCopy(item, false), buildMedia(item, mediaClass));
    rowsCol.appendChild(row);
  });
  fragment.appendChild(rowsCol);

  gridEl.replaceChildren(fragment);
}

function renderFranchises(
  document: Document,
  sectionEl: HTMLElement | null,
  gridEl: HTMLElement | null,
  franchises: readonly HomeFranchiseCard[],
): void {
  if (!sectionEl || !gridEl) return;
  if (franchises.length === 0) {
    sectionEl.hidden = true;
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const fr of franchises) {
    const link = document.createElement('a');
    link.className = 'home-fr';
    link.href = fr.href;

    const thumbs = document.createElement('span');
    thumbs.className = 'home-fr__thumbs';
    if (fr.thumbs.length > 0) {
      for (const product of fr.thumbs) {
        const slot = document.createElement('span');
        slot.className = 'home-fr__thumb';
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        setCatalogPhoto(img, resolveImageUrl(product.image, 'products'), 'card');
        img.alt = '';
        slot.appendChild(img);
        thumbs.appendChild(slot);
      }
    } else {
      const slot = document.createElement('span');
      slot.className = 'home-fr__thumb';
      const img = document.createElement('img');
      img.src = '/images/illustrations/Otras.svg';
      img.alt = '';
      slot.appendChild(img);
      thumbs.appendChild(slot);
    }

    const meta = document.createElement('span');
    meta.className = 'home-fr__meta';
    const name = document.createElement('span');
    name.className = 'home-fr__name';
    name.textContent = fr.name;
    const count = document.createElement('span');
    count.className = 'home-fr__count';
    count.textContent = formatPieceCount(fr.count);
    meta.append(name, count);

    link.append(thumbs, meta, createUseSvg(document, '#i-arrow', 20));
    fragment.appendChild(link);
  }

  gridEl.replaceChildren(fragment);
  sectionEl.hidden = false;
}

export interface HomeCatalogLoader {
  load: () => Promise<void>;
}

export function createHomeCatalogLoader(document: Document): HomeCatalogLoader {
  let activeAttempt = 0;
  let retryOnVisibleArmed = false;

  const armRetryOnVisible = (): void => {
    if (retryOnVisibleArmed || typeof document.addEventListener !== 'function') return;
    retryOnVisibleArmed = true;
    const handleVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') return;
      retryOnVisibleArmed = false;
      if (typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      void loadHomeCatalog();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
  };

  const applySleepingCallout = (
    root: ParentNode,
    wakeUrl: string | null,
    isFeatured = false,
  ): void => {
    const title = root.querySelector<HTMLElement>('.ui-callout__title');
    const text = root.querySelector<HTMLElement>('.ui-callout__text');
    if (title) title.textContent = 'El servidor está dormido';
    if (text) {
      text.textContent = isFeatured
        ? 'El backend gratuito se pausa tras 15 min sin uso (tarda ~30–60 s en despertar).'
        : 'El backend gratuito se pausa tras 15 min sin uso (tarda ~30–60 s en despertar). Abrilo para reactivarlo y después volvé acá.';
    }

    if (!wakeUrl) return;
    const actions = root.querySelector<HTMLElement>('.ui-callout__actions');
    if (!actions) return;

    const wakeLink = document.createElement('a');
    wakeLink.className = 'ui-btn ui-btn--primary home-state__wake';
    wakeLink.href = wakeUrl;
    wakeLink.setAttribute('target', '_blank');
    wakeLink.setAttribute('rel', 'noopener noreferrer');
    wakeLink.textContent = 'Despertar servidor ↗';
    wakeLink.addEventListener('click', () => {
      armRetryOnVisible();
    });

    const existing = Array.from(actions.children);
    actions.replaceChildren(wakeLink, ...existing);
  };

  const wireRetryButton = (root: ParentNode): void => {
    const retryButton = root.querySelector<HTMLButtonElement>('.home-state__retry');
    if (!retryButton) return;
    retryButton.addEventListener('click', () => {
      retryButton.disabled = true;
      void loadHomeCatalog();
    });
  };

  const restoreFeaturedLoadingState = (): void => {
    const media = document.getElementById('home-cover-media');
    const image = document.getElementById('home-cover-img');
    if (media) media.hidden = false;
    if (image) image.hidden = true;
    const content = document.getElementById('home-featured-content');
    if (!content || document.getElementById('home-featured-loading')) return;

    const loading = document.createElement('div');
    loading.className = 'hero-specimen__skeleton';
    loading.id = 'home-featured-loading';
    loading.setAttribute('role', 'status');
    loading.setAttribute('aria-busy', 'true');

    const line = document.createElement('span');
    line.className = 'hero-specimen__skeleton-line';
    line.setAttribute('aria-hidden', 'true');

    const bar = document.createElement('span');
    bar.className = 'hero-specimen__skeleton-bar';
    bar.setAttribute('aria-hidden', 'true');

    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = 'Cargando pieza destacada…';

    loading.append(line, bar, sr);
    content.replaceChildren(loading);
  };

  const restoreProductsLoadingState = (): void => {
    const loadingMsg = document.getElementById('home-loading-msg');
    const stateEl = document.getElementById('home-products-state');
    const contentEl = document.getElementById('home-products-content');
    if (loadingMsg) loadingMsg.hidden = false;
    if (stateEl) {
      stateEl.replaceChildren();
      stateEl.hidden = true;
    }
    if (contentEl) contentEl.hidden = true;
  };

  const loadFeaturedProduct = async (
    productsResultPromise: Promise<FetchProductsResult>,
    attempt: number,
  ): Promise<void> => {
    const content = document.getElementById('home-featured-content');
    const template = document.getElementById(
      'home-featured-product-template',
    ) as HTMLTemplateElement | null;
    if (!content || !template) return;

    const isCatalogAvailable = async (): Promise<boolean> => {
      try {
        const catalogResult = await productsResultPromise;
        return catalogResult.ok;
      } catch {
        return false;
      }
    };

    const showState = (
      id: string,
      suppressRetry = false,
      sleeping?: { wakeUrl: string | null },
    ): void => {
      const coverMedia = document.getElementById('home-cover-media');
      if (coverMedia) coverMedia.hidden = true;
      const stateTemplate = document.getElementById(id) as HTMLTemplateElement | null;
      if (!stateTemplate) return;
      const clone = stateTemplate.content.cloneNode(true) as DocumentFragment;
      if (suppressRetry) {
        const retryButton = clone.querySelector<HTMLButtonElement>('.home-state__retry');
        if (retryButton) {
          retryButton.hidden = true;
          retryButton.remove();
        }
      } else {
        wireRetryButton(clone);
      }
      if (sleeping) {
        applySleepingCallout(clone, sleeping.wakeUrl, true);
      }
      content.replaceChildren(clone);
    };

    let result: Awaited<ReturnType<typeof fetchFeaturedProduct>>;
    try {
      result = await fetchFeaturedProduct(productsResultPromise);
    } catch {
      if (attempt !== activeAttempt) return;
      const catalogOk = await isCatalogAvailable();
      if (attempt !== activeAttempt) return;
      showState('home-featured-error-state-template', !catalogOk);
      return;
    }

    if (attempt !== activeAttempt) return;

    if (!result.ok) {
      if ('reason' in result && result.reason === 'not-found') {
        showState('home-featured-empty-state-template');
      } else if (result.reason === 'sleeping') {
        const catalogOk = await isCatalogAvailable();
        if (attempt !== activeAttempt) return;
        showState('home-featured-error-state-template', !catalogOk, { wakeUrl: result.wakeUrl });
      } else {
        const catalogOk = await isCatalogAvailable();
        if (attempt !== activeAttempt) return;
        showState('home-featured-error-state-template', !catalogOk);
      }
      return;
    }

    const product = result.product;
    const productUrl = `/product?id=${product.id}`;

    // Populate Hero backdrop image
    const coverMedia = document.getElementById('home-cover-media');
    if (coverMedia) {
      let coverImg = document.getElementById('home-cover-img') as HTMLImageElement | null;
      if (!coverImg) {
        coverImg = document.createElement('img');
        coverImg.id = 'home-cover-img';
        coverImg.className = 'home-cover__img';
        coverImg.width = 780;
        coverImg.height = 620;
        coverImg.loading = 'eager';
        coverImg.fetchPriority = 'high';
        coverImg.decoding = 'async';
        coverMedia.append(coverImg);
      }
      setProductImage(coverImg, product, 'home-cover__img--placeholder', 'hero');
      coverImg.hidden = false;
      coverMedia.hidden = false;
    }

    // Populate Hero primary CTA
    const primaryCta = document.getElementById('home-hero-primary-cta') as HTMLAnchorElement | null;
    const primaryLabel = document.getElementById('home-hero-primary-label');
    if (primaryCta) {
      primaryCta.href = productUrl;
      primaryCta.setAttribute('aria-label', `Ver la pieza: ${product.name}`);
    }
    if (primaryLabel) {
      primaryLabel.textContent = 'Ver la pieza';
    }

    const clone = template.content.cloneNode(true) as DocumentFragment;
    const nameEl = clone.querySelector<HTMLElement>('.hero-specimen__name');
    const catEl = clone.querySelector<HTMLElement>('.hero-specimen__category');
    const specsList = clone.querySelector<HTMLElement>('.hero-specimen__specs');

    if (nameEl) nameEl.textContent = product.name;
    if (catEl) {
      catEl.textContent = product.category ? ` · ${product.category.trim()}` : '';
    }

    if (specsList) {
      const visibleSpecs = [
        setPlateCell(specsList, '.hero-specimen__spec--price', formatPrice(product.price)),
        setPlateCell(specsList, '.hero-specimen__spec--material', product.material.trim()),
        setPlateCell(specsList, '.hero-specimen__spec--dimensions', formatShortSize(product)),
        setPlateCell(specsList, '.hero-specimen__spec--finish', product.finish.trim()),
        setPlateCell(specsList, '.hero-specimen__spec--time', product.productionTime.trim()),
      ].filter(Boolean);

      if (visibleSpecs.length === 0) {
        specsList.hidden = true;
        specsList.remove();
      }
    }

    content.replaceChildren(clone);
  };

  const loadProducts = async (
    productsResultPromise: Promise<FetchProductsResult>,
    attempt: number,
  ): Promise<void> => {
    const loadingMsg = document.getElementById('home-loading-msg');
    const stateEl = document.getElementById('home-products-state');
    const contentEl = document.getElementById('home-products-content');
    const featuredGrid = document.getElementById('home-featured-grid');
    const gridContainer = document.getElementById('home-product-grid');
    if (!stateEl || !contentEl || !gridContainer) return;

    const showState = (id: string, sleeping?: { wakeUrl: string | null }): void => {
      if (loadingMsg) loadingMsg.hidden = true;
      contentEl.hidden = true;
      const template = document.getElementById(id) as HTMLTemplateElement | null;
      if (!template) return;
      const clone = template.content.cloneNode(true) as DocumentFragment;
      wireRetryButton(clone);
      if (sleeping) {
        applySleepingCallout(clone, sleeping.wakeUrl, false);
      }
      stateEl.replaceChildren(clone);
      stateEl.hidden = false;
    };

    let result: FetchProductsResult;
    try {
      result = await productsResultPromise;
    } catch {
      if (attempt !== activeAttempt) return;
      showState('home-error-state-template');
      return;
    }

    if (attempt !== activeAttempt) return;

    if (!result.ok) {
      if (result.reason === 'sleeping') {
        showState('home-error-state-template', { wakeUrl: result.wakeUrl });
      } else {
        showState('home-error-state-template');
      }
      return;
    }

    if (result.products.length === 0) {
      showState('home-empty-state-template');
      return;
    }

    const cardTemp = document.getElementById(
      'home-product-card-template',
    ) as HTMLTemplateElement | null;
    if (!cardTemp) return;

    const wideTemp = document.getElementById(
      'home-featured-tile-template',
    ) as HTMLTemplateElement | null;

    let filterOptions: { categories: FilterOption[]; franchises: FilterOption[] } = {
      categories: [],
      franchises: [],
    };
    const needsTaxonomy = Boolean(
      document.getElementById('categorias') || document.getElementById('franquicias'),
    );
    if (needsTaxonomy) {
      try {
        filterOptions = await fetchFilterOptions();
      } catch {
        filterOptions = { categories: [], franchises: [] };
      }
      if (attempt !== activeAttempt) return;
    }

    // Repeated cards reuse the hero candidate instead of downloading a second size.
    const featuredId = selectLatestPhotoProduct(result.products)?.id;
    const sections = buildHomeSections(
      result.products,
      featuredId,
      filterOptions.categories,
      filterOptions.franchises,
    );

    // Update hero catalog count CTA
    const catalogCta = document.getElementById('home-hero-catalog-cta');
    if (catalogCta && sections.totalCount > 0) {
      catalogCta.textContent = `Ver las ${sections.totalCount} piezas`;
    }

    // 2 wide featured cards + 4 compact cards (or compact fallback if wide template absent)
    if (featuredGrid && wideTemp) {
      const wideFragment = document.createDocumentFragment();
      for (const product of sections.latestFeatured) {
        wideFragment.appendChild(createWideFeaturedCard(wideTemp, product, featuredId));
      }
      featuredGrid.replaceChildren(wideFragment);
    }

    const compactProducts =
      featuredGrid && wideTemp
        ? sections.latestCompact
        : [...sections.latestFeatured, ...sections.latestCompact];
    const compactFragment = document.createDocumentFragment();
    for (const product of compactProducts) {
      compactFragment.appendChild(createCompactCard(cardTemp, product, featuredId));
    }
    gridContainer.replaceChildren(compactFragment);

    // Secondary storefront sections
    renderCategories(
      document,
      document.getElementById('categorias'),
      document.getElementById('home-categories-grid'),
      sections.categories,
    );

    renderMaterials(document, document.getElementById('home-materials-grid'), sections.materials);

    renderFranchises(
      document,
      document.getElementById('franquicias'),
      document.getElementById('home-franchises-grid'),
      sections.franchises,
    );

    const cheapSection = document.getElementById('accesibles');
    const cheapGrid = document.getElementById('home-cheap-grid');
    if (cheapSection && cheapGrid) {
      if (sections.underBudget.length > 0) {
        const cheapFragment = document.createDocumentFragment();
        for (const product of sections.underBudget) {
          cheapFragment.appendChild(createCompactCard(cardTemp, product, featuredId));
        }
        cheapGrid.replaceChildren(cheapFragment);
        cheapSection.hidden = false;
      } else {
        cheapSection.hidden = true;
      }
    }

    if (loadingMsg) loadingMsg.hidden = true;
    stateEl.replaceChildren();
    stateEl.hidden = true;
    contentEl.hidden = false;
  };

  const loadHomeCatalog = async (): Promise<void> => {
    activeAttempt += 1;
    const attempt = activeAttempt;
    const productsResultPromise = fetchProducts();

    restoreFeaturedLoadingState();
    restoreProductsLoadingState();

    await Promise.all([
      loadFeaturedProduct(productsResultPromise, attempt),
      loadProducts(productsResultPromise, attempt),
    ]);
  };

  return {
    load: loadHomeCatalog,
  };
}

export function initializeHomeCatalog(document: Document): Promise<void> {
  return createHomeCatalogLoader(document).load();
}
