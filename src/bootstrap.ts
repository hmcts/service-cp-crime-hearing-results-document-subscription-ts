import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import type { Config } from './config.js';
import { scheduleJobs } from './jobs.js';
import { MaterialClient } from './modules/documents/material-client.js';
import { DocumentService } from './modules/documents/service.js';
import { CallbackClient } from './modules/notifications/callback-client.js';
import { NotificationService } from './modules/notifications/service.js';
import { EventTypeService } from './modules/subscriptions/event-types.js';
import { SubscriptionService } from './modules/subscriptions/service.js';
import { ArtemisAuditSender } from './platform/audit/audit.js';
import { EntraTokenValidator, JwksCache } from './platform/auth/entra.js';
import { createDb, createPool } from './platform/db/database.js';
import { migrate } from './platform/db/migrate.js';
import { HttpClient } from './platform/http/client.js';
import { componentLogger, type Logger } from './platform/logging.js';
import { Metrics } from './platform/metrics.js';
import { HmacManager } from './platform/secrets/hmac.js';
import { createSecretStore } from './platform/secrets/secret-store.js';
import { ServiceBus } from './platform/servicebus/service-bus.js';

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
  listening: { host: string; port: number };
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
      parts.log.info({ event: 'service.started', ...parts.listening });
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
            const err: unknown = result.reason;
            parts.log.error({ event: 'service.cleanup_failed', resource: phase[i]!.name, err });
          }
        });
      }
      return failed;
    },
  };
}

export function bootstrap(config: Config, logger: Logger): Service {
  const log = componentLogger(logger, 'service');
  const named = (component: string) => componentLogger(logger, component);
  if (config.auth.mode !== 'ENFORCE') {
    log.warn({
      event: 'auth.not_enforced',
      mode: config.auth.mode,
      reason: 'client identity is taken from an unverified token; not for deployed environments',
    });
  }

  const pool = createPool(config.database);
  const db = createDb(pool);
  const metrics = new Metrics();
  const secrets = createSecretStore(config.vault, named('secrets'));
  const hmac = new HmacManager(secrets);
  const materialHttp = new HttpClient(named('http_client'), config.material.timeoutMs);
  const callbackHttp = new HttpClient(named('http_client'), config.callbackTimeoutMs);
  const material = new MaterialClient(
    materialHttp,
    config.material.url,
    config.material.cjscppuid,
    named('material'),
    config.material.documentTimeoutMs,
  );
  const serviceBus = new ServiceBus(config.serviceBus, config.vault.clientId, named('servicebus'));
  const documents = new DocumentService(db, material, named('documents'), config.material.documentMaxBytes);
  const subscriptions = new SubscriptionService(db, hmac, named('subscriptions'));
  const eventTypes = new EventTypeService(db);
  const notifications = new NotificationService(
    db,
    material,
    documents,
    hmac,
    new CallbackClient(callbackHttp, named('callbacks')),
    serviceBus,
    named('notifications'),
  );
  const audit = config.audit.enabled ? new ArtemisAuditSender(config.audit, named('audit')) : undefined;
  if (!audit) log.warn({ event: 'audit.disabled' });

  const jwks = new JwksCache(
    config.auth.jwksUri,
    config.auth.jwksCacheTtlSeconds * 1000,
    named('auth'),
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
    migrate: () => migrate(pool, MIGRATIONS_DIR, named('db')),
    startServiceBus: () =>
      serviceBus.start((queueName, targetUrl, message) => notifications.handleMessage(queueName, targetUrl, message)),
    scheduleJobs: () => scheduleJobs(config, documents, serviceBus, logger),
    listen: () => app.listen({ port: config.port, host: config.host }),
    listening: { host: config.host, port: config.port },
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
