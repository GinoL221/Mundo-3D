import { Router } from 'express';
import { SequelizeOrderRepository } from '../../repositories/SequelizeOrderRepository';
import { SequelizeShoppingCartRepository } from '../../repositories/SequelizeShoppingCartRepository';
import { SequelizeProductRepository } from '../../repositories/SequelizeProductRepository';
import { SequelizeUserRepository } from '../../repositories/SequelizeUserRepository';
import { SequelizeUnitOfWork } from '../../persistence/SequelizeUnitOfWork';
import { ManualPaymentGateway } from '../../payments/ManualPaymentGateway';
import { PinoLogger } from '../../logging/PinoLogger';
import { CreateOrderUseCase } from '../../../application/use-cases/CreateOrderUseCase';
import { GetOrderByIdUseCase } from '../../../application/use-cases/GetOrderByIdUseCase';
import { ListOrdersUseCase } from '../../../application/use-cases/ListOrdersUseCase';
import { ConfirmOrderPaymentUseCase } from '../../../application/use-cases/ConfirmOrderPaymentUseCase';
import { CancelOrderUseCase } from '../../../application/use-cases/CancelOrderUseCase';
import { ListMyOrdersUseCase } from '../../../application/use-cases/ListMyOrdersUseCase';
import { OrderApiController } from '../../controllers/OrderApiController';
import { apiAuthMiddleware, adminGuard, buyerGuard, requireRoles } from '../../middlewares/auth';
import { Role } from '../../../domain/Role';
import { csrfGuard } from '../../middlewares/csrf';
import {
  orderCreateValidation,
  listMyOrdersValidation,
} from '../../middlewares/validators/orderValidators';

const router = Router();

const orderRepo = new SequelizeOrderRepository();
const cartRepo = new SequelizeShoppingCartRepository();
const productRepo = new SequelizeProductRepository();
const userRepo = new SequelizeUserRepository();
const uow = new SequelizeUnitOfWork();
const paymentGateway = new ManualPaymentGateway();
const logger = new PinoLogger();

const createOrderUseCase = new CreateOrderUseCase(
  uow,
  orderRepo,
  cartRepo,
  productRepo,
  paymentGateway,
  logger,
);
const getOrderByIdUseCase = new GetOrderByIdUseCase(orderRepo);
const listOrdersUseCase = new ListOrdersUseCase(orderRepo, userRepo);
const confirmOrderPaymentUseCase = new ConfirmOrderPaymentUseCase(orderRepo);
const cancelOrderUseCase = new CancelOrderUseCase(uow, orderRepo, productRepo);
const listMyOrdersUseCase = new ListMyOrdersUseCase(orderRepo);

const controller = new OrderApiController(
  createOrderUseCase,
  getOrderByIdUseCase,
  listOrdersUseCase,
  confirmOrderPaymentUseCase,
  cancelOrderUseCase,
  listMyOrdersUseCase,
);

