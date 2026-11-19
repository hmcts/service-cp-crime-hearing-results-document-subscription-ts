import type { ServiceBusAdministrationClient, ServiceBusClient, ServiceBusReceivedMessage } from '@azure/service-bus';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpStatusError } from '../../src/clients/http.js';
import { loadConfig } from '../../src/config.js';
import { namedLogger } from '../../src/logger.js';
import {
  NOTIFICATIONS_INBOUND_QUEUE,
  NOTIFICATIONS_OUTBOUND_QUEUE,
  type WrappedMessage,
} from '../../src/servicebus/queues.js';
import { ServiceBus, type MessageHandler } from '../../src/servicebus/service-bus.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { capturingLogger } from '../helpers/logging.js';
import { startStubServer, type StubServer } from '../helpers/stub-server.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { unverifiedToken } from '../helpers/tokens.js';

// The log lines the Java service's KQL alerts, charts and dashboards (support/*-kql in the Java
// repository) match on, emitted by running the paths that write them. Java's
// KqlLogMessageContractTest checks the same nine fragments by searching its source; this test runs
// the code instead, so that a refactor that drops or rewords a line fails here. The queries match
// with `LogMessage contains`, on the whole JSON line; several also parse the message text.

// From KqlLogMessageContractTest.kqlLogMessageContracts(): fragment, Java class.
const JAVA_CONTRACT = [
  ['Received notification request from Progression/HearingNows', 'NotificationController'],
  ['Received notification request', 'NotificationController'],
  ['handleMessage', 'ServiceBusProcessorService'],
  ['processInboundEvent', 'NotificationService'],
  ['handleMessage FAILED FINALLY', 'ServiceBusProcessorService'],
  ['handleError unexpected error on', 'ServiceBusProcessorService'],
  ['Sending notification', 'CallbackClient'],
  ['failureCount:', 'ServiceBusProcessorService'],
  ['duplicate subscription request', 'SubscriptionValidationService'],
] as const;

// Matched by the dashboard queries (support/dashboard-kql), which the Java contract does not cover.
const DASHBOARD_FRAGMENTS = ['getDocument request', 'Sending notification to', 'processInboundEvent eventId'];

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
const messages = () => lines().map((line) => String(line.message));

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

  // A document request for a subscription that is not the caller's: a ResponseStatusException 403.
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
  const serviceBus = new ServiceBus(config.serviceBus, 'unused', namedLogger(capture.logger, 'ServiceBusService'), {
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
  // Material has no document yet (404), then any other failure, on each queue; the second is the
  // last try, so the message is given up.
  for (const queueName of [NOTIFICATIONS_INBOUND_QUEUE, NOTIFICATIONS_OUTBOUND_QUEUE]) {
    failures.push(new HttpStatusError(404, ''));
    await deliver(queueName, 0);
    failures.push(new Error('callback refused'));
    await expect(deliver(queueName, 2)).rejects.toThrow('callback refused');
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

describe('KQL log fragments', () => {
  it.each(JAVA_CONTRACT)('"%s" (Java %s) is still logged', (fragment) => {
    expect(messages().some((message) => message.includes(fragment))).toBe(true);
  });

  it.each(DASHBOARD_FRAGMENTS)('"%s" (dashboards) is still logged', (fragment) => {
    expect(messages().some((message) => message.includes(fragment))).toBe(true);
  });

  // The failure-count alerts and charts need "failureCount:" and the queue name in one message, and
  // extract the count with failureCount:(\d+) (Java's
  // failure_count_log_statements_should_include_queue_name_so_inbound_outbound_alerts_can_match).
  it('logs failureCount:<n> with the queue name, for both queues and both kinds of failure', () => {
    const failureLines = lines().filter((line) => String(line.message).includes('failureCount:'));
    const seen = failureLines.map((line) => {
      const message = String(line.message);
      const queue = message.includes('notifications.inbound') ? 'inbound' : 'outbound';
      expect(message).toContain(queue === 'inbound' ? NOTIFICATIONS_INBOUND_QUEUE : NOTIFICATIONS_OUTBOUND_QUEUE);
      return `${queue} ${String(line.level)} ${/failureCount:(\d+)/.exec(message)![1]}`;
    });
    expect(seen).toEqual(['inbound WARN 1', 'inbound ERROR 3', 'outbound WARN 1', 'outbound ERROR 3']);
  });

  it('logs handleMessage FAILED FINALLY at ERROR, once per message given up', () => {
    const finals = lines().filter((line) => line.message === 'handleMessage FAILED FINALLY');
    expect(finals.map((line) => line.level)).toEqual(['ERROR', 'ERROR']);
  });

  // dlq-failures-by-queue-by-day: handleError unexpected error on (\S+) moving to DLQ.
  it('logs the processor error with the queue name the DLQ chart extracts', () => {
    const queues = lines()
      .filter((line) => line.level === 'ERROR')
      .map((line) => /handleError unexpected error on (\S+) moving to DLQ/.exec(String(line.message))?.[1])
      .filter(Boolean);
    expect(queues).toEqual([NOTIFICATIONS_INBOUND_QUEUE, NOTIFICATIONS_OUTBOUND_QUEUE]);
  });

  // incoming-events-by-type: eventType: (\S+); outbound-events-by-type: processInboundEvent eventId,
  // then eventType:(\S+).
  it('logs the event type where the two by-type dashboards extract it', () => {
    const incoming = messages().find((message) => message.includes('Received notification request from'));
    expect(/eventType: (\S+)/.exec(incoming!)?.[1]).toBe(event.eventType);
    const processed = messages().find((message) => message.includes('processInboundEvent eventId'));
    expect(/eventType:(\S+)/.exec(processed!)?.[1]).toBe(event.eventType);
  });

  it('logs the inbound stage with the Java lines and logger names, in order', () => {
    const inbound = lines()
      .filter((line) =>
        ['ServiceBusHandlers', 'NotificationManager', 'NotificationService', 'MaterialService'].includes(
          String(line.logger_name),
        ),
      )
      .map((line) => `${String(line.logger_name)}: ${String(line.message).replace(/[0-9a-f-]{36}/g, '<id>')}`);
    expect(inbound.slice(0, 7)).toEqual([
      'ServiceBusHandlers: handleMessageType hrds.notifications.inbound eventId:<id>',
      'NotificationManager: processNotification eventId:<id> materialId:<id>',
      `NotificationService: processInboundEvent eventId:<id> materialId:<id> eventType:${event.eventType}`,
      'MaterialService: getMaterialMetadata materialId:<id>',
      'NotificationService: processInboundEvent complete eventId:<id> documentId:<id>',
      'NotificationManager: processNotification complete eventId:<id> documentId:<id>',
      'ServiceBusHandlers: handleMessageType completed OK',
    ]);
  });

  // error-rate-by-hour and todays-summary count error lines containing ResponseStatusException.
  it('logs a ResponseStatusException at ERROR', () => {
    expect(
      lines().some((line) => line.level === 'ERROR' && String(line.message).startsWith('ResponseStatusException: 403')),
    ).toBe(true);
  });
});
