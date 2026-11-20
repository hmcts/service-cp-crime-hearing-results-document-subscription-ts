import { DefaultAzureCredential } from '@azure/identity';
import {
  ServiceBusAdministrationClient,
  ServiceBusClient,
  type ServiceBusReceivedMessage,
  type ServiceBusReceiver,
  type ServiceBusSender,
} from '@azure/service-bus';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ServiceBusConfig } from '../../config.js';
import { requestContext } from '../context.js';
import { messageOf } from '../errors.js';
import { HttpStatusError } from '../http/client.js';
import type { Logger } from '../logging.js';
import {
  processWithRetry,
  queueCorrelationId,
  QUEUE_NAMES,
  retryDelayMs,
  type QueueSender,
  type WrappedMessage,
} from './queues.js';

// Sending, processing with retries, queue creation, the dead-letter purge and the queue sizes.

export type MessageHandler = (queueName: string, targetUrl: string | null, message: string) => Promise<void>;

// How long start-up waits for the namespace to answer, and how often it asks.
const READY_TIMEOUT_MS = 120_000;
const READY_POLL_MS = 1_000;
// The dead-letter purge's receive timeout, and how many empty receives mean the queue is drained.
const DLQ_RECEIVE_TIMEOUT_MS = 5_000;
const DLQ_MAX_EMPTY_RECEIVES = 3;
// Queue options: messages expire after an hour and are delivered once.
const QUEUE_MESSAGE_TTL = 'PT1H';
const QUEUE_MAX_DELIVERY_COUNT = 1;
const MS_PER_DAY = 86_400_000;

export class ServiceBus implements QueueSender {
  private readonly client: ServiceBusClient;
  private readonly admin: ServiceBusAdministrationClient;
  // One sender per queue, reused.
  private readonly senders = new Map<string, ServiceBusSender>();
  private readonly receivers: ServiceBusReceiver[] = [];

  constructor(
    private readonly config: ServiceBusConfig,
    managedIdentityClientId: string,
    private readonly log: Logger,
    // For tests: clients to use instead of ones built from the configuration.
    clients?: { client: ServiceBusClient; admin: ServiceBusAdministrationClient },
  ) {
    // An https URL means Azure with a managed identity (and the same namespace for
    // administration); anything else is a connection string (the emulator's, locally).
    if (clients) {
      this.client = clients.client;
      this.admin = clients.admin;
    } else if (config.connectionString.includes('https')) {
      const namespace = new URL(config.connectionString).host;
      const credential = new DefaultAzureCredential({ managedIdentityClientId });
      this.client = new ServiceBusClient(namespace, credential);
      this.admin = new ServiceBusAdministrationClient(namespace, credential);
    } else {
      this.client = new ServiceBusClient(config.connectionString);
      this.admin = new ServiceBusAdministrationClient(config.adminConnectionString);
    }
  }

  async queueMessage(
    queueName: string,
    targetUrl: string | null,
    message: string,
    failureCount: number,
  ): Promise<void> {
    const wrapped: WrappedMessage = {
      correlationId: queueCorrelationId(),
      failureCount,
      targetUrl,
      message,
    };
    const nextTryTime = new Date(Date.now() + retryDelayMs(this.config.retryDelaysMs, failureCount));
    // A Buffer body goes out as an AMQP data section, which is what the Java SDK sends and reads.
    await this.sender(queueName).sendMessages({
      body: Buffer.from(JSON.stringify(wrapped), 'utf8'),
      scheduledEnqueueTimeUtc: nextTryTime,
    });
    this.log.info({ event: 'servicebus.message.sent', queue: queueName, failureCount, nextTryTime });
  }

  // Waits for the namespace, creates the queues and starts one processor per queue. Failures are
  // logged rather than thrown, so the HTTP API still starts.
  async start(handler: MessageHandler): Promise<void> {
    if (!this.config.autoStartProcessors) {
      this.log.info({ event: 'servicebus.start.skipped', reason: 'AZURE_SERVICE_BUS_AUTO_START_PROCESSORS=false' });
      return;
    }
    try {
      await this.waitUntilReady();
      for (const queueName of QUEUE_NAMES) {
        await this.createQueue(queueName);
        this.startProcessor(queueName, handler);
      }
    } catch (err) {
      this.log.error({ event: 'servicebus.start.failed', err });
    }
  }

