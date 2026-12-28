import type { Sequelize, Transaction } from 'sequelize';
import type { TransactionContext } from '../../../domain/ports/UnitOfWorkPort';
import { ScopedSequelizeUnitOfWork } from '../ScopedSequelizeUnitOfWork';
import { SequelizeDemoCheckoutStore } from '../SequelizeDemoCheckoutStore';

function makeStore() {
  const fence = { generation: 1, resetAttemptId: null as string | null };
  const payment = {
    orderId: 7,
    leaseId: 'lease-1',
    retryKeys: '["a"]',
    shipping: '3500.00',
    total: '8500.00',
  };
  const fenceModel = { findOne: jest.fn(async () => fence) };
  const paymentModel = {
    findByPk: jest.fn(async () => ({ get: () => payment })),
    create: jest.fn(),
    update: jest.fn(),
  };
  const Order = {
    findByPk: jest.fn(async () => ({ idUser: 1, orderStatus: 'AWAITING_PAYMENT' })),
  };
  const OrderItem = { create: jest.fn() };
  const tx = { LOCK: { UPDATE: 'UPDATE', SHARE: 'SHARE' } } as unknown as Transaction;
  const connection = {
    define: (name: string) => (name === 'DemoSandboxFence' ? fenceModel : paymentModel),
    transaction: async (work: (t: Transaction) => Promise<unknown>) => work(tx),
  } as unknown as Sequelize;
  (tx as unknown as { sequelize: Sequelize }).sequelize = connection;
  const store = new SequelizeDemoCheckoutStore(connection, 'slot-1', { Order, OrderItem } as never);
  const inTx = <T>(work: (t: TransactionContext) => Promise<T>) =>
    new ScopedSequelizeUnitOfWork(connection).runInTransaction(work);
  return { store, inTx, tx, fence, fenceModel, paymentModel, Order, OrderItem };
}

describe('SequelizeDemoCheckoutStore', () => {
  it('holds a shared fence lock and rejects any reset since the snapshot', async () => {
    const { store, inTx, tx, fence, fenceModel } = makeStore();
    const snapshot = await store.captureFence();
    await inTx((t) => store.assertFence(snapshot, t));
    expect(fenceModel.findOne).toHaveBeenLastCalledWith({
      where: { slotId: 'slot-1' },
      transaction: tx,
      lock: 'SHARE',
    });
    fence.resetAttemptId = 'attempt';
    await expect(inTx((t) => store.assertFence(snapshot, t))).rejects.toMatchObject({
      code: 'SANDBOX_RESET',
    });
    fence.resetAttemptId = null;
    fence.generation = 2;
    await expect(inTx((t) => store.assertFence(snapshot, t))).rejects.toMatchObject({
      code: 'SANDBOX_RESET',
    });
  });

  it('locks the order before the payment and maps stored values', async () => {
    const { store, inTx, tx, Order, paymentModel } = makeStore();
    const entry = await inTx((t) => store.lock(7, t));
    const locked = { transaction: tx, lock: 'UPDATE' };
    expect(Order.findByPk).toHaveBeenCalledWith(7, locked);
    expect(paymentModel.findByPk).toHaveBeenCalledWith(7, locked);
    expect(Order.findByPk.mock.invocationCallOrder[0]!).toBeLessThan(
      paymentModel.findByPk.mock.invocationCallOrder[0]!,
    );
    expect(entry!.payment).toMatchObject({ retryKeys: ['a'], shipping: 3500, total: 8500 });
    await inTx((t) => store.save(entry!.payment, t));
    expect(paymentModel.update).toHaveBeenCalledWith(
      expect.objectContaining({ retryKeys: '["a"]' }),
      { where: { orderId: 7 }, transaction: tx },
    );
  });

  it('writes the shipping line inside the order transaction', async () => {
    const { store, inTx, tx, OrderItem } = makeStore();
    await inTx((t) => store.addShippingLine(7, 3500, t));
    expect(OrderItem.create).toHaveBeenCalledWith(
      { idOrder: 7, idProduct: null, productName: 'Envío', quantity: 1, unitPrice: 3500 },
      { transaction: tx },
    );
    await expect(async () =>
      store.addShippingLine(7, 3500, {} as TransactionContext),
    ).rejects.toThrow('not active');
  });

  it('refuses locked access outside a transaction of its own connection', async () => {
    const { store } = makeStore();
    await expect(async () => store.lock(7, {} as TransactionContext)).rejects.toThrow('not active');
  });
});
