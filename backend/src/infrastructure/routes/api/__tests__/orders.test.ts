import request from 'supertest';
import express, { Express } from 'express';
import cookieParser from 'cookie-parser';
import { CartChangedException } from '../../../../domain/exceptions/CartChangedException';
import { PriceChangedException } from '../../../../domain/exceptions/PriceChangedException';
import { EmptyCartException } from '../../../../domain/exceptions/EmptyCartException';
import { InsufficientStockException } from '../../../../domain/exceptions/InsufficientStockException';
import { IllegalOrderTransitionException } from '../../../../domain/exceptions/IllegalOrderTransitionException';
import { Role } from '../../../../domain/Role';

const mockCreateOrderExecute = jest.fn();
const mockGetOrderByIdExecute = jest.fn();
const mockListOrdersExecute = jest.fn();
const mockConfirmOrderPaymentExecute = jest.fn();
const mockCancelOrderExecute = jest.fn();
const mockListMyOrdersExecute = jest.fn();

jest.mock('../../../../application/use-cases/CreateOrderUseCase', () => ({
  CreateOrderUseCase: jest.fn().mockImplementation(() => ({ execute: mockCreateOrderExecute })),
}));
jest.mock('../../../../application/use-cases/GetOrderByIdUseCase', () => ({
  GetOrderByIdUseCase: jest.fn().mockImplementation(() => ({ execute: mockGetOrderByIdExecute })),
}));
jest.mock('../../../../application/use-cases/ListOrdersUseCase', () => ({
  ListOrdersUseCase: jest.fn().mockImplementation(() => ({ execute: mockListOrdersExecute })),
}));
jest.mock('../../../../application/use-cases/ConfirmOrderPaymentUseCase', () => ({
  ConfirmOrderPaymentUseCase: jest
    .fn()
    .mockImplementation(() => ({ execute: mockConfirmOrderPaymentExecute })),
}));
jest.mock('../../../../application/use-cases/CancelOrderUseCase', () => ({
  CancelOrderUseCase: jest.fn().mockImplementation(() => ({ execute: mockCancelOrderExecute })),
}));
jest.mock('../../../../application/use-cases/ListMyOrdersUseCase', () => {
  const actual = jest.requireActual('../../../../application/use-cases/ListMyOrdersUseCase');
  return {
    ...actual,
    ListMyOrdersUseCase: jest.fn().mockImplementation(() => ({ execute: mockListMyOrdersExecute })),
  };
});

import errorHandler from '../../../middlewares/errorHandler';
import { authAndCsrf } from '../../../../__tests__/helpers/apiAuthTestHelpers';

const buildApp = (): Express => {
  const ordersRouter = require('../orders').default;
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api', ordersRouter);
  app.use(errorHandler);
  return app;
};

const buyer = authAndCsrf({
  userId: 7,
  email: 'buyer@test.com',
  category: 'User',
  idRole: Role.USER,
});
const staff = authAndCsrf({
  userId: 8,
  email: 'staff@test.com',
  category: 'Staff',
  idRole: Role.STAFF,
});
const admin = authAndCsrf({
  userId: 1,
  email: 'admin@test.com',
  category: 'Admin',
  idRole: Role.ADMIN,
});

const sampleOrder = {
  idOrder: 41,
  idUser: 7,
  status: 'AWAITING_PAYMENT',
  items: [],
  totalAmount: 3000,
  createdAt: '2026-08-28T14:03:11.000Z',
  paymentReference: null,
};

