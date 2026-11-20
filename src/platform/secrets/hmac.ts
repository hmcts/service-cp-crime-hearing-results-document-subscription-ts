import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { NotFoundError } from '../errors.js';
import type { SecretStore } from './secret-store.js';

// HMAC-SHA256 keys for signing callbacks: created, stored in the secret store, rotated and used.

// A 32-byte key.
const SECRET_BYTES = 32;

export interface KeyPair {
  keyId: string;
  secret: Buffer;
}

export function sign(secret: Buffer, message: string): string {
  return createHmac('sha256', secret).update(message, 'utf8').digest('base64');
}

// Constant-time comparison.
export function isValidSignature(secret: Buffer, message: string, signature: string): boolean {
  const expected = Buffer.from(sign(secret, message));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export class HmacManager {
  constructor(private readonly secrets: SecretStore) {}

  // A new key, not yet stored: the subscription service stores it once the subscription's rows exist
  // (see SubscriptionService.createClientSubscription).
  newKey(): KeyPair {
    return { keyId: `kid-v1-${randomUUID()}`, secret: randomBytes(SECRET_BYTES) };
  }

  async storeKey(keyPair: KeyPair): Promise<void> {
    await this.secrets.setSecret(keyPair.keyId, keyPair.secret.toString('base64'));
  }

  async deleteKey(keyId: string): Promise<void> {
    await this.secrets.deleteSecret(keyId);
  }

  async rotateSecret(keyId: string): Promise<string> {
    const encoded = randomBytes(SECRET_BYTES).toString('base64');
    await this.secrets.setSecret(keyId, encoded);
    return encoded;
  }

  async calculateSignature(keyId: string, payload: string): Promise<string> {
    const encoded = await this.secrets.getSecret(keyId);
    if (encoded === undefined) throw new NotFoundError(`No secret for key ${keyId}`);
    return sign(Buffer.from(encoded, 'base64'), payload);
  }
}
