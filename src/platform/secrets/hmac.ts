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

// A key's active secret version, as client_hmac.secret_version records it. Null for a row written
// before that column existed (or by the Java service): the secret's latest version.
export type SecretVersion = string | null;

export class HmacManager {
  constructor(private readonly secrets: SecretStore) {}

  // A new key, not yet stored: the subscription service stores it once the subscription's rows exist
  // (see SubscriptionService.createClientSubscription).
  newKey(): KeyPair {
    return { keyId: `kid-v1-${randomUUID()}`, secret: randomBytes(SECRET_BYTES) };
  }

  // Returns the stored version's id.
  storeKey(keyPair: KeyPair): Promise<string> {
    return this.secrets.setSecret(keyPair.keyId, keyPair.secret.toString('base64'));
  }

  async deleteKey(keyId: string): Promise<void> {
    await this.secrets.deleteSecret(keyId);
  }

  // Writes a new secret for the key as a new version. The version it replaces stays readable: it is
  // the active one until the caller records the new version (see SubscriptionService).
  async newSecretVersion(keyId: string): Promise<{ secret: string; version: string }> {
    const secret = randomBytes(SECRET_BYTES).toString('base64');
    return { secret, version: await this.secrets.setSecret(keyId, secret) };
  }

  latestVersion(keyId: string): Promise<string | undefined> {
    return this.secrets.latestVersion(keyId);
  }

  async retireVersion(keyId: string, version: string): Promise<void> {
    await this.secrets.disableSecretVersion(keyId, version);
  }

  activeSecret(keyId: string, version: SecretVersion): Promise<string | undefined> {
    return this.secrets.getSecret(keyId, version ?? undefined);
  }

  async calculateSignature(keyId: string, version: SecretVersion, payload: string): Promise<string> {
    const encoded = await this.activeSecret(keyId, version);
    if (encoded === undefined) throw new NotFoundError(`No secret for key ${keyId}`);
    return sign(Buffer.from(encoded, 'base64'), payload);
  }
}
