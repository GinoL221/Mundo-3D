jest.mock('../../../../database/models/db', () => {
  throw new Error('default database forbidden');
});

import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { mapToOrderDTO } from '../../../../application/dtos/OrderDTO';
import { CancelOrderUseCase } from '../../../../application/use-cases/CancelOrderUseCase';
import type { DemoSandboxSlotSnapshot as Snap } from '../../../../domain/entities/DemoSandboxSlot';
import { Order, OrderStatus } from '../../../../domain/entities/Order';
import { OrderItem } from '../../../../domain/entities/OrderItem';
import { CartStatus, ShoppingCart } from '../../../../domain/entities/ShoppingCart';
import { DemoCheckoutException } from '../../../../domain/exceptions/DemoCheckoutException';
import {
  DemoCheckoutProviderRejection,
  paymentResult,
  type DemoCheckoutPayment,
  type DemoCheckoutProviderPort,
} from '../../../../domain/ports/DemoCheckoutPorts';
import { Role } from '../../../../domain/Role';
import {
  disabledDemoCheckoutProvider,
  setDemoCheckoutProvider,
} from '../../../demoCheckout/provider';
import { PinoLogger } from '../../../logging/PinoLogger';
import { settleDemoCheckoutPayment } from '../../../demoCheckout/settle';
import * as rtMod from '../../../maintenance/demoSandboxRuntime';
import * as ses from '../../../middlewares/demoSandboxSession';
import errorHandler from '../../../middlewares/errorHandler';
import * as ck from '../../../security/demoSandboxCookies';
import { issueDemoSandboxCsrfToken } from '../../../security/demoSandboxCsrfToken';
import { createDemoRouter } from '../demo';

// Keeps the first deadline per lease, like the real one-shot reservation.
const mockDeadlines = new Map<string, Date>();
jest.mock('../../../persistence/SequelizeDemoCheckoutGrace', () => ({
  SequelizeDemoCheckoutGrace: class {
    async reserve(leaseId: string, deadline: Date) {
      if (!mockDeadlines.has(leaseId)) mockDeadlines.set(leaseId, deadline);
      return mockDeadlines.get(leaseId)!;
    }
  },
}));

const SEC = 'sandbox-secret-at-least-32-chars-long-002';
const BASE = '/api/demo/orders';

