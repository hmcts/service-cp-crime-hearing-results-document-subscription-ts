import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { request } from 'undici';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermanentError } from '../../src/platform/errors.js';
import { HttpStatusError } from '../../src/platform/http/client.js';
import { sign } from '../../src/platform/secrets/hmac.js';
import {
  isRetryable,
  NOTIFICATIONS_INBOUND_QUEUE,
  NOTIFICATIONS_OUTBOUND_QUEUE,
} from '../../src/platform/servicebus/queues.js';
import { documentIdFor } from '../../src/modules/documents/service.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { startStubServer, type StubServer } from '../helpers/stub-server.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { unverifiedToken } from '../helpers/tokens.js';

const CLIENT_A = '11111111-1111-1111-1111-111111111111';
const CLIENT_B = '22222222-2222-2222-2222-222222222222';
const MATERIAL_ID = '6c198796-08bb-4803-b456-fa0c29ca6021';
const tokenFor = (clientId: string) => `Bearer ${unverifiedToken({ azp: clientId })}`;

const event = {
  eventId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  materialId: MATERIAL_ID,
  hearingId: '7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a',
  eventType: 'PRISON_COURT_REGISTER_GENERATED',
  timestamp: '2024-01-15T10:30:00.000+01:00',
  defendant: {
    masterDefendantId: '8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111',
    name: 'John Doe',
    dateOfBirth: '1990-01-01',
    custodyEstablishmentDetails: { emailAddress: 'prison@example.com' },
    cases: [{ urn: 'CT98KRYCAP' }, { urn: 'AB75123123' }],
  },
};

let database: TestDatabase;
let material: StubServer;
let subscriber: StubServer;
let t: TestApp;

beforeAll(async () => {
  database = await createTestDatabase();
  material = await startStubServer();
  subscriber = await startStubServer();
  material.routes.push((req) => {
    if (req.url.endsWith(`/${MATERIAL_ID}/metadata`)) {
      return {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          materialId: MATERIAL_ID,
          fileName: 'Prison Court Register (1).pdf',
          mimeType: 'application/pdf',
        }),
      };
    }
    if (req.url.endsWith(`/${MATERIAL_ID}/content`)) {
      return { headers: { 'content-type': 'text/uri-list' }, body: `${material.url}/blob/doc.pdf?sig=Abc%2BDef%3D` };
    }
    if (req.url === '/blob/doc.pdf?sig=Abc%2BDef%3D')
      return { headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.4 test' };
    return undefined;
  });
  subscriber.routes.push(() => ({ status: 202 }));
  t = await buildTestApp(database, { materialUrl: material.url });
});
afterAll(async () => {
  await t.close();
  await Promise.all([material.close(), subscriber.close()]);
  await database.drop();
});
beforeEach(() => {
  t.queue.messages.length = 0;
  material.requests.length = 0;
  subscriber.requests.length = 0;
});

const postNotification = (body: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({
    method: 'POST',
    url: '/notifications',
    headers: { 'content-type': 'application/json', ...headers },
    payload: JSON.stringify(body),
  });

async function subscribe(clientId: string, callbackUrl: string, eventTypes = [event.eventType]) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/client-subscriptions',
    headers: { authorization: tokenFor(clientId), 'content-type': 'application/json' },
    payload: { notificationEndpoint: { callbackUrl }, eventTypes },
  });
  return res.json<{ clientSubscriptionId: string; hmac: { keyId: string; secret: string } }>();
}

