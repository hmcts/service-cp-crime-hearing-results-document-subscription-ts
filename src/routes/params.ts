import { badRequest } from '../errors.js';
import { UUID_PATTERN } from '../validation.js';

// Spring converts @PathVariable and @RequestHeader UUIDs before calling the controller and answers
// 400 with this message when it cannot.
export function uuidArgument(name: string, value: string | undefined): string {
  if (value === undefined || !UUID_PATTERN.test(value)) {
    throw badRequest(
      `Method parameter '${name}': Failed to convert value of type 'java.lang.String' to required type 'java.util.UUID'; Invalid UUID string: ${value}`,
    );
  }
  return value.toLowerCase();
}

// The optional X-Correlation-Id header parameter declared by the spec.
export function correlationIdArgument(value: string | string[] | undefined): void {
  const text = Array.isArray(value) ? value[0] : value;
  if (text !== undefined) uuidArgument('X-Correlation-Id', text);
}
