import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {
  DemoCheckoutInput,
  DemoCheckoutUseCase,
} from '../../application/use-cases/DemoCheckoutUseCase';
import { CartChangedException } from '../../domain/exceptions/CartChangedException';
import { PriceChangedException } from '../../domain/exceptions/PriceChangedException';
import {
  DemoCheckoutException,
  type DemoCheckoutErrorCode,
} from '../../domain/exceptions/DemoCheckoutException';
import { EmptyCartException } from '../../domain/exceptions/EmptyCartException';
import { IllegalOrderTransitionException } from '../../domain/exceptions/IllegalOrderTransitionException';
import { InsufficientStockException } from '../../domain/exceptions/InsufficientStockException';
import { OrderNotFoundException } from '../../domain/exceptions/OrderNotFoundException';
import { PaymentInProgressException } from '../../domain/exceptions/PaymentInProgressException';
import {
  isExternallySettled,
  type DemoCheckoutFenceSnapshot,
  type DemoCheckoutMethod,
  type DemoCheckoutOutcome,
} from '../../domain/ports/DemoCheckoutPorts';
import {
  DEMO_CARDS,
  DEMO_INSTALLMENT_PLANS,
  isDemoCardChoice,
} from '../../domain/entities/DemoCard';
import { Role } from '../../domain/Role';
import { createDemoCheckout } from '../demoCheckout/composition';
import { getDemoCheckoutProvider } from '../demoCheckout/provider';
import { isLeaseActive } from '../demoCheckout/settle';
import * as rtMod from '../maintenance/demoSandboxRuntime';
import { validateActiveSandboxLease } from '../middlewares/demoSandboxSession';

const DELIVERIES = ['pickup', 'shipping'];
const ADDRESSES = ['centro', 'norte'];
const METHODS = ['card', 'transfer', 'cash', 'mercadopago', 'qr'];
const OUTCOMES = ['approved', 'pending', 'rejected'];
const MAX_KEY_LENGTH = 64;

const ERRORS: Record<DemoCheckoutErrorCode, [number, string]> = {
  PROVIDER_UNAVAILABLE: [409, 'Mercado Pago no está disponible en esta demo'],
  PAYMENT_NOT_FOUND: [404, 'Pago no encontrado'],
  PAYMENT_NOT_RETRYABLE: [409, 'El pago no admite un nuevo intento'],
  PAYMENT_NOT_PAYABLE: [409, 'Este pago ya no se puede completar. Revisá el estado del pedido.'],
  INVALID_CHECKOUT: [400, 'El medio o el resultado elegido no es válido para este pedido'],
  IDEMPOTENCY_KEY_CONFLICT: [409, 'La clave de idempotencia ya fue usada'],
  SANDBOX_RESET: [409, 'La demo se reinició; vuelve a comenzar'],
};

const oneOf = (list: string[], value: unknown): boolean =>
  typeof value === 'string' && list.includes(value);

const invalid = (res: Response, error: string, code: string): void => {
  res.status(400).json({ error, code });
};

function idempotencyKey(req: Request, res: Response): string | null {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.trim() === '' || key.length > MAX_KEY_LENGTH) {
    invalid(res, 'Falta el header Idempotency-Key', 'IDEMPOTENCY_KEY_REQUIRED');
    return null;
  }
  return key;
}

const isItem = (item: unknown): boolean => {
  const { productId, quantity, unitPrice } = (item ?? {}) as Record<string, unknown>;
  return (
    [productId, quantity].every((n) => Number.isInteger(n) && Number(n) >= 1) &&
    (unitPrice === undefined || (Number.isFinite(unitPrice) && Number(unitPrice) > 0))
  );
};

