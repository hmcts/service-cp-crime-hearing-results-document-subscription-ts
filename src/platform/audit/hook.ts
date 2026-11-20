import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuditConfig } from '../../config.js';
import { ForbiddenError } from '../errors.js';
import { header, pathOf } from '../http/request.js';
import { contextOf } from '../http/tracing.js';
import { componentLogger, sanitize, type Logger } from '../logging.js';
import { buildAuditMessage, type AuditDetail, type AuditSender } from './audit.js';

const AUDIT_FAILURE = 'Audit failure';

// A REQUEST audit message before the handler runs and a RESPONSE message before the response is
// written, for every route whose config names an audit event.
export function registerAudit(app: FastifyInstance, audit: AuditSender, config: AuditConfig, logger: Logger): void {
  const log = componentLogger(logger, 'audit');

  app.addHook('onRequest', async (request) => {
    if (request.is404 || !hasJsonBody(request.method, request.headers['content-type'])) return;
    const detail = request.routeOptions.config.audit;
    if (detail === 'exclude') return;
    // Auditing is on, so every route must say what it audits; one that does not is refused.
    if (detail === undefined) {
      log.error({ event: 'audit.route_not_configured', method: request.method, path: sanitize(pathOf(request.url)) });
      throw new ForbiddenError('This route is not configured for auditing');
    }
    request.auditMetadataId = randomUUID();
    try {
      await audit.send(auditMessage(request, detail, 'REQUEST', null));
    } catch (err) {
      log.error({ event: 'audit.send_failed', phase: 'REQUEST', auditEvent: detail.eventName, err });
      request.auditMetadataId = undefined;
      if (config.blockOnFailure) throw new ForbiddenError(AUDIT_FAILURE);
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const detail = request.routeOptions.config.audit;
    if (!request.auditMetadataId || detail === undefined || detail === 'exclude') return payload;
    try {
      await audit.send(auditMessage(request, detail, 'RESPONSE', reply.statusCode));
    } catch (err) {
      log.error({ event: 'audit.send_failed', phase: 'RESPONSE', auditEvent: detail.eventName, err });
      if (config.blockOnFailure) {
        reply.status(403).type('application/json');
        return JSON.stringify({ error: 'forbidden', message: AUDIT_FAILURE });
      }
    }
    return payload;
  });
}

function auditMessage(
  request: FastifyRequest,
  detail: AuditDetail,
  eventType: 'REQUEST' | 'RESPONSE',
  responseStatus: number | null,
) {
  const userId = header(request.headers.cjscppuid);
  const context = contextOf(request);
  return buildAuditMessage(
    detail,
    {
      // Set and checked by the tracing hook for every audited path.
      correlationId: context.correlationId!,
      userId: userId?.trim() ? userId : undefined,
      clientId: context.clientId,
      pathParams: stringFields(request.params),
    },
    request.auditMetadataId!,
    eventType,
    responseStatus,
  );
}

// Only requests with a JSON body (or none) are audited. A POST or PUT with any other content type is
// refused (415, or 400 from the schema for text/plain) without reaching its handler.
function hasJsonBody(method: string, contentType: string | undefined): boolean {
  if (method !== 'POST' && method !== 'PUT') return true;
  return contentType === undefined || /^application\/json\b/i.test(contentType);
}

// The route's path parameters. Fastify parses every one as a string; anything else is skipped.
function stringFields(params: unknown): Record<string, string> {
  if (typeof params !== 'object' || params === null) return {};
  return Object.fromEntries(
    Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}
