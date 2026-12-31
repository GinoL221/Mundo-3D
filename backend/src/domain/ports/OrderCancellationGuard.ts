import type { TransactionContext } from './UnitOfWorkPort';

/** Vetoes a cancellation, inside its transaction, while a payment may still arrive. */
export interface OrderCancellationGuard {
  assertCancellable(idOrder: number, tx: TransactionContext): Promise<void>;
}
