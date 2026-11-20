import type { FastifyError, FastifyInstance } from 'fastify';
import { AppError, INTERNAL_ERROR_MESSAGE, InternalError, property } from '../errors.js';
import { componentLogger, sanitize, type Logger } from '../logging.js';
import { pathOf } from './request.js';

export interface ErrorBody {
  error: string;
  message: string;
}

// Fastify's own 4xx errors (body parsing, content type, size limit) by status.
const CODE_BY_STATUS: Record<number, string> = {
  400: 'invalid_request',
  404: 'not_found',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
};

// Every error is answered with { error, message }. A 4xx carries the reason; a 5xx carries a
// constant message, and its detail goes to the log only.
export function registerErrorHandlers(app: FastifyInstance, logger: Logger): void {
  const log = componentLogger(logger, 'http');

  app.setErrorHandler<FastifyError | Error>((error, request, reply) => {
    const { statusCode, body } = toResponse(error);
    const fields = { method: request.method, path: sanitize(pathOf(request.url)), statusCode, code: body.error };
    if (statusCode >= 500) {
      log.error({ event: 'http.request.failed', ...fields, err: error });
    } else {
      log.warn({ event: 'http.request.rejected', ...fields, reason: sanitize(body.message) });
    }
    return reply.status(statusCode).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    log.debug({ event: 'http.route.not_found', method: request.method, path: sanitize(pathOf(request.url)) });
    return reply.status(404).send({ error: 'not_found', message: 'Route not found' });
  });
}

export function toResponse(error: FastifyError | Error): { statusCode: number; body: ErrorBody } {
  // An AppError's message is written for the client (a 502's names no backend detail), except a
  // 500's, which is for the log.
  if (error instanceof AppError && !(error instanceof InternalError)) {
    return { statusCode: error.statusCode, body: { error: error.code, message: error.message } };
  }
  // Schema validation and Fastify's request errors (unreadable JSON, empty body, unsupported content
  // type, body too large) are 4xx with a message about the request.
  const statusCode = property(error, 'statusCode');
  if (property(error, 'validation') !== undefined) {
    return { statusCode: 400, body: { error: 'invalid_request', message: error.message } };
  }
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
    return { statusCode, body: { error: CODE_BY_STATUS[statusCode] ?? 'invalid_request', message: error.message } };
  }
  return { statusCode: 500, body: { error: 'internal_error', message: INTERNAL_ERROR_MESSAGE } };
}
