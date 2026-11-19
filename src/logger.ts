import { pino, type DestinationStream, type Logger } from 'pino';
import { requestContext } from './context.js';

export type { Logger };

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

// Matches logback's "yyyy-MM-dd HH:mm:ss.SSS" so existing log queries keep working.
function timestamp(): string {
  const d = new Date();
  return (
    `,"timestamp":"${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}"`
  );
}

// JSON log lines with the same field names the logstash encoder produced:
// timestamp, level (upper case), logger_name, message, plus the MDC fields.
export function createLogger(level = 'info', destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: null,
      messageKey: 'message',
      timestamp,
      formatters: {
        level: (label) => ({ level: label.toUpperCase() }),
      },
      mixin: () => ({ ...requestContext.getStore() }),
    },
    destination,
  );
}

// Replaces CR and LF with spaces in a request-supplied value before it is put into a log message, so
// that the message cannot read as more than one line (CWE-117). The JSON lines escape both anyway;
// this keeps a forged line out of anything that prints the message text. A value without CR or LF,
// such as any valid id, is logged unchanged.
export function sanitize(value: string): string {
  return value.replace(/[\r\n]/g, ' ');
}

export function namedLogger(parent: Logger, name: string): Logger {
  return parent.child({ logger_name: name });
}
