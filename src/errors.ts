// The Java GlobalExceptionHandler maps exceptions to { error, message } bodies with these codes.
export type ErrorCode =
  'not_found' | 'invalid_request' | 'unsupported_media_type' | 'internal_error' | 'gateway_timeout';

// An error that carries the HTTP status and error code the API should respond with.
//
// The Java service picks the error code by exception type rather than by status, and the port keeps
// that: EntityNotFoundException gives 404 "not_found", but a ResponseStatusException(404) gives
// 404 "invalid_request". Hence separate helpers for the two.
// The Java exception an error stands for. The GlobalExceptionHandler logs each kind with its own
// text, which the KQL dashboards count (for example 'ResponseStatusException').
export type JavaException =
  | 'EntityNotFoundException'
  | 'ResponseStatusException'
  | 'IllegalArgumentException'
  | 'ValidationException'
  | 'Exception';

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly errorCode: ErrorCode = 'invalid_request',
    readonly javaException: JavaException = 'ValidationException',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'HttpError';
  }
}

// EntityNotFoundException.
export const notFound = (message: string) => new HttpError(404, message, 'not_found', 'EntityNotFoundException');
// ResponseStatusException.
export const statusError = (statusCode: number, message: string) =>
  new HttpError(statusCode, message, 'invalid_request', 'ResponseStatusException');
// IllegalArgumentException.
export const illegalArgument = (message: string) =>
  new HttpError(400, message, 'invalid_request', 'IllegalArgumentException');
// Bean Validation, an unreadable body or a path parameter that does not convert.
export const badRequest = (message: string) => new HttpError(400, message);

// A blocking audit message failed before a write committed (AUDIT_BLOCK_ON_FAILURE=true): the write
// is rolled back and the client gets the audit library's 403 text/plain "Audit failure".
export class AuditFailure extends Error {
  constructor(options?: ErrorOptions) {
    super('Audit failure', options);
    this.name = 'AuditFailure';
  }
}

// A named property of a thrown value or SDK error object, which may be anything; undefined when the
// value is not an object or has no such property.
export function property(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const result: unknown = Reflect.get(value, name);
  return result;
}

// The message of a thrown value, as `(err as Error).message` would read it.
export function messageOf(err: unknown): string | undefined {
  const message = property(err, 'message');
  return typeof message === 'string' ? message : undefined;
}