describe('POST /notifications', () => {
  it('needs no token, queues the event with its timestamp in UTC and answers 202', async () => {
    const correlationId = '0b9a3c1e-6c55-4e8a-9d1e-222222222222';
    const res = await postNotification(event, { 'x-correlation-id': correlationId });
    expect(res.statusCode).toBe(202);
    expect(res.body).toBe('');
    expect(res.headers['x-correlation-id']).toBe(correlationId);

    expect(t.queue.messages).toHaveLength(1);
    const [queued] = t.queue.messages;
    expect(queued).toMatchObject({ queueName: NOTIFICATIONS_INBOUND_QUEUE, targetUrl: null, failureCount: 0 });
    // The validated body (fields in request order), the timestamp normalised to UTC, payload
    // defaulting to {}: the fields the Java service writes and reads.
    expect(JSON.parse(queued!.message)).toEqual({
      ...event,
      timestamp: '2024-01-15T09:30:00.000Z',
      payload: {},
    });
    expect(queued!.correlationId).toBe(correlationId);
  });

  it('accepts but drops an unknown event type', async () => {
    const res = await postNotification({ ...event, eventType: 'NOT_A_TYPE' });
    expect(res.statusCode).toBe(202);
    expect(t.queue.messages).toEqual([]);
  });

  it('rejects a payload that is Jackson JsonNode introspection metadata', async () => {
    const res = await postNotification({
      ...event,
      payload: { nodeType: 'OBJECT', containerNode: true, object: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'invalid_request',
      message: 'payload is serialiser metadata, not document content',
    });
  });

  it('reports the first missing required field', async () => {
    const res = await postNotification({ eventType: 'WEE_Remand' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: "body must have required property 'eventId'" });
  });

  it.each([
    [{ ...event, eventId: 'abc' }, 'body/eventId must match format "uuid"'],
    [{ ...event, timestamp: '2024-01-15' }, 'body/timestamp must match format "date-time"'],
    [
      { ...event, defendant: { ...event.defendant, dateOfBirth: '1990-13-01' } },
      'body/defendant/dateOfBirth must match format "date"',
    ],
    [
      { ...event, defendant: { ...event.defendant, custodyEstablishmentDetails: { emailAddress: 'not an email' } } },
      'body/defendant/custodyEstablishmentDetails/emailAddress must match format "email"',
    ],
    [
      { ...event, defendant: { ...event.defendant, cases: [{}] } },
      "body/defendant/cases/0 must have required property 'urn'",
    ],
  ])('rejects an invalid field: %#', async (body, message) => {
    const res = await postNotification(body);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message });
    expect(t.queue.messages).toEqual([]);
  });

  it.each(['2024-02-30T10:00:00Z', '2023-02-29T10:00:00Z', '2024-01-15T10:00Z', '', '1730368800'])(
    'rejects the timestamp "%s"',
    async (timestamp) => {
      const res = await postNotification({ ...event, timestamp });
      expect(res.statusCode).toBe(400);
      expect(t.queue.messages).toEqual([]);
    },
  );

  it('rejects a leap second, which a Date cannot hold', async () => {
    const res = await postNotification({ ...event, timestamp: '2016-12-31T23:59:60Z' });
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'body/timestamp must be a valid date-time' });
  });

  it('rejects epoch seconds as a number', async () => {
    const res = await postNotification({ ...event, timestamp: 1730368800 });
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'body/timestamp must be string' });
  });

  it('keeps sub-millisecond digits out: the timestamp is queued to the millisecond', async () => {
    await postNotification({ ...event, timestamp: '2024-10-31T10:00:00.123456789Z' });
    expect(JSON.parse(t.queue.messages[0]!.message)).toMatchObject({ timestamp: '2024-10-31T10:00:00.123Z' });
  });

  it('generates a correlation id when the header is empty, and queues with it', async () => {
    const res = await postNotification(event, { 'x-correlation-id': '' });
    expect(res.statusCode).toBe(202);
    expect(t.queue.messages[0]!.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('refuses a correlation id that is not a UUID', async () => {
    const res = await postNotification(event, { 'x-correlation-id': '1-1-1-1-1' });
    expect(res.statusCode).toBe(400);
    expect(t.queue.messages).toEqual([]);
  });

  it('answers 500 with a constant message when the queue is unavailable', async () => {
    t.queue.failWith = new Error('service bus down');
    try {
      const res = await postNotification(event);
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal_error', message: 'Internal server error' });
    } finally {
      t.queue.failWith = undefined;
    }
  });
});

describe('inbound and outbound processing', () => {
  it('maps the document, signs one notification per subscriber and delivers it as signed', async () => {
    const subA = await subscribe(CLIENT_A, `${subscriber.url.replace('http', 'https')}/a`);
    await subscribe(CLIENT_B, 'https://example.com/placeholder');
    const secret = Buffer.from((await t.secrets.getSecret(subA.hmac.keyId))!, 'base64');

    await postNotification(event);
    const inbound = t.queue.messages.shift()!;
    await t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message);

    // Material metadata was fetched with the CJSCPPUID header, and a document mapping stored.
    expect(material.requests[0]!.headers.cjscppuid).toBe('00000000-0000-0000-0000-000000000000');
    const [mapping] = await database.db.selectFrom('document_mapping').selectAll().execute();
    expect(mapping).toMatchObject({ material_id: MATERIAL_ID, event_type_id: 1 });

    // The example.com subscriber is skipped; the other gets one outbound message.
    expect(t.queue.messages).toHaveLength(1);
    const outbound = t.queue.messages[0]!;
    expect(outbound.queueName).toBe(NOTIFICATIONS_OUTBOUND_QUEUE);
    expect(outbound.targetUrl).toBe(`${subscriber.url.replace('http', 'https')}/a`);
    const wrapper = JSON.parse(outbound.message) as { keyId: string; signature: string; payload: object };
    expect(Object.keys(wrapper)).toEqual(['keyId', 'signature', 'payload']);
    const payloadJson = JSON.stringify(wrapper.payload);
    expect(payloadJson).toBe(
      JSON.stringify({
        eventType: event.eventType,
        hearingId: event.hearingId,
        masterDefendantId: event.defendant.masterDefendantId,
        documentId: mapping!.document_id,
        documentGeneratedTimestamp: '2024-01-15T09:30:00.000Z',
        cases: [{ urn: 'CT98KRYCAP' }, { urn: 'AB75123123' }],
        prisonEmailAddress: 'prison@example.com',
      }),
    );
    expect(wrapper.signature).toBe(sign(secret, payloadJson));

    // Outbound stage: POSTs the exact signed bytes with the key id and signature headers.
    await t.notifications.handleMessage(outbound.queueName, `${subscriber.url}/a`, outbound.message);
    const [callback] = subscriber.requests;
    expect(callback!.method).toBe('POST');
    expect(callback!.headers['content-type']).toBe('application/json');
    expect(callback!.headers.accept).toBe('*/*');
    expect(callback!.headers['x-key-id']).toBe(subA.hmac.keyId);
    expect(callback!.headers['x-signature']).toBe(wrapper.signature);
    expect(callback!.body).toBe(payloadJson);
  });

  it('fails the inbound stage with a retryable 404 while Material has no document yet', async () => {
    await postNotification({ ...event, materialId: '00000000-0000-0000-0000-00000000dead' });
    const inbound = t.queue.messages.shift()!;
    const err: unknown = await t.notifications
      .handleMessage(inbound.queueName, inbound.targetUrl, inbound.message)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpStatusError);
    expect(isRetryable(err)).toBe(true);
  });

  it('fails an event without custody details permanently, without calling Material', async () => {
    await subscribe('33333333-3333-3333-3333-333333333333', 'https://subscriber.example.org/x');
    const { custodyEstablishmentDetails: _omitted, ...defendant } = event.defendant;
    await postNotification({ ...event, defendant });
    const inbound = t.queue.messages.shift()!;
    const err: unknown = await t.notifications
      .handleMessage(inbound.queueName, inbound.targetUrl, inbound.message)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect(isRetryable(err)).toBe(false);
    expect(material.requests).toEqual([]);
  });

  // Java saves a new random document id on every attempt, so each retry sends subscribers a new
  // document id (MS05 review). Here a retry reuses the id: one mapping, the same signed notification.
  it('reuses the document id when an inbound event is processed again', async () => {
    await subscribe('abababab-0000-4000-8000-000000000001', 'https://subscriber.example.org/r');
    const retried = { ...event, eventId: '5ea1c0de-0000-4000-8000-000000000001' };
    await postNotification(retried);
    const inbound = t.queue.messages.shift()!;
    await t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message);
    const first = t.queue.messages.splice(0);
    await t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message);
    const second = t.queue.messages.splice(0);

    const documentId = documentIdFor(retried.eventId, MATERIAL_ID);
    const mappings = await database.db
      .selectFrom('document_mapping')
      .select('document_id')
      .where('document_id', '=', documentId)
      .execute();
    expect(mappings).toHaveLength(1);
    expect(first.length).toBeGreaterThan(0);
    expect(second.map((m) => [m.targetUrl, m.message])).toEqual(first.map((m) => [m.targetUrl, m.message]));
    expect(first[0]!.message).toContain(documentId);
  });

  it('fails an unknown event type permanently at the inbound stage', async () => {
    const message = JSON.stringify({ ...event, eventType: 'NOT_A_TYPE', payload: {} });
    const err: unknown = await t.notifications
      .handleMessage(NOTIFICATIONS_INBOUND_QUEUE, null, message)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentError);
  });

  it('fails a callback the subscriber refuses with a 4xx permanently, and a 5xx retryably', async () => {
    const wrapper = JSON.stringify({ keyId: 'k', signature: 's', payload: {} });
    subscriber.routes.unshift((req) =>
      req.url === '/refuse' ? { status: 400 } : req.url === '/down' ? { status: 503 } : undefined,
    );
    try {
      const refused: unknown = await t.notifications
        .handleMessage(NOTIFICATIONS_OUTBOUND_QUEUE, `${subscriber.url}/refuse`, wrapper)
        .catch((e: unknown) => e);
      expect(isRetryable(refused)).toBe(false);
      const down: unknown = await t.notifications
        .handleMessage(NOTIFICATIONS_OUTBOUND_QUEUE, `${subscriber.url}/down`, wrapper)
        .catch((e: unknown) => e);
      expect(isRetryable(down)).toBe(true);
    } finally {
      subscriber.routes.shift();
    }
  });
});

