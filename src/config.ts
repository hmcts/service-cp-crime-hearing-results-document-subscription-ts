// Equivalent of application.yaml and the Spring @Value/@ConfigurationProperties classes in the Java
// service. Same environment variable names and defaults, so the existing Helm/Flux values can be
// reused unchanged.

export const ENVIRONMENT_NAMES = ['UNKNOWN', 'DEVELOPER', 'STE', 'DEV', 'SIT', 'PRP', 'PRD'] as const;
export type EnvironmentName = (typeof ENVIRONMENT_NAMES)[number];

// Environments where running without token enforcement is a deployment incident.
const DEPLOYED_ENVIRONMENTS: readonly EnvironmentName[] = ['DEV', 'STE', 'SIT', 'PRP', 'PRD'];
// The mock callback endpoint only exists where the Java service registers MockCallbackController.
const MOCK_CALLBACK_ENVIRONMENTS: readonly EnvironmentName[] = ['DEVELOPER', 'DEV', 'SIT'];

export const AUTH_MODES = ['OFF', 'OBSERVE', 'ENFORCE'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

const MAX_CLOCK_SKEW_SECONDS = 300;

export interface DatabaseConfig {
  connectionString: string;
  user: string;
  password: string;
  maxPoolSize: number;
}

export interface ServiceBusConfig {
  adminConnectionString: string;
  connectionString: string;
  retryDelaysMs: number[];
  maxTries: number;
  autoStartProcessors: boolean;
}

export interface AuthConfig {
  mode: AuthMode;
  tenantId: string;
  audience: string;
  issuer: string;
  jwksUri: string;
  clockSkewSeconds: number;
  jwksCacheTtlSeconds: number;
}

export interface AuditConfig {
  enabled: boolean;
  blockOnFailure: boolean;
  hosts: string[];
}

export interface VaultConfig {
  enabled: boolean;
  uri: string;
  clientId: string;
}

export interface Config {
  port: number;
  host: string;
  applicationName: string;
  logLevel: string;
  environmentName: EnvironmentName;
  hearingEventDisabledInDev: boolean;
  mockCallbackEnabled: boolean;
  database: DatabaseConfig;
  material: { url: string; cjscppuid: string; timeoutMs: number; documentTimeoutMs: number; documentMaxBytes: number };
  callbackTimeoutMs: number;
  serviceBus: ServiceBusConfig;
  documentPurge: { retentionDays: number; cron: string; batchSize: number };
  deadLetterPurge: { retentionDays: number; cron: string };
  queueSizeLogCron: string;
  artemisConnectivityCron: string;
  audit: AuditConfig;
  auth: AuthConfig;
  vault: VaultConfig;
}

const DEFAULT_RETRY_DURATIONS = '0s,1s,2s,5s,10s,30s,1m,2m,5m,5m,5m,5m,5m,5m,5m,5m,5m,5m,5m,1h,1h,1h,1h,4h';
const DEFAULT_SERVICE_BUS_ADMIN =
  'Endpoint=sb://localhost:5300;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;';
const DEFAULT_SERVICE_BUS =
  'Endpoint=sb://localhost;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const environmentName = oneOf('ENVIRONMENT_NAME', env.ENVIRONMENT_NAME ?? 'UNKNOWN', ENVIRONMENT_NAMES);
  const authTenantId = env.AUTH_TENANT_ID ?? '';

  const config: Config = {
    port: integer('SERVER_PORT', env.SERVER_PORT ?? env.PORT ?? '4550', 1, 65535),
    host: env.HOST ?? '0.0.0.0',
    applicationName: env.APPLICATION_NAME ?? 'service-cp-crime-hearing-results-document-subscription',
    logLevel: env.LOG_LEVEL ?? 'info',
    environmentName,
    hearingEventDisabledInDev: boolean('HEARING_EVENT_DISABLED_IN_DEV', env.HEARING_EVENT_DISABLED_IN_DEV ?? 'false'),
    mockCallbackEnabled: MOCK_CALLBACK_ENVIRONMENTS.includes(environmentName),
    database: {
      connectionString: jdbcToPostgresUrl(env.DATASOURCE_URL ?? 'jdbc:postgresql://localhost:5432/appdb'),
      user: env.DATASOURCE_USERNAME ?? 'postgres',
      password: env.DATASOURCE_PASSWORD ?? 'postgres',
      maxPoolSize: integer('HIKARI_MAX_POOL_SIZE', env.HIKARI_MAX_POOL_SIZE ?? '8', 1, 1000),
    },
    material: {
      url: url('MATERIAL_CLIENT_URL', env.MATERIAL_CLIENT_URL ?? 'http://localhost:8081'),
      cjscppuid: env.CJSCPPUID ?? '00000000-0000-0000-0000-000000000000',
      // Whole-call timeouts, as the Java service's spring.http.clients read-timeout (30 s), and its
      // longer one for the document download, which streams a whole PDF (5 minutes).
      timeoutMs: integer('MATERIAL_CLIENT_TIMEOUT_MS', env.MATERIAL_CLIENT_TIMEOUT_MS ?? '30000', 1),
      documentTimeoutMs: integer('MATERIAL_DOCUMENT_TIMEOUT_MS', env.MATERIAL_DOCUMENT_TIMEOUT_MS ?? '300000', 1),
      // Largest document the download passes on; 0 (the default) is no limit, as in Java.
      documentMaxBytes: integer('MATERIAL_DOCUMENT_MAX_BYTES', env.MATERIAL_DOCUMENT_MAX_BYTES ?? '0', 0),
    },
    callbackTimeoutMs: integer('CALLBACK_TIMEOUT_MS', env.CALLBACK_TIMEOUT_MS ?? '30000', 1),
    serviceBus: {
      adminConnectionString: env.AZURE_SERVICE_BUS_ADMIN_URI ?? DEFAULT_SERVICE_BUS_ADMIN,
      connectionString: env.AZURE_SERVICE_BUS_URI ?? DEFAULT_SERVICE_BUS,
      retryDelaysMs: parseDurations(
        'SERVICE_BUS_RETRY_DURATIONS',
        env.SERVICE_BUS_RETRY_DURATIONS ?? DEFAULT_RETRY_DURATIONS,
      ),
      maxTries: integer('SERVICE_BUS_MAX_TRIES', env.SERVICE_BUS_MAX_TRIES ?? '108', 1),
      autoStartProcessors: boolean(
        'AZURE_SERVICE_BUS_AUTO_START_PROCESSORS',
        env.AZURE_SERVICE_BUS_AUTO_START_PROCESSORS ?? 'true',
      ),
    },
    documentPurge: {
      retentionDays: integer('DOCUMENT_PURGE_RETENTION_DAYS', env.DOCUMENT_PURGE_RETENTION_DAYS ?? '30', 0),
      cron: env.DOCUMENT_PURGE_CRON ?? '0 0 2 * * *',
      batchSize: integer('DOCUMENT_PURGE_BATCH_SIZE', env.DOCUMENT_PURGE_BATCH_SIZE ?? '1000', 1),
    },
    deadLetterPurge: {
      retentionDays: integer('DEAD_LETTER_PURGE_RETENTION_DAYS', env.DEAD_LETTER_PURGE_RETENTION_DAYS ?? '30', 0),
      cron: env.DEAD_LETTER_PURGE_CRON ?? '0 0 3 * * *',
    },
    queueSizeLogCron: env.QUEUE_SIZE_LOG_CRON ?? '0 0 * * * *',
    artemisConnectivityCron: '0 0 * * * *',
    audit: {
      enabled: boolean('AUDIT_ENABLED', env.AUDIT_ENABLED ?? 'true'),
      blockOnFailure: boolean('AUDIT_BLOCK_ON_FAILURE', env.AUDIT_BLOCK_ON_FAILURE ?? 'false'),
      hosts: [env.ARTEMIS_HOST_PRIMARY ?? 'localhost', env.ARTEMIS_HOST_SECONDARY ?? 'localhost'],
    },
    auth: {
      mode: oneOf('AUTH_MODE', env.AUTH_MODE ?? 'OBSERVE', AUTH_MODES),
      tenantId: authTenantId,
      audience: env.AUTH_AUDIENCE ?? '',
      issuer: env.AUTH_ISSUER || `https://login.microsoftonline.com/${authTenantId}/v2.0`,
      jwksUri: env.AUTH_JWKS_URI || `https://login.microsoftonline.com/${authTenantId}/discovery/v2.0/keys`,
      clockSkewSeconds: Math.min(
        integer('AUTH_CLOCK_SKEW_SECONDS', env.AUTH_CLOCK_SKEW_SECONDS ?? '60', 0),
        MAX_CLOCK_SKEW_SECONDS,
      ),
      jwksCacheTtlSeconds: integer('AUTH_JWKS_CACHE_TTL_SECONDS', env.AUTH_JWKS_CACHE_TTL_SECONDS ?? '600', 1),
    },
    vault: {
      enabled: boolean('AZURE_VAULT_ENABLED', env.AZURE_VAULT_ENABLED ?? 'false'),
      uri: env.AZURE_VAULT_URI ?? '',
      clientId: env.AZURE_CLIENT_ID ?? '00000000-0000-0000-0000-000000000000',
    },
  };

  validateAuth(config.auth, environmentName);
  if (config.vault.enabled) url('AZURE_VAULT_URI', config.vault.uri);
  return config;
}