function makeWorld() {
  const orders: Order[] = [];
  const payments = new Map<number, DemoCheckoutPayment>();
  mockDeadlines.clear();
  const state = { cartQuantity: 2, stock: 10, fence: 1, resetOnNextTx: false, openTx: 0 };
  let queue: Promise<unknown> = Promise.resolve();
  const withStatus = (o: Order, status: OrderStatus) =>
    new Order(o.idOrder, o.idUser, o.idempotencyKey, status, o.items, o.createdAt);
  const orderRepo = {
    findByIdempotencyKey: async (u: number, k: string) =>
      orders.find((o) => o.idUser === u && o.idempotencyKey === k) ?? null,
    createWithItems: async (input: {
      idUser: number;
      idempotencyKey: string;
      items: { idProduct: number; productName: string; quantity: number; unitPrice: number }[];
    }) => {
      const id = orders.length + 1;
      const items = input.items.map(
        (x, i) => new OrderItem(i + 1, id, x.idProduct, x.productName, x.quantity, x.unitPrice),
      );
      const order = new Order(
        id,
        input.idUser,
        input.idempotencyKey,
        OrderStatus.AWAITING_PAYMENT,
        items,
        new Date(),
      );
      orders.push(order);
      return order;
    },
    findById: async (id: number) => orders.find((o) => o.idOrder === id) ?? null,
    findAll: async () => [...orders].reverse(),
    findByUserId: async (u: number) => {
      const mine = orders.filter((o) => o.idUser === u);
      return { orders: mine, total: mine.length };
    },
    transitionStatus: async (id: number, from: OrderStatus, to: OrderStatus) => {
      const index = orders.findIndex((o) => o.idOrder === id && o.status === from);
      if (index < 0) return false;
      orders[index] = withStatus(orders[index]!, to);
      return true;
    },
    attachPaymentReference: async () => undefined,
  };
  const found = async (id: number) => {
    const order = orders.find((o) => o.idOrder === id);
    const payment = payments.get(id);
    if (!order || !payment) return null;
    return { userId: order.idUser, orderStatus: order.status, payment: { ...payment } };
  };
  const store = {
    captureFence: async () => ({ generation: state.fence, resetAttemptId: null }),
    assertFence: async (snapshot: { generation: number }) => {
      if (snapshot.generation !== state.fence) throw new DemoCheckoutException('SANDBOX_RESET');
    },
    find: found,
    findResults: async (ids: number[]) =>
      new Map(
        ids.flatMap((id) => {
          const payment = payments.get(id);
          return payment
            ? [[id, { method: payment.method, status: paymentResult(payment) }] as const]
            : [];
        }),
      ),
    lock: found,
    create: async (p: DemoCheckoutPayment) => void payments.set(p.orderId, { ...p }),
    save: async (p: DemoCheckoutPayment) => void payments.set(p.orderId, { ...p }),
    addShippingLine: async (orderId: number, amount: number) => {
      const index = orders.findIndex((o) => o.idOrder === orderId);
      const o = orders[index]!;
      const line = new OrderItem(o.items.length + 1, orderId, null, 'Envío', 1, amount);
      orders[index] = new Order(
        o.idOrder,
        o.idUser,
        o.idempotencyKey,
        o.status,
        [...o.items, line],
        o.createdAt,
      );
    },
  };
  const productRepo = {
    adjustStock: jest.fn(async (id: number, delta: number) => {
      state.stock += delta;
      return { idProduct: id, nameProduct: 'Figura', price: 2500 };
    }),
    restoreStock: jest.fn(async (_id: number, quantity: number) => {
      state.stock += quantity;
    }),
    findById: async () => null,
  };
  const cartRepo = {
    findActiveForUpdate: async (u: number) =>
      state.cartQuantity
        ? [new ShoppingCart(1, u, 1, state.cartQuantity, 2500, CartStatus.ACTIVE)]
        : [],
    markOrdered: async (_u: number, ids: number[]) => {
      state.cartQuantity = 0;
      return ids.length;
    },
  };
  const uow = {
    // Serialised, standing in for the row locks.
    runInTransaction: <T>(work: (tx: unknown) => Promise<T>): Promise<T> => {
      const run = queue.then(async () => {
        if (state.resetOnNextTx) state.fence += 1;
        state.openTx += 1;
        try {
          return await work({});
        } finally {
          state.openTx -= 1;
        }
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
  const repositories = {
    get: () => productRepo,
    getShoppingCartRepository: () => cartRepo,
    getOrderRepository: () => orderRepo,
    getUnitOfWork: () => uow,
    getDemoCheckoutStore: () => store,
    getUserRepository: () => ({ findByIds: async () => [] }),
    getCategoryRepository: () => ({}),
    getFranchiseRepository: () => ({}),
    getCustomCommissionRequestRepository: () => ({}),
  };
  const now = Date.now();
  const slot = {
    id: 'slot-1',
    leaseId: 'lease-1',
    status: 'leased',
    idleExpiresAt: new Date(now + 6e4),
    absoluteExpiresAt: new Date(now + 3e5),
  } as unknown as Snap;
  const extendCheckoutIdle = jest.fn(async (_slot: string, _lease: string, deadline: Date) => {
    expect(state.openTx).toBe(0);
    const cap = Math.min(deadline.getTime(), slot.absoluteExpiresAt!.getTime());
    const idle = new Date(Math.max(slot.idleExpiresAt!.getTime(), cap));
    Object.assign(slot, { idleExpiresAt: idle });
    return idle;
  });
  const slotRepository = {
    recordLeaseActivity: async () => slot,
    listSlotsByStatus: async () => [slot],
    extendCheckoutIdle,
  };
  const connection = {};
  rtMod.setActiveDemoSandboxRuntime({
    slotRepository,
    repositories,
    connections: { get: () => connection },
    jwtSecret: SEC,
    leasePolicy: { idleTimeoutMs: 6e4, maxLifetimeMs: 3e5 },
  } as unknown as rtMod.DemoSandboxRuntimeHandle);
  return {
    orders,
    payments,
    state,
    orderRepo,
    productRepo,
    uow,
    slot,
    slotRepository,
    extendCheckoutIdle,
    store,
  };
}

const creds = (userId: number, role = Role.USER) => {
  const claims = { slotId: 'slot-1', leaseId: 'lease-1', userId };
  const access = ses.signDemoSandboxAccessToken({ ...claims, role }, SEC);
  const csrf = issueDemoSandboxCsrfToken(claims, SEC);
  return {
    cookies: [`${ck.DEMO_AUTH_COOKIE}=${access}`, `${ck.DEMO_CSRF_COOKIE}=${csrf}`],
    csrf,
  };
};
const app = express().use(express.json(), cookieParser());
app.use('/api/demo', createDemoRouter({ reconcileLimiterMax: 1000 })).use(errorHandler);
const buyer = creds(1);
const get = (path: string, who = buyer) =>
  request(app).get(`${BASE}${path}`).set('Cookie', who.cookies);
const post = (path: string, body: object, key?: string, who = buyer) => {
  const r = request(app)
    .post(`${BASE}${path}`)
    .set('Cookie', who.cookies)
    .set('x-csrf-token', who.csrf);
  return (key ? r.set('Idempotency-Key', key) : r).send(body);
};
const card = (outcome?: string) => ({ delivery: 'pickup', method: 'card', outcome });
const issueQr = (who = buyer) =>
  request(app)
    .post(`${BASE}/1/payment/qr`)
    .set('Cookie', who.cookies)
    .set('x-csrf-token', who.csrf);

afterEach(() => {
  jest.useRealTimers();
  rtMod.setActiveDemoSandboxRuntime(null);
  setDemoCheckoutProvider(disabledDemoCheckoutProvider);
});

describe('/api/demo checkout', () => {
  it('issues a buyer-only QR and previews anonymously without exposing the lease', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'qr-checkout');
    expect((await issueQr(creds(9))).status).toBe(404);
    expect((await issueQr(creds(2, Role.ADMIN))).status).toBe(403);
    expect((await issueQr({ ...buyer, csrf: 'bad' })).status).toBe(403);
    expect((await post('/1/payment/qr', {})).status).toBe(400);
    const issued = await issueQr();
    expect(issued.status).toBe(200);
    expect(issued.headers['cache-control']).toContain('no-store');
    expect(issued.body.token).toMatch(/^[A-Za-z0-9_-]{1,512}$/);
    expect(new Date(issued.body.serverNow).toISOString()).toBe(issued.body.serverNow);
    const preview = await request(app)
      .post('/api/demo/qr/preview')
      .send({ token: issued.body.token });
    expect(preview.status).toBe(200);
    expect(preview.headers['cache-control']).toContain('no-store');
    expect(preview.body).toEqual({
      orderId: 1,
      amount: '5000.00',
      expiresAt: issued.body.expiresAt,
      serverNow: expect.any(String),
    });
    expect(new Date(preview.body.serverNow).toISOString()).toBe(preview.body.serverNow);
    expect(world.extendCheckoutIdle).not.toHaveBeenCalled();
    expect(
      (await request(app).post('/api/demo/qr/preview').send({ token: 'invalid' })).status,
    ).toBe(400);
  });

  it('marks disabled QR responses no-store', async () => {
    rtMod.setActiveDemoSandboxRuntime(null);
    const response = await request(app).post('/api/demo/qr/preview').send({ token: 'invalid' });
    expect(response.status).toBe(404);
    expect(response.headers['cache-control']).toContain('no-store');
  });

  it('rate limits QR requests before settlement can mutate the order', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'qr-limit');
    const limited = express().use(express.json(), cookieParser());
    limited.use('/api/demo', createDemoRouter()).use(errorHandler);
    const issued = await request(limited)
      .post('/api/demo/orders/1/payment/qr')
      .set('Cookie', buyer.cookies)
      .set('x-csrf-token', buyer.csrf);
    expect(issued.status).toBe(200);
    for (let i = 0; i < 59; i++) {
      expect(
        (await request(limited).post('/api/demo/qr/preview').send({ token: 'invalid' })).status,
      ).toBe(400);
    }
    const rejected = await request(limited)
      .post('/api/demo/qr/resolve')
      .send({ token: issued.body.token, outcome: 'approved' });
    expect(rejected.status).toBe(429);
    expect(rejected.headers['cache-control']).toContain('no-store');
    expect(world.payments.get(1)!.status).toBe('pending');
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
  });

  it('settles only one decision across codes and invalidates codes on retry', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'qr-race');
    const first = (await issueQr()).body.token;
    const second = (await issueQr()).body.token;
    const resolve = (token: string, outcome: string) =>
      request(app).post('/api/demo/qr/resolve').send({ token, outcome });
    const results = await Promise.all([resolve(first, 'rejected'), resolve(second, 'approved')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(world.payments.get(1)!.status).toBe(results.find((r) => r.status === 200)!.body.status);
    expect((await resolve(first, 'approved')).status).toBe(409);
    if (world.payments.get(1)!.status === 'rejected') {
      expect((await post('/1/payment/retry', {}, 'qr-retry')).status).toBe(200);
      expect((await resolve(first, 'approved')).status).toBe(409);
    }
    expect(world.extendCheckoutIdle).not.toHaveBeenCalled();
  });

  it('rejects replay and old codes after retry, while a new code can approve', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'qr-retry-flow');
    const old = (await issueQr()).body.token;
    const resolve = (token: string, outcome: string) =>
      request(app).post('/api/demo/qr/resolve').send({ token, outcome });
    expect((await resolve(old, 'rejected')).body).toEqual({ status: 'rejected' });
    expect((await resolve(old, 'rejected')).status).toBe(409);
    expect((await post('/1/payment/retry', {}, 'qr-next')).status).toBe(200);
    expect((await resolve(old, 'approved')).status).toBe(409);
    const next = (await issueQr()).body.token;
    expect((await resolve(next, 'approved')).body).toEqual({ status: 'approved' });
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    expect((await resolve(next, 'approved')).status).toBe(409);
    expect((await issueQr()).status).toBe(409);
  });

  it('does not settle a manually cancelled or paid order', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'qr-cancel');
    const token = (await issueQr()).body.token;
    await world.orderRepo.transitionStatus(1, OrderStatus.AWAITING_PAYMENT, OrderStatus.CANCELLED);
    expect(
      (await request(app).post('/api/demo/qr/resolve').send({ token, outcome: 'approved' })).status,
    ).toBe(409);
    expect(world.payments.get(1)!.status).toBe('pending');
    expect((await issueQr()).status).toBe(409);
  });

  it('rejects expired, stale-lease, reset and malformed QR requests', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'qr-expiry');
    const issued = (await issueQr()).body;
    const preview = (body: object) => request(app).post('/api/demo/qr/preview').send(body);
    expect((await preview({ token: issued.token, extra: true })).status).toBe(400);
    expect((await preview({ token: `${issued.token}.` })).status).toBe(400);
    world.state.fence++;
    expect((await preview({ token: issued.token })).status).toBe(409);
    world.state.fence--;
    world.slot.idleExpiresAt = new Date(Date.now() - 1);
    expect((await preview({ token: issued.token })).status).toBe(409);
    world.slot.idleExpiresAt = new Date(Date.now() + 60_000);
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(issued.expiresAt));
    expect((await preview({ token: issued.token })).status).toBe(409);
    jest.restoreAllMocks();
  });

  it('rejects a resolution when token expiry passes during the locked lease read', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'qr-delay');
    const issued = (await issueQr()).body;
    const expires = Date.parse(issued.expiresAt);
    world.slot.idleExpiresAt = new Date(expires + 60_000);
    world.slot.absoluteExpiresAt = new Date(expires + 60_000);
    let now = expires - 1;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    let reads = 0;
    const control = jest
      .spyOn(world.slotRepository, 'listSlotsByStatus')
      .mockImplementation(async () => {
        if (++reads === 2) now = expires;
        return [world.slot];
      });
    const res = await request(app)
      .post('/api/demo/qr/resolve')
      .send({ token: issued.token, outcome: 'approved' });
    expect(res.status).toBe(409);
    expect(world.payments.get(1)!.status).toBe('pending');
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
    clock.mockRestore();
    control.mockRestore();
  });

  it('approves a shipped card purchase with fixed shipping and replays the same key', async () => {
    const world = makeWorld();
    const body = { delivery: 'shipping', address: 'centro', method: 'card' };
    const first = await post('/checkout', body, 'k1');
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      orderId: 1,
      status: 'approved',
      delivery: 'shipping',
      address: 'centro',
      method: 'card',
      shipping: 3500,
      total: 8500,
    });
    const replay = await post('/checkout', body, 'k1');
    expect(replay.body).toEqual(first.body);
    expect([world.orders.length, world.state.stock]).toEqual([1, 8]);
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    expect((await get('/1/payment')).body).toEqual(first.body);
    // Buyer and workshop order DTOs derive their total from the items.
    const dto = mapToOrderDTO(world.orders[0]!);
    expect(dto.totalAmount).toBe(first.body.total);
    expect(dto.items.map((i) => [i.idProduct, i.productName, i.quantity, i.subtotal])).toEqual([
      [1, expect.any(String), 2, 5000],
      [null, 'Envío', 1, 3500],
    ]);
  });

  it('adds no shipping line on pickup and restocks only products on cancellation', async () => {
    const world = makeWorld();
    await post('/checkout', card(), 'k1');
    expect([world.orders[0]!.items.length, world.orders[0]!.totalAmount]).toEqual([1, 5000]);
    world.state.cartQuantity = 1;
    const shipped = { delivery: 'shipping', address: 'norte', method: 'transfer' };
    await post('/checkout', shipped, 'k2');
    const cancel = new CancelOrderUseCase(
      world.uow as never,
      world.orderRepo as never,
      world.productRepo as never,
    );
    expect((await cancel.execute(2, 1, false)).totalAmount).toBe(6000);
    expect(world.productRepo.restoreStock).toHaveBeenLastCalledWith(1, 1, {});
    expect(world.state.stock).toBe(8);
  });

  it('rejects invalid input, missing keys, non-buyers, bad CSRF and unavailable provider', async () => {
    const world = makeWorld();
    const invalid = [
      { delivery: 'shipping', method: 'card' },
      { delivery: 'shipping', address: 'centro', method: 'cash' },
      { delivery: 'pickup', address: 'norte', method: 'card' },
      { delivery: 'pickup', method: 'crypto' },
      { delivery: 'pickup', method: 'card', outcome: 'maybe' },
    ];
    for (const body of invalid) expect((await post('/checkout', body, 'k')).status).toBe(400);
    expect((await post('/checkout', card())).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await post('/checkout', card(), 'x'.repeat(65))).status).toBe(400);
    expect((await post('/checkout', card(), 'k', creds(2, Role.ADMIN))).status).toBe(403);
    expect((await post('/checkout', card(), 'k', { ...buyer, csrf: 'no' })).status).toBe(403);
    const mp = await post('/checkout', { delivery: 'pickup', method: 'mercadopago' }, 'k');
    expect([mp.status, mp.body.code]).toEqual([409, 'PROVIDER_UNAVAILABLE']);
    expect((await get('/checkout/options')).body).toMatchObject({ mercadoPago: false });
    expect(world.orders).toHaveLength(0);
  });

  it('creates no order when the confirmed price is not the current one', async () => {
    const world = makeWorld();
    const buy = (unitPrice: unknown, key: string) =>
      post('/checkout', { ...card(), items: [{ productId: 1, quantity: 2, unitPrice }] }, key);

    const changed = await buy(2000, 'k1');
    expect([changed.status, changed.body.code]).toEqual([409, 'PRICE_CHANGED']);
    expect(changed.body.priceChanges).toEqual([
      { idProduct: 1, productName: 'Figura', previousPrice: 2000, currentPrice: 2500 },
    ]);
    expect((await buy('2500', 'k1')).body.code).toBe('INVALID_CHECKOUT');
    expect(world.orders).toHaveLength(0);

    expect((await buy(2500, 'k1')).status).toBe(201);
    expect((await buy(2000, 'k1')).status).toBe(201);
    expect(world.orders).toHaveLength(1);
  });

  it('retries a rejected payment idempotently and only while rejected', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    expect((await post('/1/payment/retry', { outcome: 'rejected' })).status).toBe(400);
    const again = await post('/1/payment/retry', { outcome: 'rejected' }, 'r1');
    expect(again.body.status).toBe('rejected');
    const ok = await post('/1/payment/retry', { outcome: 'approved' }, 'r2');
    expect([ok.status, ok.body.status]).toEqual([200, 'approved']);
    const replay = await post('/1/payment/retry', { outcome: 'rejected' }, 'r1');
    expect(replay.body.status).toBe('approved');
    expect(world.payments.get(1)!.attempt).toBe(3);
    const late = await post('/1/payment/retry', { outcome: 'approved' }, 'r3');
    expect([late.status, late.body.code]).toEqual([409, 'PAYMENT_NOT_RETRYABLE']);
    expect(world.state.stock).toBe(8);
  });

  it('reflects manual confirmation and cancellation and hides foreign orders', async () => {
    const world = makeWorld();
    await post('/checkout', { delivery: 'pickup', method: 'transfer' }, 'k1');
    expect((await get('/1/payment')).body.status).toBe('pending');
    await world.orderRepo.transitionStatus(1, OrderStatus.AWAITING_PAYMENT, OrderStatus.PAID);
    expect((await get('/1/payment')).body.status).toBe('approved');
    world.state.cartQuantity = 1;
    await post('/checkout', card('rejected'), 'k2');
    await world.orderRepo.transitionStatus(2, OrderStatus.AWAITING_PAYMENT, OrderStatus.CANCELLED);
    expect((await get('/2/payment')).body.status).toBe('cancelled');
    expect((await post('/2/payment/retry', { outcome: 'approved' }, 'r')).status).toBe(409);
    expect((await get('/1/payment', creds(9))).status).toBe(404);
    expect((await post('/1/payment/retry', {}, 'r', creds(9))).status).toBe(404);
  });

  it('S2 lets the buyer cancel only an own unpaid order and restocks once', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    expect(world.state.stock).toBe(8);
    expect((await post('/1/cancel', {}, undefined, creds(9))).status).toBe(404);
    expect((await post('/1/cancel', {}, undefined, creds(3, Role.STAFF))).status).toBe(403);
    expect(world.state.stock).toBe(8);
    const results = await Promise.all([post('/1/cancel', {}), post('/1/cancel', {})]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(world.state.stock).toBe(10);
    expect((await get('/1/payment')).body.status).toBe('cancelled');
    expect((await post('/1/payment/retry', { method: 'transfer' }, 'r1')).status).toBe(409);
  });

  it('S3 shows the workshop a rejection and keeps it after a manual confirmation', async () => {
    await makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    const [admin, staff] = [creds(2, Role.ADMIN), creds(3, Role.STAFF)];
    const payment = { method: 'card', status: 'rejected' };
    expect((await get('', staff)).body[0].payment).toEqual(payment);
    expect((await post('/1/confirm-payment', {}, undefined, staff)).status).toBe(403);
    expect((await post('/1/confirm-payment', {}, undefined, admin)).body.status).toBe('PAID');
    expect((await get('', admin)).body[0]).toMatchObject({ status: 'PAID', payment });
    expect((await get('/1/payment')).body.status).toBe('approved');
  });

  it('S2 cancels nothing when the slot is reset after the request was authorized', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    const before = structuredClone([world.orders, world.state.stock]);
    world.state.resetOnNextTx = true;
    const res = await post('/1/cancel', {});
    expect([res.status, res.body.code]).toEqual([409, 'SANDBOX_RESET']);
    expect([world.orders, world.state.stock]).toEqual(before);
  });

  it('S2 takes the fence before any order row, like every checkout transaction', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    const calls: string[] = [];
    const [fence, lock] = [world.store.assertFence, world.store.lock];
    jest.spyOn(world.store, 'assertFence').mockImplementation(async (snapshot) => {
      calls.push('fence');
      return fence(snapshot);
    });
    jest.spyOn(world.store, 'lock').mockImplementation(async (id) => {
      calls.push('order');
      return lock(id);
    });
    expect((await post('/1/cancel', {})).status).toBe(200);
    expect(calls).toEqual(['fence', 'order']);
  });

  it('S2 refuses to cancel a paid order', async () => {
    const world = makeWorld();
    await post('/checkout', card('approved'), 'k1');
    const res = await post('/1/cancel', {});
    expect([res.status, res.body.code]).toEqual([409, 'ILLEGAL_ORDER_TRANSITION']);
    expect([world.orders[0]!.status, world.state.stock]).toEqual([OrderStatus.PAID, 8]);
  });

  it('serves shipping-inclusive totals to buyer, admin and staff order reads', async () => {
    const world = makeWorld();
    const body = { delivery: 'shipping', address: 'centro', method: 'transfer' };
    const { total } = (await post('/checkout', body, 'k1')).body;
    const admin = creds(2, Role.ADMIN);
    expect((await get('/1')).body.totalAmount).toBe(total);
    expect((await get('/mine')).body.orders[0].totalAmount).toBe(total);
    expect((await get('/1', admin)).body.totalAmount).toBe(total);
    expect((await get('', admin)).body[0].totalAmount).toBe(total);
    expect((await get('', creds(3, Role.STAFF))).body[0].totalAmount).toBe(total);
    const cancelled = await post('/1/cancel', {}, undefined, admin);
    expect([cancelled.status, cancelled.body.totalAmount]).toEqual([200, total]);
    expect(world.productRepo.adjustStock.mock.calls.map(([id]) => id)).toEqual([1]);
    expect(world.productRepo.restoreStock.mock.calls.map(([id]) => id)).toEqual([1]);
    expect(world.state.stock).toBe(10);
  });

  it('S1 records methods on attempts and replays the initial method rather than the current method', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'original-method');
    await post('/1/payment/retry', { outcome: 'rejected' }, 'method-retry');
    const payment = world.payments.get(1)!;
    expect(payment.attempts?.map((attempt) => attempt.method)).toEqual(['card', 'card']);
    world.payments.set(1, {
      ...payment,
      method: 'transfer',
      attempts: payment.attempts!.map((attempt) =>
        attempt.attempt === 2 ? { ...attempt, method: 'transfer' } : attempt,
      ),
    });
    expect((await post('/checkout', card('rejected'), 'original-method')).status).toBe(201);
    expect(
      (await post('/checkout', { delivery: 'pickup', method: 'transfer' }, 'original-method'))
        .status,
    ).toBe(409);
  });

  const pay = (id: string, installments: number, outcome = 'approved', who = buyer) =>
    post('/1/payment/card', { card: { id, installments }, outcome }, undefined, who);

  it('offers the fictitious cards and the plans each one accepts', async () => {
    makeWorld();
    const { cards, installmentPlans } = (await get('/checkout/options')).body;
    expect(cards.map((c: { type: string }) => c.type)).toEqual([
      'credit',
      'credit',
      'debit',
      'debit',
    ]);
    expect(installmentPlans).toEqual([
      { installments: 1, interestRate: 0 },
      { installments: 3, interestRate: 0 },
      { installments: 6, interestRate: 0.15 },
      { installments: 12, interestRate: 0.35 },
    ]);
    for (const { id, type } of cards) {
      for (const { installments } of installmentPlans) {
        makeWorld();
        await post('/checkout', card('pending'), 'k1');
        const res = await pay(id, installments);
        expect(res.status).toBe(type === 'credit' || installments === 1 ? 200 : 400);
      }
    }
  });

  it('pays a pending order at the gateway without changing its total', async () => {
    const world = makeWorld();
    const pending = await post('/checkout', card('pending'), 'k1');
    expect(pending.body).toMatchObject({ status: 'pending', total: 5000 });
    expect(pending.body).not.toHaveProperty('card');
    const res = await pay('litoral-credit', 6);
    expect([res.status, res.body]).toEqual([
      200,
      {
        ...pending.body,
        status: 'approved',
        card: {
          id: 'litoral-credit',
          name: 'Crédito Litoral',
          type: 'credit',
          lastDigits: '7305',
          installments: 6,
          installmentAmount: 958.33,
          financedTotal: 5750,
        },
      },
    ]);
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    expect((await get('/1/payment')).body).toEqual(res.body);
    expect((await pay('litoral-credit', 6)).body).toEqual(res.body);
    // The checkout request is still the one that created the order.
    expect((await post('/checkout', card('pending'), 'k1')).status).toBe(201);
    expect((await post('/checkout', card('approved'), 'k1')).status).toBe(409);
    expect(world.orders).toHaveLength(1);
  });

  it('pays again with another card after a rejection', async () => {
    const world = makeWorld();
    await post('/checkout', card('pending'), 'k1');
    expect((await pay('aurora-credit', 12, 'rejected')).body.status).toBe('rejected');
    expect((await pay('litoral-debit', 1)).body.code).toBe('PAYMENT_NOT_PAYABLE');
    const retry = { method: 'card', outcome: 'pending' };
    const opened = await post('/1/payment/retry', retry, 'r1');
    expect(opened.body.status).toBe('pending');
    expect(opened.body).not.toHaveProperty('card');
    expect((await pay('litoral-debit', 1)).body).toMatchObject({
      status: 'approved',
      card: { id: 'litoral-debit', installments: 1, financedTotal: 5000 },
    });
    expect((await post('/1/payment/retry', retry, 'r1')).status).toBe(200);
    expect(world.payments.get(1)!.attempts!.map((a) => [a.status, a.card?.id])).toEqual([
      ['rejected', 'aurora-credit'],
      ['approved', 'litoral-debit'],
    ]);
    expect((await post('/checkout', card('pending'), 'k1')).status).toBe(201);
  });

  it('takes one decision per attempt', async () => {
    const world = makeWorld();
    await post('/checkout', card('pending'), 'k1');
    const results = await Promise.all([
      pay('aurora-credit', 3, 'pending'),
      pay('aurora-debit', 1, 'approved'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(world.payments.get(1)!.attempts).toHaveLength(1);
  });

  it('leaves a pending result to the workshop', async () => {
    const world = makeWorld();
    await post('/checkout', card('pending'), 'k1');
    await pay('aurora-credit', 3, 'pending');
    expect((await pay('aurora-credit', 3, 'approved')).status).toBe(409);
    expect((await pay('aurora-credit', 3, 'pending')).body.status).toBe('pending');
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
  });

  it('refuses gateway payments that do not fit, changing nothing', async () => {
    const world = makeWorld();
    await post('/checkout', card('pending'), 'k1');
    const before = structuredClone([world.payments.get(1), world.orders]);
    const valid = { card: { id: 'aurora-credit', installments: 1 }, outcome: 'approved' };
    for (const body of [
      {},
      { outcome: 'approved' },
      { ...valid, outcome: undefined },
      { ...valid, outcome: 'cancelled' },
      { ...valid, card: null },
      { ...valid, card: { id: 'unknown', installments: 1 } },
      { ...valid, card: { id: 'aurora-credit', installments: 2 } },
      { ...valid, card: { id: 'aurora-credit', installments: '3' } },
      { ...valid, card: { id: 'aurora-debit', installments: 3 } },
    ]) {
      const res = await post('/1/payment/card', body);
      expect([res.status, res.body.code]).toEqual([400, 'INVALID_CHECKOUT']);
    }
    expect((await pay('aurora-credit', 1, 'approved', creds(9))).status).toBe(404);
    expect((await pay('aurora-credit', 1, 'approved', creds(2, Role.ADMIN))).status).toBe(403);
    const noCsrf = await pay('aurora-credit', 1, 'approved', { ...buyer, csrf: 'no' });
    expect(noCsrf.status).toBe(403);
    expect([world.payments.get(1), world.orders]).toEqual(before);

    world.state.resetOnNextTx = true;
    expect((await pay('aurora-credit', 1)).body.code).toBe('SANDBOX_RESET');
    expect([world.payments.get(1), world.orders]).toEqual(before);
  });

  it('only pays pending card orders', async () => {
    for (const body of [card('approved'), { delivery: 'pickup', method: 'transfer' }]) {
      makeWorld();
      await post('/checkout', body, 'k1');
      expect((await pay('aurora-credit', 1)).status).toBe(409);
    }
    makeWorld();
    await post('/checkout', card('pending'), 'k1');
    await post('/1/cancel', {});
    expect((await pay('aurora-credit', 1)).status).toBe(409);
  });

  it('S1 journals the original attempt before retrying a null legacy history', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'legacy-history');
    const payment = world.payments.get(1)!;
    world.payments.set(1, { ...payment, attempts: undefined });
    expect((await post('/1/payment/retry', { outcome: 'rejected' }, 'legacy-retry')).status).toBe(
      200,
    );
    expect(world.payments.get(1)!.attempts?.map((item) => [item.attempt, item.method])).toEqual([
      [1, 'card'],
      [2, 'card'],
    ]);
    world.payments.set(1, { ...world.payments.get(1)!, attempts: undefined });
    expect((await post('/1/payment/retry', { outcome: 'rejected' }, 'legacy-retry-2')).status).toBe(
      200,
    );
    expect(world.payments.get(1)!.attempts?.map((item) => [item.attempt, item.method])).toEqual([
      [1, 'card'],
      [3, 'card'],
    ]);
    expect((await post('/checkout', card('rejected'), 'legacy-history')).status).toBe(201);
  });

  it('S1 retries a rejected order with another method without touching order, total or stock', async () => {
    const world = makeWorld();
    const first = await post('/checkout', card('rejected'), 'k1');
    const before = structuredClone([world.orders, world.state]);
    const transfer = { method: 'transfer', outcome: 'rejected' };
    const res = await post('/1/payment/retry', transfer, 'r1');
    expect([res.status, res.body.method, res.body.status, res.body.total]).toEqual([
      200,
      'transfer',
      'rejected',
      first.body.total,
    ]);
    expect((await post('/1/payment/retry', { method: 'cash' }, 'r2')).body).toMatchObject({
      method: 'cash',
      status: 'pending',
    });
    expect(world.payments.get(1)!.attempts!.map((item) => item.method)).toEqual([
      'card',
      'transfer',
      'cash',
    ]);
    expect([world.orders, world.state]).toEqual(before);
    const replay = await post('/checkout', card('rejected'), 'k1');
    expect([replay.status, replay.body.orderId]).toEqual([201, 1]);
    expect([world.orders, world.state]).toEqual(before);
  });

  it('S1 compares the method of a replayed retry', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    await post('/1/payment/retry', { method: 'transfer' }, 'r1');
    const before = structuredClone([...world.payments]);
    for (const body of [{ method: 'transfer' }, {}]) {
      expect((await post('/1/payment/retry', body, 'r1')).status).toBe(200);
    }
    const other = await post('/1/payment/retry', { method: 'qr' }, 'r1');
    expect([other.status, other.body.code]).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    expect([...world.payments]).toEqual(before);
  });

  it('S1 rejects methods that do not fit the order and leaves it untouched', async () => {
    const world = makeWorld();
    const createCheckout = jest.fn();
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout });
    const shipped = { ...card('rejected'), delivery: 'shipping', address: 'centro' };
    await post('/checkout', shipped, 'k1');
    const before = structuredClone([world.orders, [...world.payments], world.state]);
    for (const body of [
      { method: 'cash' },
      { method: 'mercadopago' },
      { method: 'bitcoin' },
      { method: null },
      { method: 'qr', outcome: 'approved' },
    ]) {
      const res = await post('/1/payment/retry', body, 'r1');
      expect([res.status, res.body.code]).toEqual([400, 'INVALID_CHECKOUT']);
    }
    expect([world.orders, [...world.payments], world.state]).toEqual(before);
    expect(createCheckout).not.toHaveBeenCalled();
  });

  it('S1 keeps Mercado Pago retries on Mercado Pago', async () => {
    const world = makeWorld();
    const createCheckout = jest.fn(async () =>
      Promise.reject(new DemoCheckoutProviderRejection('no')),
    );
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout });
    await post('/checkout', { delivery: 'pickup', method: 'mercadopago' }, 'k1');
    const before = structuredClone([...world.payments]);
    for (const method of ['card', 'transfer', 'cash', 'qr']) {
      const res = await post('/1/payment/retry', { method }, 'r1');
      expect([res.status, res.body.code]).toEqual([400, 'INVALID_CHECKOUT']);
    }
    expect([...world.payments]).toEqual(before);
    expect((await post('/1/payment/retry', { method: 'mercadopago' }, 'r1')).status).toBe(200);
    expect(createCheckout).toHaveBeenCalledTimes(2);
  });

  it('S1 kills earlier QR codes when the buyer leaves or returns to QR', async () => {
    const world = makeWorld();
    const answer = (token: string, outcome: string) =>
      request(app).post('/api/demo/qr/resolve').send({ token, outcome });
    await post('/checkout', { delivery: 'pickup', method: 'qr' }, 'k1');
    const spare = (await issueQr()).body.token;
    await answer((await issueQr()).body.token, 'rejected');
    await post('/1/payment/retry', { method: 'card', outcome: 'rejected' }, 'r1');
    expect((await answer(spare, 'approved')).status).toBe(409);
    expect((await issueQr()).status).toBe(409);
    await post('/1/payment/retry', { method: 'qr' }, 'r2');
    expect((await answer(spare, 'approved')).status).toBe(409);
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect((await answer((await issueQr()).body.token, 'approved')).status).toBe(200);
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
  });

  it('replays the identical initial request after retries and rejects a changed one', async () => {
    const world = makeWorld();
    const items = [{ productId: 1, quantity: 2 }];
    const body = {
      delivery: 'shipping',
      address: 'centro',
      method: 'card',
      outcome: 'rejected',
      items,
    };
    await post('/checkout', body, 'k1');
    const changed = [
      { ...body, delivery: 'pickup', address: undefined },
      { ...body, address: 'norte' },
      { ...body, method: 'transfer' },
      { ...body, outcome: 'approved' },
      { ...body, outcome: undefined },
      { ...body, items: [{ productId: 1, quantity: 1 }] },
      { ...body, items: [{ productId: 2, quantity: 2 }] },
      { ...body, items: [...items, { productId: 2, quantity: 1 }] },
    ];
    const expectConflicts = async () => {
      for (const other of changed) {
        const res = await post('/checkout', other, 'k1');
        expect([other, res.status, res.body.code]).toEqual([
          other,
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
        ]);
      }
    };
    await expectConflicts();
    expect((await post('/checkout', body, 'k1')).status).toBe(201);
    await post('/1/payment/retry', { outcome: 'approved' }, 'r1');
    await expectConflicts();
    const replay = await post('/checkout', body, 'k1');
    expect([replay.status, replay.body.status, replay.body.total]).toEqual([201, 'approved', 8500]);
    expect([world.orders.length, world.state.stock, world.payments.get(1)!.attempt]).toEqual([
      1, 8, 2,
    ]);
    expect(world.orders[0]!.items).toHaveLength(2);
  });

  it('does not reuse a key belonging to a plain order', async () => {
    const world = makeWorld();
    await world.orderRepo.createWithItems({
      idUser: 1,
      idempotencyKey: 'plain',
      items: [{ idProduct: 1, productName: 'p', quantity: 1, unitPrice: 1 }],
    });
    const res = await post('/checkout', card(), 'plain');
    expect([res.status, res.body.code]).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
  });

  it('writes nothing when the slot is reset between request start and the transaction', async () => {
    const world = makeWorld();
    world.state.resetOnNextTx = true;
    const res = await post('/checkout', card(), 'k1');
    expect([res.status, res.body.code]).toEqual([409, 'SANDBOX_RESET']);
    expect([world.orders.length, world.state.stock]).toEqual([0, 10]);
  });

  it('delegates to an enabled provider and settles by lease, attempt and amount', async () => {
    const world = makeWorld();
    const createCheckout = jest.fn(async (i: { attempt: number }) => ({
      reference: `pref-${i.attempt}`,
      redirectUrl: `https://sandbox.example/${i.attempt}`,
    }));
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout });
    const body = { delivery: 'pickup', method: 'mercadopago' };
    const res = await post('/checkout', body, 'k1');
    expect(res.body).toMatchObject({ status: 'pending', redirectUrl: 'https://sandbox.example/1' });
    await post('/checkout', body, 'k1');
    expect(createCheckout).toHaveBeenCalledTimes(1);
    expect(createCheckout).toHaveBeenCalledWith({
      slotId: 'slot-1',
      leaseId: 'lease-1',
      orderId: 1,
      attempt: 1,
      amount: 5000,
      currency: 'ARS',
      startsAt: expect.any(String),
      expiresAt: expect.any(String),
    });

    const event = {
      slotId: 'slot-1',
      leaseId: 'lease-1',
      orderId: 1,
      attempt: 1,
      status: 'approved' as const,
      amount: 5000,
      currency: 'ARS',
    };
    await expect(settleDemoCheckoutPayment({ ...event, leaseId: 'old' })).resolves.toBe('stale');
    await expect(settleDemoCheckoutPayment({ ...event, attempt: 2 })).resolves.toBe('stale');
    await expect(settleDemoCheckoutPayment({ ...event, amount: 1 })).resolves.toBe(
      'amount_mismatch',
    );
    await expect(settleDemoCheckoutPayment({ ...event, currency: 'USD' })).resolves.toBe(
      'amount_mismatch',
    );
    await expect(settleDemoCheckoutPayment({ ...event, status: 'rejected' })).resolves.toBe(
      'applied',
    );
    const retried = await post('/1/payment/retry', {}, 'r1');
    expect(retried.body.redirectUrl).toBe('https://sandbox.example/2');
    await expect(settleDemoCheckoutPayment({ ...event, status: 'rejected' })).resolves.toBe(
      'unchanged',
    );
    await expect(settleDemoCheckoutPayment({ ...event, attempt: 2 })).resolves.toBe('applied');
    await expect(
      settleDemoCheckoutPayment({ ...event, attempt: 2, status: 'rejected' }),
    ).resolves.toBe('unchanged');
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    expect((await get('/1/payment')).body.redirectUrl).toBeUndefined();
  });

  it('rejects a simulator outcome for mercadopago on checkout and retry, replays included', async () => {
    const world = makeWorld();
    const createCheckout = jest.fn(async () =>
      Promise.reject(new DemoCheckoutProviderRejection('no')),
    );
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout });
    const body = { delivery: 'pickup', method: 'mercadopago' };
    const forced = { outcome: 'approved' };
    const expectInvalid = async (path: string, payload: object, key: string) => {
      const before = structuredClone([world.orders, [...world.payments], world.state]);
      const res = await post(path, payload, key);
      expect([res.status, res.body.code]).toEqual([400, 'INVALID_CHECKOUT']);
      expect([world.orders, [...world.payments], world.state]).toEqual(before);
    };
    await expectInvalid('/checkout', { ...body, ...forced }, 'k1');
    await post('/checkout', body, 'k1');
    await expectInvalid('/checkout', { ...body, ...forced }, 'k1');
    await expectInvalid('/1/payment/retry', forced, 'r1');
    expect((await post('/1/payment/retry', {}, 'r1')).status).toBe(200);
    await expectInvalid('/1/payment/retry', forced, 'r1');
    expect(createCheckout).toHaveBeenCalledTimes(2);
  });

  it('keeps the committed order retryable when the provider explicitly rejects', async () => {
    const world = makeWorld();
    setDemoCheckoutProvider({
      isEnabled: () => true,
      createCheckout: async () => Promise.reject(new DemoCheckoutProviderRejection('no')),
    });
    const res = await post('/checkout', { delivery: 'pickup', method: 'mercadopago' }, 'k1');
    expect([res.status, res.body.status]).toEqual([201, 'rejected']);
    expect(world.orders).toHaveLength(1);
  });
});

