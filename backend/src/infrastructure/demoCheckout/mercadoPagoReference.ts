import { createHmac, timingSafeEqual } from 'node:crypto';

// orderId (4 bytes) | attempt (2) | lease tag (12) | MAC (16): 46 base64url characters.
const BODY_LENGTH = 18;
const MAC_LENGTH = 16;

export interface DemoLease {
  slotId: string;
  leaseId: string;
}

const hmac = (secret: string, label: string, data: string | Buffer): Buffer =>
  createHmac('sha256', secret).update(`demo-mp:${label}:`).update(data).digest();

/** Identifies a slot lease without exposing it to the provider. */
export function leaseTag(secret: string, { slotId, leaseId }: DemoLease): string {
  return hmac(secret, 'lease', JSON.stringify([slotId, leaseId]))
    .subarray(0, 12)
    .toString('base64url');
}

export function encodeReference(
  secret: string,
  input: DemoLease & { orderId: number; attempt: number },
): string {
  const body = Buffer.alloc(BODY_LENGTH);
  body.writeUInt32BE(input.orderId, 0);
  body.writeUInt16BE(input.attempt, 4);
  Buffer.from(leaseTag(secret, input), 'base64url').copy(body, 6);
  const mac = hmac(secret, 'reference', body).subarray(0, MAC_LENGTH);
  return Buffer.concat([body, mac]).toString('base64url');
}

export function decodeReference(
  secret: string,
  reference: unknown,
): { orderId: number; attempt: number; tag: string } | null {
  if (typeof reference !== 'string') return null;
  const bytes = Buffer.from(reference, 'base64url');
  // The round trip rejects the padding and stray characters that decoding tolerates.
  if (bytes.length !== BODY_LENGTH + MAC_LENGTH || bytes.toString('base64url') !== reference) {
    return null;
  }
  const body = bytes.subarray(0, BODY_LENGTH);
  const mac = hmac(secret, 'reference', body).subarray(0, MAC_LENGTH);
  if (!timingSafeEqual(mac, bytes.subarray(BODY_LENGTH))) return null;
  return {
    orderId: body.readUInt32BE(0),
    attempt: body.readUInt16BE(4),
    tag: body.subarray(6).toString('base64url'),
  };
}
