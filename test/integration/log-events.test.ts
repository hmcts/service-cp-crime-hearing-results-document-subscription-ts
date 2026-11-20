import type { ServiceBusAdministrationClient, ServiceBusClient, ServiceBusReceivedMessage } from '@azure/service-bus';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { HttpStatusError } from '../../src/platform/http/client.js';
import { componentLogger } from '../../src/platform/logging.js';
import {
  NOTIFICATIONS_INBOUND_QUEUE,
  NOTIFICATIONS_OUTBOUND_QUEUE,
  type WrappedMessage,
} from '../../src/platform/servicebus/queues.js';
import { ServiceBus, type MessageHandler } from '../../src/platform/servicebus/service-bus.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { capturingLogger } from '../helpers/logging.js';
import { startStubServer, type StubServer } from '../helpers/stub-server.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { unverifiedToken } from '../helpers/tokens.js';

// The structured events that replace the log lines the Java service's KQL alerts, charts and
// dashboards (support/*-kql in the Java repository) match on. IDIOMATIC.md maps each old fragment to
// the event and fields here, so that the queries can be rewritten. The test runs the paths that
// write them, so a refactor that drops or renames an event, or a field a query reads, fails here.

const CLIENT = '11111111-1111-1111-1111-111111111111';
const MATERIAL_ID = '6c198796-08bb-4803-b456-fa0c29ca6021';
const authorization = `Bearer ${unverifiedToken({ azp: CLIENT })}`;
const event = {
  eventId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  materialId: MATERIAL_ID,
  hearingId: '7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a',
  eventType: 'PRISON_COURT_REGISTER_GENERATED',
  timestamp: '2024-01-15T10:30:00.000+01:00',
  defendant: {
    masterDefendantId: '8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111',
    name: 'John Doe',
    custodyEstablishmentDetails: { emailAddress: 'prison@example.com' },
    cases: [{ urn: 'CT98KRYCAP' }],
  },
};

const capture = capturingLogger();
const lines = () => capture.lines();
const withEvent = (name: string) => lines().filter((line) => line.event === name);

let database: TestDatabase;
let material: StubServer;
let subscriber: StubServer;
let t: TestApp;

// Runs every path that writes a contract line: the HTTP API in-process, and the Service Bus
// processor with stand-in SDK clients (no emulator needed).
beforeAll(async () => {
  database = await createTestDatabase();
  material = await startStubServer();
  material.routes.push((req) =>
    req.url.endsWith(`/${MATERIAL_ID}/metadata`)
      ? {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ materialId: MATERIAL_ID, fileName: 'register.pdf', mimeType: 'application/pdf' }),
        }
      : undefined,
  );
  subscriber = await startStubServer();
  subscriber.routes.push(() => ({ status: 202 }));
  t = await buildTestApp(database, { materialUrl: material.url, logger: capture.logger, audit: false });

  // A subscription, then a duplicate create.
  const create = () =>
    t.app.inject({
      method: 'POST',
      url: '/client-subscriptions',
      headers: { authorization, 'content-type': 'application/json' },
      payload: {
        notificationEndpoint: { callbackUrl: `${subscriber.url.replace('http', 'https')}/cb` },
        eventTypes: [event.eventType],
      },
    });
  expect((await create()).statusCode).toBe(201);
  expect((await create()).statusCode).toBe(409);

  // POST /notifications, then the inbound and outbound stages of what it queued.
  const posted = await t.app.inject({
    method: 'POST',
    url: '/notifications',
    headers: { authorization, 'content-type': 'application/json' },
    payload: event,
  });
  expect(posted.statusCode).toBe(202);
  const inbound = t.queue.messages.shift()!;
  await t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message);
  const outbound = t.queue.messages.shift()!;
  await t.notifications.handleMessage(outbound.queueName, `${subscriber.url}/cb`, outbound.message);

  // A document request for a subscription that is not the caller's: a 403.
  const [mapping] = await database.db.selectFrom('document_mapping').select('document_id').execute();
  const document = await t.app.inject({
    url: `/client-subscriptions/${CLIENT}/documents/${mapping!.document_id}`,
    headers: { authorization },
  });
  expect(document.statusCode).toBe(403);

  await runProcessor();
});

