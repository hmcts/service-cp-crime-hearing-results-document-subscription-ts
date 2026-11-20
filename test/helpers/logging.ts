import { Writable } from 'node:stream';
import { createLogger, type Logger } from '../../src/platform/logging.js';

// One silent logger shared by every test that does not look at the logs.
const SILENT = createLogger('silent');

export function silentLogger(): Logger {
  return SILENT;
}

// A logger whose JSON lines are kept for assertions.
export function capturingLogger(): { logger: Logger; lines: () => Record<string, unknown>[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return {
    logger: createLogger('debug', stream),
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}
