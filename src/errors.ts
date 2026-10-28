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
