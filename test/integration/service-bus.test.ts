import { ServiceBusAdministrationClient, ServiceBusClient, type ServiceBusReceivedMessage } from '@azure/service-bus';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpStatusError } from '../../src/platform/http/client.js';
import { currentCorrelationId, requestContext } from '../../src/platform/context.js';
import {
  NOTIFICATIONS_INBOUND_QUEUE,
  NOTIFICATIONS_OUTBOUND_QUEUE,
  QUEUE_NAMES,
} from '../../src/platform/servicebus/queues.js';
import { ServiceBus } from '../../src/platform/servicebus/service-bus.js';
import { canRun } from '../helpers/integration.js';
import { capturingLogger } from '../helpers/logging.js';

// Runs against the Service Bus emulator (stack/up.sh) when TEST_SERVICE_BUS is set. It uses the
// service's own queues, so no service may be running against the emulator at the same time. The
// emulator sometimes stalls for about 30 s, hence the long timeouts.
const ENABLED = Boolean(process.env.TEST_SERVICE_BUS);
const CONNECTION =
  'Endpoint=sb://localhost;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;';
const ADMIN_CONNECTION =
  'Endpoint=sb://localhost:5300;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;';
const TIMEOUT_MS = 120_000;

async function until(condition: () => boolean | Promise<boolean>, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(!canRun('service-bus', ENABLED))('Service Bus', { timeout: TIMEOUT_MS }, () => {
  const { logger, lines } = capturingLogger();
  const raw = new ServiceBusClient(CONNECTION);
  const calls: { queueName: string; targetUrl: string | null; message: string; correlationId?: string }[] = [];
  let serviceBus: ServiceBus;

  const purge = async () => {
    for (const queue of QUEUE_NAMES) {
      for (const subQueueType of [undefined, 'deadLetter'] as const) {
        const receiver = raw.createReceiver(queue, { receiveMode: 'receiveAndDelete', subQueueType });
        while ((await receiver.receiveMessages(100, { maxWaitTimeInMs: 1000 })).length > 0);
        await receiver.close();
      }
    }
  };

  beforeAll(async () => {
    // The first test reads a message back before any processor runs, so the queues must exist
    // before start() would create them; same settings as start().
    const admin = new ServiceBusAdministrationClient(ADMIN_CONNECTION);
    for (const queue of QUEUE_NAMES) {
      if (!(await admin.queueExists(queue))) {
        await admin.createQueue(queue, { defaultMessageTimeToLive: 'PT1H', maxDeliveryCount: 1 });
      }
    }
    await purge();
    serviceBus = new ServiceBus(
      {
        connectionString: CONNECTION,
        adminConnectionString: ADMIN_CONNECTION,
        retryDelaysMs: [0],
        maxTries: 3,
        autoStartProcessors: true,
      },
      '',
      logger,
    );
  }, TIMEOUT_MS);

  afterAll(async () => {
    await serviceBus.close();
    await purge();
    await raw.close();
  }, TIMEOUT_MS);

  it('sends the envelope the Java service reads, as a data section, scheduled by retry delay', async () => {
    // Before the processors start, so the message can be read back as sent.
    const probe = new ServiceBus(
      {
        connectionString: CONNECTION,
        adminConnectionString: ADMIN_CONNECTION,
        retryDelaysMs: [0, 0, 2000],
        maxTries: 3,
        autoStartProcessors: false,
      },
      '',
      logger,
    );
    const before = Date.now();
    await requestContext.run({ correlationId: 'c0ffee00-0000-4000-8000-00000000e001' }, () =>
      probe.queueMessage(NOTIFICATIONS_OUTBOUND_QUEUE, 'https://subscriber/cb', '{"a":1}', 2),
    );
    await probe.close();

    const receiver = raw.createReceiver(NOTIFICATIONS_OUTBOUND_QUEUE, {
      receiveMode: 'receiveAndDelete',
      skipParsingBodyAsJson: true,
    });
    const [message] = await receiver.receiveMessages(1, { maxWaitTimeInMs: 60_000 });
    await receiver.close();

    expect(message).toBeDefined();
    expect(Buffer.isBuffer(message!.body)).toBe(true);
    expect((message!.body as Buffer).toString('utf8')).toBe(
      '{"correlationId":"c0ffee00-0000-4000-8000-00000000e001","failureCount":2,"targetUrl":"https://subscriber/cb","message":"{\\"a\\":1}"}',
    );
    // Third attempt: the third retry delay, 2 s.
    expect(message!.scheduledEnqueueTimeUtc!.getTime()).toBeGreaterThanOrEqual(before + 1900);
  });

  it('finds the queues and delivers each message to the handler with its correlation id', async () => {
    await serviceBus.start((queueName, targetUrl, message) => {
      calls.push({ queueName, targetUrl, message, correlationId: currentCorrelationId() });
      if (message === 'not-found-once' && calls.filter((call) => call.message === message).length === 1) {
        return Promise.reject(new HttpStatusError(404, '', 'material'));
      }
      if (message === 'permanent') return Promise.reject(new HttpStatusError(400, '', 'subscriber'));
      return message.startsWith('fail')
        ? Promise.reject(new Error(`handler failed for ${message}`))
        : Promise.resolve();
    });
    expect(lines().some((line) => line.event === 'servicebus.start.failed')).toBe(false);

    await requestContext.run({ correlationId: 'c0ffee00-0000-4000-8000-00000000e002' }, () =>
      serviceBus.queueMessage(NOTIFICATIONS_INBOUND_QUEUE, null, 'event-1', 0),
    );
    await until(() => calls.some((call) => call.message === 'event-1'));

    expect(calls.find((call) => call.message === 'event-1')).toEqual({
      queueName: NOTIFICATIONS_INBOUND_QUEUE,
      targetUrl: null,
      message: 'event-1',
      correlationId: 'c0ffee00-0000-4000-8000-00000000e002',
    });
  });

  it('re-queues a failing message until maxTries, then dead-letters it', async () => {
    await serviceBus.queueMessage(NOTIFICATIONS_OUTBOUND_QUEUE, 'https://subscriber/cb', 'fail-always', 0);
    await until(() => calls.filter((call) => call.message === 'fail-always').length >= 3);

    const deadLetter = raw.createReceiver(NOTIFICATIONS_OUTBOUND_QUEUE, {
      subQueueType: 'deadLetter',
      skipParsingBodyAsJson: true,
    });
    let dead: ServiceBusReceivedMessage[] = [];
    // The broker dead-letters the message after the last handler call returns.
    await until(async () => (dead = await deadLetter.peekMessages(10)).length > 0);
    await deadLetter.close();

    expect(calls.filter((call) => call.message === 'fail-always')).toHaveLength(3);
    expect(dead.map((message) => JSON.parse((message.body as Buffer).toString('utf8')) as unknown)).toEqual([
      expect.objectContaining({ message: 'fail-always', failureCount: 2 }),
    ]);
    expect(lines().find((line) => line.event === 'servicebus.message.dead_lettered')).toMatchObject({
      level: 'error',
      queue: NOTIFICATIONS_OUTBOUND_QUEUE,
      failureCount: 3,
      cause: 'max_tries',
    });
  });

  it('dead-letters a permanent failure on its first try', async () => {
    await serviceBus.queueMessage(NOTIFICATIONS_OUTBOUND_QUEUE, 'https://subscriber/cb', 'permanent', 0);
    await until(() =>
      lines().some((line) => line.event === 'servicebus.message.dead_lettered' && line.cause === 'permanent'),
    );
    expect(calls.filter((call) => call.message === 'permanent')).toHaveLength(1);
    expect(lines().find((line) => line.cause === 'permanent')).toMatchObject({
      queue: NOTIFICATIONS_OUTBOUND_QUEUE,
      failureCount: 1,
      retryable: false,
      statusCode: 400,
    });
  });

  it('logs a 404 retry as a warning', async () => {
    await serviceBus.queueMessage(NOTIFICATIONS_INBOUND_QUEUE, null, 'not-found-once', 0);
    await until(() => calls.filter((call) => call.message === 'not-found-once').length === 2);

    const retry = lines().find((line) => line.event === 'servicebus.message.failed' && line.statusCode === 404);
    expect(retry).toMatchObject({
      level: 'warn',
      queue: NOTIFICATIONS_INBOUND_QUEUE,
      failureCount: 1,
      maxTries: 3,
      retryable: true,
    });
    expect(retry).not.toHaveProperty('err');
  });

  it('clears only dead-lettered messages older than the retention', async () => {
    // The two dead-lettered above: after three tries, and the permanent failure.
    expect(await serviceBus.clearDeadLetterQueue(NOTIFICATIONS_OUTBOUND_QUEUE, 1)).toBe(0);
    expect(await serviceBus.clearDeadLetterQueue(NOTIFICATIONS_OUTBOUND_QUEUE, 0)).toBe(2);

    const deadLetter = raw.createReceiver(NOTIFICATIONS_OUTBOUND_QUEUE, { subQueueType: 'deadLetter' });
    expect(await deadLetter.peekMessages(10)).toHaveLength(0);
    await deadLetter.close();
  });

  // logQueueSizes is not tested here: the emulator's queue description has no message counts, and
  // the SDK refuses to parse it (Azure includes them). The job logs the failure and carries on.
});
