import type { Request, RequestHandler, Response } from 'express';
import type { DemoSandboxSlotQueryPort } from '../../domain/ports/DemoSandboxSlotRepositoryPort';
import { fetchMercadoPagoPayment, type DemoMercadoPagoProvider } from './mercadoPagoClient';
import type { DemoMercadoPagoConfig } from './mercadoPagoConfig';
import { readMercadoPagoPayment, type MercadoPagoPayment } from './mercadoPagoPayment';
import { leaseTag } from './mercadoPagoReference';
import { isValidMercadoPagoSignature } from './mercadoPagoSignature';
import { settleDemoCheckoutPayment } from './settle';
import { PinoLogger } from '../logging/PinoLogger';
import * as rtMod from '../maintenance/demoSandboxRuntime';

const logger = new PinoLogger();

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

// Reasons are a fixed vocabulary: nothing from the provider or the buyer is logged.
function ignored(reason: string): void {
  logger.warn(
    { event: 'demo_mercadopago_notification_ignored', reason },
    'Demo Mercado Pago notification ignored',
  );
}

async function apply(
  config: DemoMercadoPagoConfig,
  paymentId: string,
  payment: MercadoPagoPayment,
): Promise<void> {
  if (String(payment.id) !== paymentId) return ignored('payment_id');
  const read = readMercadoPagoPayment(config, payment);
  if (read.rejection !== null) return ignored(read.rejection);
  const { reference, status, cents } = read;
  const lease = await findLease(config.secret, reference.tag);
  if (!lease) return ignored('lease');
  const result = await settleDemoCheckoutPayment({
    ...lease,
    orderId: reference.orderId,
    attempt: reference.attempt,
    status,
    amount: cents / 100,
    currency: 'ARS',
    reference: paymentId,
  });
  if (result === 'stale') ignored('stale');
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
      ignored('topic');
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
