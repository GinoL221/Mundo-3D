import { OrderStatus } from '../../domain/entities/Order';
import { PaymentInProgressException } from '../../domain/exceptions/PaymentInProgressException';
import {
  mayStillCharge,
  type DemoCheckoutFenceSnapshot,
  type DemoCheckoutStorePort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import type { OrderCancellationGuard } from '../../domain/ports/OrderCancellationGuard';

/**
 * Keeps the stock of a demo order while Mercado Pago could still charge it. Takes the
 * slot fence first, so it cannot interleave with a reset or deadlock with a checkout.
 */
export class DemoCheckoutCancellationGuard implements OrderCancellationGuard {
  constructor(
    private readonly store: Pick<DemoCheckoutStorePort, 'assertFence' | 'lock'>,
    private readonly fence: DemoCheckoutFenceSnapshot,
  ) {}

  async assertCancellable(idOrder: number, tx: TransactionContext): Promise<void> {
    await this.store.assertFence(this.fence, tx);
    const entry = await this.store.lock(idOrder, tx);
    if (entry?.orderStatus === OrderStatus.AWAITING_PAYMENT && mayStillCharge(entry.payment)) {
      throw new PaymentInProgressException();
    }
  }
}
