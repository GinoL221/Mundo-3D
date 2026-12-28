import { DataTypes, type Model, type ModelStatic, type Sequelize } from 'sequelize';
import type { TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import { resolveScopedTransaction } from './scopedTransactionContext';

interface Row {
  leaseId: string;
  deadline: Date;
}
type GraceRecord = Model<Row> & Row;

/** Slot-scoped one-shot grace reservation: the first deadline of a lease is final. */
export class SequelizeDemoCheckoutGrace {
  private readonly reservations: ModelStatic<GraceRecord>;

  constructor(private readonly connection: Sequelize) {
    this.reservations = connection.define<GraceRecord>(
      'DemoCheckoutGrace',
      {
        leaseId: {
          field: 'lease_id',
          type: DataTypes.STRING(64),
          primaryKey: true,
          allowNull: false,
        },
        deadline: { type: DataTypes.DATE(3), allowNull: false },
      },
      { tableName: 'DemoCheckoutGrace', timestamps: false, freezeTableName: true },
    );
  }

  /** Returns the stored deadline, which is `deadline` only for the first reservation. */
  async reserve(leaseId: string, deadline: Date, tx: TransactionContext): Promise<Date> {
    const transaction = resolveScopedTransaction(tx, this.connection);
    if (!transaction) throw new Error('Transaction context is required');

    // ON DUPLICATE KEY rewrites only the key, so it never moves the deadline and
    // takes the row's exclusive lock at once (no shared-to-exclusive upgrade).
    await this.reservations.bulkCreate([{ leaseId, deadline }], {
      updateOnDuplicate: ['leaseId'],
      transaction,
    });
    // A locking read sees a winner committed after this transaction's snapshot.
    const row = await this.reservations.findByPk(leaseId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row) throw new Error('Demo checkout grace reservation is missing');
    return row.deadline;
  }
}