function parseCheckout(body: unknown): DemoCheckoutInput | null {
  const { delivery, address, method, outcome, items } = (body ?? {}) as Record<string, unknown>;
  const valid =
    oneOf(DELIVERIES, delivery) &&
    oneOf(METHODS, method) &&
    (delivery === 'shipping' ? oneOf(ADDRESSES, address) : address === undefined) &&
    !(method === 'cash' && delivery !== 'pickup') &&
    (outcome === undefined ||
      (!isExternallySettled(method as DemoCheckoutMethod) && oneOf(OUTCOMES, outcome))) &&
    (items === undefined || (Array.isArray(items) && items.every(isItem)));
  return valid ? ({ delivery, address, method, outcome, items } as DemoCheckoutInput) : null;
}

function handled(error: unknown, res: Response): boolean {
  if (error instanceof DemoCheckoutException) {
    const [status, message] = ERRORS[error.code];
    res.status(status).json({ error: message, code: error.code });
  } else if (error instanceof EmptyCartException) {
    res.status(409).json({ error: 'El carrito está vacío', code: 'EMPTY_CART' });
  } else if (error instanceof CartChangedException) {
    res.status(409).json({
      error: 'El carrito cambió desde la última vez que lo viste',
      code: 'CART_CHANGED',
    });
  } else if (error instanceof PriceChangedException) {
    res.status(409).json({
      error: 'El precio de uno o más productos cambió. Revisá el nuevo total y confirmá la compra.',
      code: 'PRICE_CHANGED',
      priceChanges: error.priceChanges,
    });
  } else if (error instanceof InsufficientStockException) {
    res.status(409).json({
      error: 'Stock insuficiente para uno o más productos',
      code: 'INSUFFICIENT_STOCK',
      shortages: error.shortages,
    });
  } else if (error instanceof OrderNotFoundException) {
    res.status(404).json({ error: 'Orden no encontrada', code: 'ORDER_NOT_FOUND' });
  } else if (error instanceof PaymentInProgressException) {
    res.status(409).json({
      error: 'El pago con Mercado Pago todavía no se cerró. Esperá unos minutos.',
      code: 'PAYMENT_IN_PROGRESS',
    });
  } else if (error instanceof IllegalOrderTransitionException) {
    res.status(409).json({
      error: 'Transición de estado de orden no permitida',
      code: 'ILLEGAL_ORDER_TRANSITION',
    });
  } else {
    return false;
  }
  return true;
}

type Action = (
  req: Request,
  res: Response,
  useCase: DemoCheckoutUseCase,
  fence: () => Promise<DemoCheckoutFenceSnapshot | null>,
  lookup: {
    reconciliation: ReturnType<typeof createDemoCheckout>['reconciliation'];
    stillLeased: () => Promise<boolean>;
    cancellation: ReturnType<typeof createDemoCheckout>['cancellation'];
  },
) => Promise<void>;

function route(action: Action): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const runtime = rtMod.getActiveDemoSandboxRuntime();
    const lease = req.sandbox;
    if (!runtime || !lease) return void res.status(404).json({ message: 'Not found' });
    try {
      const { store, useCase, reconciliation, cancellation } = createDemoCheckout(runtime, lease);
      const stillLeased = async () => !!(await validateActiveSandboxLease(runtime, lease));
      // Capture before re-checking the lease, so a reset between the two is detected.
      const fence = async () => {
        const snapshot = await store.captureFence();
        if (await stillLeased()) return snapshot;
        res.status(401).json({ error: 'Demo sandbox lease invalid or expired' });
        return null;
      };
      await action(req, res, useCase, fence, {
        reconciliation,
        cancellation,
        stillLeased: () => isLeaseActive(runtime, lease.slotId, lease.leaseId),
      });
    } catch (error) {
      if (!handled(error, res)) next(error);
    }
  };
}

const orderIdOf = (req: Request): number => {
  const id = String(req.params.id);
  if (!/^\d{1,9}$/.test(id)) throw new DemoCheckoutException('PAYMENT_NOT_FOUND');
  return Number(id);
};