describe('api/orders routes', () => {
  let app: Express;

  beforeEach(() => {
    jest.clearAllMocks();
    app = buildApp();
  });

  describe('POST /api/orders', () => {
    it('returns 400 IDEMPOTENCY_KEY_REQUIRED when the Idempotency-Key header is missing', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(mockCreateOrderExecute).not.toHaveBeenCalled();
    });

    it('returns 201 and the created order on a happy path', async () => {
      mockCreateOrderExecute.mockResolvedValue(sampleOrder);

      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken)
        .set('Idempotency-Key', 'key-1');

      expect(res.status).toBe(201);
      expect(res.body).toEqual(sampleOrder);
      expect(mockCreateOrderExecute).toHaveBeenCalledWith(7, 'key-1', undefined);
    });

    it('returns 409 EMPTY_CART when the cart is empty', async () => {
      mockCreateOrderExecute.mockRejectedValue(new EmptyCartException());

      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken)
        .set('Idempotency-Key', 'key-1');

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('EMPTY_CART');
    });

    it('passes the confirmed items on and returns 409 CART_CHANGED when they differ', async () => {
      mockCreateOrderExecute.mockRejectedValue(new CartChangedException());
      const items = [{ productId: 12, quantity: 2 }];

      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ items });

      expect(mockCreateOrderExecute).toHaveBeenCalledWith(7, 'key-1', items);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CART_CHANGED');
    });

    it('returns 409 PRICE_CHANGED with the old and new prices', async () => {
      const priceChanges = [
        { idProduct: 12, productName: 'Figura', previousPrice: 80, currentPrice: 100 },
      ];
      mockCreateOrderExecute.mockRejectedValue(new PriceChangedException(priceChanges));
      const items = [{ productId: 12, quantity: 2, unitPrice: 80 }];

      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ items });

      expect(mockCreateOrderExecute).toHaveBeenCalledWith(7, 'key-1', items);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: expect.any(String), code: 'PRICE_CHANGED', priceChanges });
    });

    it.each([
      ['not a list', 'all'],
      ['zero quantity', [{ productId: 12, quantity: 0 }]],
      ['text product', [{ productId: '12', quantity: 1 }]],
      ['null entry', [null]],
      ['zero price', [{ productId: 12, quantity: 1, unitPrice: 0 }]],
      ['text price', [{ productId: 12, quantity: 1, unitPrice: '80' }]],
    ])('returns 400 INVALID_ORDER_ITEMS for %s', async (_case, items) => {
      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ items });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_ORDER_ITEMS');
      expect(mockCreateOrderExecute).not.toHaveBeenCalled();
    });

    it('returns 409 INSUFFICIENT_STOCK with the full shortages list', async () => {
      const shortages = [
        { idProduct: 12, productName: 'Maceta Groot', requested: 3, available: 1 },
        { idProduct: 19, productName: 'Casco Mando', requested: 1, available: 0 },
      ];
      mockCreateOrderExecute.mockRejectedValue(new InsufficientStockException(shortages));

      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken)
        .set('Idempotency-Key', 'key-1');

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INSUFFICIENT_STOCK');
      expect(res.body.shortages).toEqual(shortages);
    });

    it('returns 401 without an auth cookie', async () => {
      const res = await request(app).post('/api/orders').set('Idempotency-Key', 'key-1');

      expect(res.status).toBe(401);
      expect(mockCreateOrderExecute).not.toHaveBeenCalled();
    });

    it('returns 403 without an X-CSRF-Token header even with a valid auth cookie', async () => {
      const res = await request(app)
        .post('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('Idempotency-Key', 'key-1');

      expect(res.status).toBe(403);
      expect(mockCreateOrderExecute).not.toHaveBeenCalled();
    });
    it('returns 403 for STAFF and ADMIN (operational accounts cannot place orders)', async () => {
      for (const actor of [staff, admin]) {
        const res = await request(app)
          .post('/api/orders')
          .set('Cookie', actor.cookie)
          .set('X-CSRF-Token', actor.csrfToken)
          .set('Idempotency-Key', 'key-1');
        expect(res.status).toBe(403);
      }
      expect(mockCreateOrderExecute).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/orders/:id', () => {
    it('returns 200 for the owning buyer', async () => {
      mockGetOrderByIdExecute.mockResolvedValue(sampleOrder);

      const res = await request(app)
        .get('/api/orders/41')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(sampleOrder);
      expect(mockGetOrderByIdExecute).toHaveBeenCalledWith(41, 7, false);
    });

    it('returns 200 for ADMIN even when not the owner (ADMIN bypass)', async () => {
      mockGetOrderByIdExecute.mockResolvedValue(sampleOrder);

      const res = await request(app)
        .get('/api/orders/41')
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken);

      expect(res.status).toBe(200);
      expect(mockGetOrderByIdExecute).toHaveBeenCalledWith(41, 1, true);
    });

    it('returns 404 for a non-owner buyer', async () => {
      mockGetOrderByIdExecute.mockResolvedValue(null);

      const otherBuyer = authAndCsrf({
        userId: 99,
        email: 'other@test.com',
        category: 'User',
        idRole: Role.USER,
      });
      const res = await request(app)
        .get('/api/orders/41')
        .set('Cookie', otherBuyer.cookie)
        .set('X-CSRF-Token', otherBuyer.csrfToken);

      expect(res.status).toBe(404);
      expect(res.body.code).toBe('ORDER_NOT_FOUND');
    });

    it('returns 404 for STAFF reading another user order (no STAFF bypass on GET /orders/:id)', async () => {
      mockGetOrderByIdExecute.mockResolvedValue(null);

      const res = await request(app)
        .get('/api/orders/41')
        .set('Cookie', staff.cookie)
        .set('X-CSRF-Token', staff.csrfToken);

      expect(res.status).toBe(404);
      expect(res.body.code).toBe('ORDER_NOT_FOUND');
      expect(mockGetOrderByIdExecute).toHaveBeenCalledWith(41, 8, false);
    });

    it('returns 401 without an auth cookie', async () => {
      const res = await request(app).get('/api/orders/41');

      expect(res.status).toBe(401);
      expect(mockGetOrderByIdExecute).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/orders/mine', () => {
    const summaryPage = (overrides: Partial<Record<string, unknown>> = {}) => ({
      orders: [
        {
          idOrder: 41,
          idUser: 7,
          status: 'AWAITING_PAYMENT',
          totalAmount: 3000,
          createdAt: '2026-08-28T14:03:11.000Z',
          paymentReference: null,
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
      totalPages: 1,
      ...overrides,
    });

    // ORDER-SENSITIVE: this is the regression test for the route-ordering
    // hazard in design.md. If `/orders/mine` is registered after (or not
    // registered relative to) `/orders/:id`, Express treats "mine" as the
    // `:id` param, `parseInt('mine', 10)` is `NaN`, and the buyer gets
    // `show`'s 400 "Id de orden inválido" instead of their order list.
    it('returns the paginated envelope, not the 400 from GET /orders/:id', async () => {
      mockListMyOrdersExecute.mockResolvedValue(summaryPage());

      const res = await request(app)
        .get('/api/orders/mine')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).not.toBe(400);
      expect(res.body).not.toEqual(expect.objectContaining({ error: 'Id de orden inválido' }));
      expect(res.status).toBe(200);
      expect(res.body).toEqual(summaryPage());
      expect(mockGetOrderByIdExecute).not.toHaveBeenCalled();
    });

    it('scopes the call to the authenticated buyer, ignoring any page/pageSize', async () => {
      mockListMyOrdersExecute.mockResolvedValue(summaryPage());

      await request(app)
        .get('/api/orders/mine?page=3&pageSize=5')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(mockListMyOrdersExecute).toHaveBeenCalledWith(7, 3, 5);
    });

    it('scopes a different buyer to their own userId (cross-user isolation)', async () => {
      mockListMyOrdersExecute.mockResolvedValue(
        summaryPage({ orders: [], total: 0, totalPages: 0 }),
      );
      const otherBuyer = authAndCsrf({
        userId: 99,
        email: 'other@test.com',
        category: 'User',
        idRole: Role.USER,
      });

      await request(app)
        .get('/api/orders/mine')
        .set('Cookie', otherBuyer.cookie)
        .set('X-CSRF-Token', otherBuyer.csrfToken);

      expect(mockListMyOrdersExecute).toHaveBeenCalledWith(99, 1, 20);
    });

    it('returns 401 without an auth cookie', async () => {
      const res = await request(app).get('/api/orders/mine');

      expect(res.status).toBe(401);
      expect(mockListMyOrdersExecute).not.toHaveBeenCalled();
    });

    it('defaults to page=1/pageSize=20 when omitted', async () => {
      mockListMyOrdersExecute.mockResolvedValue(summaryPage());

      await request(app)
        .get('/api/orders/mine')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(mockListMyOrdersExecute).toHaveBeenCalledWith(7, 1, 20);
    });

    it('accepts custom page=2&pageSize=10', async () => {
      mockListMyOrdersExecute.mockResolvedValue(summaryPage({ page: 2, pageSize: 10 }));

      await request(app)
        .get('/api/orders/mine?page=2&pageSize=10')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(mockListMyOrdersExecute).toHaveBeenCalledWith(7, 2, 10);
    });

    it.each([
      ['page', '0'],
      ['page', '-1'],
      ['page', 'abc'],
      ['pageSize', '0'],
      ['pageSize', '51'],
    ])('rejects invalid %s=%s with 400 INVALID_PAGINATION', async (param, value) => {
      const res = await request(app)
        .get(`/api/orders/mine?${param}=${value}`)
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_PAGINATION');
      expect(mockListMyOrdersExecute).not.toHaveBeenCalled();
    });

    it('returns 200 with an empty history', async () => {
      mockListMyOrdersExecute.mockResolvedValue(
        summaryPage({ orders: [], total: 0, totalPages: 0 }),
      );

      const res = await request(app)
        .get('/api/orders/mine')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(expect.objectContaining({ orders: [], total: 0 }));
    });

    it('returns 200 with an empty page past the last page, same total', async () => {
      mockListMyOrdersExecute.mockResolvedValue(
        summaryPage({ orders: [], page: 9, total: 1, totalPages: 1 }),
      );

      const res = await request(app)
        .get('/api/orders/mine?page=9')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(expect.objectContaining({ orders: [], total: 1 }));
    });

    it('summary entries carry no items key', async () => {
      mockListMyOrdersExecute.mockResolvedValue(summaryPage());

      const res = await request(app)
        .get('/api/orders/mine')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.body.orders[0]).not.toHaveProperty('items');
    });

    it('trusts the use case for newest-first ordering (idOrder DESC)', async () => {
      mockListMyOrdersExecute.mockResolvedValue(
        summaryPage({
          orders: [
            { ...summaryPage().orders[0], idOrder: 55 },
            { ...summaryPage().orders[0], idOrder: 41 },
          ],
        }),
      );

      const res = await request(app)
        .get('/api/orders/mine')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.body.orders[0].idOrder).toBe(55);
      expect(res.body.orders[1].idOrder).toBe(41);
    });

    it('returns 403 for STAFF and ADMIN (operational accounts have no personal order history)', async () => {
      for (const actor of [staff, admin]) {
        const res = await request(app).get('/api/orders/mine').set('Cookie', actor.cookie);
        expect(res.status).toBe(403);
      }
      expect(mockListMyOrdersExecute).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/orders', () => {
    it('returns 200 and the order list for ADMIN', async () => {
      mockListOrdersExecute.mockResolvedValue([sampleOrder]);

      const res = await request(app)
        .get('/api/orders')
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken);

      expect(res.status).toBe(200);
      expect(res.body).toEqual([sampleOrder]);
    });

    it('returns 200 and the workshop order list for STAFF', async () => {
      const workshopOrder = {
        ...sampleOrder,
        customer: { idUser: 7, displayName: 'María G.' },
      };
      mockListOrdersExecute.mockResolvedValue([workshopOrder]);

      const res = await request(app)
        .get('/api/orders')
        .set('Cookie', staff.cookie)
        .set('X-CSRF-Token', staff.csrfToken);

      expect(res.status).toBe(200);
      expect(res.body).toEqual([workshopOrder]);
      expect(mockListOrdersExecute).toHaveBeenCalledTimes(1);
    });

    it('returns 403 for a plain buyer', async () => {
      const res = await request(app)
        .get('/api/orders')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).toBe(403);
      expect(mockListOrdersExecute).not.toHaveBeenCalled();
    });

    it('returns 401 without an auth cookie', async () => {
      const res = await request(app).get('/api/orders');

      expect(res.status).toBe(401);
      expect(mockListOrdersExecute).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/orders/:id/confirm-payment', () => {
    it('returns 200 for ADMIN on success', async () => {
      mockConfirmOrderPaymentExecute.mockResolvedValue({ ...sampleOrder, status: 'PAID' });

      const res = await request(app)
        .post('/api/orders/41/confirm-payment')
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('PAID');
    });

    it('returns 409 ILLEGAL_ORDER_TRANSITION on double-confirm', async () => {
      mockConfirmOrderPaymentExecute.mockRejectedValue(new IllegalOrderTransitionException());

      const res = await request(app)
        .post('/api/orders/41/confirm-payment')
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ILLEGAL_ORDER_TRANSITION');
    });

    it('returns 403 for STAFF', async () => {
      const res = await request(app)
        .post('/api/orders/41/confirm-payment')
        .set('Cookie', staff.cookie)
        .set('X-CSRF-Token', staff.csrfToken);

      expect(res.status).toBe(403);
      expect(mockConfirmOrderPaymentExecute).not.toHaveBeenCalled();
    });

    it('returns 403 for a plain buyer', async () => {
      const res = await request(app)
        .post('/api/orders/41/confirm-payment')
        .set('Cookie', buyer.cookie)
        .set('X-CSRF-Token', buyer.csrfToken);

      expect(res.status).toBe(403);
      expect(mockConfirmOrderPaymentExecute).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/orders/:id/cancel', () => {
    it('returns 200 for ADMIN on success', async () => {
      mockCancelOrderExecute.mockResolvedValue({ ...sampleOrder, status: 'CANCELLED' });

      const res = await request(app)
        .post('/api/orders/41/cancel')
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('CANCELLED');
    });

    it('returns 409 ILLEGAL_ORDER_TRANSITION on a second cancel', async () => {
      mockCancelOrderExecute.mockRejectedValue(new IllegalOrderTransitionException());

      const res = await request(app)
        .post('/api/orders/41/cancel')
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ILLEGAL_ORDER_TRANSITION');
    });

    it('returns 403 for STAFF', async () => {
      const res = await request(app)
        .post('/api/orders/41/cancel')
        .set('Cookie', staff.cookie)
        .set('X-CSRF-Token', staff.csrfToken);

      expect(res.status).toBe(403);
      expect(mockCancelOrderExecute).not.toHaveBeenCalled();
    });

    it('S2 scopes a buyer to their own orders and leaves ADMIN unscoped', async () => {
      mockCancelOrderExecute.mockResolvedValue({ ...sampleOrder, status: 'CANCELLED' });
      for (const [who, isAdmin] of [
        [buyer, false],
        [admin, true],
      ] as const) {
        const res = await request(app)
          .post('/api/orders/41/cancel')
          .set('Cookie', who.cookie)
          .set('X-CSRF-Token', who.csrfToken);
        expect(res.status).toBe(200);
        expect(mockCancelOrderExecute).toHaveBeenLastCalledWith(41, expect.any(Number), isAdmin);
      }
    });

    it('S2 requires CSRF from a buyer', async () => {
      const res = await request(app).post('/api/orders/41/cancel').set('Cookie', buyer.cookie);
      expect(res.status).toBe(403);
      expect(mockCancelOrderExecute).not.toHaveBeenCalled();
    });
  });
});
