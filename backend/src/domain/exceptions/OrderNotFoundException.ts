/** Missing, or owned by someone else: callers must not tell them apart. */
export class OrderNotFoundException extends Error {
  constructor() {
    super('Order not found');
    this.name = 'OrderNotFoundException';
  }
}
