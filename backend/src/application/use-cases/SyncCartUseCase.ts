import {
  type CartLineToSave,
  ShoppingCartRepositoryPort,
} from '../../domain/ports/ShoppingCartRepositoryPort';
import { ProductRepositoryPort } from '../../domain/ports/ProductRepositoryPort';
import { CartStatus, ShoppingCart } from '../../domain/entities/ShoppingCart';

export class SyncCartUseCase {
  constructor(
    private readonly cartRepo: ShoppingCartRepositoryPort,
    private readonly productRepo: ProductRepositoryPort,
  ) {}

  private mergeItems(items: { productId: number; quantity: number }[]): Map<number, number> {
    const merged = new Map<number, number>();
    for (const item of items) {
      const currentQuantity = merged.get(item.productId) ?? 0;
      merged.set(item.productId, currentQuantity + item.quantity);
    }
    return merged;
  }

  async execute(userId: number, items: { productId: number; quantity: number }[]): Promise<void> {
    const mergedItems = this.mergeItems(items);

    for (const quantity of mergedItems.values()) {
      ShoppingCart.assertValidQuantity(quantity);
    }

    // An archived product can stay in the cart that already had it, not be added.
    let savedRows: ShoppingCart[] | undefined;
    const archivedRow = async (productId: number): Promise<ShoppingCart | undefined> => {
      savedRows ??= await this.cartRepo.findByUserId(userId);
      return savedRows.find(
        (row) =>
          row.idProduct === productId &&
          row.status === CartStatus.ACTIVE &&
          row.availability === 'unavailable',
      );
    };

    const syncItems: CartLineToSave[] = [];

    for (const [productId, quantity] of mergedItems) {
      const product = await this.productRepo.findById(productId);
      if (product) {
        syncItems.push({
          productId,
          quantity,
          unitPrice: product.price,
        });
        continue;
      }
      const archived = await archivedRow(productId);
      if (archived) {
        syncItems.push({
          productId,
          quantity,
          unitPrice: archived.unitPrice,
          onlyIfInCart: true,
        });
      }
    }

    await this.cartRepo.syncCart(userId, syncItems);
  }
}
