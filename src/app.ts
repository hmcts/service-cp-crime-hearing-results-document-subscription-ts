import { randomUUID } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyError, type FastifyInstance } from 'fastify';
import { buildAuditMessage, type AuditDetail, type AuditSender } from './audit/audit.js';
import { REASONS, TokenValidationError, type EntraTokenValidator, type ValidatedCaller } from './auth/entra.js';
import { assertAuthorized, isExemptFromValidation } from './auth/policy.js';
import { HttpStatusError } from './clients/http.js';
import type { AuthConfig, Config } from './config.js';
import { CORRELATION_ID_HEADER, requestContext, type RequestContext } from './context.js';
import { HttpError, type ErrorCode } from './errors.js';
import { javaUuid } from './uuid.js';
import { NUMBER_SOURCES } from './validation.js';
import { namedLogger, type Logger } from './logger.js';
import type { Metrics } from './metrics.js';
import { actuatorRoutes, type HealthCheck } from './routes/actuator.js';
import { mockCallbackRoutes } from './routes/mock-callback.js';
import { notificationRoutes } from './routes/notifications.js';
import { subscriptionRoutes } from './routes/subscriptions.js';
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
    context: RequestContext;
    auditMetadataId?: string;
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

export function buildApp(deps: AppDependencies): FastifyInstance {
  const { config, logger } = deps;
  const app = Fastify({
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    loggerInstance: logger as FastifyBaseLogger,
    // The Java service had no access logs; keep log volume the same.
    logController: new LogController({ disableRequestLogging: true }),
    return503OnClosing: true,
    // Spring has no limit on a JSON body. Fastify's 1 MiB default is kept (see mapError).
  });
  const errorLog = namedLogger(logger, 'GlobalExceptionHandler');
  const authLog = namedLogger(logger, 'ClientIdResolutionFilter');
  const auditLog = namedLogger(logger, 'AuditFilter');

  app.decorateRequest('context', null as unknown as RequestContext);
  // Every request body in the API is JSON; Spring answers anything else with 415.
  app.removeContentTypeParser('text/plain');
  // Fastify's own JSON parser, plus the request text of each top-level number: Jackson reads
  // numbers from that text (an epoch-seconds timestamp keeps its nanoseconds), JSON.parse rounds.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    void parseJson(request, body as string, (err, value) => {
      if (!err) recordNumberSources(body as string, value);
      done(err, value);
    });
  });

  // No DELETE handler reads a body, and Spring ignores one (a DELETE with Content-Type:
  // application/json and no body is a 204 in Java). Fastify would parse it, so it is left unread.
  app.addHook('onRequest', (request, _reply, done) => {
    if (request.method === 'DELETE') {
      delete request.headers['content-type'];
      delete request.headers['content-length'];
      delete request.headers['transfer-encoding'];
    }
    done();
  });

  // TracingFilter: a correlation id for every request except / and /actuator, taken from
  // X-Correlation-Id or generated, put on every log line and outbound call, and echoed back.
  app.addHook('onRequest', (request, reply, done) => {
    const context: RequestContext = {};
    request.context = context;
    const path = pathOf(request.url);
    if (path !== '/' && !path.startsWith('/actuator')) {
      let correlationId = header(request.headers['x-correlation-id']);
      if (correlationId === undefined) {
        correlationId = randomUUID();
        logger.info(`No 'X-Correlation-Id' header found. Generated correlationId:${correlationId}`);
      }
      context[CORRELATION_ID_HEADER] = correlationId;
      reply.header(CORRELATION_ID_HEADER, correlationId);
    }
    requestContext.run(context, done);
  });

  // ClientIdResolutionFilter: authenticates the caller from its Entra token and records its client id.
  app.addHook('onRequest', async (request, reply) => {
    if (isExemptFromValidation(pathOf(request.url))) return;
    try {
      const caller = await resolveCaller(
        config.auth,
        deps,
        header(request.headers.authorization),
        request.method,
        request.url,
      );
      request.context.clientId = caller.clientId;
    } catch (err) {
      if (!(err instanceof TokenValidationError)) throw err;
      deps.metrics.authFailure.inc({ reason: err.reason });
      authLog.warn(`AUTH REJECT: ${sanitize(request.method)} ${sanitize(pathOf(request.url))} reason:${err.reason}`);
      const reason = REASONS[err.reason];
      const challenge =
        err.reason === 'MISSING_AUTHORIZATION_HEADER'
          ? 'Bearer'
          : `Bearer error="${reason.errorCode}", error_description="${reason.description}"`;
      // Coarse body only: never the token, a claim value or an internal class name.
      return reply
        .status(reason.authentication ? 401 : 403)
        .header('www-authenticate', challenge)
        .type('application/json')
        .send(JSON.stringify({ error: reason.errorCode, message: reason.description }));
    }
  });

  // AuditFilter: a REQUEST message before the handler runs and a RESPONSE message before the
  // response is written.
  if (deps.audit) {
    const audit = deps.audit;
    app.addHook('onRequest', async (request, reply) => {
      if (request.is404 || !hasSupportedBody(request.method, request.headers['content-type'])) return;
      const detail = request.routeOptions.config.audit;
      if (detail === 'exclude') return;
      const block = (reason: string) => {
        auditLog.error(`Audit blocked request ${request.method} ${sanitize(pathOf(request.url))}: ${reason}`);
        return reply.status(403).type('text/plain').send(reason);
      };
      if (detail === undefined) return block('No @AuditDetail annotation on handler');
      const correlationHeader = request.context[CORRELATION_ID_HEADER];
      if (!correlationHeader?.trim()) return block('Failed to find correlationId in header or MDC');
      // The library logs and sends UUID.fromString(header).toString().
      const correlationId = javaUuid(correlationHeader);
      if (correlationId === undefined) return block(`${CORRELATION_ID_HEADER} is not a valid UUID`);

      request.auditMetadataId = randomUUID();
      try {
        logger.info(`Sending audit REQUEST payload for correlationId:${correlationId}`);
        await audit.send(auditMessage(request, detail, 'REQUEST', null));
      } catch (err) {
        auditLog.error({ err }, `Audit failed for ${correlationId} ${sanitize(pathOf(request.url))}`);
        request.auditMetadataId = undefined;
        if (config.audit.blockOnFailure) return reply.status(403).type('text/plain').send('Audit failure');
      }
    });

    app.addHook('onSend', async (request, reply, payload) => {
      const detail = request.routeOptions.config.audit;
      if (!request.auditMetadataId || detail === undefined || detail === 'exclude') return payload;
      try {
        logger.info(
          `Sending audit RESPONSE payload for correlationId:${javaUuid(request.context[CORRELATION_ID_HEADER]!)}`,
        );
        await audit.send(auditMessage(request, detail, 'RESPONSE', reply.statusCode));
      } catch (err) {
        auditLog.error({ err }, `Audit failed for ${javaUuid(request.context[CORRELATION_ID_HEADER]!)}`);
        // The Java library re-runs the whole request at this point (see README, known issues).
        if (config.audit.blockOnFailure) {
          reply.status(403).type('text/plain');
          return 'Audit failure';
        }
      }
      return payload;
    });
  }

  // GlobalExceptionHandler.
  app.setErrorHandler<FastifyError | Error>((error, request, reply) => {
    const { status, code, message, log } = mapError(error, header(request.headers['content-type']));
    // Java logs the message only; the stack is kept for the unexpected 500s and the 415 it also traces.
    if (status >= 500 || status === 415) errorLog.error({ err: error }, log);
    else errorLog.error(log);
    return reply.status(status).send({ error: code, message });
  });

  app.setNotFoundHandler((request, reply) => {
    const path = pathOf(request.url);
    const message = `No static resource ${path.replace(/^\//, '')} for request '${path}'.`;
    // NoResourceFoundException, logged at DEBUG so that probes of unknown paths are not errors.
    errorLog.debug(`No resource found for ${sanitize(path.replace(/^\//, ''))}`);
    return reply.status(404).send({ error: 'not_found', message });
  });

  app.get('/', { config: { audit: 'exclude' } }, (_request, reply) =>
    reply.type('text/plain;charset=UTF-8').send('DEPRECATED root endpoint'),
  );
  actuatorRoutes(app, deps.health, deps.metrics);
  subscriptionRoutes(app, deps.subscriptions, deps.eventTypes, logger);
  notificationRoutes(app, config, deps.notifications, deps.subscriptions, deps.documents, deps.eventTypes, logger);
  if (config.mockCallbackEnabled) void app.register(mockCallbackRoutes(deps.secrets, logger));

  return app;

  function auditMessage(
    request: { auditMetadataId?: string; context: RequestContext; headers: Record<string, unknown>; params: unknown },
    detail: AuditDetail,
    eventType: 'REQUEST' | 'RESPONSE',
    responseStatus: number | null,
  ) {
    const userId = header(request.headers.cjscppuid as string | string[] | undefined);
    return buildAuditMessage(
      detail,
      {
        // The library's UUID.fromString(...).toString().
        correlationId: javaUuid(request.context[CORRELATION_ID_HEADER]!)!,
        userId: userId?.trim() ? userId : undefined,
        clientId: request.context.clientId,
        pathParams: (request.params ?? {}) as Record<string, string>,
      },
      request.auditMetadataId!,
      eventType,
      responseStatus,
    );
  }
}

