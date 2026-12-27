import { Sequelize, type Transaction } from 'sequelize';
import type { TransactionContext } from '../../../domain/ports/UnitOfWorkPort';
import { withScopedTransaction } from '../scopedTransactionContext';
import { SequelizeDemoCheckoutGrace } from '../SequelizeDemoCheckoutGrace';

const first = new Date('2026-12-26T12:10:00.123Z');
const later = new Date('2026-12-26T12:19:00.456Z');

// Real Sequelize SQL generation with the driver call stubbed: no database is contacted.
function makeReservation() {
  const connection = new Sequelize({ dialect: 'mysql', logging: false });
  const query = jest
    .spyOn(connection, 'query')
    .mockImplementation((async (sql: unknown) =>
      String(sql).startsWith('SELECT') ? { leaseId: 'lease-1', deadline: first } : 1) as never);
  const tx = { sequelize: connection, LOCK: { UPDATE: 'UPDATE' } } as unknown as Transaction;
  const grace = new SequelizeDemoCheckoutGrace(connection);
  const reserve = (leaseId: string, deadline: Date) =>
    withScopedTransaction(connection, tx, (context) => grace.reserve(leaseId, deadline, context));
  const statements = () => query.mock.calls.map(([sql]) => String(sql));
  return { grace, reserve, query, statements, tx };
}

describe('SequelizeDemoCheckoutGrace', () => {
  it('inserts without overwriting the deadline, then returns the stored one by locking read', async () => {
    const { reserve, query, statements, tx } = makeReservation();

    await expect(reserve('lease-1', later)).resolves.toEqual(first);

    const [insert, select] = statements();
    expect(insert).toContain('INSERT INTO `DemoCheckoutGrace` (`lease_id`,`deadline`)');
    expect(insert).toContain("'2026-12-26 12:19:00.456'");
    expect(insert).toMatch(/ON DUPLICATE KEY UPDATE `lease_id`=`?VALUES`?\(`lease_id`\);$/);
    expect(select).toContain("WHERE `DemoCheckoutGrace`.`lease_id` = 'lease-1' FOR UPDATE;");
    for (const [, options] of query.mock.calls) {
      expect(options).toMatchObject({ transaction: tx });
    }
  });

  it('requires an active transaction of its own connection before touching the slot', async () => {
    const { grace, query } = makeReservation();
    for (const context of [undefined, {}]) {
      await expect(grace.reserve('lease-1', first, context as TransactionContext)).rejects.toThrow(
        /Transaction context/,
      );
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('creates one millisecond deadline per lease in a slot-only migration without rollback', async () => {
    const migration = require('../../../database/slot-migrations/20261227000000-demo-checkout-grace');
    const query = jest.fn(async (_sql: string) => undefined);

    await migration.up({ context: { sequelize: { query } } });

    const sql = query.mock.calls[0]![0];
    expect(sql).toContain('CREATE TABLE `DemoCheckoutGrace`');
    expect(sql).toContain('`lease_id` VARCHAR(64) NOT NULL PRIMARY KEY');
    expect(sql).toContain('`deadline` DATETIME(3) NOT NULL');
    expect(sql).not.toContain('IF NOT EXISTS');
    await expect(migration.down()).rejects.toThrow('rollback');
  });
});
