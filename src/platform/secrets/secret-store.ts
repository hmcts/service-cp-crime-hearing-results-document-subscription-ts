import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import type { VaultConfig } from '../../config.js';
import { property } from '../errors.js';
import type { Logger } from '../logging.js';

// Where the HMAC secrets are kept: Azure Key Vault, or an in-memory stub for local use.

export interface SecretStore {
  getSecret(name: string): Promise<string | undefined>;
  setSecret(name: string, value: string): Promise<void>;
  // Removes a secret whose subscription was never stored (see SubscriptionService.createClientSubscription).
  deleteSecret(name: string): Promise<void>;
}

// A key id is stored as hrds-<id>-hmac, the name the Java service uses for the same secret.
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

// Local and test use only (AZURE_VAULT_ENABLED=false): secrets in memory, one per key id, lost on
// restart.
export class StubSecretStore implements SecretStore {
  private readonly secrets = new Map<string, string>();

  constructor(log: Logger) {
    log.warn({ event: 'secrets.stub_in_use', reason: 'AZURE_VAULT_ENABLED=false; not for deployed environments' });
  }

  getSecret(name: string): Promise<string | undefined> {
    return Promise.resolve(this.secrets.get(name));
  }

  setSecret(name: string, value: string): Promise<void> {
    this.secrets.set(name, value);
    return Promise.resolve();
  }

  deleteSecret(name: string): Promise<void> {
    this.secrets.delete(name);
    return Promise.resolve();
  }
}

export function createSecretStore(config: VaultConfig, log: Logger): SecretStore {
  return config.enabled ? new KeyVaultSecretStore(config) : new StubSecretStore(log);
}
