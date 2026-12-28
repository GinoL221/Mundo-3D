// DOM side of `OrderQr.astro`.
import { encode } from 'uqr';
import { DEMO_SESSION_EVENT } from '../../../config';
import type { DemoPayment } from './demoPayment';
import { createOrderQr, qrPath, type OrderQrState } from './orderQr';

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

export function mountOrderQr(options: {
  onSettled: (payment: DemoPayment) => void;
  onRestore: () => void;
}) {
  const panel = document.getElementById('order-qr');
  const code = document.getElementById('order-qr-code');
  const svg = code?.querySelector('svg');
  const link = document.getElementById('order-qr-link') as HTMLAnchorElement | null;
  const expiry = document.getElementById('order-qr-expiry');
  const time = expiry?.querySelector('time');
  const note = document.getElementById('order-qr-note');
  const status = document.getElementById('order-qr-status');
  const renew = document.getElementById('order-qr-renew') as HTMLButtonElement | null;
  const clock = new Intl.DateTimeFormat('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  let drawn = '';

  const draw = (url: string): void => {
    if (url === drawn) return;
    drawn = url;
    const qr = url ? encode(url, { ecc: 'M', border: 4 }) : null;
    svg?.setAttribute('viewBox', `0 0 ${qr?.size ?? 1} ${qr?.size ?? 1}`);
    svg?.querySelector('path')?.setAttribute('d', qr ? qrPath(qr.data) : '');
    if (url) link?.setAttribute('href', url);
    else link?.removeAttribute('href');
  };

  const render = (state: OrderQrState): void => {
    const live = state.phase === 'active' || state.phase === 'stalled' ? state : null;
    draw(live?.url ?? '');
    if (code) code.hidden = !live;
    if (link) link.hidden = !live;
    if (expiry) expiry.hidden = !live;
    if (note) note.hidden = !live;
    if (live && time) {
      time.dateTime = live.expiresAt;
      time.textContent = clock.format(new Date(live.expiresAt));
    }
    if (status) status.textContent = state.phase === 'error' ? state.message : TEXTS[state.phase];
    if (renew) {
      renew.hidden = state.phase === 'session';
      renew.setAttribute(
        'aria-disabled',
        String(state.phase === 'loading' || state.phase === 'checking-expiry'),
      );
    }
    if (panel) panel.hidden = state.phase === 'hidden';
  };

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
