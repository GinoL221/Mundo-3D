import { CancelOrderUseCase } from '../use-cases/CancelOrderUseCase';
import { UnitOfWorkPort, TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import { OrderRepositoryPort } from '../../domain/ports/OrderRepositoryPort';
import { ProductRepositoryPort } from '../../domain/ports/ProductRepositoryPort';
import { Order, OrderStatus } from '../../domain/entities/Order';
import { OrderItem } from '../../domain/entities/OrderItem';
import { IllegalOrderTransitionException } from '../../domain/exceptions/IllegalOrderTransitionException';
import { OrderNotFoundException } from '../../domain/exceptions/OrderNotFoundException';
import { PaymentInProgressException } from '../../domain/exceptions/PaymentInProgressException';

function makeOrder(
  idOrder: number,
  items: OrderItem[],
  status: OrderStatus = OrderStatus.AWAITING_PAYMENT,
): Order {
  return new Order(
    idOrder,
    7,
    `key-${idOrder}`,
    status,
    items,
    new Date('2026-08-28T14:03:11.000Z'),
  );
}

describe('CancelOrderUseCase', () => {
  let uow: jest.Mocked<UnitOfWorkPort>;
  let orderRepo: jest.Mocked<OrderRepositoryPort>;
  let productRepo: jest.Mocked<ProductRepositoryPort>;
  let useCase: CancelOrderUseCase;

  beforeEach(() => {
    uow = {
      runInTransaction: jest.fn((work: (tx: TransactionContext) => Promise<unknown>) =>
        work({} as TransactionContext),
      ),
    } as unknown as jest.Mocked<UnitOfWorkPort>;
    orderRepo = {
      createWithItems: jest.fn(),
      findByIdempotencyKey: jest.fn(),
      findById: jest.fn(),
      findAll: jest.fn(),
      findByUserId: jest.fn(),
      transitionStatus: jest.fn(),
      attachPaymentReference: jest.fn(),
    };
    productRepo = {
      findAll: jest.fn(),
      findById: jest.fn(),
      findLatest: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      searchPaged: jest.fn(),
      archive: jest.fn(),
      adjustStock: jest.fn(),
      restoreStock: jest.fn(),
    };
    useCase = new CancelOrderUseCase(uow, orderRepo, productRepo);
  });

  it('S2 hides orders of other buyers and touches nothing, but lets ADMIN cancel them', async () => {
    orderRepo.findById.mockResolvedValue(
      makeOrder(41, [new OrderItem(1, 41, 10, 'Figure A', 3, 1500)]),
    );
    orderRepo.transitionStatus.mockResolvedValue(true);
    await expect(useCase.execute(41, 8, false)).rejects.toThrow(OrderNotFoundException);
    expect(uow.runInTransaction).not.toHaveBeenCalled();
    await expect(useCase.execute(41, 8, true)).resolves.toMatchObject({ status: 'CANCELLED' });
  });

  it('S2 changes nothing when the guard still sees a possible charge', async () => {
    orderRepo.findById.mockResolvedValue(
      makeOrder(41, [new OrderItem(1, 41, 10, 'Figure A', 3, 1500)]),
    );
    const assertCancellable = jest.fn().mockRejectedValue(new PaymentInProgressException());
    useCase = new CancelOrderUseCase(uow, orderRepo, productRepo, { assertCancellable });
    await expect(useCase.execute(41, 7, false)).rejects.toThrow(PaymentInProgressException);
    expect(assertCancellable).toHaveBeenCalledWith(41, {});
    expect(orderRepo.transitionStatus).not.toHaveBeenCalled();
    expect(productRepo.restoreStock).not.toHaveBeenCalled();
  });

  it('cancels an AWAITING_PAYMENT order and restores exactly the decremented stock per line item', async () => {
    const items = [
      new OrderItem(1, 41, 10, 'Figure A', 3, 1500),
      new OrderItem(2, 41, 20, 'Figure B', 1, 500),
    ];
    orderRepo.findById.mockResolvedValue(makeOrder(41, items));
    orderRepo.transitionStatus.mockResolvedValue(true);

    const dto = await useCase.execute(41, 7, false);

    expect(orderRepo.transitionStatus).toHaveBeenCalledWith(
      41,
      OrderStatus.AWAITING_PAYMENT,
      OrderStatus.CANCELLED,
      {},
    );
    expect(productRepo.restoreStock).toHaveBeenCalledTimes(2);
    expect(productRepo.restoreStock).toHaveBeenCalledWith(10, 3, {});
    expect(productRepo.restoreStock).toHaveBeenCalledWith(20, 1, {});
    expect(dto.status).toBe(OrderStatus.CANCELLED);
  });

  it('skips restocking a line item whose product was deleted (idProduct === null)', async () => {
    const items = [
      new OrderItem(1, 41, null, 'Figure A (deleted)', 3, 1500),
      new OrderItem(2, 41, 20, 'Figure B', 1, 500),
    ];
    orderRepo.findById.mockResolvedValue(makeOrder(41, items));
    orderRepo.transitionStatus.mockResolvedValue(true);

    await useCase.execute(41, 7, false);

    expect(productRepo.restoreStock).toHaveBeenCalledTimes(1);
    expect(productRepo.restoreStock).toHaveBeenCalledWith(20, 1, {});
  });

  it('is a no-op restoring no stock when the order is already CANCELLED (second cancel)', async () => {
    const items = [new OrderItem(1, 41, 10, 'Figure A', 3, 1500)];
    orderRepo.findById.mockResolvedValue(makeOrder(41, items, OrderStatus.CANCELLED));
    orderRepo.transitionStatus.mockResolvedValue(false);

    await expect(useCase.execute(41, 7, false)).rejects.toThrow(IllegalOrderTransitionException);

    expect(productRepo.restoreStock).not.toHaveBeenCalled();
  });

  it('rejects cancelling a nonexistent order id without touching stock', async () => {
    orderRepo.findById.mockResolvedValue(null);
    orderRepo.transitionStatus.mockResolvedValue(false);

    await expect(useCase.execute(999, 7, true)).rejects.toThrow(IllegalOrderTransitionException);

    expect(productRepo.restoreStock).not.toHaveBeenCalled();
  });
});