async function resolveCaller(
  auth: AuthConfig,
  deps: AppDependencies,
  authorization: string | undefined,
  method: string,
  url: string,
): Promise<ValidatedCaller> {
  const { tokenValidator, metrics } = deps;
  const unverified = (): ValidatedCaller => ({
    clientId: tokenValidator.unverifiedClientIdForNonEnforcingModesOnly(authorization),
    roles: [],
    verified: false,
  });
  if (auth.mode === 'OFF') return unverified();
  try {
    const caller = await tokenValidator.validate(authorization);
    assertAuthorized(caller);
    metrics.authSuccess.inc();
    return caller;
  } catch (err) {
    if (!(err instanceof TokenValidationError) || auth.mode !== 'OBSERVE') throw err;
    // Records what enforcement would have rejected and lets the request through, with the client id
    // from the unverified token. Logs enough to identify the client, never the token.
    metrics.authObservedFailure.inc({ reason: err.reason });
    const caller = unverified();
    deps.logger.warn(
      `AUTH OBSERVE: would have rejected ${sanitize(method)} ${sanitize(pathOf(url))} reason:${err.reason} unverifiedClientId:${caller.clientId}`,
    );
    return caller;
  }
}

function mapError(
  error: FastifyError | Error,
  contentType: string | undefined,
): { status: number; code: ErrorCode; message: string; log: string } {
  const mediaType = contentType?.split(';')[0]?.trim() || 'application/octet-stream';
  const invalid = (status: number, message: string) =>
    ({ status, code: 'invalid_request', message, log: `Validation failed: ${message}` }) as const;
  if (error instanceof HttpError) {
    return { status: error.statusCode, code: error.errorCode, message: error.message, log: javaLogLine(error) };
  }
  // RestTemplate's HttpClientErrorException keeps the backend's 4xx; a 5xx falls through to 500.
  if (error instanceof HttpStatusError && error.statusCode < 500) {
    return {
      status: error.statusCode,
      code: 'invalid_request',
      message: error.message,
      log: `HttpClientErrorException ${error.message}`,
    };
  }
  const fastifyError = error as FastifyError;
  switch (fastifyError.code) {
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE': {
      const message = `Content-Type '${mediaType}' is not supported`;
      return {
        status: 415,
        code: 'unsupported_media_type',
        message,
        log: `Unsupported media type - HttpMediaTypeNotSupportedException: ${message}`,
      };
    }
    case 'FST_ERR_CTP_EMPTY_JSON_BODY':
      return invalid(400, 'Required request body is missing');
    case 'FST_ERR_CTP_INVALID_JSON_BODY':
      return invalid(400, `JSON parse error: ${fastifyError.message}`);
    // Spring has no limit on a JSON body; Fastify's 1 MiB is kept, as a 413 rather than a 500.
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return invalid(413, 'Request body is too large');
  }
  if (error instanceof SyntaxError && fastifyError.statusCode === 400) {
    return invalid(400, `JSON parse error: ${error.message}`);
  }
  return { status: 500, code: 'internal_error', message: error.message, log: `Exception ${error.message}` };
}