afterAll(async () => {
  await t.close();
  await Promise.all([material.close(), subscriber.close()]);
  await database.drop();
});

// The ServiceBus processor with SDK stand-ins: each queue's receiver hands its handlers back, and
// re-queued messages are dropped.
async function runProcessor(): Promise<void> {
  const config = loadConfig({ AUTH_MODE: 'OFF', SERVICE_BUS_MAX_TRIES: '3' });
  const subscriptions = new Map<string, Parameters<ServiceBusReceiverStub['subscribe']>[0]>();
  const client = {
    createReceiver: (queueName: string): ServiceBusReceiverStub => ({
      subscribe: (handlers) => void subscriptions.set(queueName, handlers),
      close: () => Promise.resolve(),
    }),
    createSender: () => ({ sendMessages: () => Promise.resolve(), close: () => Promise.resolve() }),
    close: () => Promise.resolve(),
  };
  const admin = {
    listQueues: async function* () {},
    queueExists: () => Promise.resolve(true),
  };
  const serviceBus = new ServiceBus(config.serviceBus, 'unused', componentLogger(capture.logger, 'servicebus'), {
    client: client as unknown as ServiceBusClient,
    admin: admin as unknown as ServiceBusAdministrationClient,
  });
  const failures: Error[] = [];
  const handler: MessageHandler = () => Promise.reject(failures.shift()!);
  await serviceBus.start(handler);

  const deliver = (queueName: string, failureCount: number) => {
    const wrapped: WrappedMessage = {
      correlationId: '4c1d2b0a-6f1a-4b8f-9f39-0e7c2b014a1c',
      failureCount,
      targetUrl: queueName === NOTIFICATIONS_OUTBOUND_QUEUE ? 'https://client.example.org/cb' : null,
      message: '{}',
    };
    const message = { body: Buffer.from(JSON.stringify(wrapped)) } as ServiceBusReceivedMessage;
    return subscriptions.get(queueName)!.processMessage(message);
  };
  // Material has no document yet (404), then any other failure on the last try, so the message is
  // given up, then a permanent failure (a 400) on the first try, on each queue.
  for (const queueName of [NOTIFICATIONS_INBOUND_QUEUE, NOTIFICATIONS_OUTBOUND_QUEUE]) {
    failures.push(new HttpStatusError(404, '', 'material'));
    await deliver(queueName, 0);
    failures.push(new Error('callback refused'));
    await expect(deliver(queueName, 2)).rejects.toThrow('callback refused');
    failures.push(new HttpStatusError(400, '', 'subscriber'));
    await expect(deliver(queueName, 0)).rejects.toThrow('answered 400');
    await subscriptions.get(queueName)!.processError({ error: new Error('lock lost') });
  }
}

interface ServiceBusReceiverStub {
  subscribe(handlers: {
    processMessage: (message: ServiceBusReceivedMessage) => Promise<void>;
    processError: (args: { error: Error }) => Promise<void>;
  }): void;
  close(): Promise<void>;
}

