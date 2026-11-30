import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { request } from 'undici';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from '../../src/hmac.js';
import {
  NOTIFICATIONS_INBOUND_QUEUE,
  NOTIFICATIONS_OUTBOUND_QUEUE,
  PermanentMessageError,
} from '../../src/servicebus/queues.js';
import { documentIdFor } from '../../src/services/document-service.js';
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
  it('needs no token, queues the event as the Java service writes it and answers 202', async () => {
    const correlationId = '0b9a3c1e-6c55-4e8a-9d1e-222222222222';
    const res = await postNotification(event, { 'x-correlation-id': correlationId });
    expect(res.statusCode).toBe(202);
    expect(res.body).toBe('');
    expect(res.headers['x-correlation-id']).toBe(correlationId);

    expect(t.queue.messages).toHaveLength(1);
    const [queued] = t.queue.messages;
    expect(queued).toMatchObject({ queueName: NOTIFICATIONS_INBOUND_QUEUE, targetUrl: null, failureCount: 0 });
    // Jackson 2 order, nulls omitted, timestamp normalised to UTC, payload defaulting to {}.
    expect(queued!.message).toBe(
      JSON.stringify({
        eventType: 'PRISON_COURT_REGISTER_GENERATED',
        eventId: event.eventId,
        hearingId: event.hearingId,
        materialId: MATERIAL_ID,
        timestamp: '2024-01-15T09:30:00Z',
        defendant: event.defendant,
        payload: {},
      }),
    );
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
    expect(res.body).toBe('');
  });

  it('lists missing required fields', async () => {
    const res = await postNotification({ eventType: 'WEE_Remand' });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ message: string }>().message.split('; ').sort()).toEqual([
      'defendant must not be null',
      'eventId must not be null',
      'hearingId must not be null',
      'materialId must not be null',
      'timestamp must not be null',
    ]);
  });

  // Java's messages name the Java type ("JSON parse error: Cannot deserialize value of type
  // `java.util.UUID` ..."); these name the field (MS05 review).
  it.each([
    [{ ...event, eventId: 'abc' }, 'eventId must be a UUID'],
    [{ ...event, timestamp: '2024-01-15' }, 'timestamp must be an ISO-8601 date-time'],
    [
      { ...event, defendant: { ...event.defendant, dateOfBirth: '1990-13-01' } },
      'defendant.dateOfBirth must be a date (yyyy-MM-dd)',
    ],
    [{ ...event, defendant: { ...event.defendant, cases: {} } }, 'defendant.cases must be a list'],
    [{ ...event, defendant: { ...event.defendant, cases: [1] } }, 'defendant.cases[0] must be an object'],
    [{ ...event, eventType: {} }, 'eventType must be a string'],
  ])('rejects a value that cannot be bound: %#', async (body, message) => {
    const res = await postNotification(body);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: `Invalid request body: ${message}` });
  });

  // Probed against the Java service: Jackson rejects impossible dates, which Date would roll over.
  it.each(['2024-02-30T10:00:00Z', '2023-02-29T10:00:00Z', '2024-01-15T10:00Z'])(
    'rejects the timestamp %s',
    async (timestamp) => {
      const res = await postNotification({ ...event, timestamp });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toBe(
        'Invalid request body: timestamp must be an ISO-8601 date-time',
      );
      expect(t.queue.messages).toEqual([]);
    },
  );

  // Jackson reads these as epoch seconds and Java queues them (MS05 review: ISO-8601 only).
  it.each(['1730368800.123456789', '"1730368800.5"', '1730368800', '99999999999999999999'])(
    'refuses the epoch-seconds timestamp %s',
    async (timestamp) => {
      const body = JSON.stringify({ ...event, timestamp: 0 }).replace('"timestamp":0', `"timestamp":${timestamp}`);
      const res = await t.app.inject({
        method: 'POST',
        url: '/notifications',
        headers: { 'content-type': 'application/json' },
        payload: body,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ message: string }>().message).toBe(
        'Invalid request body: timestamp must be an ISO-8601 date-time',
      );
      expect(t.queue.messages).toEqual([]);
    },
  );

  it('treats an empty timestamp as missing', async () => {
    const res = await postNotification({ ...event, timestamp: '' });
    expect(res.json<{ message: string }>().message).toBe('timestamp must not be null');
  });

  // An empty header is absent and a correlation id is generated (MS05 review). Java keeps the empty
  // value and its queue stage fails on UUID.fromString(""): 400 for a known event type, 202 for an
  // unknown one.
  it('treats an empty X-Correlation-Id as absent and queues with a generated one', async () => {
    const res = await postNotification(event, { 'x-correlation-id': '' });
    expect(res.statusCode).toBe(202);
    const generated = res.headers['x-correlation-id'];
    expect(generated).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(t.queue.messages[0]!.correlationId).toBe(generated);
  });

  // Java's UUID.fromString reads "1-1-1-1-1" as 00000001-0001-0001-0001-000000000001 (MS05 review).
  it('refuses a correlation id that is not a canonical UUID', async () => {
    const res = await postNotification(event, { 'x-correlation-id': '1-1-1-1-1' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'X-Correlation-Id must be a UUID' });
    expect(t.queue.messages).toEqual([]);
  });

  it('queues an upper-case correlation id in lower case', async () => {
    const res = await postNotification(event, { 'x-correlation-id': '3FA85F64-5717-4562-B3FC-2C963F66AFA6' });
    expect(res.statusCode).toBe(202);
    expect(t.queue.messages[0]!.correlationId).toBe('3fa85f64-5717-4562-b3fc-2c963f66afa6');
  });

  it('validates nested fields', async () => {
    const res = await postNotification({
      ...event,
      defendant: { ...event.defendant, custodyEstablishmentDetails: { emailAddress: 'not an email' }, cases: [{}] },
    });
    expect(res.json<{ message: string }>().message.split('; ').sort()).toEqual([
      'defendant.cases[0].urn must not be null',
      'defendant.custodyEstablishmentDetails.emailAddress must be a well-formed email address',
    ]);
  });

  it('returns 500 when the queue is unavailable', async () => {
    t.queue.failWith = new Error('service bus down');
    try {
      const res = await postNotification(event);
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal_error', message: 'An unexpected error occurred' });
    } finally {
      t.queue.failWith = undefined;
    }
  });
});

