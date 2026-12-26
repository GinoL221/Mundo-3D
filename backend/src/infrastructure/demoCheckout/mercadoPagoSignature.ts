import { createHmac, timingSafeEqual } from 'node:crypto';

const TOLERANCE_MS = 15 * 60_000;
// Below this, `ts` is in seconds rather than milliseconds.
const MILLISECONDS_THRESHOLD = 1e12;

/** Verifies Mercado Pago's `x-signature` header over the query id, request id and timestamp. */
export function isValidMercadoPagoSignature(
  secret: string,
  input: { signature: unknown; requestId: unknown; dataId: unknown; now: number },
): boolean {
  const { signature, requestId, dataId, now } = input;
  if (typeof signature !== 'string' || typeof requestId !== 'string' || !requestId) return false;
  if (typeof dataId !== 'string' || !dataId) return false;

  const parts = new Map(
    signature.split(',').map((part) => {
      const [key = '', value = ''] = part.split('=');
      return [key.trim(), value.trim()];
    }),
  );
  const ts = parts.get('ts') ?? '';
  const v1 = parts.get('v1') ?? '';
  if (!/^\d{1,16}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(v1)) return false;

  const sentAt = Number(ts) < MILLISECONDS_THRESHOLD ? Number(ts) * 1000 : Number(ts);
  if (Math.abs(now - sentAt) > TOLERANCE_MS) return false;

  const expected = createHmac('sha256', secret)
    .update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`)
    .digest();
  return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}
