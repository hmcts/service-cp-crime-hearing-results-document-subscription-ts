import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import type { AuditDetail, AuditSender } from './audit/audit.js';
import type { EntraTokenValidator } from './auth/entra.js';
import type { Config } from './config.js';
import type { RequestContext } from './context.js';
import { registerBodyHandling } from './http/body.js';
import { registerErrorHandlers } from './http/error-handler.js';
import { registerAudit } from './http/hooks/audit.js';
import { registerAuth } from './http/hooks/auth.js';
import { registerTracing } from './http/hooks/tracing.js';
import { registerRoutes } from './http/routes.js';
import type { Logger } from './logger.js';
import type { Metrics } from './metrics.js';
import type { HealthCheck } from './routes/actuator.js';
import type { SecretStore } from './secret-store.js';
import type { DocumentService } from './services/document-service.js';
import type { EventTypeService } from './services/event-type-service.js';
import type { NotificationService } from './services/notification-service.js';
import type { SubscriptionService } from './services/subscription-service.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    // @AuditDetail / @AuditExclude. A route with neither is refused when auditing is on, as the
    // library does for an unannotated handler.
    audit?: AuditDetail | 'exclude';
  }
  interface FastifyRequest {
    // Null until the tracing hook, the first to read or write it, sets it (see contextOf()).
    context: RequestContext | null;
    auditMetadataId?: string;
    // Set by the audit hook when AUDIT_BLOCK_ON_FAILURE is true: sends the RESPONSE message for the
    // given status, and throws AuditFailure if it cannot. A write calls it inside its transaction,
    // before the commit (see beforeCommit in src/routes/subscriptions.ts).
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

// The Fastify app. The onRequest hooks run in the order they are added here, which is the Java
// filter order: body handling, TracingFilter, ClientIdResolutionFilter, then AuditFilter.
export function buildApp(deps: AppDependencies): FastifyInstance {
  const { config, logger } = deps;
  // pino's Logger is a FastifyBaseLogger; widened here so the instance has Fastify's default logger type.
  const loggerInstance: FastifyBaseLogger = logger;
  const app = Fastify({
    loggerInstance,
    // The Java service had no access logs; keep log volume the same.
    logController: new LogController({ disableRequestLogging: true }),
    return503OnClosing: true,
    // Spring has no limit on a JSON body. Fastify's 1 MiB default is kept (see mapError).
  });

  app.decorateRequest('context', null);
  registerBodyHandling(app);
  registerTracing(app, logger);
  registerAuth(app, { auth: config.auth, tokenValidator: deps.tokenValidator, metrics: deps.metrics, logger });
  if (deps.audit) registerAudit(app, deps.audit, config.audit, logger);
  registerErrorHandlers(app, logger);
  registerRoutes(app, deps);
  return app;
}
