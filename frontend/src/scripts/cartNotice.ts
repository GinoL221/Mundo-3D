import { setCatalogPhoto } from '../lib/catalogPhoto';
import { resolveImageUrl } from '../lib/imageUrl';

const VISIBLE_MS = 6000;
const MIN_RESUME_MS = 2000;
// Screen readers skip a live region that is emptied and refilled in the same task.
const ANNOUNCE_DELAY_MS = 100;
const FALLBACK_PHOTO = '/images/illustrations/Otras.svg';
const SYNC_ERROR = 'No se pudo sincronizar el carrito con el servidor.';

interface NoticeProduct {
  name: string;
  image: string;
}

interface Notice {
  card: HTMLElement;
  show: (product: NoticeProduct, trigger: HTMLElement) => void;
}

let notice: Notice | null = null;
const feedbackTimers = new Map<HTMLButtonElement, number>();

function clearQuickAddFeedback(button: HTMLButtonElement): void {
  window.clearTimeout(feedbackTimers.get(button));
  feedbackTimers.delete(button);
  button.classList.remove('is-added');
  const label = button.querySelector('.home-feat__add-label');
  if (label) label.textContent = 'Agregar al carrito';
}

export function showQuickAddFeedback(button: HTMLButtonElement, duration: number): void {
  window.clearTimeout(feedbackTimers.get(button));
  button.classList.add('is-added');
  const label = button.querySelector('.home-feat__add-label');
  if (label) label.textContent = 'Agregado al carrito';
  feedbackTimers.set(
    button,
    window.setTimeout(() => clearQuickAddFeedback(button), duration),
  );
}

function createNotice(): Notice | null {
  const card = document.querySelector?.<HTMLElement>('.cart-notice__card');
  const live = document.querySelector?.<HTMLElement>('[data-cart-notice-live]');
  const text = card?.querySelector<HTMLElement>('.cart-notice__text');
  const close = card?.querySelector<HTMLButtonElement>('.cart-notice__close');
  if (!card || !live || !text || !close) return null;

  let hideTimer: number | undefined;
  let announceTimer: number | undefined;
  const pendingMessages: string[] = [];
  let remaining = VISIBLE_MS;
  let startedAt = 0;
  let hovered = false;
  let failed = false;
  let returnTarget: HTMLElement | null = null;

  const pause = () => {
    if (hideTimer === undefined) return;
    window.clearTimeout(hideTimer);
    hideTimer = undefined;
    remaining -= Date.now() - startedAt;
  };

  const hide = () => {
    pause();
    window.clearTimeout(announceTimer);
    pendingMessages.length = 0;
    live.textContent = '';
    card.hidden = true;
    hovered = false;
  };

  // A failure stays until it is closed or the next add replaces it.
  const resume = (focused = card.contains(document.activeElement)) => {
    pause();
    if (card.hidden || hovered || focused || failed) return;
    startedAt = Date.now();
    hideTimer = window.setTimeout(hide, Math.max(remaining, MIN_RESUME_MS));
  };

  const announce = (message: string) => {
    // A single renewal can release several adds together. Keep each confirmation.
    if (failed) pendingMessages.length = 0;
    pendingMessages.push(message);
    if (pendingMessages.length > 1) return;
    live.textContent = '';
    window.clearTimeout(announceTimer);
    announceTimer = window.setTimeout(() => {
      live.textContent = pendingMessages.join('. ');
      pendingMessages.length = 0;
    }, ANNOUNCE_DELAY_MS);
  };

  const dismiss = () => {
    const focusInside = card.contains(document.activeElement);
    hide();
    if (focusInside) returnTarget?.focus({ preventScroll: true });
  };

  // Desktop only: the notice lines up with the right edge of the header cart button.
  const alignWithCart = () => {
    const cart = document.getElementById('navbar-cart-trigger')?.getBoundingClientRect();
    if (!cart?.width) return;
    const offset = document.documentElement.clientWidth - cart.right;
    card.style.setProperty('--cart-notice-right', `${offset}px`);
  };

  const setPhoto = (product: NoticeProduct) => {
    // A new element drops the previous srcset and its error listeners.
    const img = document.createElement('img');
    img.className = 'cart-notice__photo';
    img.alt = '';
    img.width = 56;
    img.height = 56;
    // Home passes the catalog value; the catalog passes an illustration path for placeholders.
    const src = product.image.startsWith('/')
      ? product.image
      : resolveImageUrl(product.image, 'products') || FALLBACK_PHOTO;
    setCatalogPhoto(img, src, 'card', () => {
      img.src = FALLBACK_PHOTO;
    });
    img.sizes = '56px';
    card.querySelector('.cart-notice__photo')?.replaceWith(img);
  };

  close.addEventListener('click', dismiss);
  card.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    dismiss();
  });
  card.addEventListener('pointerenter', () => {
    hovered = true;
    pause();
  });
  card.addEventListener('pointerleave', () => {
    hovered = false;
    resume();
  });
  card.addEventListener('focusin', (event) => {
    const from = event.relatedTarget;
    if (from instanceof HTMLElement && !card.contains(from)) returnTarget = from;
    pause();
  });
  card.addEventListener('focusout', (event) => {
    if (!card.contains(event.relatedTarget as Node | null)) resume(false);
  });
  window.addEventListener('resize', () => {
    if (!card.hidden) alignWithCart();
  });
  window.addEventListener('pagehide', hide);
  window.addEventListener('cart-sync-error', (event) => {
    for (const button of feedbackTimers.keys()) clearQuickAddFeedback(button);
    failed = true;
    pause();
    const message = (event as CustomEvent<{ message?: string }>).detail?.message || SYNC_ERROR;
    card.classList.add('cart-notice__card--error');
    text.textContent = message;
    card.hidden = false;
    alignWithCart();
    announce(message);
  });

  return {
    card,
    show(product, trigger) {
      pause();
      failed = false;
      remaining = VISIBLE_MS;
      returnTarget = trigger;
      const message = `Agregaste ${product.name}`;
      setPhoto(product);
      text.textContent = message;
      card.classList.remove('cart-notice__card--error');
      card.hidden = false;
      alignWithCart();
      announce(message);
      resume();
    },
  };
}

/** Confirms a quick add. Does nothing on a page without the notice markup. */
export function showCartNotice(product: NoticeProduct, trigger: HTMLElement): void {
  if (typeof document === 'undefined') return;
  if (!notice?.card.isConnected) notice = createNotice();
  notice?.show(product, trigger);
}
