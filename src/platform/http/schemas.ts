import type { Ajv } from 'ajv';
import { Type } from 'typebox';

// Schemas shared by the modules. Fastify validates requests against them with Ajv before a handler
// runs, and serialises responses with them; the TypeScript types come from the same schemas.

// RFC 4122's string form: 8-4-4-4-12 hexadecimal digits, either case.
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Fastify's Ajv options (ajv-formats is added by Fastify). Request values are validated as sent (a
// number is not a string), and `format: uuid` is RFC 4122's string form, in place of ajv-formats'
// rule, which also accepts a `urn:uuid:` prefix.
export const AJV_OPTIONS = {
  customOptions: { coerceTypes: false },
  onCreate: (ajv: Ajv) => void ajv.addFormat('uuid', UUID_PATTERN),
};

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export const Uuid = Type.String({ format: 'uuid' });

// The spec's ErrorResponse: the body of every error this service answers.
export const ErrorResponse = Type.Object({ error: Type.String(), message: Type.String() });
