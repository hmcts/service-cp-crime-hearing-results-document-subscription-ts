import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CORRELATION_ID_HEADER, requestContext, type RequestContext } from '../../context.js';
import type { Logger } from '../../logger.js';
import { header, pathOf } from '../request.js';

// TracingFilter: a correlation id for every request except / and /actuator, taken from
// X-Correlation-Id or generated, put on every log line and outbound call, and echoed back.
export function registerTracing(app: FastifyInstance, logger: Logger): void {
  app.addHook('onRequest', (request, reply, done) => {
    const context: RequestContext = {};
    request.context = context;
    const path = pathOf(request.url);
    if (path !== '/' && !path.startsWith('/actuator')) {
      let correlationId = header(request.headers['x-correlation-id']);
      // An empty header counts as absent (MS05 review). Java keeps it, then the audit library refuses
      // it with 403 and the queue fails it with 400 "Invalid UUID string: ".
      if (correlationId === undefined || correlationId.trim() === '') {
        correlationId = randomUUID();
        logger.info(`No 'X-Correlation-Id' header found. Generated correlationId:${correlationId}`);
      }
      context[CORRELATION_ID_HEADER] = correlationId;
      reply.header(CORRELATION_ID_HEADER, correlationId);
    }
    requestContext.run(context, done);
  });
}

// The request's context. The tracing hook sets it for every request before any other hook reads it,
// so a missing one is a programming error.
export function contextOf(request: FastifyRequest): RequestContext {
  if (request.context === null) throw new Error('Request context read before the tracing hook ran');
  return request.context;
}
