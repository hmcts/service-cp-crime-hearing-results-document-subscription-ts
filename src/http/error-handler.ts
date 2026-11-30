import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyInstance } from 'fastify';
import { HttpStatusError } from '../clients/http.js';
import { AuditFailure, HttpError, property, type ErrorCode } from '../errors.js';
import { namedLogger, sanitize, type Logger } from '../logger.js';
import { header, pathOf } from './request.js';

// GlobalExceptionHandler: every error becomes { error, message } with the Java service's status,
// code and log line; an unknown path is NoResourceFoundException's 404.
//
// The response message is generic for a 5xx and for an upstream 4xx, and a malformed JSON body gets
// a fixed message: the details (exception and database messages, Material's response body, the JSON
// parser's message) are logged, not returned. Deliberate difference from Java, whose responses carry
// them (MS05 review, "error responses preserve internal Java details").
export const INTERNAL_ERROR_MESSAGE = 'An unexpected error occurred';
const MALFORMED_JSON_MESSAGE = 'Malformed JSON request body';
export function registerErrorHandlers(app: FastifyInstance, logger: Logger): void {
  const errorLog = namedLogger(logger, 'GlobalExceptionHandler');

  app.setErrorHandler<FastifyError | Error>((error, request, reply) => {
    // Already logged by the audit hook; the write it guarded was rolled back.
    if (error instanceof AuditFailure) return reply.status(403).type('text/plain').send(error.message);
    const { status, code, message, log } = mapError(error, header(request.headers['content-type']));
    const body = { error: code, message: status >= 500 ? INTERNAL_ERROR_MESSAGE : message };
    // Java logs the message only; the stack is kept for the unexpected 500s and the 415 it also traces.
    // The message can carry request text (an invalid path id or X-Correlation-Id), so CR and LF are
    // replaced in the log line.
    if (status >= 500 || status === 415) errorLog.error({ err: error }, sanitize(log));
    else errorLog.error(sanitize(log));
    return reply.status(status).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    const path = pathOf(request.url);
    const message = `No static resource ${path.replace(/^\//, '')} for request '${path}'.`;
    // NoResourceFoundException, logged at DEBUG so that probes of unknown paths are not errors.
    errorLog.debug(`No resource found for ${sanitize(path.replace(/^\//, ''))}`);
    return reply.status(404).send({ error: 'not_found', message });
  });
}

export function mapError(
  error: FastifyError | Error,
  contentType: string | undefined,
): { status: number; code: ErrorCode; message: string; log: string } {
  const mediaType = contentType?.split(';')[0]?.trim() || 'application/octet-stream';
  const invalid = (status: number, message: string, detail = message) =>
    ({ status, code: 'invalid_request', message, log: `Validation failed: ${detail}` }) as const;
  if (error instanceof HttpError) {
    return { status: error.statusCode, code: error.errorCode, message: error.message, log: javaLogLine(error) };
  }
  // RestTemplate's HttpClientErrorException keeps the backend's 4xx; a 5xx falls through to 500. The
  // backend's body is logged only.
  if (error instanceof HttpStatusError && error.statusCode < 500) {
    return {
      status: error.statusCode,
      code: 'invalid_request',
      message: `Upstream request failed: ${error.statusCode} ${STATUS_CODES[error.statusCode] ?? ''}`.trim(),
      log: `HttpClientErrorException ${error.message}`,
    };
  }
  const code = property(error, 'code');
  switch (code) {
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
      return invalid(400, MALFORMED_JSON_MESSAGE, `JSON parse error: ${error.message}`);
    // Spring has no limit on a JSON body; Fastify's 1 MiB is kept, as a 413 rather than a 500.
    case 'FST_ERR_CTP_BODY_TOO_LARGE':
      return invalid(413, 'Request body is too large');
  }
  if (error instanceof SyntaxError && property(error, 'statusCode') === 400) {
    return invalid(400, MALFORMED_JSON_MESSAGE, `JSON parse error: ${error.message}`);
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