export const demoCheckoutController = {
  options: ((_req, res) => {
    res.status(200).json({
      mercadoPago: getDemoCheckoutProvider().isEnabled(),
      cards: DEMO_CARDS,
      installmentPlans: DEMO_INSTALLMENT_PLANS,
    });
  }) as RequestHandler,

  create: route(async (req, res, useCase, fence) => {
    const key = idempotencyKey(req, res);
    if (key === null) return;
    const input = parseCheckout(req.body);
    if (!input) return invalid(res, 'Los datos de la compra no son válidos', 'INVALID_CHECKOUT');
    const snapshot = await fence();
    if (!snapshot) return;
    res.status(201).json(await useCase.checkout(req.user!.userId, key, input, snapshot));
  }),

  show: route(async (req, res, useCase) => {
    res.json(await useCase.get(req.user!.userId, orderIdOf(req)));
  }),

  verifyRetry: route(async (req, res, useCase) => {
    const key = idempotencyKey(req, res);
    if (key === null) return;
    const separator = req.originalUrl.indexOf('?');
    const query = separator < 0 ? '' : req.originalUrl.slice(separator + 1);
    const outcomes = new URLSearchParams(query).getAll('outcome');
    if (outcomes.length > 1 || (outcomes.length === 1 && !oneOf(OUTCOMES, outcomes[0]))) {
      return invalid(res, 'El resultado solicitado no es válido', 'INVALID_CHECKOUT');
    }
    const outcome = outcomes[0] as DemoCheckoutInput['outcome'];
    const matched = await useCase.verifyRetry(req.user!.userId, orderIdOf(req), key, outcome);
    res.status(200).json({ matched });
  }),

  reconcile: route(async (req, res, useCase, fence, { reconciliation, stillLeased }) => {
    const orderId = orderIdOf(req);
    const snapshot = await fence();
    if (!snapshot) return;
    await reconciliation.execute(req.user!.userId, orderId, snapshot, stillLeased);
    res.json(await useCase.get(req.user!.userId, orderId));
  }),

  cancel: route(async (req, res, _useCase, fence, { cancellation }) => {
    const id = Number.parseInt(String(req.params.id), 10);
    if (Number.isNaN(id)) return void res.status(400).json({ error: 'Id de orden inválido' });
    const snapshot = await fence();
    if (!snapshot) return;
    const { userId, idRole } = req.user!;
    res.json(await cancellation(snapshot).execute(id, userId, idRole === Role.ADMIN));
  }),

  payByCard: route(async (req, res, useCase, fence) => {
    const { card, outcome } = (req.body ?? {}) as Record<string, unknown>;
    if (!isDemoCardChoice(card) || !oneOf(OUTCOMES, outcome)) {
      return invalid(
        res,
        'La tarjeta, las cuotas o el resultado no son válidos',
        'INVALID_CHECKOUT',
      );
    }
    const orderId = orderIdOf(req);
    const snapshot = await fence();
    if (!snapshot) return;
    const payment = { card, outcome: outcome as DemoCheckoutOutcome };
    res.json(await useCase.payByCard(req.user!.userId, orderId, payment, snapshot));
  }),

  retry: route(async (req, res, useCase, fence) => {
    const key = idempotencyKey(req, res);
    if (key === null) return;
    const { method, outcome } = (req.body ?? {}) as Partial<DemoCheckoutInput>;
    if (method !== undefined && !oneOf(METHODS, method)) {
      return invalid(res, 'El medio de pago no es válido', 'INVALID_CHECKOUT');
    }
    if (outcome !== undefined && !oneOf(OUTCOMES, outcome)) {
      return invalid(res, 'El resultado solicitado no es válido', 'INVALID_CHECKOUT');
    }
    const orderId = orderIdOf(req);
    const snapshot = await fence();
    if (!snapshot) return;
    res.json(await useCase.retry(req.user!.userId, orderId, key, { method, outcome }, snapshot));
  }),
};
