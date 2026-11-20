import { pino } from 'pino';
import { bootstrap } from './bootstrap.js';
import { loadConfig } from './config.js';
import { componentLogger, createLogger } from './platform/logging.js';
import { runService } from './signals.js';

// The entry point: configuration, logger, the service (bootstrap.ts), then start-up and the
// signal handlers (signals.ts).

const config = loadConfig();
// Asynchronous stdout writes, flushed on exit.
const destination = pino.destination({ sync: false });
const logger = createLogger(config.logLevel, destination);

await runService(bootstrap(config, logger), {
  log: componentLogger(logger, 'service'),
  flush: () => destination.flushSync(),
});
