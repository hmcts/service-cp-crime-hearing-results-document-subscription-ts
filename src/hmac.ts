import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { notFound } from './errors.js';
import type { SecretStore } from './secret-store.js';

// HmacManager, HmacKeyService, HmacSigningService and EncodingService from the Java service.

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

  async createAndStoreNewKey(): Promise<KeyPair> {
    const keyPair = { keyId: `kid-v1-${randomUUID()}`, secret: randomBytes(SECRET_BYTES) };
    await this.secrets.setSecret(keyPair.keyId, keyPair.secret.toString('base64'));
    return keyPair;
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
