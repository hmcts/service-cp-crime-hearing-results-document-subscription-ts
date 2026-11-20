import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CORRELATION_ID_HEADER, requestContext, type RequestContext } from '../context.js';
import { BadRequestError } from '../errors.js';
import { componentLogger, type Logger } from '../logging.js';
import { header, pathOf } from './request.js';
import { isUuid } from './schemas.js';

// A correlation id for every request except / and /actuator: X-Correlation-Id if the caller sent
// one, otherwise a new one. It is put on every log line, outbound call and queue message, and
// echoed back. The header is checked here, before the auth and audit hooks use it, so the context
// only ever holds a canonical lower-case UUID: a value that is not a UUID is a 400 (answered with a
// new id), and an empty one counts as absent.
export function registerTracing(app: FastifyInstance, logger: Logger): void {
  const log = componentLogger(logger, 'tracing');
  app.addHook('onRequest', (request, reply, done) => {
    const context: RequestContext = {};
    request.context = context;
    const path = pathOf(request.url);
    if (path === '/' || path.startsWith('/actuator')) {
      requestContext.run(context, done);
      return;
    }
    const received = header(request.headers['x-correlation-id'])?.trim();
    const valid = received !== undefined && isUuid(received);
    context.correlationId = valid ? received.toLowerCase() : randomUUID();
    reply.header(CORRELATION_ID_HEADER, context.correlationId);
    requestContext.run(context, () => {
      if (!valid) log.debug({ event: 'correlation_id.generated', received: received ? 'invalid' : 'absent' });
      done(received && !valid ? new BadRequestError(`${CORRELATION_ID_HEADER} must be a UUID`) : undefined);
    });
  });
}

// The request's context. The tracing hook sets it for every request before any other hook reads it,
// so a missing one is a programming error.
export function contextOf(request: FastifyRequest): RequestContext {
  if (request.context === null) throw new Error('Request context read before the tracing hook ran');
  return request.context;
}
