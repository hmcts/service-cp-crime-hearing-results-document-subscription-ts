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

// EntraAuthProperties caps the configured clock skew at five minutes.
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

// Every default, keyed by the environment variable that overrides it. The values and names are the
// Java service's application.yaml (`${NAME:default}`) unless a comment says otherwise. These are
// local-development values: the deployed values come from the environment. Neither a default nor a
// configured connection string or URL is logged, and the errors below do not repeat them.
export const DEFAULTS = {
  // server.port. PORT is also read, as a fallback, for platforms that set it.
  SERVER_PORT: '4550',
  // Node only: the address to bind (Spring binds every interface).
  HOST: '0.0.0.0',
  // spring.application.name.
  APPLICATION_NAME: 'service-cp-crime-hearing-results-document-subscription',
  // Node only: logback's root level is INFO.
  LOG_LEVEL: 'info',
  // environment.name.
  ENVIRONMENT_NAME: 'UNKNOWN',
  // hearing-event.disabled-in-dev.
  HEARING_EVENT_DISABLED_IN_DEV: 'false',
  // spring.datasource.url, username, password and hikari.maximum-pool-size.
  DATASOURCE_URL: 'jdbc:postgresql://localhost:5432/appdb',
  DATASOURCE_USERNAME: 'postgres',
  DATASOURCE_PASSWORD: 'postgres',
  HIKARI_MAX_POOL_SIZE: '8',
  // material-client.url and cjscppuid.
  MATERIAL_CLIENT_URL: 'http://localhost:8081',
  CJSCPPUID: '00000000-0000-0000-0000-000000000000',
  // Whole-call timeouts in milliseconds: spring.http.clients.read-timeout (HTTP_CLIENT_READ_TIMEOUT,
  // 30 s) for the Material lookups and the callbacks, and material-client.document-read-timeout
  // (HTTP_CLIENT_DOCUMENT_READ_TIMEOUT, 5 minutes) for the document download, which streams a PDF.
  MATERIAL_CLIENT_TIMEOUT_MS: '30000',
  MATERIAL_DOCUMENT_TIMEOUT_MS: '300000',
  CALLBACK_TIMEOUT_MS: '30000',
  // Node only: the largest document the download passes on; 0 is no limit, as in Java.
  MATERIAL_DOCUMENT_MAX_BYTES: '0',
  // service-bus.admin-connection, connection, retry-durations, max-tries, auto-start-processors.
  // The connection strings are the emulator's published development key, not a credential.
  AZURE_SERVICE_BUS_ADMIN_URI:
    'Endpoint=sb://localhost:5300;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;',
  AZURE_SERVICE_BUS_URI:
    'Endpoint=sb://localhost;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;',
  SERVICE_BUS_RETRY_DURATIONS: '0s,1s,2s,5s,10s,30s,1m,2m,5m,5m,5m,5m,5m,5m,5m,5m,5m,5m,5m,1h,1h,1h,1h,4h',
  SERVICE_BUS_MAX_TRIES: '108',
  AZURE_SERVICE_BUS_AUTO_START_PROCESSORS: 'true',
  // document.purge.retention-days, cron, batch-size.
  DOCUMENT_PURGE_RETENTION_DAYS: '30',
  DOCUMENT_PURGE_CRON: '0 0 2 * * *',
  DOCUMENT_PURGE_BATCH_SIZE: '1000',
  // dead-letter.purge.retention-days, cron.
  DEAD_LETTER_PURGE_RETENTION_DAYS: '30',
  DEAD_LETTER_PURGE_CRON: '0 0 3 * * *',
  // queue-size.log.cron.
  QUEUE_SIZE_LOG_CRON: '0 0 * * * *',
  // cp.audit.enabled, block-on-failure, hosts.
  AUDIT_ENABLED: 'true',
  AUDIT_BLOCK_ON_FAILURE: 'false',
  ARTEMIS_HOST_PRIMARY: 'localhost',
  ARTEMIS_HOST_SECONDARY: 'localhost',
  // auth.mode, tenant-id, audience, clock-skew-seconds, jwks-cache-ttl-seconds. The tenant and
  // audience have no default on purpose (see validateAuth); issuer and jwks-uri derive from the
  // tenant when blank.
  AUTH_MODE: 'OBSERVE',
  AUTH_TENANT_ID: '',
  AUTH_AUDIENCE: '',
  AUTH_CLOCK_SKEW_SECONDS: '60',
  AUTH_JWKS_CACHE_TTL_SECONDS: '600',
  // vault.enabled, uri, client-id.
  AZURE_VAULT_ENABLED: 'false',
  AZURE_VAULT_URI: '',
  AZURE_CLIENT_ID: '00000000-0000-0000-0000-000000000000',
} as const satisfies Record<string, string>;