describe('/api/demo QR checkout', () => {
  const qr = { delivery: 'pickup', method: 'qr' };

  // Stands in for the wallet settlement, which has no route yet.
  function resolveQr(world: ReturnType<typeof makeWorld>, status: 'approved' | 'rejected') {
    const payment = world.payments.get(1)!;
    const attempts = payment.attempts!.map((a) =>
      a.attempt === payment.attempt ? { ...a, status } : a,
    );
    world.payments.set(1, { ...payment, status, attempts });
  }

  it('creates a pending shipped order once without any provider, and replays it', async () => {
    const world = makeWorld();
    const createCheckout = jest.fn();
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout });
    const body = { delivery: 'shipping', address: 'centro', method: 'qr' };
    const first = await post('/checkout', body, 'k1');
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      orderId: 1,
      status: 'pending',
      delivery: 'shipping',
      address: 'centro',
      method: 'qr',
      shipping: 3500,
      total: 8500,
    });
    expect((await post('/checkout', body, 'k1')).body).toEqual(first.body);
    expect((await get('/1/payment')).body).toEqual(first.body);
    expect((await get('/1/payment', creds(9))).status).toBe(404);
    expect([world.orders.length, world.state.stock]).toEqual([1, 8]);
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(world.payments.get(1)).toMatchObject({ leaseId: 'lease-1', attempt: 1 });
    expect(createCheckout).not.toHaveBeenCalled();
    expect(world.extendCheckoutIdle).not.toHaveBeenCalled();
  });

  it.each(['approved', 'rejected'] as const)(
    'replays the initial request after the first attempt is %s',
    async (status) => {
      const world = makeWorld();
      await post('/checkout', qr, 'k1');
      resolveQr(world, status);
      const replay = await post('/checkout', qr, 'k1');
      expect([replay.status, replay.body.status]).toEqual([201, status]);
      const changed = await post('/checkout', { ...qr, method: 'transfer' }, 'k1');
      expect([changed.status, changed.body.code]).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
      expect([world.orders.length, world.state.stock]).toEqual([1, 8]);
    },
  );

  it('opens one fresh pending attempt after a rejection', async () => {
    const world = makeWorld();
    await post('/checkout', qr, 'k1');
    const early = await post('/1/payment/retry', {}, 'r0');
    expect([early.status, early.body.code]).toEqual([409, 'PAYMENT_NOT_RETRYABLE']);
    resolveQr(world, 'rejected');
    const [first, second] = await Promise.all([
      post('/1/payment/retry', {}, 'r1'),
      post('/1/payment/retry', {}, 'r1'),
    ]);
    expect([first.body.status, second.body.status]).toEqual(['pending', 'pending']);
    expect(world.payments.get(1)).toMatchObject({
      attempt: 2,
      status: 'pending',
      attempts: [
        { attempt: 1, status: 'rejected' },
        { attempt: 2, status: 'pending', retryKey: 'r1', requestedOutcome: null },
      ],
    });
    expect((await post('/checkout', qr, 'k1')).body.status).toBe('pending');
    expect([world.orders.length, world.state.stock]).toEqual([1, 8]);
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
  });

  it('takes no simulator outcome and cannot be settled as a hosted payment', async () => {
    const world = makeWorld();
    const forced = { outcome: 'approved' };
    const rejected = await post('/checkout', { ...qr, ...forced }, 'k1');
    expect([rejected.status, rejected.body.code]).toEqual([400, 'INVALID_CHECKOUT']);
    expect(world.orders).toHaveLength(0);
    await post('/checkout', qr, 'k1');
    resolveQr(world, 'rejected');
    const retry = await post('/1/payment/retry', forced, 'r1');
    expect([retry.status, retry.body.code]).toEqual([400, 'INVALID_CHECKOUT']);
    expect(world.payments.get(1)!.attempt).toBe(1);
    await expect(
      settleDemoCheckoutPayment({
        slotId: 'slot-1',
        leaseId: 'lease-1',
        orderId: 1,
        attempt: 1,
        status: 'approved',
        amount: 5000,
        currency: 'ARS',
      }),
    ).resolves.toBe('stale');
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
  });
});

