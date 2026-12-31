import { CancelOrderUseCase } from '../../application/use-cases/CancelOrderUseCase';
import { CreateOrderUseCase } from '../../application/use-cases/CreateOrderUseCase';
import { DemoCheckoutCancellationGuard } from '../../application/use-cases/DemoCheckoutCancellationGuard';
import { DemoCheckoutPreferenceUseCase } from '../../application/use-cases/DemoCheckoutPreferenceUseCase';
import { DemoCheckoutReconcileUseCase } from '../../application/use-cases/DemoCheckoutReconcileUseCase';
import { DemoCheckoutUseCase } from '../../application/use-cases/DemoCheckoutUseCase';
import type {
  DemoCheckoutFenceSnapshot,
  DemoCheckoutGracePort,
  DemoCheckoutOrderPlacerPort,
} from '../../domain/ports/DemoCheckoutPorts';
import type { OrderRepositoryPort } from '../../domain/ports/OrderRepositoryPort';
import type { DemoSandboxCheckoutIdlePort } from '../../domain/ports/DemoSandboxSlotRepositoryPort';
import type { DemoSandboxProductRepositories } from '../database/DemoSandboxProductRepositories';
import { PinoLogger } from '../logging/PinoLogger';
import type { DemoSandboxRuntimeHandle } from '../maintenance/demoSandboxRuntime';
import { SequelizeDemoCheckoutGrace } from '../persistence/SequelizeDemoCheckoutGrace';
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

// A grace model is defined once per slot connection.
const graces = new WeakMap<object, SequelizeDemoCheckoutGrace>();

// Resolved on first use: settling a notification never touches the grace.
function createGrace(runtime: DemoSandboxRuntimeHandle, slotId: string): DemoCheckoutGracePort {
  return {
    reserve(leaseId, deadline, tx) {
      const connection = runtime.connections.get(slotId);
      const grace = graces.get(connection) ?? new SequelizeDemoCheckoutGrace(connection);
      graces.set(connection, grace);
      return grace.reserve(leaseId, deadline, tx);
    },
  };
}

export function createDemoCheckout(
  runtime: DemoSandboxRuntimeHandle,
  lease: { slotId: string; leaseId: string },
) {
  const { slotId, leaseId } = lease;
  const { repositories } = runtime;
  // The runtime handle's type omits the checkout port its repository implements.
  const idle = runtime.slotRepository as typeof runtime.slotRepository &
    DemoSandboxCheckoutIdlePort;
  const store = repositories.getDemoCheckoutStore(slotId);
  const uow = repositories.getUnitOfWork(slotId);
  const provider = getDemoCheckoutProvider();
  const useCase = new DemoCheckoutUseCase(
    { slotId, leaseId },
    store,
    uow,
    repositories.getOrderRepository(slotId),
    createPlacer(repositories, slotId),
    provider,
    new DemoCheckoutPreferenceUseCase(
      { slotId, leaseId },
      store,
      uow,
      provider,
      { grace: createGrace(runtime, slotId), idle },
      logger,
    ),
  );
  const reconciliation = new DemoCheckoutReconcileUseCase(
    { slotId, leaseId },
    store,
    uow,
    repositories.getOrderRepository(slotId),
    provider,
    logger,
  );
  const cancellation = (fence: DemoCheckoutFenceSnapshot) =>
    new CancelOrderUseCase(
      uow,
      repositories.getOrderRepository(slotId),
      repositories.get(slotId),
      new DemoCheckoutCancellationGuard(store, fence),
    );
  return { store, useCase, reconciliation, cancellation };
}
