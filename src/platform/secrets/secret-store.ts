import { randomUUID } from 'node:crypto';
import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import type { VaultConfig } from '../../config.js';
import { property } from '../errors.js';
import type { Logger } from '../logging.js';

// Where the HMAC secrets are kept: Azure Key Vault, or an in-memory stub for local use.
//
// A secret is versioned, as in Key Vault: writing it adds a version and leaves the earlier ones
// readable by their id. client_hmac.secret_version records which version is a key's active secret,
// so that a secret written by a rotation whose transaction then fails is never used (see
// SubscriptionService.rotateSubscriptionSecret).

export interface SecretStore {
  // A version's value, or the latest version's when none is given. Undefined when there is no such
  // secret or version, or (stub) the version was retired.
  getSecret(name: string, version?: string): Promise<string | undefined>;
  // The id of the latest version, or undefined when there is no such secret.
  latestVersion(name: string): Promise<string | undefined>;
  // Adds a version, which becomes the latest, and returns its id.
  setSecret(name: string, value: string): Promise<string>;
  // Retires one version so that it can no longer be read: Key Vault disables it (versions cannot be
  // deleted one by one), the stub removes it.
  disableSecretVersion(name: string, version: string): Promise<void>;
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

  async getSecret(name: string, version?: string): Promise<string | undefined> {
    return (await this.get(name, version))?.value;
  }

  async latestVersion(name: string): Promise<string | undefined> {
    return (await this.get(name))?.properties.version;
  }

  async setSecret(name: string, value: string): Promise<string> {
    const secret = await this.client.setSecret(fullSecretName(name), value);
    if (!secret.properties.version) throw new Error(`Key Vault returned no version for ${secret.name}`);
    return secret.properties.version;
  }

  // A disabled version cannot be read (Key Vault answers 403) but is kept, with the secret's other
  // versions, until the secret itself is deleted.
  async disableSecretVersion(name: string, version: string): Promise<void> {
    await this.client.updateSecretProperties(fullSecretName(name), version, { enabled: false });
  }

  // Starts the deletion and does not wait for it. With soft delete on, the secret stays recoverable
  // for the vault's retention period; it is not purged.
  async deleteSecret(name: string): Promise<void> {
    await this.client.beginDeleteSecret(fullSecretName(name));
  }

  private async get(name: string, version?: string) {
    try {
      return await this.client.getSecret(fullSecretName(name), version === undefined ? {} : { version });
    } catch (err) {
      if (property(err, 'statusCode') === 404) return undefined;
      throw err;
    }
  }
}

// Local and test use only (AZURE_VAULT_ENABLED=false): secrets in memory, versioned like Key Vault's,
// lost on restart.
export class StubSecretStore implements SecretStore {
  // Per name, its versions in the order written (a Map keeps insertion order); the last is the latest.
  private readonly secrets = new Map<string, Map<string, string>>();

  constructor(log: Logger) {
    log.warn({ event: 'secrets.stub_in_use', reason: 'AZURE_VAULT_ENABLED=false; not for deployed environments' });
  }

  getSecret(name: string, version?: string): Promise<string | undefined> {
    const versions = this.secrets.get(name);
    const id = version ?? lastKey(versions);
    return Promise.resolve(id === undefined ? undefined : versions?.get(id));
  }

  latestVersion(name: string): Promise<string | undefined> {
    return Promise.resolve(lastKey(this.secrets.get(name)));
  }

  setSecret(name: string, value: string): Promise<string> {
    const version = randomUUID().replaceAll('-', '');
    const versions = this.secrets.get(name) ?? new Map<string, string>();
    versions.set(version, value);
    this.secrets.set(name, versions);
    return Promise.resolve(version);
  }

  // Removes the version. Unlike Key Vault, the latest version can then be an earlier one.
  disableSecretVersion(name: string, version: string): Promise<void> {
    this.secrets.get(name)?.delete(version);
    return Promise.resolve();
  }

  deleteSecret(name: string): Promise<void> {
    this.secrets.delete(name);
    return Promise.resolve();
  }

  // The number of readable versions of a secret (for tests: retired ones are gone).
  versionCount(name: string): number {
    return this.secrets.get(name)?.size ?? 0;
  }
}

function lastKey(map: Map<string, string> | undefined): string | undefined {
  let last: string | undefined;
  for (const key of map?.keys() ?? []) last = key;
  return last;
}

export function createSecretStore(config: VaultConfig, log: Logger): SecretStore {
  return config.enabled ? new KeyVaultSecretStore(config) : new StubSecretStore(log);
}