// The GlobalExceptionHandler's log text for each exception it handles.
function javaLogLine(error: HttpError): string {
  switch (error.javaException) {
    case 'EntityNotFoundException':
      return `NotFoundException ${error.message}`;
    case 'ResponseStatusException': {
      // ResponseStatusException.getMessage(): '403 FORBIDDEN "reason"'.
      const name = (STATUS_CODES[error.statusCode] ?? '').toUpperCase().replace(/ /g, '_');
      return `ResponseStatusException: ${error.statusCode} ${name} "${error.message}"`;
    }
    case 'IllegalArgumentException':
      return `IllegalArgumentException: ${error.message}`;
    case 'ValidationException':
      return `Validation failed: ${error.message}`;
    case 'Exception':
      return `Exception ${error.message}`;
  }
}

// Spring only resolves a handler for a body it can read; anything else is a 415 that is never audited.
function hasSupportedBody(method: string, contentType: string | undefined): boolean {
  if (method !== 'POST' && method !== 'PUT') return true;
  return contentType === undefined || /^application\/json\b/i.test(contentType);
}

// Keeps the request text of each top-level number of a JSON object body (see NUMBER_SOURCES). Only
// bodies with such a number are parsed a second time.
function recordNumberSources(body: string, value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
  if (!Object.values(value).some((field) => typeof field === 'number')) return;
  const sources = new Map<object, Map<string, string>>();
  type Reviver = (this: object, key: string, field: unknown, context?: { source?: string }) => unknown;
  const reviver: Reviver = function (key, field, context) {
    if (typeof field === 'number' && context?.source !== undefined) {
      let fields = sources.get(this);
      if (!fields) sources.set(this, (fields = new Map<string, string>()));
      fields.set(key, context.source);
    }
    return field;
  };
  const root = (JSON.parse as (text: string, reviver: Reviver) => object)(body, reviver);
  const fields = sources.get(root);
  if (fields) Object.defineProperty(value, NUMBER_SOURCES, { value: fields });
}

// Strips CR and LF so a request path cannot forge log lines (CWE-117).
function sanitize(value: string): string {
  return value.replace(/[\r\n]/g, ' ');
}

export function pathOf(url: string): string {
  const query = url.indexOf('?');
  return query === -1 ? url : url.slice(0, query);
}

export function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