describe('signing for several subscribers', () => {
  it('fetches the secrets together, queues in subscriber order, and stops at a failure', async () => {
    await subscribe('aaaaaaaa-6666-6666-6666-666666666666', 'https://subscriber.example.org/p1');
    await subscribe('bbbbbbbb-7777-7777-7777-777777777777', 'https://subscriber.example.org/p2');
    const getSecret = t.secrets.getSecret.bind(t.secrets);
    let active = 0;
    let maxActive = 0;
    let failKey: string | undefined;
    const spy = vi.spyOn(t.secrets, 'getSecret').mockImplementation(async (name, version) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      if (name === failKey) throw new Error('vault unavailable');
      return getSecret(name, version);
    });
    const runInbound = async () => {
      t.queue.messages.length = 0;
      await postNotification(event);
      const inbound = t.queue.messages.shift()!;
      t.queue.messages.length = 0;
      return t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message);
    };
    const queuedKeys = () => t.queue.messages.map((m) => (JSON.parse(m.message) as { keyId: string }).keyId);
    try {
      await runInbound();
      const keys = queuedKeys();
      expect(keys.length).toBeGreaterThanOrEqual(2);
      // Every subscriber is signed, including one on the example endpoint that is then skipped.
      expect(keys.length).toBeLessThanOrEqual(spy.mock.calls.length);
      expect(maxActive).toBe(spy.mock.calls.length);

      // The second subscriber's secret fails: the first is queued, nothing after it.
      failKey = keys[1];
      await expect(runInbound()).rejects.toThrow('vault unavailable');
      expect(queuedKeys()).toEqual([keys[0]]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('GET /client-subscriptions/{id}/documents/{documentId}', () => {
  it('streams the PDF to a subscriber of the document’s event type', async () => {
    const clientId = '44444444-4444-4444-4444-444444444444';
    const sub = await subscribe(clientId, 'https://subscriber.example.org/docs');
    await postNotification(event);
    const inbound = t.queue.messages.shift()!;
    await t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message);
    const outbound = JSON.parse(t.queue.messages.at(-1)!.message) as { payload: { documentId: string } };
    const documentId = outbound.payload.documentId;

    const res = await t.app.inject({
      url: `/client-subscriptions/${sub.clientSubscriptionId}/documents/${documentId}`,
      headers: { authorization: tokenFor(clientId) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="Prison Court Register %281%29.pdf"');
    expect(res.body).toBe('%PDF-1.4 test');
  });

  it('refuses a subscription that is not the caller’s, and an unknown document', async () => {
    const clientId = '55555555-5555-5555-5555-555555555555';
    const sub = await subscribe(clientId, 'https://subscriber.example.org/docs', ['WEE_Remand']);
    const other = await t.app.inject({
      url: `/client-subscriptions/${sub.clientSubscriptionId}/documents/${MATERIAL_ID}`,
      headers: { authorization: tokenFor(CLIENT_B) },
    });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toEqual({ error: 'forbidden', message: 'Subscription does not belong to this client' });

    const missing = await t.app.inject({
      url: `/client-subscriptions/${sub.clientSubscriptionId}/documents/${MATERIAL_ID}`,
      headers: { authorization: tokenFor(clientId) },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'not_found', message: 'Document not found' });
  });

  it('refuses a document of an event type the subscription does not cover', async () => {
    const clientId = '66666666-6666-6666-6666-666666666666';
    const sub = await subscribe(clientId, 'https://subscriber.example.org/docs', ['WEE_Remand']);
    const [mapping] = await database.db.selectFrom('document_mapping').select('document_id').execute();
    const res = await t.app.inject({
      url: `/client-subscriptions/${sub.clientSubscriptionId}/documents/${mapping!.document_id}`,
      headers: { authorization: tokenFor(clientId) },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', message: 'Subscription does not have access to this document' });
  });
});

// The download is streamed as Material sends it: with a Content-Length when Material declares one,
// chunked otherwise.
describe('document download size', () => {
  const CHUNK = 64 * 1024;
  const part = (fill: number) => Buffer.alloc(CHUNK, fill);
  let blob: Server;
  let blobUrl: string;
  let release: () => void = () => undefined;
  let limited: TestApp;
  // The material id of each kind of response the blob server gives.
  const VARIANTS: Record<string, string> = {
    'declared-gated': 'd0c00000-0000-4000-8000-000000000001',
    declared: 'd0c00000-0000-4000-8000-000000000002',
    chunked: 'd0c00000-0000-4000-8000-000000000003',
  };

  beforeAll(async () => {
    blob = createServer((req, res) => {
      res.setHeader('content-type', 'application/pdf');
      if (req.url === '/declared-gated') {
        // The second half is sent only once the test has received the first half from the service.
        res.setHeader('content-length', 2 * CHUNK);
        res.write(part(1));
        const gate = new Promise<void>((resolve) => (release = resolve));
        void gate.then(() => res.end(part(2)));
      } else if (req.url === '/declared') {
        res.setHeader('content-length', 2 * CHUNK);
        res.end(Buffer.concat([part(1), part(2)]));
      } else {
        res.write(part(1));
        setTimeout(() => res.end(part(2)), 10);
      }
    });
    blob.listen(0, '127.0.0.1');
    await once(blob, 'listening');
    blobUrl = `http://127.0.0.1:${(blob.address() as AddressInfo).port}`;
    material.routes.unshift((req) => {
      const match = /\/material\/([0-9a-f-]+)\/(metadata|content)$/.exec(req.url);
      const variant = match && Object.keys(VARIANTS).find((name) => VARIANTS[name] === match[1]);
      if (!variant) return undefined;
      if (match[2] === 'metadata') {
        return { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileName: 'big.pdf' }) };
      }
      return { body: `${blobUrl}/${variant}` };
    });
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    limited = await buildTestApp(database, {
      materialUrl: material.url,
      env: { MATERIAL_DOCUMENT_MAX_BYTES: String(CHUNK) },
    });
  });
  afterAll(async () => {
    await limited.close();
    blob.closeAllConnections();
    blob.close();
  });

  // A subscription and a document whose material id names the blob server's variant.
  async function documentFor(variant: string) {
    const clientId = `77777777-7777-4777-8777-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
    const sub = await subscribe(clientId, 'https://subscriber.example.org/docs');
    const { id } = await database.db
      .selectFrom('event_type')
      .select('id')
      .where('event_name', '=', event.eventType)
      .executeTakeFirstOrThrow();
    const documentId = crypto.randomUUID();
    await database.db
      .insertInto('document_mapping')
      .values({ document_id: documentId, material_id: VARIANTS[variant]!, event_type_id: id, created_at: new Date() })
      .execute();
    return { url: `/client-subscriptions/${sub.clientSubscriptionId}/documents/${documentId}`, clientId };
  }

  it('streams a document whose length Material declares, before Material has finished sending it', async () => {
    const { url, clientId } = await documentFor('declared-gated');
    const address = t.app.server.address() as AddressInfo;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('no response before Material finished: the body was buffered')), 5_000);
    });
    try {
      const res = await Promise.race([
        request(`http://127.0.0.1:${address.port}${url}`, { headers: { authorization: tokenFor(clientId) } }),
        timeout,
      ]);
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-length']).toBe(String(2 * CHUNK));
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe('attachment; filename="big.pdf"');
      const received: Buffer[] = [];
      let total = 0;
      for await (const chunk of res.body as AsyncIterable<Buffer>) {
        received.push(chunk);
        total += chunk.length;
        if (total >= CHUNK) release();
      }
      expect(Buffer.concat(received).equals(Buffer.concat([part(1), part(2)]))).toBe(true);
    } finally {
      clearTimeout(timer);
      release();
    }
  });

  it('sends a declared document with its Content-Length', async () => {
    const { url, clientId } = await documentFor('declared');
    const res = await t.app.inject({ url, headers: { authorization: tokenFor(clientId) } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe(String(2 * CHUNK));
    expect(res.rawPayload.equals(Buffer.concat([part(1), part(2)]))).toBe(true);
  });

  it('streams a chunked document chunked, without reading it whole', async () => {
    const { url, clientId } = await documentFor('chunked');
    const address = t.app.server.address() as AddressInfo;
    const res = await request(`http://127.0.0.1:${address.port}${url}`, {
      headers: { authorization: tokenFor(clientId) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBeUndefined();
    expect(res.headers['transfer-encoding']).toBe('chunked');
    expect(Buffer.from(await res.body.arrayBuffer()).equals(Buffer.concat([part(1), part(2)]))).toBe(true);
  });

  it('refuses a declared document over MATERIAL_DOCUMENT_MAX_BYTES with 500, before sending anything', async () => {
    const { url, clientId } = await documentFor('declared');
    const res = await limited.app.inject({ url, headers: { authorization: tokenFor(clientId) } });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal_error', message: 'Internal server error' });
    expect(t.config.material.documentMaxBytes).toBe(0);
  });

  it('cuts a chunked document off at MATERIAL_DOCUMENT_MAX_BYTES', async () => {
    const { url, clientId } = await documentFor('chunked');
    await limited.app.listen({ port: 0, host: '127.0.0.1' });
    const address = limited.app.server.address() as AddressInfo;
    const res = await request(`http://127.0.0.1:${address.port}${url}`, {
      headers: { authorization: tokenFor(clientId) },
    });
    expect(res.statusCode).toBe(200);
    await expect(res.body.arrayBuffer()).rejects.toThrow();
  });
});

describe('Material failures on download', () => {
  async function documentWithMaterial(materialId: string) {
    const clientId = `88888888-8888-4888-8888-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
    const sub = await subscribe(clientId, 'https://subscriber.example.org/docs');
    const documentId = crypto.randomUUID();
    await database.db
      .insertInto('document_mapping')
      .values({ document_id: documentId, material_id: materialId, event_type_id: 1, created_at: new Date() })
      .execute();
    return t.app.inject({
      url: `/client-subscriptions/${sub.clientSubscriptionId}/documents/${documentId}`,
      headers: { authorization: tokenFor(clientId) },
    });
  }

  it('answers 404 when Material has no such material, without passing its body on', async () => {
    const res = await documentWithMaterial('00000000-0000-4000-8000-0000000000ff');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found', message: 'Document content not found' });
  });

  it('answers 502 when Material fails, with this service’s message', async () => {
    const failing = '00000000-0000-4000-8000-0000000000fe';
    material.routes.unshift((req) =>
      req.url.includes(failing) ? { status: 400, body: 'material internals: stack trace' } : undefined,
    );
    try {
      const res = await documentWithMaterial(failing);
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({ error: 'bad_gateway', message: 'Could not fetch the document from Material' });
    } finally {
      material.routes.shift();
    }
  });
});
