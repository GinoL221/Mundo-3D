export class CartChangedException extends Error {
  status = 409;
  statusCode = 409;
  constructor(message: string = 'The active cart does not match the confirmed items') {
    super(message);
    this.name = 'CartChangedException';
    Object.setPrototypeOf(this, CartChangedException.prototype);
  }
}
