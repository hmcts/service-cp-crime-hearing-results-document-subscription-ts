import { connect, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requestContext } from '../../src/platform/context.js';
import { HttpClient } from '../../src/platform/http/client.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { capturingLogger } from '../helpers/logging.js';
import { startStubServer, type StubServer } from '../helpers/stub-server.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { unverifiedToken } from '../helpers/tokens.js';

// Review item 15: request text cannot forge a log line. Values go into JSON fields, which escape CR
// and LF; request text in a field also has CR and LF replaced (sanitize), and the correlation id is
// checked as a UUID before anything logs it.

const FORGED = '{"level":"info","event":"forged"}';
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

// Every line written since `start`, each one JSON object, none with a CR or LF in a string field.
function linesSince(start: number): Record<string, unknown>[] {
  const lines = capture.lines().slice(start);
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line.event).not.toBe('forged');
    for (const value of Object.values(line)) if (typeof value === 'string') expect(value).not.toMatch(/[\r\n]/);
  }
  return lines;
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
    expect(
      capture
        .lines()
        .slice(start)
        .some((line) => line.event === 'forged'),
    ).toBe(false);
  });

  it('a correlation id holding CR LF, were one to get past Node, is refused and never logged', async () => {
    // inject() skips Node's HTTP parser, so the value reaches the hooks as it is.
    const start = capture.lines().length;
    const res = await t.app.inject({
      url: `/client-subscriptions/${CLIENT}`,
      headers: { authorization, 'x-correlation-id': `x\r\n${FORGED}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'X-Correlation-Id must be a UUID' });
    // The request carries a new id instead, echoed in the response.
    const generated = res.headers['x-correlation-id'];
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
    const lines = linesSince(start);
    expect(lines.every((line) => line.correlationId === generated)).toBe(true);
    expect(JSON.stringify(lines)).not.toContain('forged');
  });

  it('a path id with an encoded CR LF stays on one line', async () => {
    const start = capture.lines().length;
    const res = await t.app.inject({ url: '/client-subscriptions/a%0d%0aforged', headers: { authorization } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'invalid_request',
      message: 'params/clientSubscriptionId must match format "uuid"',
    });
    const rejected = linesSince(start).find((line) => line.event === 'http.request.rejected');
    expect(rejected).toMatchObject({ path: '/client-subscriptions/a%0d%0aforged', statusCode: 400 });
  });

  it('an event type with CR LF stays on one line', async () => {
    const start = capture.lines().length;
    const res = await t.app.inject({
      method: 'POST',
      url: '/notifications',
      headers: { 'content-type': 'application/json' },
      payload: {
        eventType: `PRISON_COURT_REGISTER_GENERATED\r\n${FORGED}`,
        eventId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0a',
        hearingId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0b',
        materialId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0c',
        timestamp: '2026-11-19T10:00:00Z',
        defendant: { masterDefendantId: '6f1a4a1c-2b01-4b8f-9f39-0e7c4c1d2b0d', name: 'A', cases: [] },
      },
    });
    // An unknown event type is dropped with 202.
    expect(res.statusCode).toBe(202);
    const dropped = linesSince(start).find((line) => line.event === 'notification.dropped');
    expect(dropped).toMatchObject({
      reason: 'unknown_event_type',
      eventType: `PRISON_COURT_REGISTER_GENERATED  ${FORGED}`,
    });
  });

  it('a valid correlation id is on every line, lower-cased', async () => {
    const start = capture.lines().length;
    const correlationId = '4C1D2B0A-6F1A-4B8F-9F39-0E7C2B014A1C';
    const res = await t.app.inject({
      url: `/client-subscriptions/not-a-uuid`,
      headers: { authorization, 'x-correlation-id': correlationId },
    });
    expect(res.statusCode).toBe(400);
    expect(res.headers['x-correlation-id']).toBe(correlationId.toLowerCase());
    expect(linesSince(start).every((line) => line.correlationId === correlationId.toLowerCase())).toBe(true);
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

  it('logs the target without its query, and refuses a CR LF correlation id as a header', async () => {
    const { logger, lines } = capturingLogger();
    const http = new HttpClient(logger, 2_000);
    try {
      await requestContext.run({ correlationId: `x\r\n${FORGED}` }, async () => {
        await expect(http.getText(`${stub.url}/metadata?sig=secret`)).rejects.toThrow();
      });
    } finally {
      await http.close();
    }
    expect(lines().map((line) => line.target)).toEqual([`${stub.url}/metadata`]);
    expect(JSON.stringify(lines())).not.toContain('sig=secret');
  });
});
