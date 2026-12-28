import { DataTypes, Model, ModelStatic, Sequelize, Transaction } from 'sequelize';
import { createDemoSandboxFenceModel } from '../../database/models/DemoSandboxFence';
import type { initializeModelsForConnection } from '../../database/models/registerModels';
import type { OrderStatus } from '../../domain/entities/Order';
import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import type {
  DemoCheckoutEntry,
  DemoCheckoutFenceSnapshot,
  DemoCheckoutPayment,
  DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import { resolveScopedTransaction } from './scopedTransactionContext';

type Row = Omit<DemoCheckoutPayment, 'retryKeys' | 'shipping' | 'total'> & {
  retryKeys: string;
  shipping: number | string;
  total: number | string;
};
type PaymentRecord = Model<Row> & Row;

function definePaymentModel(connection: Sequelize): ModelStatic<PaymentRecord> {
  const text = (field: string, length: number, allowNull = false) => ({
    field,
    type: DataTypes.STRING(length),
    allowNull,
  });
  const money = (field: string) => ({ field, type: DataTypes.DECIMAL(12, 2), allowNull: false });
  return connection.define<PaymentRecord>(
    'DemoCheckoutPayment',
    {
      orderId: { field: 'id_order', type: DataTypes.INTEGER, primaryKey: true, allowNull: false },
      leaseId: text('lease_id', 64),
      delivery: text('delivery', 16),
      address: text('address', 16, true),
      method: text('method', 16),
      status: text('payment_status', 16),
      shipping: money('shipping'),
      total: money('total'),
      attempt: { field: 'attempt', type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      retryKeys: { field: 'retry_keys', type: DataTypes.TEXT, allowNull: false },
      reference: text('provider_reference', 255, true),
      redirectUrl: text('redirect_url', 2048, true),
    },
    { tableName: 'DemoCheckoutPayment', timestamps: false, freezeTableName: true },
  );
}

const toRow = (payment: DemoCheckoutPayment): Row => ({
  ...payment,
  retryKeys: JSON.stringify(payment.retryKeys),
});

/** Slot-scoped store: every model is bound to one slot connection. */
export class SequelizeDemoCheckoutStore implements DemoCheckoutStorePort {
  private readonly payments: ModelStatic<PaymentRecord>;
  private readonly fences: ReturnType<typeof createDemoSandboxFenceModel>;

  constructor(
    private readonly connection: Sequelize,
    private readonly slotId: string,
    private readonly models: Pick<
      ReturnType<typeof initializeModelsForConnection>,
      'Order' | 'OrderItem'
    >,
  ) {
    this.payments = definePaymentModel(connection);
    this.fences = createDemoSandboxFenceModel(connection);
  }

  async captureFence(): Promise<DemoCheckoutFenceSnapshot> {
    return this.readFence();
  }

  // The reset takes this row FOR UPDATE, so a shared lock orders it after our commit.
  // Fence `state` is not checked: a freshly bootstrapped slot stays 'fenced'.
  async assertFence(expected: DemoCheckoutFenceSnapshot, tx: TransactionContext): Promise<void> {
    const current = await this.readFence(this.required(tx));
    if (
      current.generation !== expected.generation ||
      current.resetAttemptId !== expected.resetAttemptId
    ) {
      throw new DemoCheckoutException('SANDBOX_RESET');
    }
  }

  find(orderId: number): Promise<DemoCheckoutEntry | null> {
    return this.read(orderId);
  }

  lock(orderId: number, tx: TransactionContext): Promise<DemoCheckoutEntry | null> {
    return this.read(orderId, this.required(tx));
  }

  async create(payment: DemoCheckoutPayment, tx: TransactionContext): Promise<void> {
    await this.payments.create(toRow(payment), { transaction: this.required(tx) });
  }

  async addShippingLine(orderId: number, amount: number, tx: TransactionContext): Promise<void> {
    await this.models.OrderItem.create(
      { idOrder: orderId, idProduct: null, productName: 'Envío', quantity: 1, unitPrice: amount },
      { transaction: this.required(tx) },
    );
  }

  async save(payment: DemoCheckoutPayment, tx: TransactionContext): Promise<void> {
    await this.payments.update(toRow(payment), {
      where: { orderId: payment.orderId },
      transaction: this.required(tx),
    });
  }

  private required(tx: TransactionContext): Transaction {
    const transaction = resolveScopedTransaction(tx, this.connection);
    if (!transaction) throw new Error('Transaction context is required');
    return transaction;
  }

  private async readFence(transaction?: Transaction): Promise<DemoCheckoutFenceSnapshot> {
    const row = await this.fences.findOne({
      where: { slotId: this.slotId },
      ...(transaction && { transaction, lock: transaction.LOCK.SHARE }),
    });
    if (!row) throw new DemoCheckoutException('SANDBOX_RESET');
    return { generation: Number(row.generation), resetAttemptId: row.resetAttemptId };
  }

  private async read(
    orderId: number,
    transaction?: Transaction,
  ): Promise<DemoCheckoutEntry | null> {
    const options = transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {};
    // Order first: the same row the manual confirm/cancel transitions lock.
    const order = await this.models.Order.findByPk(orderId, options);
    if (!order) return null;
    const row = await this.payments.findByPk(orderId, options);
    if (!row) return null;
    const { retryKeys, shipping, total, ...rest } = row.get({ plain: true }) as Row;
    return {
      userId: Number(order.idUser),
      orderStatus: order.orderStatus as OrderStatus,
      payment: {
        ...rest,
        retryKeys: JSON.parse(retryKeys) as string[],
        shipping: Number(shipping),
        total: Number(total),
      },
    };
  }
}
