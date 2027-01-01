import { hydrateFromServer } from './cartHydration';
import { applyCurrentPrices } from './cartState';

// Domains do not import shared code; priceChange.test.ts keeps both formats equal.
const priceFormatter = new Intl.NumberFormat('es-AR');
const formatPrice = (amount: number): string => `$ ${priceFormatter.format(amount)}`;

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

/** Loads the server's cart after a rejection, with the price changes it brought. */
export async function refreshRejectedCart(): Promise<{ ok: boolean; lines: string[] }> {
  const { ok, priceDrifts } = await hydrateFromServer();
  return {
    ok,
    lines: (priceDrifts ?? []).map(({ name, oldPrice, newPrice }) =>
      formatPriceChange(name, oldPrice, newPrice),
    ),
  };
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
