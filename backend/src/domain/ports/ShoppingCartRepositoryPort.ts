import { ShoppingCart } from '../entities/ShoppingCart';
import { TransactionContext } from './UnitOfWorkPort';

export interface CartLineToSave {
  productId: number;
  quantity: number;
  unitPrice: number;
  /** Saved only if the cart still has it: an archived product cannot be added. */
  onlyIfInCart?: boolean;
}

export interface ShoppingCartRepositoryPort {
  findByUserId(userId: number): Promise<ShoppingCart[]>;
  getDistinctCount(userId: number): Promise<number>;
  syncCart(userId: number, items: CartLineToSave[]): Promise<void>;
  // Additive; `syncCart`'s destroy+recreate semantics are NOT reused for checkout.
  findActiveForUpdate(userId: number, tx: TransactionContext): Promise<ShoppingCart[]>;
  markOrdered(userId: number, cartIds: number[], tx: TransactionContext): Promise<number>;
}
