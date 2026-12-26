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
import type { DemoCheckoutPayment } from '../../../../domain/ports/DemoCheckoutPorts';
import { Role } from '../../../../domain/Role';
import {
  disabledDemoCheckoutProvider,
  setDemoCheckoutProvider,
} from '../../../demoCheckout/provider';
import { settleDemoCheckoutPayment } from '../../../demoCheckout/settle';
import * as rtMod from '../../../maintenance/demoSandboxRuntime';
import * as ses from '../../../middlewares/demoSandboxSession';
import errorHandler from '../../../middlewares/errorHandler';
import * as ck from '../../../security/demoSandboxCookies';
import { issueDemoSandboxCsrfToken } from '../../../security/demoSandboxCsrfToken';
import { createDemoRouter } from '../demo';

const SEC = 'sandbox-secret-at-least-32-chars-long-002';
const BASE = '/api/demo/orders';

function makeWorld() {
  const orders: Order[] = [];
  const payments = new Map<number, DemoCheckoutPayment>();
  const state = { cartQuantity: 2, stock: 10, fence: 1, resetOnNextTx: false };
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
    adjustStock: jest.fn(async (_id: number, delta: number) => {
      state.stock += delta;
      return null;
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
    runInTransaction: async <T>(work: (tx: unknown) => Promise<T>) => {
      if (state.resetOnNextTx) state.fence += 1;
      return work({});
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
  const slotRepository = {
    recordLeaseActivity: async () => slot,
    listSlotsByStatus: async () => [slot],
  };
  rtMod.setActiveDemoSandboxRuntime({
    slotRepository,
    repositories,
    jwtSecret: SEC,
    leasePolicy: { idleTimeoutMs: 6e4, maxLifetimeMs: 3e5 },
  } as unknown as rtMod.DemoSandboxRuntimeHandle);
  return { orders, payments, state, orderRepo, productRepo, uow };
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
app.use('/api/demo', createDemoRouter()).use(errorHandler);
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

afterEach(() => {
  rtMod.setActiveDemoSandboxRuntime(null);
  setDemoCheckoutProvider(disabledDemoCheckoutProvider);
});

describe('/api/demo checkout', () => {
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
    expect((await cancel.execute(2)).totalAmount).toBe(6000);
    expect(world.productRepo.adjustStock).toHaveBeenLastCalledWith(1, 1, {});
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
    expect((await get('/checkout/options')).body).toEqual({ mercadoPago: false });
    expect(world.orders).toHaveLength(0);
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
    expect(world.productRepo.adjustStock.mock.calls.map(([id]) => id)).toEqual([1, 1]);
    expect(world.state.stock).toBe(10);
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
    await expect(settleDemoCheckoutPayment(event)).resolves.toBe('stale');
    await expect(settleDemoCheckoutPayment({ ...event, attempt: 2 })).resolves.toBe('applied');
    await expect(
      settleDemoCheckoutPayment({ ...event, attempt: 2, status: 'rejected' }),
    ).resolves.toBe('unchanged');
    expect(world.orders[0]!.status).toBe(OrderStatus.PAID);
    expect((await get('/1/payment')).body.redirectUrl).toBeUndefined();
  });

  it('rejects a simulator outcome for mercadopago on checkout and retry, replays included', async () => {
    const world = makeWorld();
    const createCheckout = jest.fn(async () => Promise.reject(new Error('down')));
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

  it('keeps the committed order retryable when the provider fails', async () => {
    const world = makeWorld();
    setDemoCheckoutProvider({
      isEnabled: () => true,
      createCheckout: async () => Promise.reject(new Error('down')),
    });
    const res = await post('/checkout', { delivery: 'pickup', method: 'mercadopago' }, 'k1');
    expect([res.status, res.body.status]).toEqual([201, 'rejected']);
    expect(world.orders).toHaveLength(1);
  });
});
