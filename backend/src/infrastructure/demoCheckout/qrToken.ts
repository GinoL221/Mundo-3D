import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { DemoCheckoutFenceSnapshot } from '../../domain/ports/DemoCheckoutPorts';

export interface QrClaim {
  slotId: string;
  leaseId: string;
  fence: DemoCheckoutFenceSnapshot;
  orderId: number;
  attempt: number;
  expiresAt: number;
}

const key = (secret: string): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, '', 'demo-qr-authorization-v1', 32));

export function issueQrToken(claim: QrClaim, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(claim), 'utf8'), cipher.final()]);
  const token = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
  if (token.length > 512) throw new Error('QR claim exceeds token limit');
  return token;
}

export function readQrToken(token: string, secret: string): QrClaim | null {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(token)) return null;
  try {
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.length < 29 || bytes.toString('base64url') !== token) return null;
    const decipher = createDecipheriv('aes-256-gcm', key(secret), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const value: unknown = JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'),
    );
    if (!value || typeof value !== 'object') return null;
    const c = value as QrClaim;
    if (
      typeof c.slotId !== 'string' ||
      !c.slotId ||
      typeof c.leaseId !== 'string' ||
      !c.leaseId ||
      !c.fence ||
      !Number.isSafeInteger(c.fence.generation) ||
      !(c.fence.resetAttemptId === null || typeof c.fence.resetAttemptId === 'string') ||
      !Number.isSafeInteger(c.orderId) ||
      c.orderId < 1 ||
      !Number.isSafeInteger(c.attempt) ||
      c.attempt < 1 ||
      !Number.isSafeInteger(c.expiresAt)
    )
      return null;
    return c;
  } catch {
    return null;
  }
}