describe('/api/demo retry verification', () => {
  it('confirms only a matching journaled retry in the current lease without side effects', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'initial');
    await post('/1/payment/retry', { outcome: 'rejected' }, 'retry-explicit');
    await post('/1/payment/retry', {}, 'retry-omitted');
    const lock = jest.spyOn(world.store, 'lock');
    const save = jest.spyOn(world.store, 'save');
    const tx = jest.spyOn(world.uow, 'runInTransaction');
    const extend = world.extendCheckoutIdle;
    extend.mockClear();
    const createCheckout = jest.fn();
    const searchPayments = jest.fn();
    const isEnabled = jest.fn(() => true);
    setDemoCheckoutProvider({ isEnabled, createCheckout, searchPayments });
    const before = structuredClone([world.orders, [...world.payments], world.state]);
    const verify = (key: string, query = '') =>
      get(`/1/payment/retry-verification${query}`).set('Idempotency-Key', key);
    for (const [key, query, matched] of [
      ['retry-explicit', '?outcome=rejected', true],
      ['retry-explicit', '', false],
      ['retry-explicit', '?outcome=approved', false],
      ['retry-omitted', '', true],
      ['retry-omitted', '?outcome=approved', false],
      ['initial', '', false],
      ['unknown', '', false],
    ] as const) {
      const res = await verify(key, query);
      expect([res.status, res.body, res.headers['cache-control']]).toEqual([
        200,
        { matched },
        'no-store',
      ]);
    }
    expect([world.orders, [...world.payments], world.state]).toEqual(before);
    expect(isEnabled).not.toHaveBeenCalled();
    expect(createCheckout).not.toHaveBeenCalled();
    expect(searchPayments).not.toHaveBeenCalled();
    const payment = world.payments.get(1)!;
    const attempts = payment.attempts;
    payment.attempts = undefined;
    expect((await verify('retry-explicit', '?outcome=rejected')).body).toEqual({ matched: false });
    payment.attempts = attempts;
    payment.leaseId = 'previous-lease';
    expect((await verify('retry-explicit', '?outcome=rejected')).body).toEqual({ matched: false });
    expect(lock).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(tx).not.toHaveBeenCalled();
    expect(extend).not.toHaveBeenCalled();
  });

  it('enforces session, buyer ownership, key and query validation', async () => {
    makeWorld();
    await post('/checkout', card('rejected'), 'initial');
    const path = '/1/payment/retry-verification';
    expect((await get(path)).status).toBe(400);
    expect((await get(path).set('Idempotency-Key', 'x'.repeat(65))).status).toBe(400);
    for (const query of [
      '?outcome=bad',
      '?outcome=',
      '?outcome=approved?bad',
      '?outcome=approved&outcome=rejected',
    ]) {
      expect((await get(path + query).set('Idempotency-Key', 'key')).status).toBe(400);
    }
    expect((await get(path, creds(9)).set('Idempotency-Key', 'key')).status).toBe(404);
    expect((await get('/99/payment/retry-verification').set('Idempotency-Key', 'key')).status).toBe(
      404,
    );
    expect((await get(path, creds(2, Role.ADMIN)).set('Idempotency-Key', 'key')).status).toBe(403);
    expect((await request(app).get(`${BASE}${path}`).set('Idempotency-Key', 'key')).status).toBe(
      401,
    );
  });
});

