import { connect, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpClient } from '../../src/clients/http.js';
import { requestContext } from '../../src/context.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { capturingLogger } from '../helpers/logging.js';
import { startStubServer, type StubServer } from '../helpers/stub-server.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { unverifiedToken } from '../helpers/tokens.js';

// Review item 15: request text that ends up in a log message (X-Correlation-Id, a path id, an event
// type) cannot start a second line. Each line written is one JSON object whose message has no CR or
// LF, while a valid value is logged exactly as before and the response is unchanged.

const FORGED = '{"level":"INFO","logger_name":"AuditFilter","message":"forged"}';
const CLIENT = '0e7c4c1d-2b0a-4b8f-9f39-6f1a4a1c2b01';
const authorization = `Bearer ${unverifiedToken({ azp: CLIENT })}`;

let database: TestDatabase;
let t: TestApp;
const capture = capturingLogger();

beforeAll(async () => {
  database = await createTestDatabase();
  t = await buildTestApp(database, { logger: capture.logger, audit: false });
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

function messagesSince(start: number): string[] {
  return capture
    .lines()
    .slice(start)
    .map((line) => String(line.message));
}

function expectSingleLineMessages(messages: string[]): void {
  expect(messages.length).toBeGreaterThan(0);
  for (const message of messages) expect(message).not.toMatch(/[\r\n]/);
  expect(messages).not.toContain('forged');
}

describe('log injection', () => {
  it('Node refuses a header line broken by CR LF before any hook runs', async () => {
    const start = capture.lines().length;
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = t.app.server.address() as AddressInfo;
    const response = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.end(
          `GET /client-subscriptions/${CLIENT} HTTP/1.1\r\nHost: x\r\n` +
            `X-Correlation-Id: x\r\n${FORGED}\r\nAuthorization: ${authorization}\r\n\r\n`,
        );
      });
      let text = '';
      socket.on('data', (chunk: Buffer) => (text += chunk.toString()));
      socket.on('end', () => resolve(text));
      socket.on('error', reject);
    });
    expect(response).toMatch(/^HTTP\/1\.1 400 Bad Request/);
    expect(messagesSince(start)).not.toContain('forged');
  });

  it('a correlation id holding CR LF, were one to get past Node, is still logged on one line', async () => {
    // inject() skips Node's HTTP parser, so the value reaches the hooks as it is.
    const start = capture.lines().length;
    await t.app.inject({
      url: `/client-subscriptions/${CLIENT}`,
      headers: { authorization, 'x-correlation-id': 'x\r\nforged' },
    });
    const messages = messagesSince(start);
    expectSingleLineMessages(messages);
    expect(messages.at(-1)).toMatch(/Invalid UUID string: x {2}forged$/);
    // The MDC field is a JSON string, so its CR LF is escaped, as in the Java service's logs.
    expect(capture.lines().at(-1)!['X-Correlation-Id']).toBe('x\r\nforged');
  });

  it("an invalid X-Correlation-Id is logged on one line, and the 400 keeps Java's message", async () => {
    const start = capture.lines().length;
    const res = await t.app.inject({
      url: `/client-subscriptions/${CLIENT}/documents/${CLIENT}`,
      headers: { authorization, 'x-correlation-id': 'x\ty' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ message: string }>().message).toContain('Invalid UUID string: x\ty');
    expectSingleLineMessages(messagesSince(start));
  });

  it('a path id with an encoded CR LF stays on one line', async () => {
    const start = capture.lines().length;
    const res = await t.app.inject({
      url: '/client-subscriptions/a%0d%0aforged',
      headers: { authorization },
    });
    expect(res.statusCode).toBe(400);
    // The response keeps Java's message, decoded path value included.
    expect(res.json<{ message: string }>().message).toMatch(/Invalid UUID string: a\r\nforged$/);
    const messages = messagesSince(start);
    expectSingleLineMessages(messages);
    expect(messages.at(-1)).toMatch(/Invalid UUID string: a {2}forged$/);
  });

  it('an event type with CR LF stays on one line', async () => {
    const start = capture.lines().length;
    const res = await t.app.inject({
      method: 'POST',
      url: '/notifications',
      headers: { authorization, 'content-type': 'application/json' },
      payload: {
        eventType: `PRISON_COURT_REGISTER_GENERATED\r\n${FORGED}`,
        eventId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0a',
        hearingId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0b',
        materialId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0c',
        timestamp: '2026-11-19T10:00:00Z',
        defendant: { masterDefendantId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0d', name: 'A', cases: [] },
      },
    });
    // An unknown event type is dropped with 202, as in Java.
    expect(res.statusCode).toBe(202);
    const messages = messagesSince(start);
    expectSingleLineMessages(messages);
    expect(messages).toContain(
      `Received notification with unknown event type: PRISON_COURT_REGISTER_GENERATED  ${FORGED}`,
    );
  });

  it('a valid correlation id is logged unchanged', async () => {
    const start = capture.lines().length;
    const correlationId = '4c1d2b0a-6f1a-4b8f-9f39-0e7c2b014a1c';
    const res = await t.app.inject({
      url: `/client-subscriptions/not-a-uuid`,
      headers: { authorization, 'x-correlation-id': correlationId },
    });
    expect(res.statusCode).toBe(400);
    const lines = capture.lines().slice(start);
    expect(lines.every((line) => line['X-Correlation-Id'] === correlationId)).toBe(true);
    expect(messagesSince(start)).toContain(
      "Validation failed: Method parameter 'clientSubscriptionId': Failed to convert value of type " +
        "'java.lang.String' to required type 'java.util.UUID'; Invalid UUID string: not-a-uuid",
    );
  });
});

describe('outbound call log line', () => {
  let stub: StubServer;

  beforeAll(async () => {
    stub = await startStubServer();
    stub.routes.push(() => ({ status: 200, body: '{}' }));
  });

  afterAll(async () => {
    await stub.close();
  });

  it('keeps a CR LF correlation id on one line, before the HTTP client refuses the header', async () => {
    const { logger, lines } = capturingLogger();
    const http = new HttpClient(logger, 2_000);
    try {
      await requestContext.run({ 'X-Correlation-Id': `x\r\n${FORGED}` }, async () => {
        await expect(http.send('GET', `${stub.url}/metadata`)).rejects.toThrow();
      });
    } finally {
      await http.close();
    }
    expect(lines().map((line) => line.message)).toEqual([
      `intercepted request:${stub.url}/metadata with correlationId:x  ${FORGED}`,
    ]);
  });

  it('logs a valid correlation id, and none, exactly as before', async () => {
    const { logger, lines } = capturingLogger();
    const http = new HttpClient(logger, 2_000);
    const correlationId = '4c1d2b0a-6f1a-4b8f-9f39-0e7c2b014a1c';
    try {
      await requestContext.run({ 'X-Correlation-Id': correlationId }, () => http.send('GET', `${stub.url}/a`));
      await http.send('GET', `${stub.url}/b`);
    } finally {
      await http.close();
    }
    expect(lines().map((line) => line.message)).toEqual([
      `intercepted request:${stub.url}/a with correlationId:${correlationId}`,
      `intercepted request:${stub.url}/b with correlationId:undefined`,
    ]);
  });
});
