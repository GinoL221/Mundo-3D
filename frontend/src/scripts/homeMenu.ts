type Cleanup = () => void;

const cleanups = new WeakMap<Document, Cleanup>();

export function initializeHomeMenu(document: Document): Cleanup {
  const existing = cleanups.get(document);
  if (existing) return existing;

  const toggle = document.getElementById('home-menu-toggle') as HTMLButtonElement | null;
  const menu = document.getElementById('home-primary-navigation');

  if (!toggle || !menu) return () => {};

  const compactViewport = document.defaultView?.matchMedia?.('(max-width: 1023px)');
  const isCompactViewport = () => compactViewport?.matches ?? true;
  const accountSection =
    document.querySelector?.<HTMLElement>('.home-header__account-section') ?? null;
  const utility = document.querySelector?.<HTMLElement>('.home-header__utility') ?? null;
  const cartWrap = document.querySelector?.<HTMLElement>('.home-header__cart-wrap') ?? null;
  let menuOpen = false;

  const account = document.querySelector?.<HTMLElement>('.home-header__account');
  const accountButton = document.getElementById('navbar-user-menu-trigger');
  const theme = document.querySelector?.<HTMLElement>('.home-header__theme');

  const syncControlPlacement = () => {
    if (!utility) return;
    if (isCompactViewport()) accountButton?.setAttribute('aria-labelledby', 'navbar-greeting');
    else accountButton?.removeAttribute('aria-labelledby');
    const navigation = menu.querySelector('.home-header__nav');
    for (const control of [accountSection, account, theme]) {
      if (!control) continue;
      if (isCompactViewport()) {
        if (control.parentElement !== menu) {
          menu.insertBefore(control, control === theme ? null : navigation);
        }
      } else if (control.parentElement !== utility) {
        utility.insertBefore(control, control === theme ? toggle : cartWrap);
      }
    }
  };

  const syncHiddenState = () => {
    menu.hidden = !menuOpen && isCompactViewport();
  };

  const setMenuOpen = (open: boolean, restoreFocus = false) => {
    menuOpen = open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Cerrar menú principal' : 'Abrir menú principal');
    toggle.classList.toggle('is-open', open);
    menu.classList.toggle('is-open', open);
    syncHiddenState();

    if (open) {
      const first = accountButton?.offsetWidth ? accountButton : menu.querySelector('a');
      first?.focus();
    } else if (restoreFocus) {
      toggle.focus();
    }
  };

  const handleToggle = () => {
    if (isCompactViewport()) setMenuOpen(!menuOpen);
  };
  const handleKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !menuOpen) return;
    // Escape closes the innermost disclosure first (handled by sessionUI).
    if (event.defaultPrevented || menu.querySelector('[aria-expanded="true"]')) return;
    event.preventDefault();
    setMenuOpen(false, true);
  };
  const handleDocumentClick = (event: MouseEvent) => {
    const target = event.target as Node | null;
    if (menuOpen && target && !toggle.contains(target) && !menu.contains(target)) {
      setMenuOpen(false);
    }
  };
  const handleDocumentFocus = (event: FocusEvent) => {
    const target = event.target as Node | null;
    if (menuOpen && target && !toggle.contains(target) && !menu.contains(target)) {
      setMenuOpen(false);
    }
  };
  const handleViewportChange = () => {
    syncControlPlacement();
    if (!isCompactViewport() && menuOpen) setMenuOpen(false);
    else syncHiddenState();
  };

  toggle.addEventListener('click', handleToggle);
  document.addEventListener('keydown', handleKeydown);
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('focusin', handleDocumentFocus);
  compactViewport?.addEventListener('change', handleViewportChange);
  syncControlPlacement();
  setMenuOpen(false);

  let active = true;
  const cleanup = () => {
    if (!active) return;
    active = false;
    toggle.removeEventListener('click', handleToggle);
    document.removeEventListener('keydown', handleKeydown);
    document.removeEventListener('click', handleDocumentClick);
    document.removeEventListener('focusin', handleDocumentFocus);
    compactViewport?.removeEventListener('change', handleViewportChange);
    cleanups.delete(document);
  };

  cleanups.set(document, cleanup);
  return cleanup;
}
