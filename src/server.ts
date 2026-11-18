import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { buildApp } from './app.js';
import { ArtemisAuditSender } from './audit/audit.js';
import { EntraTokenValidator, JwksCache } from './auth/entra.js';
import { CallbackClient } from './clients/callback-client.js';
import { HttpClient } from './clients/http.js';
import { MaterialClient } from './clients/material-client.js';
import { loadConfig } from './config.js';
import { createDb, createPool } from './db/database.js';
import { migrate } from './db/migrate.js';
import { HmacManager } from './hmac.js';
import { scheduleJobs } from './jobs.js';
import { createLogger, namedLogger } from './logger.js';
import { Metrics } from './metrics.js';
import { createSecretStore } from './secret-store.js';
import { ServiceBus } from './servicebus/service-bus.js';
import { DocumentService } from './services/document-service.js';
import { EventTypeService } from './services/event-type-service.js';
import { NotificationService } from './services/notification-service.js';
import { SubscriptionService } from './services/subscription-service.js';

const config = loadConfig();
// Asynchronous stdout writes, flushed on exit.
const destination = pino.destination({ sync: false });
const logger = createLogger(config.logLevel, destination);
const log = namedLogger(logger, 'Application');
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../db/migration');

if (config.auth.mode !== 'ENFORCE') {
  log.warn(
    `SECURITY: Entra token enforcement is ${config.auth.mode} — client identity is taken from an UNVERIFIED token. ` +
      'This must not be used in a deployed environment.',
  );
}

const pool = createPool(config.database);
const db = createDb(pool);
const metrics = new Metrics();
const secrets = createSecretStore(config.vault, namedLogger(logger, 'SecretStoreService'));
const hmac = new HmacManager(secrets);
const materialHttp = new HttpClient(namedLogger(logger, 'OutboundTracingInterceptor'), config.material.timeoutMs);
const callbackHttp = new HttpClient(namedLogger(logger, 'OutboundTracingInterceptor'), config.callbackTimeoutMs);
const material = new MaterialClient(
  materialHttp,
  config.material.url,
  config.material.cjscppuid,
  namedLogger(logger, 'MaterialClient'),
  config.material.documentTimeoutMs,
);
const serviceBus = new ServiceBus(config.serviceBus, config.vault.clientId, namedLogger(logger, 'ServiceBusService'));
const documents = new DocumentService(
  db,
  material,
  namedLogger(logger, 'DocumentService'),
  config.material.documentMaxBytes,
);
const subscriptions = new SubscriptionService(db, hmac, namedLogger(logger, 'SubscriptionService'));
const eventTypes = new EventTypeService(db, namedLogger(logger, 'EventTypeService'));
const notifications = new NotificationService(
  db,
  material,
  documents,
  hmac,
  new CallbackClient(callbackHttp, namedLogger(logger, 'CallbackClient')),
  serviceBus,
  namedLogger(logger, 'NotificationManager'),
);
const audit = config.audit.enabled
  ? new ArtemisAuditSender(config.audit, namedLogger(logger, 'AuditSender'))
  : undefined;
if (!audit) log.warn(`WARNING Audit is disabled: hosts=${config.audit.hosts.join(',')}`);

const jwks = new JwksCache(
  config.auth.jwksUri,
  config.auth.jwksCacheTtlSeconds * 1000,
  namedLogger(logger, 'JwksCache'),
);
const app = buildApp({
  config,
  logger,
  metrics,
  tokenValidator: new EntraTokenValidator(config.auth, jwks),
  audit,
  health: async () => (await pool.query('SELECT 1'), true),
  secrets,
  subscriptions,
  eventTypes,
  documents,
  notifications,
});

let exiting = false;
const exit = async (code: number) => {
  if (exiting) return;
  exiting = true;
  await Promise.allSettled([
    serviceBus.close(),
    audit?.close(),
    materialHttp.close(),
    callbackHttp.close(),
    jwks.close(),
  ]);
  // The pool, not db.destroy(): Kysely ends the pool only once it has run a query itself.
  await pool.end().catch(() => undefined);
  try {
    destination.flushSync();
  } catch {
    // Nothing buffered yet, or stdout already closed.
  }
  process.exit(code);
};

// Graceful shutdown: stop accepting connections and let in-flight requests finish.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    log.info(`Received ${signal}, shutting down`);
    for (const job of jobs) job.stop();
    app.close().then(
      () => void exit(0),
      (err: unknown) => {
        log.error({ err }, 'Error during shutdown');
        void exit(1);
      },
    );
  });
}

// Logs are buffered, so record the error and flush before the process dies.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (err: unknown) => {
    log.fatal({ err }, event);
    void exit(1);
  });
}

let jobs: ReturnType<typeof scheduleJobs> = [];
try {
  await migrate(pool, migrationsDir, namedLogger(logger, 'Flyway'));
  // Like the Java @PostConstruct, waits for Service Bus before the API starts listening.
  await serviceBus.start((queueName, targetUrl, message) => notifications.handleMessage(queueName, targetUrl, message));
  jobs = scheduleJobs(config, documents, serviceBus, logger);
  await app.listen({ port: config.port, host: config.host });
  log.info(`${config.applicationName} listening on ${config.host}:${config.port}`);
} catch (err) {
  log.fatal({ err }, 'Failed to start');
  await exit(1);
}
