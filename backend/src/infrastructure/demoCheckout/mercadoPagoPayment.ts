import type { DemoCheckoutOutcome } from '../../domain/ports/DemoCheckoutPorts';
import type { DemoMercadoPagoConfig } from './mercadoPagoConfig';
import { decodeReference } from './mercadoPagoReference';

export interface MercadoPagoPayment {
  id?: unknown;
  live_mode?: unknown;
  collector_id?: unknown;
  status?: unknown;
  currency_id?: unknown;
  transaction_amount?: unknown;
  external_reference?: unknown;
}

// Refunds, chargebacks and unknown statuses are deliberately absent.
const OUTCOMES = new Map<unknown, DemoCheckoutOutcome>([
  ['approved', 'approved'],
  ['rejected', 'rejected'],
  ['cancelled', 'rejected'],
  ['pending', 'pending'],
  ['in_process', 'pending'],
  ['authorized', 'pending'],
]);

const DECIMAL = /^(0|[1-9]\d*)(\.\d{1,2})?$/;

/** Cents of a positive amount with at most two decimals. Nothing is ever rounded away. */
export function amountInCents(value: unknown): number | null {
  let cents: number;
  if (typeof value === 'number') {
    cents = Math.round(value * 100);
    if (cents / 100 !== value) return null;
  } else {
    const match = typeof value === 'string' ? DECIMAL.exec(value) : null;
    if (!match) return null;
    cents = Number(match[1]) * 100 + Number((match[2] ?? '.').slice(1).padEnd(2, '0'));
  }
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export type MercadoPagoPaymentRejection =
  | 'live_mode'
  | 'collector'
  | 'currency'
  | 'amount'
  | 'status'
  | 'reference';

/** Trust rules shared by notifications and searches. Reasons are safe to log. */
export function readMercadoPagoPayment(
  { secret, sellerId }: DemoMercadoPagoConfig,
  payment: MercadoPagoPayment,
):
  | { rejection: MercadoPagoPaymentRejection }
  | {
      rejection: null;
      status: DemoCheckoutOutcome;
      cents: number;
      reference: NonNullable<ReturnType<typeof decodeReference>>;
    } {
  if (payment.live_mode !== false) return { rejection: 'live_mode' };
  if (typeof payment.collector_id !== 'number' || String(payment.collector_id) !== sellerId) {
    return { rejection: 'collector' };
  }
  if (payment.currency_id !== 'ARS') return { rejection: 'currency' };
  const cents = amountInCents(payment.transaction_amount);
  if (cents === null) return { rejection: 'amount' };
  const status = OUTCOMES.get(payment.status);
  if (!status) return { rejection: 'status' };
  const reference = decodeReference(secret, payment.external_reference);
  if (!reference) return { rejection: 'reference' };
  return { rejection: null, status, cents, reference };
}