describe('inbound and outbound processing', () => {
  it('maps the document, signs one notification per subscriber and delivers it as signed', async () => {
    const subA = await subscribe(CLIENT_A, `${subscriber.url.replace('http', 'https')}/a`);
    await subscribe(CLIENT_B, 'https://example.com/placeholder');
    // Stub secret store: one secret shared by every key, as in the Java stub.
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
        documentGeneratedTimestamp: '2024-01-15T09:30:00Z',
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
    expect(callback!.headers.accept).toBe('text/plain, application/json, application/*+json, */*');
    expect(callback!.headers['x-key-id']).toBe(subA.hmac.keyId);
    expect(callback!.headers['x-signature']).toBe(wrapper.signature);
    expect(callback!.body).toBe(payloadJson);
  });

  it('fails the inbound stage while Material has no document yet, so the queue retries', async () => {
    await postNotification({ ...event, materialId: '00000000-0000-0000-0000-00000000dead' });
    const inbound = t.queue.messages.shift()!;
    await expect(t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message)).rejects.toThrow(
      /^404 Not Found/,
    );
  });

  // Java fails in its mapper, after the Material lookup and the mapping, on every retry (108 in all
  // with the default retry settings). MS05 review: a permanent failure, dead-lettered at once.
  it('fails an event without custody details permanently, before looking anything up', async () => {
    await subscribe('33333333-3333-3333-3333-333333333333', 'https://subscriber.example.org/x');
    const { custodyEstablishmentDetails: _omitted, ...defendant } = event.defendant;
    await postNotification({ ...event, defendant });
    const inbound = t.queue.messages.shift()!;
    const mappings = () => database.db.selectFrom('document_mapping').selectAll().execute();
    const before = await mappings();
    await expect(
      t.notifications.handleMessage(inbound.queueName, inbound.targetUrl, inbound.message),
    ).rejects.toBeInstanceOf(PermanentMessageError);
    expect(material.requests).toEqual([]);
    expect(await mappings()).toEqual(before);
    expect(t.queue.messages).toEqual([]);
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
});

describe('signing for several subscribers', () => {
  it('fetches the secrets together, queues in subscriber order, and stops at a failure as Java does', async () => {
    await subscribe('aaaaaaaa-6666-6666-6666-666666666666', 'https://subscriber.example.org/p1');
    await subscribe('bbbbbbbb-7777-7777-7777-777777777777', 'https://subscriber.example.org/p2');
    const getSecret = t.secrets.getSecret.bind(t.secrets);
    let active = 0;
    let maxActive = 0;
    let failKey: string | undefined;
    const spy = vi.spyOn(t.secrets, 'getSecret').mockImplementation(async (name) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      if (name === failKey) throw new Error('vault unavailable');
      return getSecret(name);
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
    expect(other.json()).toEqual({
      error: 'invalid_request',
      message: 'Access denied: subscription does not belong to this client',
    });

    const missing = await t.app.inject({
      url: `/client-subscriptions/${sub.clientSubscriptionId}/documents/${MATERIAL_ID}`,
      headers: { authorization: tokenFor(clientId) },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'invalid_request', message: `Document not found: ${MATERIAL_ID}` });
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
    expect(res.json<{ message: string }>().message).toBe(
      'Access denied: subscription does not have access to this document',
    );
  });
});

// The download is streamed when Material declares the length, and read whole when Material sends it
// chunked, so that the response carries the same Content-Length as Java's (from its byte[]).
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

  it.each(['declared', 'chunked'])('sends a %s document with its Content-Length, as Java does', async (variant) => {
    const { url, clientId } = await documentFor(variant);
    const res = await t.app.inject({ url, headers: { authorization: tokenFor(clientId) } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-length']).toBe(String(2 * CHUNK));
    expect(res.headers['transfer-encoding']).toBeUndefined();
    expect(res.rawPayload.equals(Buffer.concat([part(1), part(2)]))).toBe(true);
  });

  it.each(['declared', 'chunked'])(
    'refuses a %s document over MATERIAL_DOCUMENT_MAX_BYTES (no limit by default)',
    async (variant) => {
      const { url, clientId } = await documentFor(variant);
      const res = await limited.app.inject({ url, headers: { authorization: tokenFor(clientId) } });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'internal_error', message: 'An unexpected error occurred' });
      expect(t.config.material.documentMaxBytes).toBe(0);
    },
  );
});
