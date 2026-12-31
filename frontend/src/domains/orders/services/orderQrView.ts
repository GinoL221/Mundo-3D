// DOM side of `OrderQr.astro`.
import { encode } from 'uqr';
import { DEMO_SESSION_EVENT } from '../../../config';
import type { DemoPayment } from './demoPayment';
import {
  createOrderQr,
  formatTimeLeft,
  QR_BORDER,
  qrMark,
  qrPath,
  type OrderQrState,
} from './orderQr';

const TEXTS: Record<OrderQrState['phase'], string> = {
  hidden: '',
  loading: 'Generando el código…',
  'checking-expiry': 'Comprobando el estado del pago…',
  active:
    'Escaneá este código de prueba con tu celular. El pedido se actualiza solo cuando respondas.',
  stalled:
    'Dejamos de consultar el pago porque falló varias veces. Tocá «Actualizar estado» o generá un código nuevo.',
  expired:
    'El código venció. Si ya confirmaste el pago, tocá «Actualizar estado». Si no, generá uno nuevo.',
  session: 'Tu sesión demo cambió o venció. Volvé a abrir el pedido para continuar.',
  error: '',
};

const PHONE_ACTIVE = 'Se abre en otra pestaña. Respondé ahí y volvé: el pedido se actualiza solo.';
// A phone cannot scan its own screen, so there the wallet button comes first.
const PHONE = '(max-width: 640px), (max-height: 500px) and (pointer: coarse)';

export function mountOrderQr(options: {
  onSettled: (payment: DemoPayment) => void;
  onRestore: () => void;
}) {
  const panel = document.getElementById('order-qr');
  const other = document.getElementById('order-qr-other') as HTMLDetailsElement | null;
  const summary = other?.querySelector('summary');
  const svg = other?.querySelector('svg');
  const link = document.getElementById('order-qr-link') as HTMLAnchorElement | null;
  const expiry = document.getElementById('order-qr-expiry');
  const timeLeft = expiry?.querySelector('span');
  const note = document.getElementById('order-qr-note');
  const status = document.getElementById('order-qr-status');
  const renew = document.getElementById('order-qr-renew') as HTMLButtonElement | null;
  const phone = window.matchMedia(PHONE);
  let drawn = '';
  let latest: OrderQrState = { phase: 'hidden' };
  let countdown: ReturnType<typeof setInterval> | undefined;

  const showTimeLeft = (endsAt: number): void => {
    if (timeLeft) timeLeft.textContent = formatTimeLeft(endsAt - Date.now());
  };

  // Runs only on mount and when the layout changes, so polling never folds an opened code.
  const arrange = (): void => {
    const compact = phone.matches;
    if (other) other.open = !compact;
    if (summary) summary.hidden = !compact;
    link?.classList.toggle('ui-btn', compact);
    link?.classList.toggle('ui-btn--primary', compact);
    if (link) {
      link.textContent = compact
        ? 'Abrir billetera simulada'
        : 'Abrir la billetera en este dispositivo (pestaña nueva)';
    }
  };

  const place = (el: Element | null | undefined, start: number, side: number): void => {
    for (const name of ['x', 'y']) el?.setAttribute(name, String(start));
    for (const name of ['width', 'height']) el?.setAttribute(name, String(side));
  };

  const draw = (url: string): void => {
    if (url === drawn) return;
    drawn = url;
    // Level M covers the few modules the mark hides; denser levels scan worse at this size.
    const qr = url ? encode(url, { ecc: 'M', border: QR_BORDER }) : null;
    svg?.setAttribute('viewBox', `0 0 ${qr?.size ?? 1} ${qr?.size ?? 1}`);
    svg?.querySelector('path')?.setAttribute('d', qr ? qrPath(qr.data) : '');
    const { start, side } = qr ? qrMark(qr.size) : { start: 0, side: 0 };
    place(svg?.querySelector('rect'), start, side);
    place(svg?.querySelector('image'), start + side * 0.1, side * 0.8);
    if (url) link?.setAttribute('href', url);
    else link?.removeAttribute('href');
  };

  const render = (state: OrderQrState): void => {
    latest = state;
    const live = state.phase === 'active' || state.phase === 'stalled' ? state : null;
    draw(live?.url ?? '');
    if (other) other.hidden = !live;
    if (link) link.hidden = !live;
    if (expiry) expiry.hidden = !live;
    if (note) note.hidden = !live;
    clearInterval(countdown);
    if (live) {
      showTimeLeft(live.endsAt);
      countdown = setInterval(() => showTimeLeft(live.endsAt), 1_000);
    }
    const text = state.phase === 'active' && phone.matches ? PHONE_ACTIVE : TEXTS[state.phase];
    if (status) status.textContent = state.phase === 'error' ? state.message : text;
    if (renew) {
      renew.hidden = state.phase === 'session';
      renew.setAttribute(
        'aria-disabled',
        String(state.phase === 'loading' || state.phase === 'checking-expiry'),
      );
    }
    if (panel) {
      panel.dataset.phase = state.phase;
      panel.hidden = state.phase === 'hidden';
    }
  };

  arrange();
  phone.addEventListener('change', () => {
    arrange();
    render(latest);
  });

  const qr = createOrderQr({
    origin: window.location.origin,
    isVisible: () => document.visibilityState === 'visible',
    onChange: render,
    onSettled: options.onSettled,
  });

  renew?.addEventListener('click', () => qr.renew());
  document.addEventListener('visibilitychange', () => {
    qr.checkSession();
    qr.visibilityChanged();
  });
  window.addEventListener(DEMO_SESSION_EVENT, () => qr.checkSession());
  window.addEventListener('pagehide', () => qr.stop());
  // A page restored from the back-forward cache must be read again.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) options.onRestore();
  });

  return qr;
}
