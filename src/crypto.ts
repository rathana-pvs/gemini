import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Encrypts secrets at rest with AES-256-GCM. Format: iv.tag.ciphertext (base64). */
export class Vault {
  private readonly key: Buffer;
  constructor(secret: string) {
    this.key = createHash('sha256').update(secret).digest();
  }
  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
  }
  decrypt(blob: string): string {
    const [iv, tag, ct] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
  }
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export const newClientToken = (): string => 'gk-' + randomBytes(24).toString('base64url');
export const newDeviceToken = (): string => 'dv-' + randomBytes(24).toString('base64url');
export const newLeaseId = (): string => 'ls_' + randomBytes(12).toString('base64url').replace(/[-_]/g, 'x');
export const newLeaseSecret = (): string => randomBytes(24).toString('base64url');
export const newEnrollmentCode = (): string => 'en-' + randomBytes(16).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a), 'hex'), Buffer.from(sha256(b), 'hex'));
}
