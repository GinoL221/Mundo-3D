export interface PriceChange {
  idProduct: number;
  productName: string;
  previousPrice: number;
  currentPrice: number;
}

/** A price differs from the one the buyer confirmed. No order was created. */
export class PriceChangedException extends Error {
  status = 409;
  statusCode = 409;
  constructor(public readonly priceChanges: PriceChange[]) {
    super('Product prices changed since the buyer confirmed them');
    this.name = 'PriceChangedException';
    Object.setPrototypeOf(this, PriceChangedException.prototype);
  }
}
