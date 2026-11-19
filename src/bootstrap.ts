import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { ArtemisAuditSender } from './audit/audit.js';
import { EntraTokenValidator, JwksCache } from './auth/entra.js';
import { CallbackClient } from './clients/callback-client.js';
import { HttpClient } from './clients/http.js';
import { MaterialClient } from './clients/material-client.js';
import type { Config } from './config.js';
import { createDb, createPool } from './db/database.js';
import { migrate } from './db/migrate.js';
import { HmacManager } from './hmac.js';
import { scheduleJobs } from './jobs.js';
import { namedLogger, type Logger } from './logger.js';
import { Metrics } from './metrics.js';
import { createSecretStore } from './secret-store.js';
import { ServiceBus } from './servicebus/service-bus.js';
import { DocumentService } from './services/document-service.js';
import { EventTypeService } from './services/event-type-service.js';
import { NotificationService } from './services/notification-service.js';
import { SubscriptionService } from './services/subscription-service.js';

// Builds the service from its configuration (bootstrap) and runs its start-up and shutdown steps
// (createService). Signal handling and the process exit are in signals.ts; server.ts joins the two.

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../db/migration');

// A resource closed on shutdown, named for the log if it fails to close.
export interface Cleanup {
  name: string;
  close: () => Promise<unknown>;
}

export interface ServiceParts {
  app: FastifyInstance;
  log: Logger;
  migrate: () => Promise<unknown>;
  startServiceBus: () => Promise<void>;
  scheduleJobs: () => { stop(): void }[];
  listen: () => Promise<unknown>;
  listeningMessage: string;
  // Closed phase by phase; the cleanups within a phase are closed together.
  cleanups: Cleanup[][];
}

export interface Service {
  app: FastifyInstance;
  // Migrations, then Service Bus, then the scheduled jobs, then the HTTP listener.
  start(): Promise<void>;
  // Stops the jobs and the HTTP server, letting in-flight requests finish.
  stop(): Promise<void>;
  // Closes every resource, whatever happens to the others. Logs each one that fails to close and
  // returns their names.
  close(): Promise<string[]>;
}

export function createService(parts: ServiceParts): Service {
  let jobs: { stop(): void }[] = [];
  // Once shutdown starts, a response to a request already in flight closes its connection. Without
  // this a keep-alive client would hold the server open for Fastify's keep-alive timeout (72 s),
  // past the platform's grace period, after its request had finished.
  let stopping = false;
  parts.app.addHook('preClose', (done) => {
    stopping = true;
    done();
  });
  parts.app.addHook('onSend', (_request, reply, payload, done) => {
    if (stopping) reply.header('connection', 'close');
    done(null, payload);
  });
  return {
    app: parts.app,
    async start() {
      await parts.migrate();
      // Like the Java @PostConstruct, waits for Service Bus before the API starts listening.
      await parts.startServiceBus();
      jobs = parts.scheduleJobs();
      await parts.listen();
      parts.log.info(parts.listeningMessage);
    },
    async stop() {
      for (const job of jobs) job.stop();
      await parts.app.close();
    },
    async close() {
      const failed: string[] = [];
      for (const phase of parts.cleanups) {
        const results = await Promise.allSettled(phase.map((cleanup) => cleanup.close()));
        results.forEach((result, i) => {
          if (result.status === 'rejected') {
            failed.push(phase[i]!.name);
            parts.log.error({ err: result.reason as unknown }, `Shutdown: ${phase[i]!.name} failed to close`);
          }
        });
      }
      return failed;
    },
  };
}

export function bootstrap(config: Config, logger: Logger): Service {
  const log = namedLogger(logger, 'Application');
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
    Date.now,
    metrics.jwksFetchFailure,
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

  return createService({
    app,
    log,
    migrate: () => migrate(pool, MIGRATIONS_DIR, namedLogger(logger, 'Flyway')),
    startServiceBus: () =>
      serviceBus.start((queueName, targetUrl, message) => notifications.handleMessage(queueName, targetUrl, message)),
    scheduleJobs: () => scheduleJobs(config, documents, serviceBus, logger),
    listen: () => app.listen({ port: config.port, host: config.host }),
    listeningMessage: `${config.applicationName} listening on ${config.host}:${config.port}`,
    cleanups: [
      [
        { name: 'Service Bus', close: () => serviceBus.close() },
        ...(audit ? [{ name: 'audit sender', close: () => audit.close() }] : []),
        { name: 'Material HTTP client', close: () => materialHttp.close() },
        { name: 'callback HTTP client', close: () => callbackHttp.close() },
        { name: 'JWKS cache', close: () => jwks.close() },
      ],
      // The pool, not db.destroy(): Kysely ends the pool only once it has run a query itself.
      [{ name: 'database pool', close: () => pool.end() }],
    ],
  });
}
