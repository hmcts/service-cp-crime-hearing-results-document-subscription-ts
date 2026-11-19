import { describe, expect, it } from 'vitest';
import { jdbcToPostgresUrl, loadConfig, parseDurations } from '../../src/config.js';

describe('loadConfig', () => {
  // The default AUTH_MODE is OBSERVE, which needs a tenant and audience: as in the Java service,
  // running with no configuration at all fails at startup.
  const minimal = { AUTH_TENANT_ID: 't', AUTH_AUDIENCE: 'a' };

  it('fails with no configuration, like the Java service', () => {
    expect(() => loadConfig({})).toThrow(/AUTH_TENANT_ID must be set when AUTH_MODE=OBSERVE/);
  });

  it('uses the Java service defaults', () => {
    const config = loadConfig(minimal);
    expect(config.port).toBe(4550);
    expect(config.environmentName).toBe('UNKNOWN');
    expect(config.database).toMatchObject({ connectionString: 'postgresql://localhost:5432/appdb', maxPoolSize: 8 });
    expect(config.serviceBus.maxTries).toBe(108);
    expect(config.serviceBus.retryDelaysMs.slice(0, 7)).toEqual([0, 1000, 2000, 5000, 10000, 30000, 60000]);
    expect(config.serviceBus.retryDelaysMs.at(-1)).toBe(4 * 3_600_000);
    expect(config.documentPurge).toEqual({ retentionDays: 30, cron: '0 0 2 * * *', batchSize: 1000 });
    expect(config.audit).toEqual({ enabled: true, blockOnFailure: false, hosts: ['localhost', 'localhost'] });
    expect(config.auth.mode).toBe('OBSERVE');
    expect(config.mockCallbackEnabled).toBe(false);
  });

  it('reads booleans as Spring does', () => {
    expect(loadConfig({ ...minimal, AUDIT_ENABLED: 'off', AUDIT_BLOCK_ON_FAILURE: 'YES' }).audit).toMatchObject({
      enabled: false,
      blockOnFailure: true,
    });
  });

  it('derives the issuer and JWKS URI from the tenant', () => {
    const { auth } = loadConfig({ AUTH_MODE: 'ENFORCE', AUTH_TENANT_ID: 't1', AUTH_AUDIENCE: 'a1' });
    expect(auth.issuer).toBe('https://login.microsoftonline.com/t1/v2.0');
    expect(auth.jwksUri).toBe('https://login.microsoftonline.com/t1/discovery/v2.0/keys');
  });

  it('caps the clock skew at 300 seconds', () => {
    expect(loadConfig({ ...minimal, AUTH_CLOCK_SKEW_SECONDS: '900' }).auth.clockSkewSeconds).toBe(300);
  });

  it.each(['DEV', 'STE', 'SIT', 'PRP', 'PRD'])('refuses OFF and OBSERVE in %s', (env) => {
    expect(() => loadConfig({ ENVIRONMENT_NAME: env, AUTH_MODE: 'OFF' })).toThrow(/not permitted/);
    expect(() => loadConfig({ ENVIRONMENT_NAME: env, AUTH_MODE: 'OBSERVE' })).toThrow(/not permitted/);
  });

  it('needs a tenant and an audience unless auth is off', () => {
    expect(() => loadConfig({ AUTH_MODE: 'ENFORCE', AUTH_AUDIENCE: 'a' })).toThrow(/AUTH_TENANT_ID/);
    expect(() => loadConfig({ AUTH_MODE: 'ENFORCE', AUTH_TENANT_ID: 't' })).toThrow(/AUTH_AUDIENCE/);
    expect(() => loadConfig({ AUTH_MODE: 'OFF' })).not.toThrow();
  });

  it('enables the mock callback only in DEVELOPER, DEV and SIT', () => {
    expect(loadConfig({ ENVIRONMENT_NAME: 'DEVELOPER', AUTH_MODE: 'OFF' }).mockCallbackEnabled).toBe(true);
    expect(
      loadConfig({ ENVIRONMENT_NAME: 'PRD', AUTH_MODE: 'ENFORCE', AUTH_TENANT_ID: 't', AUTH_AUDIENCE: 'a' })
        .mockCallbackEnabled,
    ).toBe(false);
  });

  it.each([
    ['SERVER_PORT', ''],
    ['SERVER_PORT', '70000'],
    ['HIKARI_MAX_POOL_SIZE', '0'],
    ['AUDIT_ENABLED', 'maybe'],
    ['ENVIRONMENT_NAME', 'LIVE'],
    ['AUTH_MODE', 'MAYBE'],
    ['MATERIAL_CLIENT_URL', 'not a url'],
    ['DATASOURCE_URL', 'jdbc:mysql://localhost/db'],
    ['SERVICE_BUS_RETRY_DURATIONS', '1s,soon'],
  ])('rejects %s=%j', (name, value) => {
    expect(() => loadConfig({ ...minimal, [name]: value })).toThrow(
      name === 'DATASOURCE_URL' ? /postgresql URL, not mysql:/ : new RegExp(name),
    );
  });
});

describe('parseDurations', () => {
  it('reads Spring simple durations, bare numbers being milliseconds', () => {
    expect(parseDurations('X', '250ms, 2s,3m,1h,1d,40')).toEqual([250, 2000, 180000, 3600000, 86400000, 40]);
    expect(parseDurations('X', '5M,2S')).toEqual([300000, 2000]);
  });

  it('reads ISO-8601 durations, as java.time.Duration does', () => {
    expect(parseDurations('X', 'PT5M, P1DT2H, pt0.5s')).toEqual([300000, 93600000, 500]);
    for (const invalid of ['P', 'PT', 'P1H', '5x', '-1s']) {
      expect(() => parseDurations('X', invalid)).toThrow(/invalid duration/);
    }
  });
});

describe('jdbcToPostgresUrl', () => {
  it('drops the jdbc: prefix and keeps parameters', () => {
    expect(jdbcToPostgresUrl('jdbc:postgresql://db:5432/appdb?sslmode=require')).toBe(
      'postgresql://db:5432/appdb?sslmode=require',
    );
  });
});

// Review item 25: a configuration error names the variable but never repeats a URL or connection
// string, which can carry a password.
describe('configuration errors do not repeat secrets', () => {
  const minimal = { AUTH_MODE: 'OFF' };
  it.each([
    [
      'DATASOURCE_URL',
      'jdbc:mysql://app:s3cr3t-pw@db.internal/appdb',
      'DATASOURCE_URL must be a postgresql URL, not mysql:',
    ],
    ['DATASOURCE_URL', 'jdbc:postgresql://app:s3cr3t-pw@[db.internal/appdb', 'DATASOURCE_URL is not a valid URL'],
    ['DATASOURCE_URL', 'jdbc:postgresql//db.internal/appdb?password=s3cr3t-pw', 'DATASOURCE_URL is not a valid URL'],
    ['MATERIAL_CLIENT_URL', 'http//app:s3cr3t-pw@material', 'Invalid MATERIAL_CLIENT_URL: not a valid URL'],
  ])('%s %s', (name, value, message) => {
    let error: unknown;
    try {
      loadConfig({ ...minimal, [name]: value });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(message);
    // Nothing on the error object either (URL's TypeError carries the input).
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('s3cr3t-pw');
  });

  it('an invalid vault URI is not repeated', () => {
    expect(() => loadConfig({ ...minimal, AZURE_VAULT_ENABLED: 'true', AZURE_VAULT_URI: 'vault s3cr3t-pw' })).toThrow(
      /^Invalid AZURE_VAULT_URI: not a valid URL$/,
    );
  });
});
