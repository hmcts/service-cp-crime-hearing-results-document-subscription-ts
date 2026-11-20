import { pino, stdTimeFunctions, type DestinationStream, type Logger } from 'pino';
import { requestContext } from './context.js';

export type { Logger };

// JSON lines: ISO-8601 time, the level as a label, the request context (correlationId, clientId),
// and the fields of each call. Every line names what happened in `event` (for example
// `client_subscription.created`); values go in fields, never into a message string.
export function createLogger(level = 'info', destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: null,
      timestamp: stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      mixin: () => ({ ...requestContext.getStore() }),
    },
    destination,
  );
}

// A logger for one part of the service, named in every line's `component` field.
export function componentLogger(parent: Logger, component: string): Logger {
  return parent.child({ component });
}

// Replaces CR and LF in request-supplied text before it is logged (CWE-117). Fields are JSON-escaped
// anyway; this also keeps the text to one line in anything that prints the field on its own.
export function sanitize(value: string): string {
  return value.replace(/[\r\n]/g, ' ');
}
