import { Cron } from 'croner';
import type { Config } from './config.js';
import type { DocumentService } from './modules/documents/service.js';
import { ARTEMIS_PORT, checkBrokerConnectivity } from './platform/audit/audit.js';
import { componentLogger, type Logger } from './platform/logging.js';
import { NOTIFICATIONS_INBOUND_QUEUE, NOTIFICATIONS_OUTBOUND_QUEUE } from './platform/servicebus/queues.js';
import type { ServiceBus } from './platform/servicebus/service-bus.js';

const MS_PER_DAY = 86_400_000;

// The scheduled jobs. The cron expressions have a seconds field, which croner supports. `protect`
// skips a run while the previous one is still going.
export function scheduleJobs(
  config: Config,
  documents: DocumentService,
  serviceBus: ServiceBus,
  logger: Logger,
): Cron[] {
  const job = (name: string, pattern: string, run: (log: Logger) => Promise<void>) => {
    const log = componentLogger(logger, `job.${name}`);
    return new Cron(pattern, { protect: true, name }, async () => {
      try {
        await run(log);
      } catch (err) {
        log.error({ event: 'job.failed', job: name, err });
      }
    });
  };

  return [
    job('document_purge', config.documentPurge.cron, async (log) => {
      const { retentionDays, batchSize } = config.documentPurge;
      const cutoff = new Date(Date.now() - retentionDays * MS_PER_DAY);
      const deleted = await documents.purgeOlderThan(cutoff, batchSize);
      log.info({
        event: 'document.purge.completed',
        deleted,
        retentionDays,
        cutoff,
        remaining: await documents.count(),
      });
    }),
    job('dead_letter_purge', config.deadLetterPurge.cron, async () => {
      const days = config.deadLetterPurge.retentionDays;
      await serviceBus.clearDeadLetterQueue(NOTIFICATIONS_INBOUND_QUEUE, days);
      await serviceBus.clearDeadLetterQueue(NOTIFICATIONS_OUTBOUND_QUEUE, days);
    }),
    job('queue_size', config.queueSizeLogCron, () => serviceBus.logQueueSizes()),
    // Checks the brokers in turn and stops at the first failure.
    job('artemis_connectivity', config.artemisConnectivityCron, async (log) => {
      for (const host of config.audit.hosts) {
        const ok = await checkBrokerConnectivity(host);
        if (!ok) {
          log.error({ event: 'audit.broker.probe_failed', host, port: ARTEMIS_PORT });
          return;
        }
        log.info({ event: 'audit.broker.probe_ok', host, port: ARTEMIS_PORT });
      }
    }),
  ];
}
