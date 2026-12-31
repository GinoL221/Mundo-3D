export class PaymentInProgressException extends Error {
  constructor() {
    super('The payment may still be charged');
    this.name = 'PaymentInProgressException';
  }
}
