import type { Sequelize, Transaction } from 'sequelize';
import type { DemoCheckoutAttempt } from '../../../domain/ports/DemoCheckoutPorts';
import type { TransactionContext } from '../../../domain/ports/UnitOfWorkPort';
import { ScopedSequelizeUnitOfWork } from '../ScopedSequelizeUnitOfWork';
import { SequelizeDemoCheckoutStore } from '../SequelizeDemoCheckoutStore';

function makeStore() {
  const fence = { generation: 1, resetAttemptId: null as string | null };
  const payment: Record<string, unknown> = {
    orderId: 7,
    leaseId: 'lease-1',
    method: 'mercadopago',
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
  return { store, inTx, tx, fence, fenceModel, payment, paymentModel, Order, OrderItem };
}

const attempt = (number: number): DemoCheckoutAttempt => ({
  attempt: number,
  method: 'mercadopago',
  retryKey: number === 1 ? null : `key-${number}`,
  requestedOutcome: null,
  status: 'pending',
  preferenceId: 'pref-1',
  paymentId: null,
  redirectUrl: 'https://sandbox.example/checkout',
  preferenceStartsAt: '2026-12-26T10:00:00.000Z',
  preferenceExpiresAt: '2026-12-26T10:30:00.000Z',
  claimToken: 'claim-1',
  claimExpiresAt: '2026-12-26T10:01:00.000Z',
});
const journalOf = (length: number) => Array.from({ length }, (_, i) => attempt(i + 1));

describe('SequelizeDemoCheckoutStore', () => {
  it('locks the fence row for update (TiDB rejects shared locks) and rejects any reset since the snapshot', async () => {
    const { store, inTx, tx, fence, fenceModel } = makeStore();
    const snapshot = await store.captureFence();
    await inTx((t) => store.assertFence(snapshot, t));
    expect(fenceModel.findOne).toHaveBeenLastCalledWith({
      where: { slotId: 'slot-1' },
      transaction: tx,
      lock: 'UPDATE',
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

  it('round-trips the optional card of an attempt and refuses an invalid one', async () => {
    const { store, inTx, payment } = makeStore();
    const paid = (card?: unknown) => ({
      ...attempt(1),
      method: 'card',
      ...(card !== undefined && { card }),
    });
    const load = (entry: unknown) => {
      payment.attempts = JSON.stringify([entry]);
      return inTx((t) => store.lock(7, t));
    };
    const card = { id: 'aurora-credit', installments: 3 };
    expect((await load(paid(card)))!.payment.attempts).toEqual([paid(card)]);
    expect((await load(paid()))!.payment.attempts).toEqual([paid()]);
    for (const entry of [
      paid(null),
      paid({ id: 'aurora-credit' }),
      paid({ ...card, extra: 1 }),
      paid({ ...card, installments: 0 }),
      { ...paid(card), method: 'transfer' },
      { ...paid(), extra: 1 },
    ]) {
      await expect(load(entry)).rejects.toThrow('Invalid demo checkout attempt journal');
    }
  });

  it('S3 reads the real result of each payment, surviving a broken journal', async () => {
    const { store, paymentModel } = makeStore();
    const row = (orderId: number, attempts: unknown) => ({
      get: () => ({ orderId, method: 'card', status: 'rejected', attempts }),
    });
    const rejected = { ...attempt(1), method: 'card', status: 'rejected' };
    const earlier = { ...attempt(1), method: 'card' };
    const last = { ...attempt(2), method: 'card', status: 'rejected' };
    const findAll = jest.fn(async () => [
      row(1, [rejected]),
      row(2, [earlier, last]),
      row(3, 'broken'),
      row(4, null),
    ]);
    Object.assign(paymentModel, { findAll });
    const results = await store.findResults([1, 2, 3, 4, 5]);
    expect([...results].map(([id, { status }]) => [id, status])).toEqual([
      [1, 'rejected'],
      [2, 'pending'],
      [3, 'rejected'],
      [4, 'rejected'],
    ]);
    expect(results.get(1)).toEqual({ method: 'card', status: 'rejected' });
    expect(findAll).toHaveBeenCalledWith({ where: { orderId: [1, 2, 3, 4, 5] } });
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

  it('leaves the journal absent for legacy rows and never erases it on save', async () => {
    const { store, inTx, payment, paymentModel } = makeStore();
    for (const stored of [null, undefined]) {
      payment.attempts = stored;
      const entry = await store.find(7);
      expect(entry!.payment).not.toHaveProperty('attempts');
      await inTx((t) => store.save(entry!.payment, t));
      expect(paymentModel.update.mock.lastCall![0]).not.toHaveProperty('attempts');
    }
  });

  it('S1 normalizes legacy attempt methods and preserves explicit mixed methods', async () => {
    const { store, inTx, payment, paymentModel } = makeStore();
    payment.method = 'card';
    const { method: _legacyMethod, ...legacy } = attempt(1);
    const stored = [legacy, { ...attempt(2), method: 'qr' }];
    for (const value of [stored, JSON.stringify(stored)]) {
      payment.attempts = value;
      const entry = await store.find(7);
      expect(entry!.payment.attempts).toEqual([
        { ...attempt(1), method: 'card' },
        { ...attempt(2), method: 'qr' },
      ]);
      await inTx((t) => store.save(entry!.payment, t));
      expect(JSON.parse(paymentModel.update.mock.lastCall![0].attempts)).toEqual(
        entry!.payment.attempts,
      );
    }
  });

  it('S1 rejects an invalid explicit method rather than treating it as legacy', async () => {
    const { store, payment } = makeStore();
    payment.method = 'card';
    for (const method of ['invalid', null, undefined]) {
      payment.attempts = [{ ...attempt(1), method }];
      await expect(store.find(7)).rejects.toThrow('Invalid demo checkout attempt journal');
    }
    const { method: _legacyMethod, ...legacy } = attempt(1);
    payment.method = 'invalid';
    payment.attempts = [legacy];
    await expect(store.find(7)).rejects.toThrow('Invalid demo checkout attempt journal');
  });

  it('round-trips a full journal of 21 attempts, as text or driver-parsed JSON', async () => {
    const { store, inTx, payment, paymentModel } = makeStore();
    const attempts = journalOf(21);
    for (const stored of [JSON.stringify(attempts), attempts]) {
      payment.attempts = stored;
      const entry = await store.find(7);
      expect(entry!.payment.attempts).toEqual(attempts);
      await inTx((t) => store.save(entry!.payment, t));
      expect(paymentModel.update.mock.lastCall![0]).toMatchObject({
        attempts: JSON.stringify(attempts),
      });
      await inTx((t) => store.create(entry!.payment, t));
      expect(paymentModel.create.mock.lastCall![0]).toMatchObject({
        attempts: JSON.stringify(attempts),
      });
    }
  });

  const invalidJournals: [string, unknown][] = [
    ['broken JSON', '['],
    ['a JSON null', 'null'],
    ['a non-array', {}],
    ['an empty journal', []],
    ['22 entries', journalOf(22)],
    ['a non-object entry', [null]],
    ['a missing field', [{ ...attempt(1), claimToken: undefined }]],
    ['an unknown field', [{ ...attempt(1), extra: true }]],
    ['an out of range number', [attempt(22)]],
    ['an initial entry with a retry key', [{ ...attempt(1), retryKey: 'key-1' }]],
    ['a retry entry without a key', [attempt(1), { ...attempt(2), retryKey: null }]],
    ['unordered numbers', [attempt(2), attempt(1)]],
    ['a repeated retry key', [attempt(2), { ...attempt(3), retryKey: 'key-2' }]],
    ['an unknown status', [{ ...attempt(1), status: 'cancelled' }]],
    ['an unknown outcome', [{ ...attempt(1), requestedOutcome: 'paid' }]],
    ['an empty identifier', [{ ...attempt(1), paymentId: '' }]],
    ['an oversized URL', [{ ...attempt(1), redirectUrl: 'x'.repeat(2049) }]],
    ['a non-canonical date', [{ ...attempt(1), claimExpiresAt: '2026-12-26' }]],
    ['half a claim', [{ ...attempt(1), claimToken: null }]],
    ['half a preference window', [{ ...attempt(1), preferenceExpiresAt: null }]],
    [
      'an inverted preference window',
      [{ ...attempt(1), preferenceExpiresAt: '2026-12-26T09:00:00.000Z' }],
    ],
  ];

  it.each(invalidJournals)('fails closed reading %s', async (_name, stored) => {
    const { store, payment } = makeStore();
    payment.attempts = stored;
    await expect(store.find(7)).rejects.toThrow('Invalid demo checkout attempt journal');
  });

  it('refuses to write an unbounded or malformed journal', async () => {
    const { store, inTx, paymentModel } = makeStore();
    const entry = await store.find(7);
    for (const attempts of [journalOf(22), []]) {
      const invalid = { ...entry!.payment, attempts };
      await expect(inTx((t) => store.save(invalid, t))).rejects.toThrow('attempt journal');
      await expect(inTx((t) => store.create(invalid, t))).rejects.toThrow('attempt journal');
    }
    expect(paymentModel.update).not.toHaveBeenCalled();
    expect(paymentModel.create).not.toHaveBeenCalled();
  });

  it('adds only a nullable JSON column and can drop it again', async () => {
    const migration = jest.requireActual(
      '../../../database/slot-migrations/20261227000001-demo-checkout-attempts.js',
    );
    const query = jest.fn();
    await migration.up({ context: { sequelize: { query } } });
    await migration.down({ context: { sequelize: { query } } });
    expect(query.mock.calls).toEqual([
      ['ALTER TABLE `DemoCheckoutPayment` ADD COLUMN `attempts` JSON NULL'],
      ['ALTER TABLE `DemoCheckoutPayment` DROP COLUMN `attempts`'],
    ]);
  });
});
