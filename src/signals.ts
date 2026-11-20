import type { Service } from './bootstrap.js';
import type { Logger } from './platform/logging.js';

// The process side of running the service: graceful shutdown on SIGTERM and SIGINT, a logged exit
// on an uncaught error, and the exit code.

export interface ServiceProcess {
  once(event: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
  on(event: 'uncaughtException' | 'unhandledRejection', listener: (err: unknown) => void): unknown;
  exit(code: number): void;
}

export interface RunOptions {
  log: Logger;
  // Writes out buffered log lines before the process exits.
  flush: () => void;
  process?: ServiceProcess;
}

// Installs the handlers, then starts the service. Resolves once start-up has finished or failed.
export async function runService(service: Service, options: RunOptions): Promise<void> {
  const { log, flush } = options;
  const proc = options.process ?? process;

  let exiting = false;
  const exit = async (code: number) => {
    if (exiting) return;
    exiting = true;
    const failed = await service.close();
    if (failed.length > 0) log.error({ event: 'service.shutdown_incomplete', failed });
    try {
      flush();
    } catch {
      // Nothing buffered yet, or stdout already closed.
    }
    // A clean stop whose cleanup failed still exits non-zero, so the failure is visible to the platform.
    proc.exit(failed.length > 0 && code === 0 ? 1 : code);
  };

  // Graceful shutdown: stop accepting connections and let in-flight requests finish.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    proc.once(signal, () => {
      log.info({ event: 'service.stopping', signal });
      service.stop().then(
        () => void exit(0),
        (err: unknown) => {
          log.error({ event: 'service.stop_failed', err });
          void exit(1);
        },
      );
    });
  }

  // Logs are buffered, so record the error and flush before the process dies.
  for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
    proc.on(event, (err: unknown) => {
      log.fatal({ event: `process.${event}`, err });
      void exit(1);
    });
  }

  try {
    await service.start();
  } catch (err) {
    log.fatal({ event: 'service.start_failed', err });
    await exit(1);
  }
}