describe('structured log events', () => {
  it('every line has an ISO-8601 time, a lower-case level and an event name', () => {
    expect(lines().length).toBeGreaterThan(10);
    for (const line of lines()) {
      expect(line.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(['debug', 'info', 'warn', 'error', 'fatal']).toContain(line.level);
      expect(line.event).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
      expect(line).not.toHaveProperty('message');
      expect(line).not.toHaveProperty('logger_name');
    }
  });

  // Was "Received notification request from Progression/HearingNows Service ... eventType: X".
  it('notification.received, with the event type as a field', () => {
    expect(withEvent('notification.received')).toEqual([
      expect.objectContaining({
        level: 'info',
        component: 'notifications',
        eventType: event.eventType,
        eventId: event.eventId,
        materialId: MATERIAL_ID,
        hearingId: event.hearingId,
      }),
    ]);
  });

  // Was "processInboundEvent eventId:... eventType:X" (outbound-events-by-type).
  it('notification.inbound.processing and .processed, with the event type and the document id', () => {
    expect(withEvent('notification.inbound.processing')).toEqual([
      expect.objectContaining({ eventType: event.eventType, eventId: event.eventId, materialId: MATERIAL_ID }),
    ]);
    expect(withEvent('notification.inbound.processed')).toEqual([
      expect.objectContaining({
        eventType: event.eventType,
        subscriberCount: 1,
        queued: 1,
        documentId: expect.any(String) as unknown,
      }),
    ]);
  });

  // Was "Sending notification to <url>".
  it('callback.sending and callback.delivered, with the target', () => {
    const target = `${subscriber.url}/cb`;
    expect(withEvent('callback.sending')).toEqual([expect.objectContaining({ component: 'callbacks', target })]);
    expect(withEvent('callback.delivered')).toEqual([expect.objectContaining({ target, statusCode: 202 })]);
  });

  // Was "duplicate subscription request" (amp-hrds-duplicate-subscription alert).
  it('client_subscription.duplicate, at warn', () => {
    expect(withEvent('client_subscription.duplicate')).toEqual([
      expect.objectContaining({ level: 'warn', clientId: CLIENT, subscriptionId: expect.any(String) as unknown }),
    ]);
    expect(withEvent('client_subscription.created')).toHaveLength(1);
  });

  // Was "getDocument request".
  it('document.requested', () => {
    expect(withEvent('document.requested')).toEqual([expect.objectContaining({ level: 'info', clientId: CLIENT })]);
  });

  // Was "ResponseStatusException" at ERROR (error-rate-by-hour, todays-summary).
  it('http.request.rejected for a 4xx, with status and code', () => {
    expect(withEvent('http.request.rejected')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ level: 'warn', statusCode: 409, code: 'conflict' }),
        expect.objectContaining({ level: 'warn', statusCode: 403, code: 'forbidden' }),
      ]),
    );
  });

  // Was "handleMessage <queue> failureCount:<n> of <max> tries ..." (failure-count charts and the
  // failureCount:6 alerts) and "handleMessage FAILED FINALLY" (dlq-failures-by-day).
  it('servicebus.message.failed and .dead_lettered, with the queue and the failure count', () => {
    const failed = lines().filter((line) => String(line.event).startsWith('servicebus.message.'));
    expect(
      failed
        .filter((line) => line.event !== 'servicebus.message.sent')
        .map(
          (line) =>
            `${String(line.event)} ${String(line.queue)} ${String(line.level)} ${String(line.failureCount)} ${String(line.cause)}`,
        ),
    ).toEqual([
      `servicebus.message.failed ${NOTIFICATIONS_INBOUND_QUEUE} warn 1 undefined`,
      `servicebus.message.dead_lettered ${NOTIFICATIONS_INBOUND_QUEUE} error 3 max_tries`,
      `servicebus.message.dead_lettered ${NOTIFICATIONS_INBOUND_QUEUE} error 1 permanent`,
      `servicebus.message.failed ${NOTIFICATIONS_OUTBOUND_QUEUE} warn 1 undefined`,
      `servicebus.message.dead_lettered ${NOTIFICATIONS_OUTBOUND_QUEUE} error 3 max_tries`,
      `servicebus.message.dead_lettered ${NOTIFICATIONS_OUTBOUND_QUEUE} error 1 permanent`,
    ]);
    expect(withEvent('servicebus.message.failed')[0]).toMatchObject({ statusCode: 404, retryable: true, maxTries: 3 });
  });

  // Was "handleError unexpected error on <queue> moving to DLQ" (dlq-failures-by-queue-by-day).
  it('servicebus.processor.error, with the queue', () => {
    expect(withEvent('servicebus.processor.error').map((line) => [line.level, line.queue])).toEqual([
      ['error', NOTIFICATIONS_INBOUND_QUEUE],
      ['error', NOTIFICATIONS_OUTBOUND_QUEUE],
    ]);
  });

  // Was the X-Correlation-Id field, which the trace queries read.
  it('carries the correlation id of the message being processed', () => {
    for (const line of withEvent('servicebus.message.dead_lettered')) {
      expect(line.correlationId).toBe('4c1d2b0a-6f1a-4b8f-9f39-0e7c2b014a1c');
    }
  });
});
