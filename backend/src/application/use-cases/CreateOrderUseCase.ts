import { UnitOfWorkPort, TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import { OrderRepositoryPort, NewOrderItemInput } from '../../domain/ports/OrderRepositoryPort';
import { ShoppingCartRepositoryPort } from '../../domain/ports/ShoppingCartRepositoryPort';
import { ProductRepositoryPort } from '../../domain/ports/ProductRepositoryPort';
import { PaymentGatewayPort } from '../../domain/ports/PaymentGatewayPort';
import { LoggerPort } from '../../domain/ports/LoggerPort';
import { Order } from '../../domain/entities/Order';
import { ShoppingCart } from '../../domain/entities/ShoppingCart';
import { CartChangedException } from '../../domain/exceptions/CartChangedException';
import { PriceChange, PriceChangedException } from '../../domain/exceptions/PriceChangedException';
import { EmptyCartException } from '../../domain/exceptions/EmptyCartException';
import {
  InsufficientStockException,
  StockShortage,
} from '../../domain/exceptions/InsufficientStockException';
import { ProductInsufficientStockException } from '../../domain/exceptions/ProductInsufficientStockException';
import { DuplicateIdempotencyKeyException } from '../../domain/exceptions/DuplicateIdempotencyKeyException';
import { OrderDTO, mapToOrderDTO } from '../dtos/OrderDTO';

const CHECKOUT_CURRENCY = 'ARS';

export interface ConfirmedCartItem {
  productId: number;
  quantity: number;
  /** Price the buyer saw. Without it, the current price is charged unconfirmed. */
  unitPrice?: number;
}

// The rows being bought, or null if the buyer confirmed a different cart. Rows
// that cannot be bought may be left out, and then they stay in the cart.
function confirmedRows(
  confirmed: ConfirmedCartItem[],
  cartRows: ShoppingCart[],
): ShoppingCart[] | null {
  const quantities = new Map(confirmed.map((item) => [item.productId, item.quantity]));
  const rows = cartRows.filter((row) => quantities.has(row.idProduct));
  const matches =
    quantities.size === confirmed.length &&
    rows.length === confirmed.length &&
    rows.every((row) => quantities.get(row.idProduct) === row.quantity) &&
    cartRows.every((row) => rows.includes(row) || row.availability !== 'available');
  return matches ? rows : null;
}

const toCents = (price: number): number => Math.round(price * 100);

const unavailable = (row: ShoppingCart): StockShortage => ({
  idProduct: row.idProduct,
  productName: row.product?.nameProduct ?? `Product #${row.idProduct}`,
  requested: row.quantity,
  available: 0,
});

// Checkout transaction flow (see design.md's Data Flow section):
//   1. Idempotency short-circuit outside any transaction.
//   2. One DB transaction: lock the active cart, decrement stock (collecting
//      every shortage and price change before failing), persist the order +
//      items at the current price, then flip the bought rows to ORDERED.
//   3. Post-commit, outside the transaction: initiate payment and persist its
//      reference. A gateway failure is logged and swallowed — the order is
//      already committed and must not be lost.
export class CreateOrderUseCase {
  constructor(
    private readonly uow: UnitOfWorkPort,
    private readonly orderRepo: OrderRepositoryPort,
    private readonly cartRepo: ShoppingCartRepositoryPort,
    private readonly productRepo: ProductRepositoryPort,
    private readonly paymentGateway: PaymentGatewayPort,
    private readonly logger: LoggerPort,
  ) {}

  /**
   * `confirmedItems` is the cart the buyer saw when ordering. When present, an
   * order is created only if it matches the locked cart and its prices.
   */
  async execute(
    userId: number,
    idempotencyKey: string,
    confirmedItems?: ConfirmedCartItem[],
  ): Promise<OrderDTO> {
    const existing = await this.orderRepo.findByIdempotencyKey(userId, idempotencyKey);
    if (existing) {
      return mapToOrderDTO(existing);
    }

    let order: Order;
    try {
      order = await this.uow.runInTransaction((tx) =>
        this.checkout(userId, idempotencyKey, confirmedItems, tx),
      );
    } catch (error) {
      // A concurrent request with the same key may have committed after the
      // lookup above. The loser then finds either the key taken or its lines
      // already ordered, depending on which one it reaches first.
      if (
        error instanceof DuplicateIdempotencyKeyException ||
        error instanceof EmptyCartException ||
        error instanceof CartChangedException ||
        error instanceof InsufficientStockException
      ) {
        const replay = await this.orderRepo.findByIdempotencyKey(userId, idempotencyKey);
        if (replay) {
          return mapToOrderDTO(replay);
        }
      }
      throw error;
    }

    await this.initiatePayment(order);

    const finalOrder = (await this.orderRepo.findById(order.idOrder)) ?? order;
    return mapToOrderDTO(finalOrder);
  }

  private async checkout(
    userId: number,
    idempotencyKey: string,
    confirmedItems: ConfirmedCartItem[] | undefined,
    tx: TransactionContext,
  ): Promise<Order> {
    const activeRows = await this.cartRepo.findActiveForUpdate(userId, tx);
    const cartRows = confirmedItems ? confirmedRows(confirmedItems, activeRows) : activeRows;
    if (activeRows.length > 0 && !cartRows) {
      throw new CartChangedException();
    }
    if (!cartRows || cartRows.length === 0) {
      throw new EmptyCartException();
    }
    const confirmedPrices = new Map(
      confirmedItems?.map((item) => [item.productId, item.unitPrice]),
    );

    const shortages: StockShortage[] = [];
    const priceChanges: PriceChange[] = [];
    const items: NewOrderItemInput[] = [];
    for (const row of cartRows) {
      try {
        const adjusted = await this.productRepo.adjustStock(row.idProduct, -row.quantity, tx);
        if (!adjusted) {
          shortages.push(unavailable(row));
          continue;
        }
        // Read after the stock update, so the product row is locked and this is
        // the price that holds when the order commits.
        const { price, nameProduct } = adjusted;
        const confirmedPrice = confirmedPrices.get(row.idProduct);
        if (confirmedPrice !== undefined && toCents(confirmedPrice) !== toCents(price)) {
          priceChanges.push({
            idProduct: row.idProduct,
            productName: nameProduct,
            previousPrice: confirmedPrice,
            currentPrice: price,
          });
        }
        items.push({
          idProduct: row.idProduct,
          productName: nameProduct,
          quantity: row.quantity,
          unitPrice: price,
        });
      } catch (error) {
        const isStockError =
          error instanceof ProductInsufficientStockException ||
          (error instanceof Error && error.message === 'Insufficient stock');
        if (!isStockError) {
          throw error;
        }
        const current = await this.productRepo.findById(row.idProduct);
        shortages.push({
          ...unavailable(row),
          available: current?.stock ?? 0,
        });
      }
    }

    if (shortages.length > 0) {
      throw new InsufficientStockException(shortages);
    }
    if (priceChanges.length > 0) {
      throw new PriceChangedException(priceChanges);
    }

    const order = await this.orderRepo.createWithItems(
      { idUser: userId, idempotencyKey, items },
      tx,
    );

    const cartIds = cartRows.map((row) => row.idCart);
    const affected = await this.cartRepo.markOrdered(userId, cartIds, tx);
    if (affected !== cartIds.length) {
      throw new Error('Checkout failed to mark all locked cart rows as ordered');
    }

    return order;
  }

  private async initiatePayment(order: Order): Promise<void> {
    try {
      const intent = await this.paymentGateway.initiate({
        orderId: order.idOrder,
        amount: order.totalAmount,
        currency: CHECKOUT_CURRENCY,
      });
      await this.orderRepo.attachPaymentReference(order.idOrder, intent.reference);
    } catch (error) {
      this.logger.warn(
        {
          event: 'payment_initiate_failed',
          orderId: order.idOrder,
          error: (error as Error).message,
        },
        'Payment gateway initiation failed after order commit; order remains AWAITING_PAYMENT',
      );
    }
  }
}