// Same rules as EntraAuthProperties: fail startup rather than degrade.
function validateAuth(auth: AuthConfig, environmentName: EnvironmentName): void {
  if (auth.mode !== 'ENFORCE' && DEPLOYED_ENVIRONMENTS.includes(environmentName)) {
    throw new Error(
      `auth.mode=${auth.mode} is not permitted in environment ${environmentName}. ` +
        'Token validation must be enforced outside local and dev.',
    );
  }
  if (auth.mode === 'OFF') return;
  if (!auth.tenantId.trim()) throw new Error(`AUTH_TENANT_ID must be set when AUTH_MODE=${auth.mode}`);
  if (!auth.audience.trim()) {
    throw new Error(
      `AUTH_AUDIENCE must be set when AUTH_MODE=${auth.mode}. A blank audience would accept tokens minted for any resource.`,
    );
  }
}

// DATASOURCE_URL is a JDBC URL (jdbc:postgresql://host:port/db?params); node-postgres takes the
// same URL without the jdbc: prefix.
export function jdbcToPostgresUrl(value: string): string {
  const stripped = value.replace(/^jdbc:/, '');
  const parsed = new URL(stripped);
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`DATASOURCE_URL must be a postgresql URL: ${value}`);
  }
  return stripped;
}

const DURATION_UNITS_MS: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

