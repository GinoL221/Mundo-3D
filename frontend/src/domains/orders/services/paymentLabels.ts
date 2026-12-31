import type { DemoPayment } from './demoPayment';
import type { WorkshopPaymentViewModel } from './order.service';

export const METHOD_NAMES: Record<DemoPayment['method'], string> = {
  card: 'Tarjeta',
  transfer: 'Transferencia bancaria',
  cash: 'Efectivo al retirar',
  mercadopago: 'Mercado Pago',
  qr: 'Pago con QR (simulado)',
};

const RESULT_NAMES: Record<WorkshopPaymentViewModel['status'], string> = {
  approved: 'pago aprobado',
  pending: 'pago pendiente',
  rejected: 'pago rechazado',
};

export function formatPaymentResult({ method, status }: WorkshopPaymentViewModel): string {
  return `${METHOD_NAMES[method] ?? 'Otro medio'}: ${RESULT_NAMES[status] ?? 'sin resultado'}`;
}
