import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { Config } from './config.js';
import { actuatorRoutes, type HealthCheck } from './modules/actuator/routes.js';
import { documentRoutes } from './modules/documents/routes.js';
import type { DocumentService } from './modules/documents/service.js';
import { mockCallbackRoutes } from './modules/notifications/mock-callback.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import type { NotificationService } from './modules/notifications/service.js';
import type { EventTypeService } from './modules/subscriptions/event-types.js';
import { subscriptionRoutes } from './modules/subscriptions/routes.js';
import type { SubscriptionService } from './modules/subscriptions/service.js';
import type { AuditDetail, AuditSender } from './platform/audit/audit.js';
import { registerAudit } from './platform/audit/hook.js';
import type { EntraTokenValidator } from './platform/auth/entra.js';
import { registerAuth } from './platform/auth/hook.js';
import type { RequestContext } from './platform/context.js';
import { ignoreDeleteBodies } from './platform/http/body.js';
import { registerErrorHandlers } from './platform/http/error-handler.js';
import { AJV_OPTIONS } from './platform/http/schemas.js';
import { registerTracing } from './platform/http/tracing.js';
import type { Logger } from './platform/logging.js';
import type { Metrics } from './platform/metrics.js';
import type { SecretStore } from './platform/secrets/secret-store.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    // The audit event a route records, or 'exclude'. With auditing on, a route with neither is refused.
    audit?: AuditDetail | 'exclude';
  }
  interface FastifyRequest {
    // Null until the tracing hook, the first to read or write it, sets it (see contextOf()).
    context: RequestContext | null;
    auditMetadataId?: string;
    // Set by the audit hook when AUDIT_BLOCK_ON_FAILURE is true: sends the RESPONSE message for the
    // given status, and throws a 403 'Audit failure' if it cannot. A write calls it inside its
    // transaction, before the commit (see beforeCommit in src/modules/subscriptions/routes.ts).
    auditBeforeCommit?: (status: number) => Promise<void>;
    // The status whose RESPONSE message auditBeforeCommit sent.
    auditResponseStatus?: number;
  }
}

export interface AppDependencies {
  config: Config;
  logger: Logger;
  metrics: Metrics;
  tokenValidator: EntraTokenValidator;
  audit: AuditSender | undefined;
  health: HealthCheck;
  secrets: SecretStore;
  subscriptions: SubscriptionService;
  eventTypes: EventTypeService;
  documents: DocumentService;
  notifications: NotificationService;
}

// The Fastify app: hooks in order (tracing, auth, audit), the error handler, then each module's routes.
export function buildApp(deps: AppDependencies): FastifyInstance {
  const { config, logger } = deps;
  const loggerInstance: FastifyBaseLogger = logger;
  const app = Fastify({
    loggerInstance,
    // No access log; each module logs what it does.
    logController: new LogController({ disableRequestLogging: true }),
    return503OnClosing: true,
    ajv: AJV_OPTIONS,
  });

  app.decorateRequest('context', null);
  ignoreDeleteBodies(app);
  registerTracing(app, logger);
  registerAuth(app, { auth: config.auth, tokenValidator: deps.tokenValidator, metrics: deps.metrics, logger });
  if (deps.audit) registerAudit(app, deps.audit, config.audit, logger);
  registerErrorHandlers(app, logger);

  app.get('/', { config: { audit: 'exclude' } }, (_request, reply) =>
    reply.type('text/plain').send('DEPRECATED root endpoint'),
  );
  actuatorRoutes(app, deps.health, deps.metrics);
  subscriptionRoutes(app, deps.subscriptions, deps.eventTypes);
  notificationRoutes(app, config, deps.notifications, deps.eventTypes, logger);
  documentRoutes(app, deps.documents, deps.subscriptions, logger);
  if (config.mockCallbackEnabled) void app.register(mockCallbackRoutes(deps.secrets, logger));
  return app;
}