  // Deletes dead-lettered messages older than the retention; leaves newer ones in place.
  async clearDeadLetterQueue(queueName: string, olderThanDays: number): Promise<number> {
    const cutoff = Date.now() - olderThanDays * MS_PER_DAY;
    const receiver = this.client.createReceiver(queueName, { subQueueType: 'deadLetter', receiveMode: 'peekLock' });
    const skipped = new Set<string>();
    let count = 0;
    try {
      for (let message = await nextMessage(receiver); message; message = await nextMessage(receiver)) {
        const sequenceNumber = String(message.sequenceNumber);
        if (skipped.has(sequenceNumber)) {
          await receiver.abandonMessage(message);
          break;
        }
        if ((message.enqueuedTimeUtc?.getTime() ?? Date.now()) < cutoff) {
          this.log.info({
            event: 'servicebus.dead_letter.purged',
            queue: queueName,
            messageId: String(message.messageId),
            enqueuedAt: message.enqueuedTimeUtc,
          });
          await receiver.completeMessage(message);
          count += 1;
        } else {
          await receiver.abandonMessage(message);
          skipped.add(sequenceNumber);
        }
      }
    } finally {
      await receiver.close();
    }
    this.log.info({ event: 'servicebus.dead_letter.purge_completed', queue: queueName, count, olderThanDays });
    return count;
  }

  async logQueueSizes(): Promise<void> {
    for (const queueName of QUEUE_NAMES) {
      const props = await this.admin.getQueueRuntimeProperties(queueName);
      this.log.info({
        event: 'servicebus.queue.size',
        queue: queueName,
        activeMessages: props.activeMessageCount,
        scheduledMessages: props.scheduledMessageCount,
        deadLetterMessages: props.deadLetterMessageCount,
      });
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.receivers.map((receiver) => receiver.close()));
    await Promise.allSettled([...this.senders.values()].map((sender) => sender.close()));
    await this.client.close();
  }

  private sender(queueName: string): ServiceBusSender {
    let sender = this.senders.get(queueName);
    if (!sender) {
      sender = this.client.createSender(queueName);
      this.senders.set(queueName, sender);
    }
    return sender;
  }

  private async waitUntilReady(): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    for (;;) {
      try {
        const queues: string[] = [];
        for await (const queue of this.admin.listQueues()) queues.push(queue.name);
        this.log.info({ event: 'servicebus.ready', queues });
        return;
      } catch (err) {
        this.log.info({ event: 'servicebus.not_ready', reason: messageOf(err) });
        if (Date.now() > deadline) throw err;
        await sleep(READY_POLL_MS);
      }
    }
  }

  private async createQueue(queueName: string): Promise<void> {
    if (await this.admin.queueExists(queueName)) return;
    this.log.info({ event: 'servicebus.queue.created', queue: queueName });
    // A failed attempt is re-queued as a new message, so the broker never redelivers: one delivery,
    // then dead-letter.
    await this.admin.createQueue(queueName, {
      defaultMessageTimeToLive: QUEUE_MESSAGE_TTL,
      maxDeliveryCount: QUEUE_MAX_DELIVERY_COUNT,
    });
  }

  private startProcessor(queueName: string, handler: MessageHandler): void {
    this.log.info({ event: 'servicebus.processor.started', queue: queueName });
    // Raw bytes, parsed below: by default the SDK runs JSON.parse on a data section itself.
    const receiver = this.client.createReceiver(queueName, { skipParsingBodyAsJson: true });
    receiver.subscribe(
      {
        processMessage: (message) => this.process(queueName, message, handler),
        processError: (args) => {
          this.log.error({ event: 'servicebus.processor.error', queue: queueName, err: args.error });
          return Promise.resolve();
        },
      },
      { autoCompleteMessages: true, maxConcurrentCalls: 1 },
    );
    this.receivers.push(receiver);
  }

  private async process(
    queueName: string,
    received: ServiceBusReceivedMessage,
    handler: MessageHandler,
  ): Promise<void> {
    // Cast kept: the envelope is written by this service or the Java one (queues.ts).
    const wrapped = JSON.parse(bodyText(received.body)) as WrappedMessage;
    await requestContext.run({ correlationId: wrapped.correlationId }, () =>
      processWithRetry(queueName, wrapped, handler, {
        maxTries: this.config.maxTries,
        requeue: this,
        onError: (err, { failureCount, retryable, final }) => {
          const fields = {
            queue: queueName,
            failureCount,
            maxTries: this.config.maxTries,
            retryable,
            ...(err instanceof HttpStatusError && { statusCode: err.statusCode }),
          };
          // A retryable failure that will be tried again is a warning; Material's 404 (no document
          // yet) is the usual one.
          if (!final) this.log.warn({ event: 'servicebus.message.failed', ...fields, reason: messageOf(err) });
          else {
            this.log.error({
              event: 'servicebus.message.dead_lettered',
              ...fields,
              cause: retryable ? 'max_tries' : 'permanent',
              err,
            });
          }
        },
      }),
    );
  }
}

async function nextMessage(receiver: ServiceBusReceiver): Promise<ServiceBusReceivedMessage | undefined> {
  // The first receive often times out while the link is still attaching, so one empty result does
  // not mean the queue is drained.
  for (let attempt = 0; attempt < DLQ_MAX_EMPTY_RECEIVES; attempt++) {
    const [message] = await receiver.receiveMessages(1, { maxWaitTimeInMs: DLQ_RECEIVE_TIMEOUT_MS });
    if (message) return message;
  }
  return undefined;
}

function bodyText(body: unknown): string {
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  return typeof body === 'string' ? body : JSON.stringify(body);
}
