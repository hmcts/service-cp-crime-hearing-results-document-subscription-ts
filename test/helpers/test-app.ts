import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig, type Config } from '../../src/config.js';
import { MaterialClient } from '../../src/modules/documents/material-client.js';
import { DocumentService } from '../../src/modules/documents/service.js';
import { CallbackClient } from '../../src/modules/notifications/callback-client.js';
import { NotificationService } from '../../src/modules/notifications/service.js';
import { EventTypeService } from '../../src/modules/subscriptions/event-types.js';
import { SubscriptionService } from '../../src/modules/subscriptions/service.js';
import type { AuditSender } from '../../src/platform/audit/audit.js';
import { EntraTokenValidator, JwksCache } from '../../src/platform/auth/entra.js';
import { HttpClient } from '../../src/platform/http/client.js';
import { componentLogger, type Logger } from '../../src/platform/logging.js';
import { Metrics } from '../../src/platform/metrics.js';
import { HmacManager } from '../../src/platform/secrets/hmac.js';
import { StubSecretStore } from '../../src/platform/secrets/secret-store.js';
import { queueCorrelationId, type QueueSender } from '../../src/platform/servicebus/queues.js';
import type { TestDatabase } from './db.js';
import { silentLogger } from './logging.js';

export interface QueuedMessage {
  queueName: string;
  targetUrl: string | null;
  message: string;
  failureCount: number;
  correlationId: string | undefined;
}

export class RecordingQueue implements QueueSender {
  readonly messages: QueuedMessage[] = [];
  failWith?: Error;

  queueMessage(queueName: string, targetUrl: string | null, message: string, failureCount: number): Promise<void> {
    if (this.failWith) return Promise.reject(this.failWith);
    try {
      const correlationId = queueCorrelationId();
      this.messages.push({ queueName, targetUrl, message, failureCount, correlationId });
      return Promise.resolve();
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

export class RecordingAudit implements AuditSender {
  readonly messages: Record<string, unknown>[] = [];
  failAfter = Infinity;

  send(message: object): Promise<void> {
    if (this.messages.length >= this.failAfter) return Promise.reject(new Error('broker down'));
    this.messages.push(message as Record<string, unknown>);
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

export interface TestApp {
  app: FastifyInstance;
  config: Config;
  queue: RecordingQueue;
  audit: RecordingAudit;
  secrets: StubSecretStore;
  metrics: Metrics;
  subscriptions: SubscriptionService;
  notifications: NotificationService;
  close(): Promise<void>;
}

export interface TestAppOptions {
  env?: NodeJS.ProcessEnv;
  materialUrl?: string;
  jwksUri?: string;
  audit?: boolean;
  logger?: Logger;
}

export const BASE_ENV: NodeJS.ProcessEnv = {
  ENVIRONMENT_NAME: 'DEVELOPER',
  AUTH_MODE: 'OFF',
  AUDIT_ENABLED: 'true',
};

export async function buildTestApp(database: TestDatabase, options: TestAppOptions = {}): Promise<TestApp> {
  const logger = options.logger ?? silentLogger();
  const config = loadConfig({
    ...BASE_ENV,
    MATERIAL_CLIENT_URL: options.materialUrl ?? 'http://127.0.0.1:9',
    ...(options.jwksUri && { AUTH_JWKS_URI: options.jwksUri }),
    ...options.env,
  });
  // The component names src/bootstrap.ts gives each part, so that tests can match on component.
  const named = (name: string) => componentLogger(logger, name);
  const http = new HttpClient(named('http_client'), 2_000);
  const material = new MaterialClient(http, config.material.url, config.material.cjscppuid, named('material'));
  const secrets = new StubSecretStore(named('secrets'));
  const queue = new RecordingQueue();
  const audit = new RecordingAudit();
  const metrics = new Metrics(false);
  const documents = new DocumentService(database.db, material, named('documents'), config.material.documentMaxBytes);
  const hmac = new HmacManager(secrets);
  const subscriptions = new SubscriptionService(database.db, hmac, named('subscriptions'));
  const notifications = new NotificationService(
    database.db,
    material,
    documents,
    hmac,
    new CallbackClient(http, named('callbacks')),
    queue,
    named('notifications'),
  );
  const app = buildApp({
    config,
    logger,
    metrics,
    tokenValidator: new EntraTokenValidator(config.auth, new JwksCache(config.auth.jwksUri, 600_000, named('auth'))),
    audit: options.audit === false || !config.audit.enabled ? undefined : audit,
    health: async () => (await database.pool.query('SELECT 1'), true),
    secrets,
    subscriptions,
    eventTypes: new EventTypeService(database.db),
    documents,
    notifications,
  });
  await app.ready();
  return {
    app,
    config,
    queue,
    audit,
    secrets,
    metrics,
    subscriptions,
    notifications,
    async close() {
      await app.close();
      await http.close();
    },
  };
}