// ArtemisConnectivityChecker's @Scheduled(cron = "0 0 * * * *"), which has no property.
const ARTEMIS_CONNECTIVITY_CRON = '0 0 * * * *';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const value = (name: keyof typeof DEFAULTS): string => env[name] ?? DEFAULTS[name];
  const environmentName = oneOf('ENVIRONMENT_NAME', value('ENVIRONMENT_NAME'), ENVIRONMENT_NAMES);
  const authTenantId = value('AUTH_TENANT_ID');

  const config: Config = {
    port: integer('SERVER_PORT', env.SERVER_PORT ?? env.PORT ?? DEFAULTS.SERVER_PORT, 1, 65535),
    host: value('HOST'),
    applicationName: value('APPLICATION_NAME'),
    logLevel: value('LOG_LEVEL'),
    environmentName,
    hearingEventDisabledInDev: boolean('HEARING_EVENT_DISABLED_IN_DEV', value('HEARING_EVENT_DISABLED_IN_DEV')),
    mockCallbackEnabled: MOCK_CALLBACK_ENVIRONMENTS.includes(environmentName),
    database: {
      connectionString: jdbcToPostgresUrl(value('DATASOURCE_URL')),
      user: value('DATASOURCE_USERNAME'),
      password: value('DATASOURCE_PASSWORD'),
      maxPoolSize: integer('HIKARI_MAX_POOL_SIZE', value('HIKARI_MAX_POOL_SIZE'), 1, 1000),
    },
    material: {
      url: url('MATERIAL_CLIENT_URL', value('MATERIAL_CLIENT_URL')),
      cjscppuid: value('CJSCPPUID'),
      timeoutMs: integer('MATERIAL_CLIENT_TIMEOUT_MS', value('MATERIAL_CLIENT_TIMEOUT_MS'), 1),
      documentTimeoutMs: integer('MATERIAL_DOCUMENT_TIMEOUT_MS', value('MATERIAL_DOCUMENT_TIMEOUT_MS'), 1),
      documentMaxBytes: integer('MATERIAL_DOCUMENT_MAX_BYTES', value('MATERIAL_DOCUMENT_MAX_BYTES'), 0),
    },
    callbackTimeoutMs: integer('CALLBACK_TIMEOUT_MS', value('CALLBACK_TIMEOUT_MS'), 1),
    serviceBus: {
      adminConnectionString: value('AZURE_SERVICE_BUS_ADMIN_URI'),
      connectionString: value('AZURE_SERVICE_BUS_URI'),
      retryDelaysMs: parseDurations('SERVICE_BUS_RETRY_DURATIONS', value('SERVICE_BUS_RETRY_DURATIONS')),
      maxTries: integer('SERVICE_BUS_MAX_TRIES', value('SERVICE_BUS_MAX_TRIES'), 1),
      autoStartProcessors: boolean(
        'AZURE_SERVICE_BUS_AUTO_START_PROCESSORS',
        value('AZURE_SERVICE_BUS_AUTO_START_PROCESSORS'),
      ),
    },
    documentPurge: {
      retentionDays: integer('DOCUMENT_PURGE_RETENTION_DAYS', value('DOCUMENT_PURGE_RETENTION_DAYS'), 0),
      cron: value('DOCUMENT_PURGE_CRON'),
      batchSize: integer('DOCUMENT_PURGE_BATCH_SIZE', value('DOCUMENT_PURGE_BATCH_SIZE'), 1),
    },
    deadLetterPurge: {
      retentionDays: integer('DEAD_LETTER_PURGE_RETENTION_DAYS', value('DEAD_LETTER_PURGE_RETENTION_DAYS'), 0),
      cron: value('DEAD_LETTER_PURGE_CRON'),
    },
    queueSizeLogCron: value('QUEUE_SIZE_LOG_CRON'),
    artemisConnectivityCron: ARTEMIS_CONNECTIVITY_CRON,
    audit: {
      enabled: boolean('AUDIT_ENABLED', value('AUDIT_ENABLED')),
      blockOnFailure: boolean('AUDIT_BLOCK_ON_FAILURE', value('AUDIT_BLOCK_ON_FAILURE')),
      hosts: [value('ARTEMIS_HOST_PRIMARY'), value('ARTEMIS_HOST_SECONDARY')],
    },
    auth: {
      mode: oneOf('AUTH_MODE', value('AUTH_MODE'), AUTH_MODES),
      tenantId: authTenantId,
      audience: value('AUTH_AUDIENCE'),
      issuer: env.AUTH_ISSUER || `https://login.microsoftonline.com/${authTenantId}/v2.0`,
      jwksUri: env.AUTH_JWKS_URI || `https://login.microsoftonline.com/${authTenantId}/discovery/v2.0/keys`,
      clockSkewSeconds: Math.min(
        integer('AUTH_CLOCK_SKEW_SECONDS', value('AUTH_CLOCK_SKEW_SECONDS'), 0),
        MAX_CLOCK_SKEW_SECONDS,
      ),
      jwksCacheTtlSeconds: integer('AUTH_JWKS_CACHE_TTL_SECONDS', value('AUTH_JWKS_CACHE_TTL_SECONDS'), 1),
    },
    vault: {
      enabled: boolean('AZURE_VAULT_ENABLED', value('AZURE_VAULT_ENABLED')),
      uri: value('AZURE_VAULT_URI'),
      clientId: value('AZURE_CLIENT_ID'),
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
// same URL without the jdbc: prefix. The URL can carry a user and password (in the authority or as
// parameters), so an error names the problem but never repeats the value.
export function jdbcToPostgresUrl(value: string): string {
  const stripped = value.replace(/^jdbc:/, '');
  if (!URL.canParse(stripped)) throw new Error('DATASOURCE_URL is not a valid URL');
  const { protocol } = new URL(stripped);
  if (protocol !== 'postgresql:' && protocol !== 'postgres:') {
    throw new Error(`DATASOURCE_URL must be a postgresql URL, not ${protocol}`);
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
  const match = allowed.find((candidate) => candidate === upper);
  if (match === undefined) {
    throw new Error(`Invalid ${name}: "${value}" (expected one of ${allowed.join(', ')})`);
  }
  return match;
}

// The value is not repeated in the error: a URL can carry credentials.
function url(name: string, value: string): string {
  if (!URL.canParse(value)) throw new Error(`Invalid ${name}: not a valid URL`);
  return value;
}
