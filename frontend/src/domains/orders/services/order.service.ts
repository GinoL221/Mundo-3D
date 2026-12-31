import { API_URL, authFetch } from '../../../config';

// Mirrors backend/src/application/dtos/OrderDTO.ts exactly (order-checkout
// spec, "Buyer order-detail response DTO") — GET /api/orders/:id returns the
// identical shape as the 201 body of POST /api/orders, so this is the one
// parser for both. `idempotencyKey` is deliberately absent (client-only
// dedup token, never buyer-facing).
export interface OrderItemViewModel {
  idOrderItem: number;
  idProduct: number | null;
  productName: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

export interface OrderViewModel {
  idOrder: number;
  idUser: number;
  status: string;
  items: OrderItemViewModel[];
  totalAmount: number;
  createdAt: string;
  paymentReference: string | null;
}

export type FetchOrderErrorCode = 'UNAUTHENTICATED' | 'NOT_FOUND' | 'NETWORK' | 'UNKNOWN';

export type FetchOrderResult =
  | { ok: true; order: OrderViewModel }
  | { ok: false; code: FetchOrderErrorCode; message: string };

/**
 * `GET /api/orders/:id` — buyer's own order or ADMIN (order-checkout spec,
 * "Routes and the ADMIN guard"). The backend returns 404 both for a genuinely
 * missing order and for one the caller does not own, to avoid order-id
 * enumeration; this surfaces uniformly as NOT_FOUND.
 */
export async function fetchOrder(idOrder: number): Promise<FetchOrderResult> {
  let res: Response;
  try {
    res = await authFetch(`${API_URL}/api/orders/${idOrder}`, { method: 'GET' });
  } catch {
    return {
      ok: false,
      code: 'NETWORK',
      message: 'No pudimos conectar con el servidor. Intentá de nuevo.',
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Necesitás iniciar sesión para ver este pedido.',
    };
  }

  if (res.status === 404) {
    return { ok: false, code: 'NOT_FOUND', message: 'No encontramos este pedido.' };
  }

  if (!res.ok) {
    return {
      ok: false,
      code: 'UNKNOWN',
      message: 'No pudimos cargar este pedido. Intentá de nuevo.',
    };
  }

  const order = (await res.json()) as OrderViewModel;
  return { ok: true, order };
}

// Mirrors backend/src/application/dtos/OrderDTO.ts's `OrderSummaryDTO`
// exactly (order-history spec, "Buyer-Scoped Order Listing") — no `items`
// key, unlike `OrderViewModel` above.
export interface OrderSummaryViewModel {
  idOrder: number;
  idUser: number;
  status: string;
  totalAmount: number;
  createdAt: string;
  paymentReference: string | null;
}

export interface MyOrdersPageViewModel {
  orders: OrderSummaryViewModel[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export type FetchMyOrdersErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'INVALID_PAGINATION'
  | 'NETWORK'
  | 'UNKNOWN';

export type FetchMyOrdersResult =
  | { ok: true; page: MyOrdersPageViewModel }
  | { ok: false; code: FetchMyOrdersErrorCode; message: string };

/**
 * `GET /api/orders/mine` — buyer-scoped, paginated order history
 * (order-history spec). Same discriminated-union shape as `fetchOrder`
 * above: try/catch -> NETWORK, 401 -> UNAUTHENTICATED,
 * 400 -> INVALID_PAGINATION, other non-ok -> UNKNOWN. `authFetch` already
 * attempts a transparent refresh on a 401 (refresh-token-rotation spec) —
 * UNAUTHENTICATED here means that refresh itself failed too.
 */
export async function fetchMyOrders(
  page?: number,
  pageSize?: number,
): Promise<FetchMyOrdersResult> {
  const params = new URLSearchParams();
  if (page !== undefined) params.set('page', String(page));
  if (pageSize !== undefined) params.set('pageSize', String(pageSize));
  const query = params.toString();

  let res: Response;
  try {
    res = await authFetch(`${API_URL}/api/orders/mine${query ? `?${query}` : ''}`, {
      method: 'GET',
    });
  } catch {
    return {
      ok: false,
      code: 'NETWORK',
      message: 'No pudimos conectar con el servidor. Intentá de nuevo.',
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Necesitás iniciar sesión para ver tus pedidos.',
    };
  }

  if (res.status === 403) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: 'Las cuentas del taller no tienen historial personal de compras.',
    };
  }

  if (res.status === 400) {
    return {
      ok: false,
      code: 'INVALID_PAGINATION',
      message: 'Los parámetros de paginación no son válidos.',
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      code: 'UNKNOWN',
      message: 'No pudimos cargar tus pedidos. Intentá de nuevo.',
    };
  }

