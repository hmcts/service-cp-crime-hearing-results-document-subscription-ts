import { badRequest } from '../errors.js';
import { parseJavaUuid } from '../uuid.js';

// Spring converts @PathVariable and @RequestHeader UUIDs with UUID.fromString before calling the
// controller, and answers 400 when it cannot. Java's message names its parameter and conversion types
// ("Failed to convert value of type 'java.lang.String' to required type 'java.util.UUID'; ..."); this
// one names the parameter only (MS05 review).
export function uuidArgument(name: string, value: string | undefined): string {
  const result = parseJavaUuid(value ?? '');
  if ('error' in result) {
    throw badRequest(`${name} must be a UUID`);
  }
  return result.uuid;
}

// The optional X-Correlation-Id header parameter declared by the spec. Spring converts an empty
// value to null, which the optional parameter accepts.
export function correlationIdArgument(value: string | string[] | undefined): void {
  const text = Array.isArray(value) ? value[0] : value;
  if (text !== undefined && text.trim() !== '') uuidArgument('X-Correlation-Id', text.trim());
}
