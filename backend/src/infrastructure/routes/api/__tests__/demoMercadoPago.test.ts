jest.mock('../../../../database/models/db', () => {
  throw new Error('default database forbidden');
});

import { createHmac, randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { OrderStatus } from '../../../../domain/entities/Order';
import type { DemoCheckoutPayment } from '../../../../domain/ports/DemoCheckoutPorts';
import {
  disabledDemoCheckoutProvider,
  getDemoCheckoutProvider,
  setDemoCheckoutProvider,
} from '../../../demoCheckout/provider';
import { encodeReference } from '../../../demoCheckout/mercadoPagoReference';
import { PinoLogger } from '../../../logging/PinoLogger';
import * as rtMod from '../../../maintenance/demoSandboxRuntime';
import errorHandler from '../../../middlewares/errorHandler';
import { createDemoRouter } from '../demo';

const SECRET = 'fake-webhook-secret-for-tests-only-000';
const ENV = {
  DEMO_MERCADOPAGO_MODE: 'test',
  DEMO_MERCADOPAGO_ACCESS_TOKEN: 'TEST-fake-token',
  DEMO_MERCADOPAGO_WEBHOOK_SECRET: SECRET,
  DEMO_MERCADOPAGO_NOTIFICATION_URL: 'https://api.example.test/api/demo/webhooks/mercadopago',
  DEMO_MERCADOPAGO_RETURN_ORIGIN: 'https://shop.example.test',
  DEMO_MERCADOPAGO_TEST_SELLER_ID: '4242',
};
const SELLER = { id: 4242, site_id: 'MLA', tags: ['test_user'] };
const ME = 'https://api.mercadolibre.com/users/me';
const PAYMENT = 'https://api.mercadopago.com/v1/payments/123';
const lease = { slotId: 'slot-1', leaseId: 'lease-1' };

function makeWorld() {
  const state = { orderStatus: OrderStatus.AWAITING_PAYMENT, leaseId: 'lease-1' };
  const payment: DemoCheckoutPayment = {
    orderId: 1,
    leaseId: 'lease-1',
    delivery: 'pickup',
    address: null,
    method: 'mercadopago',
    status: 'pending',
    shipping: 0,
    total: 5000,
    attempt: 1,
    retryKeys: [],
    reference: 'pref-1',
    redirectUrl: null,
  };
  const entry = async () => ({
    userId: 1,
    orderStatus: state.orderStatus,
    payment: { ...payment },
  });
  const store = {
    captureFence: async () => ({ generation: 1, resetAttemptId: null }),
    assertFence: async () => undefined,
    find: entry,
    lock: entry,
    create: async () => undefined,
    save: jest.fn(async (p: DemoCheckoutPayment) => void Object.assign(payment, p)),
  };
  const orders = {
    transitionStatus: async (_id: number, _from: OrderStatus, to: OrderStatus) => {
      state.orderStatus = to;
      return true;
    },
  };
  const repositories = {
    get: () => ({}),
    getShoppingCartRepository: () => ({}),
    getOrderRepository: () => orders,
    getUnitOfWork: () => ({
      runInTransaction: <T>(work: (tx: unknown) => Promise<T>) => work({}),
    }),
    getDemoCheckoutStore: () => store,
  };
  const listSlotsByStatus = async () => [
    {
      id: 'slot-1',
      leaseId: state.leaseId,
      status: 'leased',
      idleExpiresAt: new Date(Date.now() + 6e4),
      absoluteExpiresAt: new Date(Date.now() + 3e5),
    },
  ];
  rtMod.setActiveDemoSandboxRuntime({
    slotRepository: { listSlotsByStatus },
    repositories,
    jwtSecret: 'sandbox-secret-at-least-32-chars-long-002',
    leasePolicy: { idleTimeoutMs: 6e4, maxLifetimeMs: 3e5 },
  } as unknown as rtMod.DemoSandboxRuntimeHandle);
  return { state, payment, store };
}

const appFor = (env: NodeJS.ProcessEnv) =>
  express()
    .use(express.json(), cookieParser())
    .use('/api/demo', createDemoRouter({ env }))
    .use(errorHandler);

// No test may reach the network: every fetch is answered here.
const provider = (
  over: Record<string, unknown> = {},
  identity: Record<string, unknown> = SELLER,
  ref = encodeReference(SECRET, { ...lease, orderId: 1, attempt: 1 }),
) =>
  jest.spyOn(globalThis, 'fetch').mockImplementation(
    async (url) =>
      new Response(
        JSON.stringify(
          url === ME
            ? identity
            : {
                id: 123,
                collector_id: 4242,
                live_mode: false,
                status: 'approved',
                currency_id: 'ARS',
                transaction_amount: 5000,
                external_reference: ref,
                ...over,
              },
        ),
      ),
  );

const urls = (fetch: ReturnType<typeof provider>) => fetch.mock.calls.map(([url]) => url);

function notify(env: NodeJS.ProcessEnv = ENV, over: { secret?: string; query?: string } = {}) {
  const ts = Date.now();
  const requestId = randomUUID();
  const v1 = createHmac('sha256', over.secret ?? SECRET)
    .update(`id:123;request-id:${requestId};ts:${ts};`)
    .digest('hex');
  return request(appFor(env))
    .post(`/api/demo/webhooks/mercadopago?${over.query ?? 'data.id=123&type=payment'}`)
    .set('x-request-id', requestId)
    .set('x-signature', `ts=${ts},v1=${v1}`)
    .send({ data: { id: '999' }, live_mode: false });
}

afterEach(() => {
  jest.restoreAllMocks();
  rtMod.setActiveDemoSandboxRuntime(null);
  setDemoCheckoutProvider(disabledDemoCheckoutProvider);
});

describe('/api/demo/webhooks/mercadopago', () => {
  it('stays off without complete test configuration', async () => {
    const fetch = provider();
    const res = await notify({ ...ENV, DEMO_MERCADOPAGO_MODE: undefined });
    expect(res.status).toBe(404);
    expect(getDemoCheckoutProvider().isEnabled()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('enables the provider and settles from the authoritative payment only', async () => {
    const world = makeWorld();
    const fetch = provider();
    expect((await notify()).status).toBe(200);
    expect(getDemoCheckoutProvider().isEnabled()).toBe(true);
    expect(urls(fetch)).toEqual([ME, PAYMENT]);
    expect(world.state.orderStatus).toBe(OrderStatus.PAID);
    expect(world.payment.status).toBe('approved');
    expect((await notify()).status).toBe(200);
    expect(world.store.save).toHaveBeenCalledTimes(1);
  });

  it.each(['rejected', 'cancelled'])('maps %s to a retryable rejection', async (status) => {
    const world = makeWorld();
    provider({ status });
    expect((await notify()).status).toBe(200);
    expect(world.payment.status).toBe('rejected');
  });

  it.each(['5000', '5000.00'])('settles the text amount %s', async (transaction_amount) => {
    const world = makeWorld();
    provider({ transaction_amount });
    expect((await notify()).status).toBe(200);
    expect(world.payment.status).toBe('approved');
  });

  const ignored = (reason: string) => [
    { event: 'demo_mercadopago_notification_ignored', reason },
    'Demo Mercado Pago notification ignored',
  ];

  it.each([
    ['live mode', { live_mode: true }, 'live_mode'],
    ['missing live_mode', { live_mode: undefined }, 'live_mode'],
    ['another currency', { currency_id: 'USD' }, 'currency'],
    ['an imprecise amount', { transaction_amount: '5000.001' }, 'amount'],
    ['another payment id', { id: 456 }, 'payment_id'],
    ['another collector', { collector_id: 4243 }, 'collector'],
    ['missing collector', { collector_id: undefined }, 'collector'],
    ['text collector', { collector_id: '4242' }, 'collector'],
    ['refund', { status: 'refunded' }, 'status'],
    ['forged reference', { external_reference: 'slot-1' }, 'reference'],
  ])('ignores a payment with %s', async (_name, over, reason) => {
    const warn = jest.spyOn(PinoLogger.prototype, 'warn').mockImplementation(() => undefined);
    const world = makeWorld();
    provider(over);
    expect((await notify()).status).toBe(200);
    expect(world.store.save).not.toHaveBeenCalled();
    expect(world.state.orderStatus).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(warn.mock.calls).toEqual([ignored(reason)]);
  });

  it('leaves another amount to settlement', async () => {
    const warn = jest.spyOn(PinoLogger.prototype, 'warn').mockImplementation(() => undefined);
    const world = makeWorld();
    provider({ transaction_amount: 1 });
    expect((await notify()).status).toBe(200);
    expect(world.store.save).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      [
        { event: 'demo_mercadopago_amount_mismatch', orderId: 1 },
        'Demo Mercado Pago payment amount does not match the order',
      ],
    ]);
  });

  it('reports why a trusted or unrelated notification had no effect', async () => {
    const warn = jest.spyOn(PinoLogger.prototype, 'warn').mockImplementation(() => undefined);
    const world = makeWorld();
    provider();
    await notify(ENV, { query: 'data.id=123&type=merchant_order' });
    world.state.leaseId = 'lease-2';
    await notify();
    world.state.leaseId = 'lease-1';
    world.payment.attempt = 2;
    await notify();
    expect(warn.mock.calls).toEqual([ignored('topic'), ignored('lease'), ignored('stale')]);
  });

  it.each(['TEST-fake-token', 'APP_USR-fake-token'])(
    'neither advertises nor settles for an unverified seller with %s',
    async (token) => {
      const world = makeWorld();
      const fetch = provider({}, { ...SELLER, tags: ['normal'] });
      const env = { ...ENV, DEMO_MERCADOPAGO_ACCESS_TOKEN: token };
      expect((await notify(env)).status).toBe(503);
      expect(getDemoCheckoutProvider().isEnabled()).toBe(false);
      expect(urls(fetch)).toEqual([ME]);
      expect(world.store.save).not.toHaveBeenCalled();
    },
  );

  it('does not apply a reference from another lease or a superseded attempt', async () => {
    const world = makeWorld();
    provider();
    world.state.leaseId = 'lease-2';
    expect((await notify()).status).toBe(200);
    world.state.leaseId = 'lease-1';
    world.payment.attempt = 2;
    expect((await notify()).status).toBe(200);
    expect(world.store.save).not.toHaveBeenCalled();
  });

  it('rejects bad signatures before any provider call and ignores other topics', async () => {
    makeWorld();
    const fetch = provider();
    expect((await notify(ENV, { secret: 'wrong' })).status).toBe(401);
    expect((await notify(ENV, { query: 'data.id=124&type=payment' })).status).toBe(401);
    expect((await notify(ENV, { query: 'data.id=123&type=merchant_order' })).status).toBe(200);
    expect(urls(fetch)).not.toContain(PAYMENT);
  });

  it('asks for redelivery when the payment cannot be fetched or stored', async () => {
    const world = makeWorld();
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url === ME) return new Response(JSON.stringify(SELLER));
      throw new Error('timeout');
    });
    expect((await notify()).status).toBe(502);
    fetch.mockRestore();
    provider();
    world.store.save.mockRejectedValueOnce(new Error('db down'));
    expect((await notify()).status).toBe(500);
  });
});
