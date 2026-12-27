import type { Request, RequestHandler, Response } from 'express';
import type { DemoCheckoutOutcome } from '../../domain/ports/DemoCheckoutPorts';
import type { DemoSandboxSlotQueryPort } from '../../domain/ports/DemoSandboxSlotRepositoryPort';
import {
  fetchMercadoPagoPayment,
  type DemoMercadoPagoProvider,
  type MercadoPagoPayment,
} from './mercadoPagoClient';
import type { DemoMercadoPagoConfig } from './mercadoPagoConfig';
import { decodeReference, leaseTag } from './mercadoPagoReference';
import { isValidMercadoPagoSignature } from './mercadoPagoSignature';
import { settleDemoCheckoutPayment } from './settle';
import { PinoLogger } from '../logging/PinoLogger';
import * as rtMod from '../maintenance/demoSandboxRuntime';

const logger = new PinoLogger();

// Refunds, chargebacks and unknown statuses are deliberately absent.
const OUTCOMES = new Map<unknown, DemoCheckoutOutcome>([
  ['approved', 'approved'],
  ['rejected', 'rejected'],
  ['cancelled', 'rejected'],
  ['pending', 'pending'],
  ['in_process', 'pending'],
  ['authorized', 'pending'],
]);

// The reference carries only a tag, so the lease is recovered from the leased slots.
async function findLease(secret: string, tag: string) {
  const runtime = rtMod.getActiveDemoSandboxRuntime();
  if (!runtime) return null;
  const slots = runtime.slotRepository as typeof runtime.slotRepository & DemoSandboxSlotQueryPort;
  for (const { id, leaseId } of await slots.listSlotsByStatus(['leased'])) {
    if (leaseId && leaseTag(secret, { slotId: id, leaseId }) === tag) {
      return { slotId: id, leaseId };
    }
  }
  return null;
}

async function apply(
  { secret, sellerId }: DemoMercadoPagoConfig,
  paymentId: string,
  payment: MercadoPagoPayment,
): Promise<void> {
  const { transaction_amount: amount } = payment;
  const status = OUTCOMES.get(payment.status);
  const reference = decodeReference(secret, payment.external_reference);
  const trusted =
    String(payment.id) === paymentId &&
    payment.live_mode === false &&
    typeof payment.collector_id === 'number' &&
    String(payment.collector_id) === sellerId &&
    payment.currency_id === 'ARS' &&
    typeof amount === 'number';
  if (!trusted || !status || !reference) return;
  const lease = await findLease(secret, reference.tag);
  if (!lease) return;
  const result = await settleDemoCheckoutPayment({
    ...lease,
    orderId: reference.orderId,
    attempt: reference.attempt,
    status,
    amount,
    currency: 'ARS',
    reference: paymentId,
  });
  if (result === 'amount_mismatch') {
    logger.warn(
      { event: 'demo_mercadopago_amount_mismatch', orderId: reference.orderId },
      'Demo Mercado Pago payment amount does not match the order',
    );
  }
}

/**
 * Trusts nothing in the body: the signed query id selects a payment that is then
 * read from the provider. Non-2xx answers ask Mercado Pago to redeliver.
 */
export function demoMercadoPagoWebhook(
  config: DemoMercadoPagoConfig,
  provider: DemoMercadoPagoProvider,
): RequestHandler {
  return async (req: Request, res: Response) => {
    const dataId = req.query['data.id'];
    const signed = isValidMercadoPagoSignature(config.secret, {
      signature: req.headers['x-signature'],
      requestId: req.headers['x-request-id'],
      dataId,
      now: Date.now(),
    });
    if (!signed) return void res.sendStatus(401);
    const paymentId = String(dataId);
    if (req.query.type !== 'payment' || !/^\d{1,20}$/.test(paymentId)) {
      return void res.sendStatus(200);
    }
    // Awaited so a notification arriving during warm-up is not lost.
    if (!(await provider.verify())) return void res.sendStatus(503);

    let payment: MercadoPagoPayment;
    try {
      payment = await fetchMercadoPagoPayment(config, paymentId);
    } catch (error) {
      logger.warn(
        { event: 'demo_mercadopago_fetch_failed', error: (error as Error).message },
        'Demo Mercado Pago payment lookup failed',
      );
      return void res.sendStatus(502);
    }
    try {
      await apply(config, paymentId, payment);
      res.sendStatus(200);
    } catch (error) {
      logger.warn(
        { event: 'demo_mercadopago_settle_failed', error: (error as Error).name },
        'Demo Mercado Pago settlement failed',
      );
      res.sendStatus(500);
    }
  };
}
