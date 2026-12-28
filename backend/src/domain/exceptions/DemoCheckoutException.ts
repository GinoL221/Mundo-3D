export type DemoCheckoutErrorCode =
  | 'PROVIDER_UNAVAILABLE'
  | 'PAYMENT_NOT_FOUND'
  | 'PAYMENT_NOT_RETRYABLE'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'SANDBOX_RESET';

export class DemoCheckoutException extends Error {
  constructor(public readonly code: DemoCheckoutErrorCode) {
    super(code);
    this.name = 'DemoCheckoutException';
  }
}
