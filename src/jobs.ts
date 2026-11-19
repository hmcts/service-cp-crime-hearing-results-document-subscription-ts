import { Cron } from 'croner';
import { ARTEMIS_PORT, checkBrokerConnectivity } from './audit/audit.js';
import type { Config } from './config.js';
import { namedLogger, type Logger } from './logger.js';
import type { ServiceBus } from './servicebus/service-bus.js';
import { NOTIFICATIONS_INBOUND_QUEUE, NOTIFICATIONS_OUTBOUND_QUEUE } from './servicebus/queues.js';
import type { DocumentService } from './services/document-service.js';

const MS_PER_DAY = 86_400_000;

// The Java service's @Scheduled jobs. Spring cron expressions have a seconds field, which croner
// supports. `protect` skips a run while the previous one is still going.
export function scheduleJobs(
  config: Config,
  documents: DocumentService,
  serviceBus: ServiceBus,
  logger: Logger,
): Cron[] {
  const job = (name: string, pattern: string, run: (log: Logger) => Promise<void>) => {
    const log = namedLogger(logger, name);
    return new Cron(pattern, { protect: true, name }, async () => {
      try {
        await run(log);
      } catch (err) {
        log.error({ err }, `${name} failed`);
      }
    });
  };

  return [
    job('DocumentPurgeService', config.documentPurge.cron, async (log) => {
      const { retentionDays, batchSize } = config.documentPurge;
      const cutoff = new Date(Date.now() - retentionDays * MS_PER_DAY);
      log.info(
        `DocumentPurge documentCount:${await documents.count()} removing documents older than ${retentionDays} days (cutoff ${cutoff.toISOString()})`,
      );
      await documents.purgeOlderThan(cutoff, batchSize);
      log.info(`DocumentPurge complete documentCount:${await documents.count()}`);
    }),
    job('DeadLetterPurgeService', config.deadLetterPurge.cron, async (log) => {
      const days = config.deadLetterPurge.retentionDays;
      log.info(`DeadLetterPurge starting — removing dead-letter messages older than ${days} days`);
      const inbound = await serviceBus.clearDeadLetterQueue(NOTIFICATIONS_INBOUND_QUEUE, days);
      const outbound = await serviceBus.clearDeadLetterQueue(NOTIFICATIONS_OUTBOUND_QUEUE, days);
      log.info(
        `DeadLetterPurge removed ${inbound} inbound and ${outbound} outbound dead-letter messages older than ${days} days`,
      );
    }),
    job('QueueSizeLogger', config.queueSizeLogCron, () => serviceBus.logQueueSizes()),
    // Checks the brokers in turn and stops at the first failure, as Java's allMatch does.
    job('ArtemisConnectivityChecker', config.artemisConnectivityCron, async (log) => {
      for (const host of config.audit.hosts) {
        if (!(await checkBrokerConnectivity(host))) {
          log.error(`artemis connectivity check host:${host} port:${ARTEMIS_PORT} FAILED`);
          return;
        }
        log.info(`artemis connectivity check host:${host} port:${ARTEMIS_PORT} OK`);
      }
      const [primaryHost, secondaryHost] = config.audit.hosts;
      log.info(`artemis connectivity check successful primaryHost:${primaryHost} secondaryHost:${secondaryHost}`);
    }),
  ];
}
