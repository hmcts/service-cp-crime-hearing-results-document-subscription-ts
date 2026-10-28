// The Java GlobalExceptionHandler maps exceptions to { error, message } bodies with these codes.
export type ErrorCode =
  'not_found' | 'invalid_request' | 'unsupported_media_type' | 'internal_error' | 'gateway_timeout';

// An error that carries the HTTP status and error code the API should respond with.
//
// The Java service picks the error code by exception type rather than by status, and the port keeps
// that: EntityNotFoundException gives 404 "not_found", but a ResponseStatusException(404) gives
// 404 "invalid_request". Hence separate helpers for the two.
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly errorCode: ErrorCode = 'invalid_request',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'HttpError';
  }
}

// EntityNotFoundException.
export const notFound = (message: string) => new HttpError(404, message, 'not_found');
// ResponseStatusException and IllegalArgumentException.
export const statusError = (statusCode: number, message: string) => new HttpError(statusCode, message);
export const badRequest = (message: string) => new HttpError(400, message);
