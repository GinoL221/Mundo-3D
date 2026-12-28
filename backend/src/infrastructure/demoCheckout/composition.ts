import { CreateOrderUseCase } from '../../application/use-cases/CreateOrderUseCase';
import { DemoCheckoutUseCase } from '../../application/use-cases/DemoCheckoutUseCase';
import type { DemoCheckoutOrderPlacerPort } from '../../domain/ports/DemoCheckoutPorts';
import type { OrderRepositoryPort } from '../../domain/ports/OrderRepositoryPort';
import type { DemoSandboxProductRepositories } from '../database/DemoSandboxProductRepositories';
import { PinoLogger } from '../logging/PinoLogger';
import { getDemoCheckoutProvider } from './provider';

const logger = new PinoLogger();
const unused = async (): Promise<never> => {
  throw new Error('Not used by demo checkout');
};

// Reuses CreateOrderUseCase's cart/stock/idempotency transaction. Its post-commit
// payment step is neutralised: it would write outside the slot fence.
function createPlacer(
  repositories: DemoSandboxProductRepositories,
  slotId: string,
): DemoCheckoutOrderPlacerPort {
  return {
    async place({ userId, idempotencyKey, confirmedItems, guard, onCreated }) {
      const orders = repositories.getOrderRepository(slotId);
      const uow = repositories.getUnitOfWork(slotId);
      const placing: OrderRepositoryPort = {
        createWithItems: async (input, tx) => {
          const order = await orders.createWithItems(input, tx);
          await onCreated(order, tx);
          return order;
        },
        findByIdempotencyKey: (user, key) => orders.findByIdempotencyKey(user, key),
        findById: (id) => orders.findById(id),
        attachPaymentReference: async () => undefined,
        findAll: unused,
        findByUserId: unused,
        transitionStatus: unused,
      };
      const createOrder = new CreateOrderUseCase(
        {
          runInTransaction: (work) =>
            uow.runInTransaction(async (tx) => {
              await guard(tx);
              return work(tx);
            }),
        },
        placing,
        repositories.getShoppingCartRepository(slotId),
        repositories.get(slotId),
        {
          initiate: async () => ({ reference: '', status: 'PENDING' }),
          confirm: unused,
          cancel: unused,
        },
        logger,
      );
      return (await createOrder.execute(userId, idempotencyKey, confirmedItems)).idOrder;
    },
  };
}

export function createDemoCheckout(
  repositories: DemoSandboxProductRepositories,
  lease: { slotId: string; leaseId: string },
) {
  const { slotId, leaseId } = lease;
  const store = repositories.getDemoCheckoutStore(slotId);
  const useCase = new DemoCheckoutUseCase(
    { slotId, leaseId },
    store,
    repositories.getUnitOfWork(slotId),
    repositories.getOrderRepository(slotId),
    createPlacer(repositories, slotId),
    getDemoCheckoutProvider(),
    logger,
  );
  return { store, useCase };
}
