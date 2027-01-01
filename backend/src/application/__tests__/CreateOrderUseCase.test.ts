import { CreateOrderUseCase } from '../use-cases/CreateOrderUseCase';
import { UnitOfWorkPort, TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import { OrderRepositoryPort, NewOrderItemInput } from '../../domain/ports/OrderRepositoryPort';
import { ShoppingCartRepositoryPort } from '../../domain/ports/ShoppingCartRepositoryPort';
import {
  ProductRepositoryPort,
  ProductSearchOptions,
  PagedProducts,
} from '../../domain/ports/ProductRepositoryPort';
import {
  PaymentGatewayPort,
  PaymentIntent,
  InitiatePaymentInput,
} from '../../domain/ports/PaymentGatewayPort';
import { LoggerPort } from '../../domain/ports/LoggerPort';
import { Order, OrderStatus } from '../../domain/entities/Order';
import { OrderItem } from '../../domain/entities/OrderItem';
import { ShoppingCart, CartStatus } from '../../domain/entities/ShoppingCart';
import { Product } from '../../domain/entities/Product';
import { CartChangedException } from '../../domain/exceptions/CartChangedException';
import { EmptyCartException } from '../../domain/exceptions/EmptyCartException';
import { InsufficientStockException } from '../../domain/exceptions/InsufficientStockException';

// Hand-written in-memory fakes for all 6 collaborating ports. These are real
// stateful implementations (not jest.fn() mocks) because scenarios (d) and (e)
// need to observe ordering/replay behaviour across calls, not just arguments.

let callLog: string[];

class FakeUnitOfWork implements UnitOfWorkPort {
  transactionCount = 0;

  constructor(private readonly participants: { snapshot(): void; restore(): void }[]) {}

  async runInTransaction<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T> {
    this.transactionCount += 1;
    for (const participant of this.participants) participant.snapshot();
    const tx = {} as TransactionContext;
    try {
      const result = await work(tx);
      callLog.push('transaction:commit');
      return result;
    } catch (error) {
      for (const participant of this.participants) participant.restore();
      throw error;
    }
  }
}

class FakeOrderRepository implements OrderRepositoryPort {
  private orders: Order[] = [];
  private nextId = 1;
  private snapshotState: Order[] | null = null;
  createWithItemsCalls = 0;
  attachPaymentReferenceCalls: { idOrder: number; reference: string }[] = [];

  snapshot(): void {
    this.snapshotState = [...this.orders];
  }

  restore(): void {
    if (this.snapshotState) this.orders = [...this.snapshotState];
  }

  async createWithItems(
    input: { idUser: number; idempotencyKey: string; items: NewOrderItemInput[] },
    _tx: TransactionContext,
  ): Promise<Order> {
    this.createWithItemsCalls += 1;
    const idOrder = this.nextId++;
    const items = input.items.map(
      (item, index) =>
        new OrderItem(
          idOrder * 100 + index,
          idOrder,
          item.idProduct,
          item.productName,
          item.quantity,
          item.unitPrice,
        ),
    );
    const order = new Order(
      idOrder,
      input.idUser,
      input.idempotencyKey,
      OrderStatus.AWAITING_PAYMENT,
      items,
      new Date(),
    );
    this.orders.push(order);
    return order;
  }

  async findByIdempotencyKey(idUser: number, idempotencyKey: string): Promise<Order | null> {
    return (
      this.orders.find((o) => o.idUser === idUser && o.idempotencyKey === idempotencyKey) ?? null
    );
  }

  async findById(idOrder: number): Promise<Order | null> {
    return this.orders.find((o) => o.idOrder === idOrder) ?? null;
  }

  async findAll(): Promise<Order[]> {
    return [...this.orders];
  }

  async findByUserId(
    idUser: number,
    options: { limit: number; offset: number },
  ): Promise<{ orders: Order[]; total: number }> {
    const scoped = this.orders.filter((o) => o.idUser === idUser);
    return {
      orders: scoped.slice(options.offset, options.offset + options.limit),
      total: scoped.length,
    };
  }

  async transitionStatus(idOrder: number, from: OrderStatus, to: OrderStatus): Promise<boolean> {
    const index = this.orders.findIndex((o) => o.idOrder === idOrder && o.status === from);
    if (index === -1) return false;
    const current = this.orders[index];
    this.orders[index] = new Order(
      current.idOrder,
      current.idUser,
      current.idempotencyKey,
      to,
      current.items,
      current.createdAt,
      current.paymentReference,
    );
    return true;
  }

  async attachPaymentReference(idOrder: number, reference: string): Promise<void> {
    this.attachPaymentReferenceCalls.push({ idOrder, reference });
    const index = this.orders.findIndex((o) => o.idOrder === idOrder);
    if (index === -1) return;
    const current = this.orders[index];
    this.orders[index] = new Order(
      current.idOrder,
      current.idUser,
      current.idempotencyKey,
      current.status,
      current.items,
      current.createdAt,
      reference,
    );
  }
}

class FakeShoppingCartRepository implements ShoppingCartRepositoryPort {
  private snapshotState: ShoppingCart[] | null = null;
  markOrderedCalls: { userId: number; cartIds: number[] }[] = [];

  constructor(private rows: ShoppingCart[]) {}

  snapshot(): void {
    this.snapshotState = [...this.rows];
  }

  restore(): void {
    if (this.snapshotState) this.rows = [...this.snapshotState];
  }

  async findByUserId(userId: number): Promise<ShoppingCart[]> {
    return this.rows.filter((r) => r.idUser === userId);
  }

  async getDistinctCount(userId: number): Promise<number> {
    return this.rows.filter((r) => r.idUser === userId).length;
  }

  async syncCart(): Promise<void> {
    throw new Error('syncCart is not exercised by checkout');
  }

  async findActiveForUpdate(userId: number): Promise<ShoppingCart[]> {
    return this.rows.filter((r) => r.idUser === userId && r.status === CartStatus.ACTIVE);
  }

  async markOrdered(userId: number, cartIds: number[]): Promise<number> {
    this.markOrderedCalls.push({ userId, cartIds });
    let affected = 0;
    this.rows = this.rows.map((r) => {
      if (r.idUser === userId && cartIds.includes(r.idCart) && r.status === CartStatus.ACTIVE) {
        affected += 1;
        return new ShoppingCart(
          r.idCart,
          r.idUser,
          r.idProduct,
          r.quantity,
          r.unitPrice,
          CartStatus.ORDERED,
          r.product,
        );
      }
      return r;
    });
    return affected;
  }
}

class FakeProductRepository implements ProductRepositoryPort {
  private snapshotState: Map<number, Product> | null = null;

  constructor(private products: Map<number, Product>) {}

  snapshot(): void {
    this.snapshotState = new Map(this.products);
  }

  restore(): void {
    if (this.snapshotState) this.products = new Map(this.snapshotState);
  }

  async findAll(): Promise<Product[]> {
    return [...this.products.values()];
  }

  async findById(id: number): Promise<Product | null> {
    return this.products.get(id) ?? null;
  }

  async findLatest(): Promise<Product | null> {
    return null;
  }

  async create(): Promise<Product> {
    throw new Error('create is not exercised by checkout');
  }

  async update(): Promise<Product | null> {
    throw new Error('update is not exercised by checkout');
  }

  async restoreStock(): Promise<void> {
    throw new Error('restoreStock is not exercised by checkout');
  }

  async archive(): Promise<boolean> {
    throw new Error('archive is not exercised by checkout');
  }

  // product-catalog-search: not exercised by checkout, stubbed only to
  // satisfy `ProductRepositoryPort` (see design.md's flagged risk).
  async searchPaged(_options: ProductSearchOptions): Promise<PagedProducts> {
    throw new Error('searchPaged is not exercised by checkout');
  }

  async adjustStock(id: number, delta: number): Promise<Product | null> {
    const product = this.products.get(id);
    if (!product) return null;
    const nextStock = (product.stock ?? 0) + delta;
    if (nextStock < 0) {
      throw new Error('Insufficient stock');
    }
    const updated = new Product(
      product.idProduct,
      product.nameProduct,
      product.price,
      product.descriptionProduct,
      product.image,
      product.idCategory,
      product.idFranchise,
      product.Category,
      product.Franchise,
      product.material,
      product.height,
      product.width,
      product.depth,
      product.finish,
      product.productionTime,
      nextStock,
    );
    this.products.set(id, updated);
    return updated;
  }
}

class FakePaymentGateway implements PaymentGatewayPort {
  initiateCalls: InitiatePaymentInput[] = [];
  shouldFail = false;

  async initiate(input: InitiatePaymentInput): Promise<PaymentIntent> {
    callLog.push('gateway:initiate');
    this.initiateCalls.push(input);
    if (this.shouldFail) {
      throw new Error('gateway unreachable');
    }
    return { reference: `pay-${input.orderId}`, status: 'PENDING' };
  }

  async confirm(reference: string): Promise<PaymentIntent> {
    return { reference, status: 'CONFIRMED' };
  }

  async cancel(reference: string): Promise<PaymentIntent> {
    return { reference, status: 'CANCELLED' };
  }
}

class FakeLogger implements LoggerPort {
  warnCalls: { obj: object; msg?: string }[] = [];
  info(): void {}
  warn(obj: object, msg?: string): void {
    this.warnCalls.push({ obj, msg });
  }
  error(): void {}
}

function makeProduct(id: number, name: string, stock: number): Product {
  return new Product(
    id,
    name,
    100,
    'desc',
    'img.png',
    1,
    1,
    undefined,
    undefined,
    null,
    null,
    null,
    null,
    null,
    null,
    stock,
  );
}

function makeCartRow(
  idCart: number,
  idUser: number,
  product: Product,
  quantity: number,
  unitPrice = product.price,
): ShoppingCart {
  return new ShoppingCart(
    idCart,
    idUser,
    product.idProduct,
    quantity,
    unitPrice,
    CartStatus.ACTIVE,
    product,
  );
}

describe('CreateOrderUseCase', () => {
  const userId = 5;

  beforeEach(() => {
    callLog = [];
  });

  function build(cartRows: ShoppingCart[], products: Product[]) {
    const cartRepo = new FakeShoppingCartRepository(cartRows);
    const productRepo = new FakeProductRepository(new Map(products.map((p) => [p.idProduct, p])));
    const orderRepo = new FakeOrderRepository();
    const uow = new FakeUnitOfWork([cartRepo, productRepo, orderRepo]);
    const paymentGateway = new FakePaymentGateway();
    const logger = new FakeLogger();
    const useCase = new CreateOrderUseCase(
      uow,
      orderRepo,
      cartRepo,
      productRepo,
      paymentGateway,
      logger,
    );
    return { useCase, uow, orderRepo, cartRepo, productRepo, paymentGateway, logger };
  }

  it('(a) happy path: creates an AWAITING_PAYMENT order, marks the locked cart rows ORDERED, and attaches the payment reference', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const productB = makeProduct(20, 'Figure B', 3);
    const cartRows = [makeCartRow(1, userId, productA, 2), makeCartRow(2, userId, productB, 1)];
    const { useCase, orderRepo, cartRepo, paymentGateway } = build(cartRows, [productA, productB]);

    const dto = await useCase.execute(userId, 'key-1');

    expect(dto.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(dto.items).toHaveLength(2);
    expect(dto.totalAmount).toBe(300);
    expect(cartRepo.markOrderedCalls).toEqual([{ userId, cartIds: [1, 2] }]);
    expect(orderRepo.createWithItemsCalls).toBe(1);
    expect(paymentGateway.initiateCalls).toHaveLength(1);
    expect(orderRepo.attachPaymentReferenceCalls).toEqual([
      { idOrder: dto.idOrder, reference: `pay-${dto.idOrder}` },
    ]);
    expect(dto.paymentReference).toBe(`pay-${dto.idOrder}`);
  });

  it('(b) rejects with EmptyCartException when the ACTIVE cart has zero rows, with no order/gateway side effects', async () => {
    const { useCase, orderRepo, paymentGateway } = build([], []);

    await expect(useCase.execute(userId, 'key-2')).rejects.toThrow(EmptyCartException);

    expect(orderRepo.createWithItemsCalls).toBe(0);
    expect(paymentGateway.initiateCalls).toHaveLength(0);
  });

  it.each([
    ['another quantity', [{ productId: 10, quantity: 2 }]],
    ['a missing product', []],
    [
      'an extra product',
      [
        { productId: 10, quantity: 1 },
        { productId: 20, quantity: 1 },
      ],
    ],
  ])('rejects an order whose confirmed items have %s', async (_case, confirmed) => {
    const productA = makeProduct(10, 'Figure A', 5);
    const { useCase, productRepo, cartRepo, orderRepo } = build(
      [makeCartRow(1, userId, productA, 1)],
      [productA],
    );

    await expect(useCase.execute(userId, 'key', confirmed)).rejects.toThrow(CartChangedException);

    expect((await productRepo.findById(10))?.stock).toBe(5);
    expect(cartRepo.markOrderedCalls).toHaveLength(0);
    expect(orderRepo.createWithItemsCalls).toBe(0);
  });

  it('creates the order when the confirmed items match the cart', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const { useCase, orderRepo } = build([makeCartRow(1, userId, productA, 1)], [productA]);

    await useCase.execute(userId, 'key', [{ productId: 10, quantity: 1 }]);

    expect(orderRepo.createWithItemsCalls).toBe(1);
  });

  it('(c) all-or-nothing: collects every short line item, leaving stock and cart untouched', async () => {
    const productA = makeProduct(10, 'Figure A', 1); // requests 5, short
    const productB = makeProduct(20, 'Figure B', 10); // sufficient
    const productC = makeProduct(30, 'Figure C', 0); // requests 2, short
    const cartRows = [
      makeCartRow(1, userId, productA, 5),
      makeCartRow(2, userId, productB, 2),
      makeCartRow(3, userId, productC, 2),
    ];
    const { useCase, productRepo, cartRepo, orderRepo, paymentGateway } = build(cartRows, [
      productA,
      productB,
      productC,
    ]);

    let caught: InsufficientStockException | undefined;
    try {
      await useCase.execute(userId, 'key-3');
    } catch (error) {
      caught = error as InsufficientStockException;
    }

    expect(caught).toBeInstanceOf(InsufficientStockException);
    expect(caught?.shortages).toHaveLength(2);
    expect(caught?.shortages.map((s) => s.idProduct).sort()).toEqual([10, 30]);
    expect(caught?.shortages.find((s) => s.idProduct === 10)).toEqual({
      idProduct: 10,
      productName: 'Figure A',
      requested: 5,
      available: 1,
    });

    const restoredA = await productRepo.findById(10);
    const restoredB = await productRepo.findById(20);
    expect(restoredA?.stock).toBe(1);
    expect(restoredB?.stock).toBe(10);
    expect(cartRepo.markOrderedCalls).toHaveLength(0);
    expect(orderRepo.createWithItemsCalls).toBe(0);
    expect(paymentGateway.initiateCalls).toHaveLength(0);
  });

  it('(d) idempotent replay: a second call with the same key returns the original order without a new transaction or a duplicate gateway call', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const cartRows = [makeCartRow(1, userId, productA, 1)];
    const { useCase, uow, paymentGateway } = build(cartRows, [productA]);

    const first = await useCase.execute(userId, 'shared-key');
    expect(uow.transactionCount).toBe(1);
    expect(paymentGateway.initiateCalls).toHaveLength(1);

    const second = await useCase.execute(userId, 'shared-key');

    expect(second.idOrder).toBe(first.idOrder);
    expect(uow.transactionCount).toBe(1);
    expect(paymentGateway.initiateCalls).toHaveLength(1);
  });

  it('replays the order when a concurrent request with the same key emptied the cart first', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const { useCase, orderRepo, paymentGateway } = build(
      [makeCartRow(1, userId, productA, 1)],
      [productA],
    );
    const first = await useCase.execute(userId, 'shared-key');
    // The retry looked the key up before the first request committed.
    jest.spyOn(orderRepo, 'findByIdempotencyKey').mockResolvedValueOnce(null);

    const retry = await useCase.execute(userId, 'shared-key');

    expect(retry.idOrder).toBe(first.idOrder);
    expect(orderRepo.createWithItemsCalls).toBe(1);
    expect(paymentGateway.initiateCalls).toHaveLength(1);
  });

  it('creates no order when a cart product was archived', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const archived = makeProduct(20, 'Figure B', 5);
    const { useCase, orderRepo } = build(
      [makeCartRow(1, userId, productA, 1), makeCartRow(2, userId, archived, 2)],
      [productA],
    );

    await expect(useCase.execute(userId, 'key-archived')).rejects.toMatchObject({
      shortages: [{ idProduct: 20, productName: 'Figure B', requested: 2, available: 0 }],
    });
    expect(orderRepo.createWithItemsCalls).toBe(0);
  });

  it('replays the order when a concurrent request with the same key left only unavailable lines', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const soldOut = makeProduct(20, 'Figure B', 0);
    const { useCase, orderRepo } = build(
      [makeCartRow(1, userId, productA, 1), makeCartRow(2, userId, soldOut, 1)],
      [productA, soldOut],
    );
    const confirmed = [{ productId: 10, quantity: 1 }];
    const first = await useCase.execute(userId, 'shared-key', confirmed);

    for (const items of [confirmed, undefined]) {
      // The retry looked the key up before the first request committed.
      jest.spyOn(orderRepo, 'findByIdempotencyKey').mockResolvedValueOnce(null);
      const retry = await useCase.execute(userId, 'shared-key', items);
      expect(retry.idOrder).toBe(first.idOrder);
    }
    expect(orderRepo.createWithItemsCalls).toBe(1);
  });

  it('(e) calls the payment gateway strictly after the transaction commits, never inside the transactional callback', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const cartRows = [makeCartRow(1, userId, productA, 1)];
    const { useCase } = build(cartRows, [productA]);

    await useCase.execute(userId, 'key-5');

    expect(callLog).toEqual(['transaction:commit', 'gateway:initiate']);
  });

  it('(f) charges the current price, not the one saved in the cart', async () => {
    const productA = makeProduct(10, 'Figure A', 5); // 100 each
    const { useCase } = build([makeCartRow(1, userId, productA, 2, 80)], [productA]);

    const dto = await useCase.execute(userId, 'key-current-price');

    expect(dto.items[0].unitPrice).toBe(100);
    expect(dto.totalAmount).toBe(200);
  });

  it.each([80, 120])(
    'creates no order when the buyer confirmed %d and the price is 100',
    async (confirmed) => {
      const productA = makeProduct(10, 'Figure A', 5);
      const { useCase, orderRepo, productRepo, cartRepo } = build(
        [makeCartRow(1, userId, productA, 2, confirmed)],
        [productA],
      );

      await expect(
        useCase.execute(userId, 'key-price', [
          { productId: 10, quantity: 2, unitPrice: confirmed },
        ]),
      ).rejects.toMatchObject({
        name: 'PriceChangedException',
        priceChanges: [
          { idProduct: 10, productName: 'Figure A', previousPrice: confirmed, currentPrice: 100 },
        ],
      });
      expect(orderRepo.createWithItemsCalls).toBe(0);
      expect((await productRepo.findById(10))?.stock).toBe(5);
      expect(await cartRepo.findActiveForUpdate(userId)).toHaveLength(1);

      const dto = await useCase.execute(userId, 'key-price-2', [
        { productId: 10, quantity: 2, unitPrice: 100 },
      ]);
      expect(dto.totalAmount).toBe(200);
    },
  );

  describe('lines that cannot be bought', () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const soldOut = makeProduct(20, 'Figure B', 0);
    const archived = Object.assign(makeProduct(30, 'Figure C', 5), { archived: true });
    const rows = () => [
      makeCartRow(1, userId, productA, 1),
      makeCartRow(2, userId, soldOut, 1),
      makeCartRow(3, userId, archived, 1),
    ];

    it('stay in the cart when the buyer confirms only the rest', async () => {
      const { useCase, cartRepo } = build(rows(), [productA, soldOut]);

      const dto = await useCase.execute(userId, 'key-rest', [{ productId: 10, quantity: 1 }]);

      expect(dto.items.map((item) => item.idProduct)).toEqual([10]);
      const left = await cartRepo.findActiveForUpdate(userId);
      expect(left.map((row) => row.idProduct)).toEqual([20, 30]);
    });

    it('reject the order as a shortage when they were confirmed', async () => {
      const { useCase, orderRepo } = build(rows(), [productA, soldOut]);

      await expect(
        useCase.execute(
          userId,
          'key-all',
          [10, 20, 30].map((productId) => ({ productId, quantity: 1 })),
        ),
      ).rejects.toMatchObject({
        shortages: [
          expect.objectContaining({ idProduct: 20, available: 0 }),
          expect.objectContaining({ idProduct: 30, available: 0 }),
        ],
      });
      expect(orderRepo.createWithItemsCalls).toBe(0);
    });

    it('must be confirmed again once they are back in stock', async () => {
      const restocked = makeProduct(20, 'Figure B', 3);
      const { useCase } = build(
        [makeCartRow(1, userId, productA, 1), makeCartRow(2, userId, restocked, 1)],
        [productA, restocked],
      );

      await expect(
        useCase.execute(userId, 'key-back', [{ productId: 10, quantity: 1 }]),
      ).rejects.toThrow(CartChangedException);
    });
  });

  it('swallows a payment gateway failure after commit, logging a warning instead of rethrowing', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const cartRows = [makeCartRow(1, userId, productA, 1)];
    const { useCase, paymentGateway, logger, orderRepo } = build(cartRows, [productA]);
    paymentGateway.shouldFail = true;

    const dto = await useCase.execute(userId, 'key-6');

    expect(dto.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(logger.warnCalls).toHaveLength(1);
    expect(orderRepo.attachPaymentReferenceCalls).toHaveLength(0);
  });

  it('propagates unexpected repository failures instead of misclassifying them as stock shortages', async () => {
    const productA = makeProduct(10, 'Figure A', 5);
    const cartRows = [makeCartRow(1, userId, productA, 1)];
    const { useCase, productRepo } = build(cartRows, [productA]);

    jest
      .spyOn(productRepo, 'adjustStock')
      .mockRejectedValueOnce(new Error('Connection lost to MySQL server'));

    await expect(useCase.execute(userId, 'key-db-error')).rejects.toThrow(
      'Connection lost to MySQL server',
    );
  });
});
