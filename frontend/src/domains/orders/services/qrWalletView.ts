import {
  createQrWallet,
  formatQrAmount,
  takeQrToken,
  type QrOutcome,
  type QrWalletState,
} from './qrWallet';

const COPY: Record<QrWalletState['phase'], [title: string, message: string]> = {
  loading: ['Cargando el pago simulado', 'Estamos comprobando el código.'],
  ready: ['Revisá el pago simulado', 'Elegí qué querés simular. Solo se puede responder una vez.'],
  sending: ['Enviando tu respuesta', 'No cierres esta pantalla.'],
  approved: [
    'Pago simulado confirmado',
    'El pedido figura como pagado. Podés volver a la otra pantalla.',
  ],
  rejected: [
    'Pago simulado rechazado',
    'Registramos tu respuesta. Volvé a la otra pantalla para seguir.',
  ],
  unknown: [
    'No sabemos si se registró',
    'No recibimos la confirmación y no vamos a reenviarla. Revisá el estado del pedido en la otra pantalla antes de hacer algo más.',
  ],
  expired: ['El código venció', 'Volvé a la otra pantalla y generá un código nuevo.'],
  invalid: [
    'Este código ya no sirve',
    'Puede haber vencido, haberse usado o estar incompleto. Revisá el pedido en la otra pantalla.',
  ],
  missing: [
    'Falta el código',
    'Por seguridad no lo guardamos. Volvé a escanear el QR desde la otra pantalla.',
  ],
  unavailable: ['No pudimos cargar el pago', 'Revisá tu conexión y volvé a intentar.'],
};

export function mountQrWallet(apiUrl: string): void {
  // Must stay first: nothing may run while the token is still in the address.
  const token = takeQrToken(window.location, window.history);
  // A new code opened in this same tab only changes the fragment.
  window.addEventListener('hashchange', () => window.location.reload());

  const root = document.querySelector<HTMLElement>('[data-qr-wallet]');
  if (!root) return;
  const find = <T extends HTMLElement = HTMLElement>(name: string): T =>
    root.querySelector<T>(`[data-qr="${name}"]`)!;
  const title = find('title');
  const message = find('message');
  const ticket = find('ticket');
  const actions = find('actions');
  const reload = find<HTMLButtonElement>('reload');
  const buttons = actions.querySelectorAll<HTMLButtonElement>('button');
  let interacted = false;

  const render = (state: QrWalletState): void => {
    const [heading, text] = COPY[state.phase];
    root.dataset.phase = state.phase;
    title.textContent = heading;
    message.textContent =
      state.phase === 'ready' && state.throttled
        ? 'Hay demasiados intentos y tu respuesta no se registró. Esperá un momento y elegí de nuevo.'
        : text;

    ticket.hidden = !('preview' in state);
    if ('preview' in state) {
      const { orderId, amount, expiresAt } = state.preview;
      find('amount').textContent = formatQrAmount(amount);
      find('order').textContent = `N.º ${orderId}`;
      const time = find<HTMLTimeElement>('expiry');
      time.dateTime = expiresAt;
      time.textContent = new Intl.DateTimeFormat('es-AR', {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(expiresAt));
    }
    find('expiry-row').hidden = state.phase !== 'ready' && state.phase !== 'sending';
    actions.hidden = state.phase !== 'ready' && state.phase !== 'sending';
    buttons.forEach((button) => (button.disabled = state.phase !== 'ready'));
    reload.hidden = state.phase !== 'unavailable';

    // The tapped button is gone or disabled: keep keyboard and screen reader users on the result.
    if (interacted && !['loading', 'ready', 'sending'].includes(state.phase)) title.focus();
  };

  const wallet = createQrWallet({ apiUrl, token, onChange: render });
  buttons.forEach((button) =>
    button.addEventListener('click', () => {
      interacted = true;
      void wallet.resolve(button.value as QrOutcome);
    }),
  );
  reload.addEventListener('click', () => {
    interacted = true;
    void wallet.load();
  });
  void wallet.load();
}
