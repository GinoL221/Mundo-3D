import { formatPrice } from '../../../lib/format/price';
import { applyCurrentPrices } from './cartState';

/** One line of a `409 PRICE_CHANGED` response. */
export interface PriceChange {
  idProduct: number;
  productName: string;
  previousPrice: number;
  currentPrice: number;
}

export function formatPriceChange(name: string, oldPrice: number, newPrice: number): string {
  return `"${name}": antes ${formatPrice(oldPrice)}, ahora ${formatPrice(newPrice)}.`;
}

/** Updates the cart and explains it. The buyer has to confirm the purchase again. */
export function acceptPriceChanges(changes: PriceChange[]): string[] {
  applyCurrentPrices(changes);
  return [
    'Cambió el precio, así que no creamos el pedido.',
    ...changes.map((change) =>
      formatPriceChange(change.productName, change.previousPrice, change.currentPrice),
    ),
    'Revisá el nuevo total y volvé a confirmar.',
  ];
}
