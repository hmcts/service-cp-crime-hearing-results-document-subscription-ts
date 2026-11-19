import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { notFound } from './errors.js';
import type { SecretStore } from './secret-store.js';

// HmacManager, HmacKeyService, HmacSigningService and EncodingService from the Java service.

// HmacKeyService's SECRET_BYTES_LENGTH: a 32-byte HMAC-SHA256 key.
const SECRET_BYTES = 32;

export interface KeyPair {
  keyId: string;
  secret: Buffer;
}

export function sign(secret: Buffer, message: string): string {
  return createHmac('sha256', secret).update(message, 'utf8').digest('base64');
}

// Constant-time comparison; the Java service compared the strings with equals().
export function isValidSignature(secret: Buffer, message: string, signature: string): boolean {
  const expected = Buffer.from(sign(secret, message));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export class HmacManager {
  constructor(private readonly secrets: SecretStore) {}

  // HmacManager.createAndStoreNewKey in two steps, so that the subscription service writes the
  // secret only once the subscription's rows exist (see SubscriptionService.createClientSubscription).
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
    if (encoded === undefined) throw notFound(`no existing secret for keyId:${keyId}`);
    return sign(Buffer.from(encoded, 'base64'), payload);
  }
}
