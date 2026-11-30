import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { buildAuditMessage, type AuditDetail, type AuditSender } from '../../audit/audit.js';
import type { AuditConfig } from '../../config.js';
import { CORRELATION_ID_HEADER } from '../../context.js';
import { AuditFailure } from '../../errors.js';
import { namedLogger, sanitize, type Logger } from '../../logger.js';
import { javaUuid } from '../../uuid.js';
import { header, pathOf } from '../request.js';
import { contextOf } from './tracing.js';

// AuditFilter: a REQUEST message before the handler runs and a RESPONSE message before the
// response is written.
//
// With AUDIT_BLOCK_ON_FAILURE=true a write sends its RESPONSE message before its transaction commits
// (request.auditBeforeCommit), so a failed message rolls the write back and the 403 never answers a
// committed write. Deliberate difference from Java, whose library sends the RESPONSE message after
// the handler has committed and then replaces the response with 403 (MS05 review, finding F01).
export function registerAudit(app: FastifyInstance, audit: AuditSender, config: AuditConfig, logger: Logger): void {
  const auditLog = namedLogger(logger, 'AuditFilter');

  app.addHook('onRequest', async (request, reply) => {
    if (request.is404 || !hasSupportedBody(request.method, request.headers['content-type'])) return;
    const detail = request.routeOptions.config.audit;
    if (detail === 'exclude') return;
    // The reason is logged; the client gets it only when it is about the request (Java returns the
    // library's internal reasons too, such as "No @AuditDetail annotation on handler").
    const block = (reason: string, response = 'Audit failure') => {
      auditLog.error(`Audit blocked request ${request.method} ${sanitize(pathOf(request.url))}: ${reason}`);
      return reply.status(403).type('text/plain').send(response);
    };
    if (detail === undefined) return block('No @AuditDetail annotation on handler');
    const correlationHeader = contextOf(request)[CORRELATION_ID_HEADER];
    if (!correlationHeader?.trim()) return block('Failed to find correlationId in header or MDC');
    // The library logs and sends UUID.fromString(header).toString().
    const correlationId = javaUuid(correlationHeader);
    if (correlationId === undefined) {
      const reason = `${CORRELATION_ID_HEADER} is not a valid UUID`;
      return block(reason, reason);
    }

    request.auditMetadataId = randomUUID();
    try {
      logger.info(`Sending audit REQUEST payload for correlationId:${correlationId}`);
      await audit.send(auditMessage(request, detail, 'REQUEST', null));
    } catch (err) {
      auditLog.error({ err }, `Audit failed for ${correlationId} ${sanitize(pathOf(request.url))}`);
      request.auditMetadataId = undefined;
      if (config.blockOnFailure) return reply.status(403).type('text/plain').send('Audit failure');
      return;
    }
    if (config.blockOnFailure) {
      request.auditBeforeCommit = async (status) => {
        if (!(await sendResponse(request, detail, status))) throw new AuditFailure();
        request.auditResponseStatus = status;
      };
    }
  });

  // Sends the RESPONSE message; false (logged) if it could not be sent.
  async function sendResponse(request: FastifyRequest, detail: AuditDetail, status: number): Promise<boolean> {
    const correlationId = javaUuid(contextOf(request)[CORRELATION_ID_HEADER]!);
    try {
      logger.info(`Sending audit RESPONSE payload for correlationId:${correlationId}`);
      await audit.send(auditMessage(request, detail, 'RESPONSE', status));
      return true;
    } catch (err) {
      auditLog.error({ err }, `Audit failed for ${correlationId}`);
      return false;
    }
  }

  app.addHook('onSend', async (request, reply, payload) => {
    const detail = request.routeOptions.config.audit;
    if (!request.auditMetadataId || detail === undefined || detail === 'exclude') return payload;
    // Sent before the commit. If the response is not the one announced (the commit or a later step
    // failed, so nothing was written), the RESPONSE message below records the actual status.
    if (request.auditResponseStatus === reply.statusCode) return payload;
    // Nothing was committed by the time this can refuse a response: a write that commits has sent its
    // RESPONSE message before the commit.
    if (!(await sendResponse(request, detail, reply.statusCode)) && config.blockOnFailure) {
      reply.status(403).type('text/plain');
      return 'Audit failure';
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
  return buildAuditMessage(
    detail,
    {
      // The library's UUID.fromString(...).toString().
      correlationId: javaUuid(contextOf(request)[CORRELATION_ID_HEADER]!)!,
      userId: userId?.trim() ? userId : undefined,
      clientId: contextOf(request).clientId,
      pathParams: stringFields(request.params),
    },
    request.auditMetadataId!,
    eventType,
    responseStatus,
  );
}

// Spring only resolves a handler for a body it can read; anything else is a 415 that is never audited.
function hasSupportedBody(method: string, contentType: string | undefined): boolean {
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
