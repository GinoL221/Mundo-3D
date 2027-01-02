import { DataTypes, Model, ModelStatic, Sequelize, Transaction } from 'sequelize';
import { createDemoSandboxFenceModel } from '../../database/models/DemoSandboxFence';
import type { initializeModelsForConnection } from '../../database/models/registerModels';
import type { OrderStatus } from '../../domain/entities/Order';
import { DemoCheckoutException } from '../../domain/exceptions/DemoCheckoutException';
import {
  DEMO_CHECKOUT_MAX_ATTEMPTS,
  paymentResult,
  type DemoCheckoutAttempt,
  type DemoCheckoutEntry,
  type DemoCheckoutFenceSnapshot,
  type DemoCheckoutMethod,
  type DemoCheckoutPayment,
  type DemoCheckoutResult,
  type DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import { resolveScopedTransaction } from './scopedTransactionContext';

type Row = Omit<DemoCheckoutPayment, 'retryKeys' | 'shipping' | 'total' | 'attempts'> & {
  retryKeys: string;
  shipping: number | string;
  total: number | string;
  // MySQL drivers return JSON columns parsed; MariaDB returns text.
  attempts?: unknown;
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
      // Column type is JSON; serialization and validation happen in this store.
      attempts: { field: 'attempts', type: DataTypes.TEXT('long'), allowNull: true },
    },
    { tableName: 'DemoCheckoutPayment', timestamps: false, freezeTableName: true },
  );
}

type Check = (value: unknown) => boolean;

const nullable =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const boundedText =
  (length: number): Check =>
  (value) =>
    typeof value === 'string' && value.length > 0 && value.length <= length;
const isOutcome: Check = (value) =>
  value === 'approved' || value === 'pending' || value === 'rejected';
const isTimestamp: Check = (value) => {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
};

const isMethod: Check = (value) =>
  value === 'card' ||
  value === 'transfer' ||
  value === 'cash' ||
  value === 'mercadopago' ||
  value === 'qr';

// Shape only: a card that is no longer offered must not make its order unreadable.
const isCard: Check = (value) => {
  if (typeof value !== 'object' || value === null) return false;
  const { id, installments, ...rest } = value as Record<string, unknown>;
  return (
    boundedText(64)(id) &&
    Number.isInteger(installments) &&
    Number(installments) >= 1 &&
    Object.keys(rest).length === 0
  );
};

const ATTEMPT_FIELDS: Record<Exclude<keyof DemoCheckoutAttempt, 'card'>, Check> = {
  method: isMethod,
  attempt: (value) =>
    Number.isInteger(value) && Number(value) >= 1 && Number(value) <= DEMO_CHECKOUT_MAX_ATTEMPTS,
  retryKey: nullable(boundedText(255)),
  requestedOutcome: nullable(isOutcome),
  status: isOutcome,
  preferenceId: nullable(boundedText(255)),
  paymentId: nullable(boundedText(255)),
  redirectUrl: nullable(boundedText(2048)),
  preferenceStartsAt: nullable(isTimestamp),
  preferenceExpiresAt: nullable(isTimestamp),
  claimToken: nullable(boundedText(255)),
  claimExpiresAt: nullable(isTimestamp),
};

function isAttempt(value: unknown): value is DemoCheckoutAttempt {
  if (typeof value !== 'object' || value === null) return false;
  const { card, ...entry } = value as Record<string, unknown>;
  if (Object.hasOwn(value, 'card') && !(entry.method === 'card' && isCard(card))) return false;
  const fields = Object.entries(ATTEMPT_FIELDS);
  if (Object.keys(entry).length !== fields.length) return false;
  if (!fields.every(([name, check]) => check(entry[name]))) return false;
  // SAFETY: every field was checked against ATTEMPT_FIELDS above.
  const { preferenceStartsAt: start, preferenceExpiresAt: end } =
    entry as unknown as DemoCheckoutAttempt;
  return (
    (entry.attempt === 1) === (entry.retryKey === null) &&
    (start === null ? end === null : end !== null && Date.parse(end) > Date.parse(start)) &&
    (entry.claimToken === null) === (entry.claimExpiresAt === null)
  );
}

function assertJournal(value: unknown): asserts value is DemoCheckoutAttempt[] {
  const valid =
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= DEMO_CHECKOUT_MAX_ATTEMPTS &&
    value.every(isAttempt) &&
    value.every((entry, i) => i === 0 || entry.attempt > value[i - 1]!.attempt) &&
    new Set(value.map((entry) => entry.retryKey ?? entry.attempt)).size === value.length;
  if (!valid) throw new Error('Invalid demo checkout attempt journal');
}

function parseJournal(stored: unknown, method: DemoCheckoutMethod): DemoCheckoutAttempt[] {
  let value = stored;
  if (typeof stored === 'string') {
    try {
      value = JSON.parse(stored);
    } catch {
      value = undefined;
    }
  }
  // Older journals predate per-attempt methods. Validate all original fields
  // after filling only truly absent methods; explicit invalid values fail closed.
  if (Array.isArray(value)) {
    value = value.map((entry: unknown) =>
      typeof entry === 'object' && entry !== null && !Object.hasOwn(entry, 'method')
        ? { ...entry, method }
        : entry,
    );
  }
  assertJournal(value);
  return value;
}

// An absent journal is omitted, so an update never erases a stored one.
function toRow({ attempts, ...payment }: DemoCheckoutPayment): Row {
  if (attempts !== undefined) assertJournal(attempts);
  return {
    ...payment,
    retryKeys: JSON.stringify(payment.retryKeys),
    ...(attempts !== undefined && { attempts: JSON.stringify(attempts) }),
  };
}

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

  // The reset also takes this row FOR UPDATE, so it waits for our commit. TiDB rejects
  // LOCK IN SHARE MODE; every checkout transaction takes this row first.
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

  async findResults(orderIds: readonly number[]): Promise<ReadonlyMap<number, DemoCheckoutResult>> {
    const rows = await this.payments.findAll({ where: { orderId: [...orderIds] } });
    return new Map(
      rows.map((row) => {
        const { orderId, method, attempt, status, attempts } = row.get({ plain: true }) as Row;
        let journal: DemoCheckoutAttempt[] | undefined;
        try {
          journal = attempts == null ? undefined : parseJournal(attempts, method);
        } catch {
          // One unreadable journal must not hide the whole list: the row keeps the last result.
        }
        const result = paymentResult({ attempt, status, attempts: journal });
        return [orderId, { method, status: result }];
      }),
    );
  }

  private required(tx: TransactionContext): Transaction {
    const transaction = resolveScopedTransaction(tx, this.connection);
    if (!transaction) throw new Error('Transaction context is required');
    return transaction;
  }

  private async readFence(transaction?: Transaction): Promise<DemoCheckoutFenceSnapshot> {
    const row = await this.fences.findOne({
      where: { slotId: this.slotId },
      ...(transaction && { transaction, lock: transaction.LOCK.UPDATE }),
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
    const { retryKeys, shipping, total, attempts, ...rest } = row.get({ plain: true }) as Row;
    let parsedRetryKeys: string[];
    try {
      parsedRetryKeys = JSON.parse(retryKeys) as string[];
    } catch (error) {
      throw new Error('Invalid demo checkout retry keys', { cause: error });
    }
    return {
      userId: Number(order.idUser),
      orderStatus: order.orderStatus as OrderStatus,
      payment: {
        ...rest,
        retryKeys: parsedRetryKeys,
        shipping: Number(shipping),
        total: Number(total),
        ...(attempts != null && { attempts: parseJournal(attempts, rest.method) }),
      },
    };
  }
}