describe('/api/demo checkout attempt journal', () => {
  it('journals create and retry and rejects a replayed key with a changed outcome', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    await post('/1/payment/retry', { outcome: 'approved' }, 'r1');
    expect(world.payments.get(1)!.attempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        retryKey: null,
        requestedOutcome: 'rejected',
        status: 'rejected',
      }),
      expect.objectContaining({
        attempt: 2,
        retryKey: 'r1',
        requestedOutcome: 'approved',
        status: 'approved',
      }),
    ]);
    for (const body of [{}, { outcome: 'rejected' }]) {
      const res = await post('/1/payment/retry', body, 'r1');
      expect([res.status, res.body.code]).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
    }
    expect((await post('/1/payment/retry', { outcome: 'approved' }, 'r1')).status).toBe(200);
    expect(world.payments.get(1)!.attempts).toHaveLength(2);
  });
});

describe('/api/demo hosted checkout lifecycle', () => {
  const NOW = Date.parse('2026-12-26T12:00:00.000Z');
  const MINUTE = 60_000;
  const body = { delivery: 'pickup', method: 'mercadopago' };
  const iso = (offset: number) => new Date(NOW + offset).toISOString();

  // Only the clock is faked, so HTTP keeps running on real timers.
  function setup(lifetime = 45 * MINUTE) {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    const world = makeWorld();
    Object.assign(world.slot, {
      idleExpiresAt: new Date(NOW + 4 * MINUTE),
      absoluteExpiresAt: new Date(NOW + lifetime),
    });
    const createCheckout = jest.fn<
      ReturnType<DemoCheckoutProviderPort['createCheckout']>,
      Parameters<DemoCheckoutProviderPort['createCheckout']>
    >(async (input) => {
      expect(world.state.openTx).toBe(0);
      return {
        reference: `pref-${input.attempt}`,
        redirectUrl: `https://sandbox.example/${input.attempt}`,
      };
    });
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout });
    const journal = () => world.payments.get(1)!.attempts!;
    return { world, createCheckout, journal };
  }
  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => (open = resolve));
    return { open, closed };
  };
  const preference = { reference: 'pref-1', redirectUrl: 'https://sandbox.example/1' };
  const settlement = {
    slotId: 'slot-1',
    leaseId: 'lease-1',
    orderId: 1,
    attempt: 1,
    status: 'rejected' as const,
    amount: 5000,
    currency: 'ARS',
  };

  it('opens one ten minute window and persists it with the preference', async () => {
    const { world, createCheckout, journal } = setup();
    await post('/checkout', body, 'k1');
    expect(world.extendCheckoutIdle).toHaveBeenCalledWith(
      'slot-1',
      'lease-1',
      new Date(NOW + 10 * MINUTE),
    );
    const window = { startsAt: iso(0), expiresAt: iso(10 * MINUTE) };
    expect(createCheckout).toHaveBeenCalledWith(expect.objectContaining(window));
    expect(journal()).toEqual([
      expect.objectContaining({
        preferenceStartsAt: window.startsAt,
        preferenceExpiresAt: window.expiresAt,
        preferenceId: 'pref-1',
        redirectUrl: 'https://sandbox.example/1',
        claimToken: null,
        claimExpiresAt: null,
      }),
    ]);
  });

  it('never passes the absolute lifetime of the lease', async () => {
    const { createCheckout } = setup(5 * MINUTE);
    await post('/checkout', body, 'k1');
    expect(createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: iso(5 * MINUTE) }),
    );
  });

  it('does not renew the grace for later attempts, which use the remaining idle', async () => {
    const { world, createCheckout, journal } = setup();
    await post('/checkout', body, 'k1');
    await settleDemoCheckoutPayment({ ...settlement, reference: 'pay-1' });
    expect(journal()[0]).toMatchObject({ status: 'rejected', paymentId: 'pay-1' });

    jest.setSystemTime(NOW + 11 * MINUTE);
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 15 * MINUTE) });
    await post('/1/payment/retry', {}, 'r1');
    expect(world.extendCheckoutIdle).toHaveBeenLastCalledWith(
      'slot-1',
      'lease-1',
      new Date(NOW + 10 * MINUTE),
    );
    expect(createCheckout).toHaveBeenLastCalledWith(
      expect.objectContaining({ startsAt: iso(11 * MINUTE), expiresAt: iso(15 * MINUTE) }),
    );
    expect(journal()).toEqual([
      expect.objectContaining({ preferenceExpiresAt: iso(10 * MINUTE), preferenceId: 'pref-1' }),
      expect.objectContaining({ retryKey: 'r1', preferenceId: 'pref-2' }),
    ]);
  });

  it('issues one preference for concurrent replays without locking during I/O', async () => {
    const { createCheckout, journal } = setup();
    const started = gate();
    const release = gate();
    createCheckout.mockImplementationOnce(async () => {
      started.open();
      await release.closed;
      return preference;
    });
    const first = post('/checkout', body, 'k1').then((res) => res);
    await started.closed;
    expect(journal()[0]).toMatchObject({
      claimToken: expect.any(String),
      claimExpiresAt: iso(30_000),
    });
    const loser = await post('/checkout', body, 'k1');
    expect([loser.status, loser.body.status, loser.body.redirectUrl]).toEqual([
      201,
      'pending',
      undefined,
    ]);
    release.open();
    expect((await first).body.redirectUrl).toBe(preference.redirectUrl);
    expect(createCheckout).toHaveBeenCalledTimes(1);
  });

  it('lets a replay take over only once a claim that never submitted lapses', async () => {
    const { world, createCheckout } = setup();
    world.extendCheckoutIdle.mockRejectedValueOnce(new Error('control db down'));
    expect((await post('/checkout', body, 'k1')).status).toBe(500);
    jest.setSystemTime(NOW + 29_999);
    await post('/checkout', body, 'k1');
    expect(createCheckout).not.toHaveBeenCalled();
    jest.setSystemTime(NOW + 30_000);
    const res = await post('/checkout', body, 'k1');
    expect(res.body.redirectUrl).toBe(preference.redirectUrl);
    // The grace reserved by the first claim is reused, not granted again.
    expect(createCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: iso(10 * MINUTE) }),
    );
  });

  it('never submits again after an ambiguous provider failure', async () => {
    const { createCheckout, journal } = setup();
    createCheckout.mockRejectedValueOnce(new Error('timeout'));
    const res = await post('/checkout', body, 'k1');
    expect([res.status, res.body.status]).toEqual([201, 'pending']);
    jest.setSystemTime(NOW + MINUTE);
    expect((await post('/checkout', body, 'k1')).body.status).toBe('pending');
    expect(createCheckout).toHaveBeenCalledTimes(1);
    expect((await post('/1/payment/retry', {}, 'r1')).body.code).toBe('PAYMENT_NOT_RETRYABLE');
    expect(journal()[0]).toMatchObject({
      status: 'pending',
      preferenceId: null,
      preferenceExpiresAt: iso(10 * MINUTE),
      claimToken: expect.any(String),
    });
  });

  it('logs only a fixed code when the preference call throws anything', async () => {
    const warn = jest.spyOn(PinoLogger.prototype, 'warn');
    const ambiguous = ['ambiguous', 'PROVIDER_INITIATION_AMBIGUOUS', 'pending'] as const;
    const cases = [
      [
        new DemoCheckoutProviderRejection('secret-token'),
        ['failed', 'PROVIDER_INITIATION_REJECTED', 'rejected'],
      ],
      [new Error('secret-token'), ambiguous],
      ['secret-token', ambiguous],
      [undefined, ambiguous],
    ] as const;
    for (const [thrown, [outcome, code, status]] of cases) {
      const { createCheckout } = setup();
      warn.mockClear();
      createCheckout.mockImplementationOnce(() => Promise.reject(thrown));
      const res = await post('/checkout', body, 'k1');
      expect([res.status, res.body.status]).toEqual([201, status]);
      expect(warn.mock.calls).toEqual([
        [
          { event: `demo_checkout_initiate_${outcome}`, orderId: 1, attempt: 1, code },
          'Demo checkout provider initiation failed',
        ],
      ]);
    }
    warn.mockRestore();
  });

  it('logs a skipped idle extension without submitting', async () => {
    const warn = jest.spyOn(PinoLogger.prototype, 'warn');
    for (const idle of [null, new Date(NOW)]) {
      const { world, createCheckout } = setup();
      warn.mockClear();
      world.extendCheckoutIdle.mockResolvedValueOnce(idle as Date);
      expect((await post('/checkout', body, 'k1')).body.status).toBe('pending');
      expect(createCheckout).not.toHaveBeenCalled();
      expect(warn.mock.calls).toEqual([
        [
          {
            event: 'demo_checkout_idle_extension_skipped',
            orderId: 1,
            attempt: 1,
            code: 'CHECKOUT_IDLE_UNAVAILABLE',
          },
          'Demo checkout idle extension skipped',
        ],
      ]);
    }
    warn.mockRestore();
  });

  it('stops serving the URL at expiry without issuing another preference', async () => {
    const { world, createCheckout } = setup();
    await post('/checkout', body, 'k1');
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 20 * MINUTE) });
    jest.setSystemTime(NOW + 10 * MINUTE - 1);
    expect((await get('/1/payment')).body.redirectUrl).toBe(preference.redirectUrl);
    jest.setSystemTime(NOW + 10 * MINUTE);
    expect((await get('/1/payment')).body.redirectUrl).toBeUndefined();
    expect((await post('/checkout', body, 'k1')).body.redirectUrl).toBeUndefined();
    expect(createCheckout).toHaveBeenCalledTimes(1);
  });

  it('saves nothing from the provider when the slot is reset meanwhile', async () => {
    const { world, createCheckout, journal } = setup();
    createCheckout.mockImplementationOnce(async () => {
      world.state.fence += 1;
      return preference;
    });
    const res = await post('/checkout', body, 'k1');
    expect([res.status, res.body.code]).toEqual([409, 'SANDBOX_RESET']);
    expect(journal()[0]).toMatchObject({ preferenceId: null, redirectUrl: null });
  });

  it('keeps a result settled during the provider call and drops the late URL', async () => {
    const { world, createCheckout } = setup();
    createCheckout.mockImplementationOnce(async () => {
      await settleDemoCheckoutPayment(settlement);
      return preference;
    });
    const res = await post('/checkout', body, 'k1');
    expect([res.body.status, res.body.redirectUrl]).toEqual(['rejected', undefined]);
    expect(world.payments.get(1)!.redirectUrl).toBeNull();
  });
});