/**
 * @openapi
 * /orders:
 *   post:
 *     summary: Check out the caller's cart into an order
 *     tags: [Orders]
 *     security: [{ cookieAuth: [], csrfHeader: [] }]
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: true
 *         schema: { type: string }
 *         description: Client-generated dedup token (order-checkout spec). Missing/blank -> 400 IDEMPOTENCY_KEY_REQUIRED.
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               items:
 *                 type: array
 *                 description: Cart the buyer saw. If it differs from the stored cart, no order is created (409 CART_CHANGED). Lines that are not available may be left out.
 *                 items:
 *                   type: object
 *                   required: [productId, quantity]
 *                   properties:
 *                     productId: { type: integer, minimum: 1 }
 *                     quantity: { type: integer, minimum: 1 }
 *                     unitPrice: { type: number, description: 'Price the buyer saw. If the current price differs, no order is created (409 PRICE_CHANGED).' }
 *     responses:
 *       '201':
 *         description: Order created.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Order' }
 *       '400':
 *         description: Missing Idempotency-Key header, or malformed items.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorWithCode' }
 *       '401': { description: Not authenticated. }
 *       '403': { description: 'Authenticated as STAFF or ADMIN, or invalid/missing CSRF token.' }
 *       '409':
 *         description: Empty cart, cart or prices different from the submitted ones, or insufficient stock for one or more items.
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - $ref: '#/components/schemas/ErrorWithCode'
 *                 - $ref: '#/components/schemas/InsufficientStockError'
 *                 - $ref: '#/components/schemas/PriceChangedError'
 *   get:
 *     summary: List all orders (ADMIN/STAFF)
 *     tags: [Orders]
 *     security: [{ cookieAuth: [] }]
 *     responses:
 *       '200':
 *         description: All orders with minimal customer identification (first name + last-name initial + id).
 *         content:
 *           application/json:
 *             schema: { type: array, items: { $ref: '#/components/schemas/WorkshopOrder' } }
 *       '401': { description: Not authenticated. }
 *       '403': { description: Authenticated but not ADMIN or STAFF. }
 * /orders/mine:
 *   get:
 *     summary: List the caller's own orders, paginated
 *     description: >
 *       Buyer-scoped order history (order-history spec). Registered before
 *       `/orders/{id}` — "mine" must never be captured by that route's `:id`
 *       param.
 *     tags: [Orders]
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: pageSize
 *         schema: { type: integer, minimum: 1, maximum: 50, default: 20 }
 *     responses:
 *       '200':
 *         description: Paginated summary list of the caller's own orders.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 orders:
 *                   type: array
 *                   items: { $ref: '#/components/schemas/OrderSummary' }
 *                 page: { type: integer }
 *                 pageSize: { type: integer }
 *                 total: { type: integer }
 *                 totalPages: { type: integer }
 *       '400':
 *         description: Invalid page/pageSize.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorWithCode' }
 *       '401': { description: Not authenticated. }
 *       '403': { description: Authenticated as STAFF or ADMIN (operational accounts have no personal order history). }
 * /orders/{id}:
 *   get:
 *     summary: Get one order by id
 *     description: >
 *       No adminGuard: the controller compares the requester against the
 *       order's owner and returns 404 for a non-owner (avoids order-id
 *       enumeration), with an ADMIN bypass — design.md "Routes and the ADMIN
 *       guard".
 *     tags: [Orders]
 *     security: [{ cookieAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       '200':
 *         description: The order.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Order' }
 *       '400': { description: Non-numeric id. }
 *       '401': { description: Not authenticated. }
 *       '404':
 *         description: Not found, or not owned by the caller (non-ADMIN).
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorWithCode' }
 * /orders/{id}/confirm-payment:
 *   post:
 *     summary: Confirm payment for an order (admin only)
 *     tags: [Orders]
 *     security: [{ cookieAuth: [], csrfHeader: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       '200':
 *         description: Order with updated payment/status.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Order' }
 *       '400': { description: Non-numeric id. }
 *       '401': { description: Not authenticated. }
 *       '403': { description: Authenticated but not ADMIN. }
 *       '409':
 *         description: Illegal order state transition.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorWithCode' }
 * /orders/{id}/cancel:
 *   post:
 *     summary: Cancel an unpaid order and restock its items (its buyer, or an admin)
 *     tags: [Orders]
 *     security: [{ cookieAuth: [], csrfHeader: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       '200':
 *         description: Cancelled order.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Order' }
 *       '400': { description: Non-numeric id. }
 *       '401': { description: Not authenticated. }
 *       '403': { description: 'Authenticated as STAFF, or invalid CSRF token.' }
 *       '404':
 *         description: Not found, or not owned by the caller (non-ADMIN).
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorWithCode' }
 *       '409':
 *         description: Illegal order state transition.
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/ErrorWithCode' }
 */
// `GET /orders/:id` deliberately carries no `adminGuard`: `OrderApiController.show`
// compares the requester against the order's owner and returns 404 for a
// non-owner (avoids order-id enumeration), with an ADMIN bypass — design.md
// "Routes and the ADMIN guard".
router.post(
  '/orders',
  apiAuthMiddleware,
  buyerGuard,
  csrfGuard,
  orderCreateValidation,
  controller.create,
);
// ORDER-SENSITIVE: MUST be registered before `/orders/:id` — otherwise
// Express matches "mine" as the `:id` param, `parseInt('mine', 10)` is
// `NaN`, and the buyer gets `show`'s 400 "Id de orden inválido" instead of
// their order list (design.md, order-history change).
router.get(
  '/orders/mine',
  apiAuthMiddleware,
  buyerGuard,
  listMyOrdersValidation,
  controller.listMine,
);
router.get('/orders/:id', apiAuthMiddleware, controller.show);
router.get('/orders', apiAuthMiddleware, requireRoles(Role.ADMIN, Role.STAFF), controller.index);
router.post(
  '/orders/:id/confirm-payment',
  apiAuthMiddleware,
  csrfGuard,
  adminGuard,
  controller.confirmPayment,
);
// Buyers are scoped to their own orders by the use case (404 otherwise), like `show`.
router.post(
  '/orders/:id/cancel',
  apiAuthMiddleware,
  csrfGuard,
  requireRoles(Role.USER, Role.ADMIN),
  controller.cancel,
);

export default router;