// Spring's two duration formats: simple ("500ms", "5m", "4h"; a bare number is milliseconds) and
// ISO-8601 as java.time.Duration parses it ("PT5M", "P1DT2H", "PT0.5S").
const ISO_DURATION = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,9})?)S)?)?$/i;

export function parseDurations(name: string, value: string): number[] {
  const durations = value.split(',').map((part) => {
    const simple = /^\s*(\d+)\s*(ns|us|ms|s|m|h|d)?\s*$/i.exec(part);
    if (simple) return Number(simple[1]) * DURATION_UNITS_MS[simple[2]?.toLowerCase() ?? 'ms']!;
    const iso = ISO_DURATION.exec(part.trim());
    if (iso && /\d/.test(part) && !/T$/i.test(part.trim())) {
      const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = iso;
      return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60_000 + Number(seconds) * 1000;
    }
    throw new Error(`${name} has an invalid duration: "${part}"`);
  });
  if (durations.length === 0) throw new Error(`${name} must not be empty`);
  return durations;
}

function integer(name: string, value: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = Number(value);
  if (!/^\s*-?\d+\s*$/.test(value) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${name}: "${value}"`);
  }
  return parsed;
}

// Spring's StringToBooleanConverter.
function boolean(name: string, value: string): boolean {
  const lower = value.trim().toLowerCase();
  if (['true', 'on', 'yes', '1'].includes(lower)) return true;
  if (['false', 'off', 'no', '0'].includes(lower)) return false;
  throw new Error(`Invalid ${name}: "${value}"`);
}

function oneOf<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  const upper = value.trim().toUpperCase();
  if (!(allowed as readonly string[]).includes(upper)) {
    throw new Error(`Invalid ${name}: "${value}" (expected one of ${allowed.join(', ')})`);
  }
  return upper as T;
}

function url(name: string, value: string): string {
  try {
    new URL(value);
  } catch {
    throw new Error(`Invalid ${name}: "${value}"`);
  }
  return value;
}