describe('/api/demo checkout reconciliation', () => {
  const NOW = Date.parse('2026-12-26T12:00:00.000Z');
  const MINUTE = 60_000;
  const body = { delivery: 'pickup', method: 'mercadopago' };
  const path = '/1/payment/reconcile';
  type Search = NonNullable<DemoCheckoutProviderPort['searchPayments']>;
  type Found = Awaited<ReturnType<Search>>;
  const paid = (reference = 'pay-1') => ({ status: 'approved' as const, reference });
  const waiting = (reference = 'pay-2') => ({ status: 'pending' as const, reference });
  const refused = (reference = 'pay-3') => ({ status: 'rejected' as const, reference });
  const event = {
    slotId: 'slot-1',
    leaseId: 'lease-1',
    orderId: 1,
    attempt: 1,
    status: 'rejected' as 'approved' | 'pending' | 'rejected',
    amount: 5000,
    currency: 'ARS',
  };

  function setup() {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    const world = makeWorld();
    Object.assign(world.slot, {
      idleExpiresAt: new Date(NOW + 4 * MINUTE),
      absoluteExpiresAt: new Date(NOW + 45 * MINUTE),
    });
    const createCheckout = jest.fn<
      ReturnType<DemoCheckoutProviderPort['createCheckout']>,
      Parameters<DemoCheckoutProviderPort['createCheckout']>
    >(async ({ attempt }) => ({
      reference: `pref-${attempt}`,
      redirectUrl: `https://sandbox.example/${attempt}`,
    }));
    const results = new Map<number, Found>();
    const searchPayments = jest.fn<ReturnType<Search>, Parameters<Search>>(async ({ attempt }) => {
      expect(world.state.openTx).toBe(0);
      return results.get(attempt) ?? [];
    });
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout, searchPayments });
    const payment = () => world.payments.get(1)!;
    const expire = () => jest.setSystemTime(NOW + 10 * MINUTE);
    return { world, createCheckout, searchPayments, results, payment, expire };
  }
  // Attempt 1 rejected by the provider, attempt 2 issued and pending.
  async function twoAttempts() {
    const context = setup();
    await post('/checkout', body, 'k1');
    await settleDemoCheckoutPayment(event);
    await post('/1/payment/retry', {}, 'r1');
    return context;
  }
  const ambiguous = async () => {
    const context = setup();
    context.createCheckout.mockRejectedValueOnce(new Error('timeout'));
    await post('/checkout', body, 'k1');
    return context;
  };
  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((resolve) => (open = resolve));
    return { open, closed };
  };
  // Holds the lookup so the world can change before it answers.
  const during = (search: jest.Mock, found: Found, change: () => unknown) =>
    search.mockImplementationOnce(async () => {
      await change();
      return found;
    });

  it('requires the buyer role, CSRF, ownership and a bounded rate', async () => {
    const { searchPayments } = await ambiguous();
    expect((await post(path, {}, undefined, creds(2, Role.ADMIN))).status).toBe(403);
    expect((await post(path, {}, undefined, { ...buyer, csrf: 'no' })).status).toBe(403);
    expect((await post(path, {}, undefined, creds(9))).status).toBe(404);
    expect((await post('/abc/payment/reconcile', {})).status).toBe(404);
    expect(searchPayments).not.toHaveBeenCalled();

    const limited = express().use(express.json(), cookieParser());
    limited.use('/api/demo', createDemoRouter({ reconcileLimiterMax: 1 })).use(errorHandler);
    const call = () =>
      request(limited)
        .post(`${BASE}${path}`)
        .set('Cookie', buyer.cookies)
        .set('x-csrf-token', buyer.csrf);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);
    expect(searchPayments).toHaveBeenCalledTimes(1);
  });

  it('settles an ambiguous attempt without a preference id from the lookup', async () => {
    const { world, createCheckout, searchPayments, results, payment } = await ambiguous();
    results.set(1, [refused(), paid()]);
    const res = await post(path, {});
    expect([res.status, res.body]).toEqual([200, (await get('/1/payment')).body]);
    expect(res.body.status).toBe('approved');
    expect(searchPayments).toHaveBeenCalledWith({
      slotId: 'slot-1',
      leaseId: 'lease-1',
      orderId: 1,
      attempt: 1,
      amount: 5000,
    });
    expect(payment().attempts![0]).toMatchObject({ status: 'approved', paymentId: 'pay-1' });
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    await post(path, {});
    expect(searchPayments).toHaveBeenCalledTimes(1);
    expect(createCheckout).toHaveBeenCalledTimes(1);
  });

  it('keeps an empty or failed lookup pending while the window is active', async () => {
    const { world, searchPayments } = await ambiguous();
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 20 * MINUTE) });
    jest.setSystemTime(NOW + 10 * MINUTE - 1);
    expect((await post(path, {})).body.status).toBe('pending');
    searchPayments.mockRejectedValueOnce(new Error('partial results'));
    jest.setSystemTime(NOW + 10 * MINUTE);
    const failed = await post(path, {});
    expect([failed.status, failed.body.status]).toEqual([200, 'pending']);
    expect((await post('/1/payment/retry', {}, 'r1')).body.code).toBe('PAYMENT_NOT_RETRYABLE');
  });

  it('logs only a fixed code when a lookup throws anything', async () => {
    const { searchPayments } = await ambiguous();
    const warn = jest.spyOn(PinoLogger.prototype, 'warn');
    for (const thrown of [new Error('secret-token'), 'secret-token', undefined]) {
      warn.mockClear();
      searchPayments.mockImplementationOnce(() => Promise.reject(thrown));
      const res = await post(path, {});
      expect([res.status, res.body.status]).toEqual([200, 'pending']);
      expect(warn.mock.calls).toEqual([
        [
          {
            event: 'demo_checkout_lookup_failed',
            orderId: 1,
            attempt: 1,
            code: 'PROVIDER_LOOKUP_FAILED',
          },
          'Demo checkout provider lookup failed',
        ],
      ]);
    }
    warn.mockRestore();
  });

  it('allows a retry once an expired window shows no payments', async () => {
    const { world, createCheckout, payment, expire } = await ambiguous();
    expire();
    // Buyer activity keeps the lease alive past the window.
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 20 * MINUTE) });
    expect((await post(path, {})).body.status).toBe('rejected');
    expect(payment().attempts![0]).toMatchObject({ status: 'rejected', claimToken: null });
    expect(createCheckout).toHaveBeenCalledTimes(1);
    expect((await post('/1/payment/retry', {}, 'r1')).status).toBe(200);
    expect(createCheckout).toHaveBeenCalledTimes(2);
  });

  it('leaves a never submitted attempt to the replay that takes over', async () => {
    const { world, createCheckout, searchPayments, expire } = setup();
    world.extendCheckoutIdle.mockRejectedValueOnce(new Error('control db down'));
    await post('/checkout', body, 'k1');
    expire();
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 20 * MINUTE) });
    expect((await post(path, {})).body.status).toBe('pending');
    expect([searchPayments.mock.calls.length, createCheckout.mock.calls.length]).toEqual([0, 0]);
    await post('/checkout', body, 'k1');
    expect(createCheckout).toHaveBeenCalledTimes(1);
  });

  it('pays once from a late approval of an older attempt and hides every link', async () => {
    const { world, searchPayments, results, payment } = await twoAttempts();
    results.set(1, [paid()]);
    const res = await post(path, {});
    expect([res.body.status, res.body.redirectUrl]).toEqual(['approved', undefined]);
    expect(searchPayments.mock.calls.map(([input]) => input.attempt)).toEqual([1, 2]);
    expect(payment().attempts!.map((a) => [a.attempt, a.status, a.paymentId])).toEqual([
      [1, 'approved', 'pay-1'],
      [2, 'pending', null],
    ]);
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    for (const status of ['approved', 'rejected', 'pending'] as const) {
      await expect(settleDemoCheckoutPayment({ ...event, attempt: 2, status })).resolves.toBe(
        'unchanged',
      );
    }
  });

  it('keeps a journaled approval when the order snapshot still says awaiting payment', async () => {
    const { world, results } = await twoAttempts();
    const staleOrder = world.orders[0]!;
    results.set(1, [paid()]);
    await post(path, {}).expect(200);
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    world.orders[0] = staleOrder;
    const res = await get('/1/payment');
    expect([res.body.status, res.body.redirectUrl]).toEqual(['approved', undefined]);
  });

  it('records a late approval webhook on the older attempt', async () => {
    const { world, payment } = await twoAttempts();
    const late = { ...event, status: 'approved' as const, reference: 'pay-1' };
    await expect(settleDemoCheckoutPayment(late)).resolves.toBe('applied');
    await expect(settleDemoCheckoutPayment(late)).resolves.toBe('unchanged');
    expect(payment().attempts![0]).toMatchObject({ status: 'approved', paymentId: 'pay-1' });
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    expect((await get('/1/payment')).body.redirectUrl).toBeUndefined();
  });

  it('S2 cancels a hosted order only once no attempt can still charge', async () => {
    const { world, payment } = await twoAttempts();
    const blocked = async () => {
      // Signed here: access tokens expire before the clock stops moving.
      for (const who of [buyer, creds(2, Role.ADMIN)]) {
        const res = await post('/1/cancel', {}, undefined, who);
        expect([res.status, res.body.code]).toEqual([409, 'PAYMENT_IN_PROGRESS']);
      }
      expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
      expect(world.state.stock).toBe(8);
    };
    await blocked();
    await settleDemoCheckoutPayment({ ...event, attempt: 2 });
    // Both rejected, but the links are still open.
    await blocked();
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 30 * MINUTE) });
    // Closed, but an approval from the last minute may still be on its way.
    jest.setSystemTime(NOW + 19 * MINUTE);
    await blocked();
    jest.setSystemTime(NOW + 20 * MINUTE);
    const journal = payment().attempts!;
    world.payments.set(1, { ...payment(), attempts: journal.slice(1) });
    await blocked();
    world.payments.set(1, { ...payment(), attempts: journal });
    expect((await post('/1/cancel', {})).status).toBe(200);
    expect(world.state.stock).toBe(10);
  });

  it('S1 never invents a hosted attempt that an old payment did not journal', async () => {
    const { world, payment } = setup();
    await post('/checkout', body, 'k1');
    await settleDemoCheckoutPayment(event);
    world.payments.set(1, { ...payment(), attempts: undefined });
    await post('/1/payment/retry', {}, 'r1');
    expect(payment().attempts!.map((item) => item.attempt)).toEqual([2]);
    const late = { ...event, status: 'pending' as const, reference: 'pay-1' };
    await expect(settleDemoCheckoutPayment(late)).resolves.toBe('stale');
    expect(payment().attempts!.map((item) => item.attempt)).toEqual([2]);
  });

  it('blocks retries and links while an older attempt has a pending payment', async () => {
    const { results, payment } = await twoAttempts();
    results.set(1, [refused(), waiting()]);
    results.set(2, [refused('pay-4')]);
    const res = await post(path, {});
    expect([res.body.status, res.body.redirectUrl]).toEqual(['pending', undefined]);
    expect(payment().status).toBe('rejected');
    expect((await post('/1/payment/retry', {}, 'r2')).body.code).toBe('PAYMENT_NOT_RETRYABLE');
    results.set(1, [refused(), refused('pay-2')]);
    expect((await post(path, {})).body.status).toBe('rejected');
  });

  it('prefers pending over rejection and ignores the rejection of another payment', async () => {
    const { results, payment } = await ambiguous();
    results.set(1, [refused(), waiting()]);
    expect((await post(path, {})).body.status).toBe('pending');
    await expect(settleDemoCheckoutPayment({ ...event, reference: 'pay-3' })).resolves.toBe(
      'unchanged',
    );
    results.set(1, [refused()]);
    expect((await post(path, {})).body.status).toBe('pending');
    results.set(1, [refused(), refused('pay-2')]);
    expect((await post(path, {})).body.status).toBe('rejected');
    expect(payment().attempts![0]!.status).toBe('rejected');
  });

  const stale = { ...event, status: 'pending' as const, reference: 'pay-1' };
  const pendingThenRejected = async () => {
    await settleDemoCheckoutPayment(stale);
    await settleDemoCheckoutPayment({ ...event, reference: 'pay-1' });
  };
  const expectRetryLink = async () => {
    const res = await post('/1/payment/retry', {}, 'r1');
    expect([res.status, res.body.redirectUrl]).toEqual([200, 'https://sandbox.example/2']);
  };

  it('ignores a stale pending webhook of a rejected payment and keeps the retry link', async () => {
    const { payment } = setup();
    await post('/checkout', body, 'k1');
    await pendingThenRejected();
    await expect(settleDemoCheckoutPayment(stale)).resolves.toBe('unchanged');
    expect((await get('/1/payment')).body.status).toBe('rejected');
    await expectRetryLink();
    await expect(settleDemoCheckoutPayment(stale)).resolves.toBe('unchanged');
    expect((await get('/1/payment')).body.redirectUrl).toBe('https://sandbox.example/2');
    expect(payment().attempts![0]).toMatchObject({ status: 'rejected', paymentId: 'pay-1' });
  });

  it('ignores a stale pending lookup of a payment rejected during it', async () => {
    const { world, searchPayments } = setup();
    await post('/checkout', body, 'k1');
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 20 * MINUTE) });
    during(searchPayments, [waiting('pay-1')], pendingThenRejected);
    expect((await post(path, {})).body.status).toBe('rejected');
    await expectRetryLink();
  });

  it('still applies other pending payments and approvals listed after a stale one', async () => {
    const { results, payment } = await ambiguous();
    await pendingThenRejected();
    results.set(1, [waiting('pay-1'), waiting('pay-2')]);
    expect((await post(path, {})).body.status).toBe('pending');
    expect(payment().attempts![0]).toMatchObject({ status: 'pending', paymentId: 'pay-2' });
    results.set(1, [waiting('pay-1'), paid('pay-4')]);
    expect((await post(path, {})).body.status).toBe('approved');
  });

  it('keeps the known payment id when a lookup rejects it among others', async () => {
    const { payment } = await ambiguous().then(async (context) => {
      await settleDemoCheckoutPayment(stale);
      context.results.set(1, [refused(), refused('pay-1')]);
      return context;
    });
    expect((await post(path, {})).body.status).toBe('rejected');
    await expect(settleDemoCheckoutPayment(stale)).resolves.toBe('unchanged');
    expect(payment().attempts![0]).toMatchObject({ status: 'rejected', paymentId: 'pay-1' });
  });

  it('does not overwrite a result that arrived during the lookup', async () => {
    const { searchPayments, payment } = await ambiguous();
    during(searchPayments, [refused()], () =>
      settleDemoCheckoutPayment({ ...event, status: 'pending', reference: 'pay-2' }),
    );
    expect((await post(path, {})).body.status).toBe('pending');
    expect(payment().attempts![0]).toMatchObject({ status: 'pending', paymentId: 'pay-2' });
  });

  it('pays once when the webhook wins the race against the lookup', async () => {
    const { world, searchPayments, payment } = await ambiguous();
    const transition = jest.spyOn(world.orderRepo, 'transitionStatus');
    during(searchPayments, [paid()], () =>
      settleDemoCheckoutPayment({ ...event, status: 'approved', reference: 'pay-1' }),
    );
    expect((await post(path, {})).body.status).toBe('approved');
    expect(transition).toHaveBeenCalledTimes(1);
    expect(payment().attempts![0]!.status).toBe('approved');
  });

  it('never revives an order cancelled during the lookup, nor looks it up again', async () => {
    const { world, searchPayments } = await ambiguous();
    during(searchPayments, [paid()], () =>
      world.orderRepo.transitionStatus(1, OrderStatus.AWAITING_PAYMENT, OrderStatus.CANCELLED),
    );
    expect((await post(path, {})).body.status).toBe('cancelled');
    expect((await post(path, {})).body.status).toBe('cancelled');
    expect(searchPayments).toHaveBeenCalledTimes(1);
    expect(world.orders[0]!.status).toBe(OrderStatus.CANCELLED);
  });

  it.each(['webhook', 'reconciliation'] as const)(
    'S2/S4 rejects %s when the lease expires while waiting for the payment lock',
    async (flow) => {
      const { world, results, payment } = await ambiguous();
      results.set(1, [paid()]);
      const entered = gate();
      const release = gate();
      const originalLock = world.store.lock;
      let calls = 0;
      jest.spyOn(world.store, 'lock').mockImplementation(async (id) => {
        calls += 1;
        if (calls === (flow === 'webhook' ? 1 : 2)) {
          entered.open();
          await release.closed;
        }
        return originalLock(id);
      });
      const save = jest.spyOn(world.store, 'save');
      const transition = jest.spyOn(world.orderRepo, 'transitionStatus');
      const operation =
        flow === 'webhook'
          ? settleDemoCheckoutPayment({ ...event, status: 'approved' })
          : Promise.resolve(post(path, {}));
      await entered.closed;
      jest.setSystemTime(world.slot.idleExpiresAt!.getTime());
      release.open();
      const result = await operation;
      if (flow === 'webhook') expect(result).toBe('stale');
      else expect(result).toMatchObject({ status: 409, body: { code: 'SANDBOX_RESET' } });
      expect(save).not.toHaveBeenCalled();
      expect(transition).not.toHaveBeenCalled();
      expect(payment().status).toBe('pending');
      expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
    },
  );

  it('S2/S4 samples webhook lease time after a delayed control read', async () => {
    const { world, payment } = await ambiguous();
    const entered = gate();
    const release = gate();
    const list = world.slotRepository.listSlotsByStatus;
    let reads = 0;
    jest.spyOn(world.slotRepository, 'listSlotsByStatus').mockImplementation(async () => {
      reads += 1;
      if (reads === 2) {
        entered.open();
        await release.closed;
      }
      return list();
    });
    const operation = settleDemoCheckoutPayment({ ...event, status: 'approved' });
    await entered.closed;
    jest.setSystemTime(world.slot.idleExpiresAt!.getTime());
    release.open();
    await expect(operation).resolves.toBe('stale');
    expect(payment().status).toBe('pending');
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
  });

  it('saves nothing when the slot resets or the lease expires during the lookup', async () => {
    for (const change of ['reset', 'expiry']) {
      const { world, searchPayments, payment } = await ambiguous();
      during(searchPayments, [paid()], () => {
        if (change === 'reset') world.state.fence += 1;
        else Object.assign(world.slot, { idleExpiresAt: new Date(Date.now()) });
      });
      const res = await post(path, {});
      expect([res.status, res.body.code]).toEqual([409, 'SANDBOX_RESET']);
      expect(payment().status).toBe('pending');
      expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
    }
  });

  it('rejects a wrong webhook amount for an older attempt', async () => {
    const { world } = await twoAttempts();
    await expect(
      settleDemoCheckoutPayment({ ...event, status: 'approved', amount: 1 }),
    ).resolves.toBe('amount_mismatch');
    expect(world.orders[0]!.status).toBe(OrderStatus.AWAITING_PAYMENT);
  });

  it('bounds the whole lookup and keeps the attempt pending', async () => {
    const { world, searchPayments, expire } = await ambiguous();
    Object.assign(world.slot, { idleExpiresAt: new Date(NOW + 20 * MINUTE) });
    expire();
    const started = gate();
    searchPayments.mockImplementationOnce(() => {
      started.open();
      return new Promise<Found>(() => undefined);
    });
    jest.useFakeTimers({
      now: Date.now(),
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'hrtime', 'performance'],
    });
    const warn = jest.spyOn(PinoLogger.prototype, 'warn');
    const pending = post(path, {}).then((res) => res);
    await started.closed;
    await jest.advanceTimersByTimeAsync(10_000);
    expect((await pending).body.status).toBe('pending');
    expect(warn.mock.calls).toEqual([
      [
        {
          event: 'demo_checkout_lookup_deadline',
          orderId: 1,
          attempts: [1],
          code: 'PROVIDER_LOOKUP_DEADLINE',
        },
        'Demo checkout provider lookup deadline reached',
      ],
    ]);
    warn.mockRestore();
  });

  it('needs a lookup capable provider only for submitted hosted attempts', async () => {
    const world = makeWorld();
    await post('/checkout', card('rejected'), 'k1');
    expect((await post(path, {})).body.status).toBe('rejected');
    const context = await ambiguous();
    setDemoCheckoutProvider({ isEnabled: () => true, createCheckout: context.createCheckout });
    const res = await post(path, {});
    expect([res.status, res.body.code]).toEqual([409, 'PROVIDER_UNAVAILABLE']);
    expect(world.orders).toHaveLength(1);
  });
});
