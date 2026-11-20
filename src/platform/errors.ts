// Errors that carry the HTTP status and error code a request is answered with. The body is always
// { error: code, message } (the spec's ErrorResponse).
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class BadRequestError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(400, 'invalid_request', message, options);
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(403, 'forbidden', message, options);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(404, 'not_found', message, options);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(409, 'conflict', message, options);
  }
}

// An unexpected failure. The message is logged; the client gets INTERNAL_ERROR_MESSAGE.
export class InternalError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(500, 'internal_error', message, options);
  }
}

export class NotImplementedError extends AppError {
  constructor(message = 'Not implemented') {
    super(501, 'not_implemented', message);
  }
}

// A service this one depends on (Material) failed or answered unexpectedly. The client gets this
// service's message, never the backend's.
export class BadGatewayError extends AppError {
  constructor(message: string, options?: ErrorOptions) {
    super(502, 'bad_gateway', message, options);
  }
}

export const INTERNAL_ERROR_MESSAGE = 'Internal server error';

// A queue message that can never be processed, whatever the number of tries (see retry.ts).
export class PermanentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PermanentError';
  }
}

// A named property of a thrown value or SDK error object, which may be anything.
export function property(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const result: unknown = Reflect.get(value, name);
  return result;
}

export function messageOf(err: unknown): string | undefined {
  const message = property(err, 'message');
  return typeof message === 'string' ? message : undefined;
}