  const page_ = (await res.json()) as MyOrdersPageViewModel;
  return { ok: true, page: page_ };
}

export interface OrderCustomerViewModel {
  idUser: number;
  displayName: string;
}

/** Result of the payment itself, whatever the order status says. Demo only. */
export interface WorkshopPaymentViewModel {
  method: 'card' | 'transfer' | 'cash' | 'mercadopago' | 'qr';
  status: 'approved' | 'pending' | 'rejected';
}

export interface WorkshopOrderViewModel extends OrderViewModel {
  customer: OrderCustomerViewModel;
  payment?: WorkshopPaymentViewModel;
}

export type FetchWorkshopOrdersErrorCode = 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NETWORK' | 'UNKNOWN';

export type FetchWorkshopOrdersResult =
  | { ok: true; orders: WorkshopOrderViewModel[] }
  | { ok: false; code: FetchWorkshopOrdersErrorCode; message: string };

/**
 * `GET /api/orders` (routed to `/api/demo/orders` in demo mode by `authFetch`)
 * — read-only workshop listing for ADMIN and STAFF with minimal customer
 * identification (`firstName` + last-name initial + `idUser`).
 */
export async function fetchWorkshopOrders(): Promise<FetchWorkshopOrdersResult> {
  let res: Response;
  try {
    res = await authFetch(`${API_URL}/api/orders`, { method: 'GET' });
  } catch {
    return {
      ok: false,
      code: 'NETWORK',
      message: 'No pudimos conectar con el servidor. Intentá de nuevo.',
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Necesitás iniciar sesión para ver los pedidos.',
    };
  }

  if (res.status === 403) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: 'No tenés permisos suficientes para consultar estos pedidos.',
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      code: 'UNKNOWN',
      message: 'No pudimos cargar los pedidos del taller. Intentá de nuevo.',
    };
  }

  const orders = (await res.json()) as WorkshopOrderViewModel[];
  return { ok: true, orders };
}

export type MutateWorkshopOrderErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'ILLEGAL_TRANSITION'
  | 'PAYMENT_IN_PROGRESS'
  | 'NETWORK'
  | 'UNKNOWN';

export type MutateWorkshopOrderResult =
  | { ok: true; order: OrderViewModel }
  | { ok: false; code: MutateWorkshopOrderErrorCode; message: string };

async function mutateWorkshopOrder(
  idOrder: number,
  action: 'confirm-payment' | 'cancel',
): Promise<MutateWorkshopOrderResult> {
  let res: Response;
  try {
    res = await authFetch(`${API_URL}/api/orders/${idOrder}/${action}`, { method: 'POST' });
  } catch {
    return {
      ok: false,
      code: 'NETWORK',
      message: 'No pudimos conectar con el servidor. Intentá de nuevo.',
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      code: 'UNAUTHENTICATED',
      message: 'Tu sesión expiró. Volvé a iniciar sesión para continuar.',
    };
  }

  if (res.status === 403) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: 'Solo una cuenta ADMIN puede modificar el estado de los pedidos.',
    };
  }

  if (res.status === 404) {
    return { ok: false, code: 'NOT_FOUND', message: 'No encontramos ese pedido.' };
  }

  if (res.status === 409) {
    const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
    if (body?.code === 'PAYMENT_IN_PROGRESS') {
      return {
        ok: false,
        code: 'PAYMENT_IN_PROGRESS',
        message:
          'El pago con Mercado Pago todavía no se cerró. Esperá unos minutos y volvé a intentar.',
      };
    }
    return {
      ok: false,
      code: 'ILLEGAL_TRANSITION',
      message: 'Este pedido ya cambió de estado y no admite esa acción.',
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      code: 'UNKNOWN',
      message: 'No pudimos actualizar el pedido. Intentá nuevamente.',
    };
  }

  const order = (await res.json()) as OrderViewModel;
  return { ok: true, order };
}

export function confirmWorkshopOrderPayment(idOrder: number): Promise<MutateWorkshopOrderResult> {
  return mutateWorkshopOrder(idOrder, 'confirm-payment');
}

/** The buyer's own unpaid order; the server answers 404 for anyone else's. */
export async function cancelMyOrder(idOrder: number): Promise<MutateWorkshopOrderResult> {
  const result = await mutateWorkshopOrder(idOrder, 'cancel');
  return !result.ok && result.code === 'FORBIDDEN'
    ? { ...result, message: 'Esta cuenta no puede cancelar el pedido.' }
    : result;
}

export function cancelWorkshopOrder(idOrder: number): Promise<MutateWorkshopOrderResult> {
  return mutateWorkshopOrder(idOrder, 'cancel');
}
