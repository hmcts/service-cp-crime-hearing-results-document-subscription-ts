import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import type { VaultConfig } from './config.js';
import { property } from './errors.js';
import type { Logger } from './logger.js';

// SecretStoreServiceInterface and its Azure Key Vault and stub implementations.

export interface SecretStore {
  getSecret(name: string): Promise<string | undefined>;
  setSecret(name: string, value: string): Promise<void>;
  // Not in the Java interface: removes a secret whose subscription was never stored (see
  // SubscriptionService.createClientSubscription).
  deleteSecret(name: string): Promise<void>;
}

// SecretStoreServiceAzureImpl's SECRET_PREFIX and SECRET_SUFFIX: a key id is stored as hrds-<id>-hmac.
const SECRET_PREFIX = 'hrds';
const SECRET_SUFFIX = 'hmac';
const VALID_NAME = /^[a-zA-Z0-9-]+$/;

export function fullSecretName(name: string): string {
  if (!VALID_NAME.test(name)) throw new Error('Secret name can only contain alphanumerics plus "-"');
  return `${SECRET_PREFIX}-${name}-${SECRET_SUFFIX}`;
}

export class KeyVaultSecretStore implements SecretStore {
  private readonly client: SecretClient;

  constructor(config: VaultConfig) {
    this.client = new SecretClient(
      config.uri,
      new DefaultAzureCredential({ managedIdentityClientId: config.clientId }),
    );
  }

  async getSecret(name: string): Promise<string | undefined> {
    try {
      return (await this.client.getSecret(fullSecretName(name))).value;
    } catch (err) {
      if (property(err, 'statusCode') === 404) return undefined;
      throw err;
    }
  }

  async setSecret(name: string, value: string): Promise<void> {
    await this.client.setSecret(fullSecretName(name), value);
  }

  // Starts the deletion and does not wait for it. With soft delete on, the secret stays recoverable
  // for the vault's retention period; it is not purged.
  async deleteSecret(name: string): Promise<void> {
    await this.client.beginDeleteSecret(fullSecretName(name));
  }
}

// Local and test use only. Like the Java stub it holds a single secret shared by every key id, so
// a rotation for one subscription changes the secret for all of them.
export class StubSecretStore implements SecretStore {
  private secret = Buffer.from('stub-hmac-secret-key-for-testing', 'utf8').toString('base64');

  constructor(private readonly log: Logger) {}

  getSecret(_name: string): Promise<string | undefined> {
    this.log.warn('WARNING SecretService is stubbed. Do not use in real environments');
    return Promise.resolve(this.secret);
  }

  setSecret(_name: string, value: string): Promise<void> {
    this.log.warn('WARNING SecretService is stubbed. Do not use in real environments');
    this.secret = value;
    return Promise.resolve();
  }

  // The one secret is shared by every key id, so there is nothing to delete for one of them.
  deleteSecret(_name: string): Promise<void> {
    this.log.warn('WARNING SecretService is stubbed. Do not use in real environments');
    return Promise.resolve();
  }
}

export function createSecretStore(config: VaultConfig, log: Logger): SecretStore {
  return config.enabled ? new KeyVaultSecretStore(config) : new StubSecretStore(log);
}
