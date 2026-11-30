import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { buildAuditMessage } from '../../src/audit/audit.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { capturingLogger } from '../helpers/logging.js';
import { unverifiedToken } from '../helpers/tokens.js';

const CLIENT_A = '11111111-1111-1111-1111-111111111111';
const CLIENT_B = '22222222-2222-2222-2222-222222222222';
const tokenFor = (clientId: string) => `Bearer ${unverifiedToken({ azp: clientId })}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const validRequest = {
  notificationEndpoint: { callbackUrl: 'https://client.example.org/events' },
  eventTypes: ['WEE_Remand', 'PRISON_COURT_REGISTER_GENERATED'],
};

let database: TestDatabase;
let t: TestApp;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await buildTestApp(database);
});
afterAll(async () => {
  await t.close();
  await database.drop();
});
beforeEach(async () => {
  await database.db.deleteFrom('client_hmac').execute();
  await database.db.deleteFrom('client_events').execute();
  await database.db.deleteFrom('client').execute();
  t.audit.messages.length = 0;
});

const create = (body: unknown = validRequest, clientId = CLIENT_A) =>
  t.app.inject({
    method: 'POST',
    url: '/client-subscriptions',
    headers: { authorization: tokenFor(clientId), 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });

const errorOf = (body: string) => JSON.parse(body) as { error: string; message: string };

describe('GET /event-types', () => {
  it('lists the 41 seeded event types in id order, fields alphabetical', async () => {
    const res = await t.app.inject({ url: '/event-types', headers: { authorization: tokenFor(CLIENT_A) } });
    expect(res.statusCode).toBe(200);
    const { events } = res.json<{ events: Record<string, string>[] }>();
    expect(events).toHaveLength(41);
    expect(events[0]).toEqual({
      category: 'REGISTER',
      displayName: 'Prison court register',
      eventName: 'PRISON_COURT_REGISTER_GENERATED',
    });
    expect(Object.keys(events[0]!)).toEqual(['category', 'displayName', 'eventName']);
    // V1.008's corrected display name.
    expect(events[16]!.displayName).toBe('Custody Warrant on Extradition - Category 2 Territory');
  });
});

describe('POST /client-subscriptions', () => {
  it('creates a subscription and returns the HMAC secret once', async () => {
    const res = await create();
    expect(res.statusCode).toBe(201);
    const body = res.json<Record<string, unknown> & { hmac: { keyId: string; secret: string } }>();
    expect(Object.keys(body)).toEqual([
      'clientSubscriptionId',
      'createdAt',
      'eventTypes',
      'hmac',
      'notificationEndpoint',
      'updatedAt',
    ]);
    expect(body.clientSubscriptionId).toMatch(UUID);
    expect(body.eventTypes).toEqual(['PRISON_COURT_REGISTER_GENERATED', 'WEE_Remand']);
    expect(body.notificationEndpoint).toEqual({ callbackUrl: 'https://client.example.org/events' });
    expect(body.hmac.keyId).toMatch(/^kid-v1-[0-9a-f-]{36}$/);
    expect(Buffer.from(body.hmac.secret, 'base64')).toHaveLength(32);
    expect(await t.secrets.getSecret(body.hmac.keyId)).toBe(body.hmac.secret);

    const rows = await database.db.selectFrom('client_events').selectAll().execute();
    expect(rows).toHaveLength(2);
  });

  it('rejects a second subscription for the same client with 409', async () => {
    const first = (await create()).json<{ clientSubscriptionId: string }>();
    const res = await create();
    expect(res.statusCode).toBe(409);
    expect(errorOf(res.body)).toEqual({
      error: 'invalid_request',
      message: `subscription already exist with ${first.clientSubscriptionId}`,
    });
  });

  // Java answers the loser of this race with 500 and the database's duplicate key message (30 of 30
  // runs against hrds-java:original); the port answers 409, as for a sequential duplicate.
  it('answers 409, not 500, to the loser of two concurrent creates, and writes one secret', async () => {
    const setSecret = vi.spyOn(t.secrets, 'setSecret');
    const lookups = vi.spyOn(
      t.subscriptions as unknown as { findClientByClientId: () => unknown },
      'findClientByClientId',
    );
    try {
      let raced = 0;
      for (let round = 0; round < 5; round++) {
        const clientId = `0000000${round}-aaaa-4aaa-8aaa-000000000000`;
        setSecret.mockClear();
        lookups.mockClear();
        const responses = await Promise.all([create(validRequest, clientId), create(validRequest, clientId)]);
        const [winner, loser] = responses[0].statusCode === 201 ? responses : [responses[1], responses[0]];
        expect([winner.statusCode, loser.statusCode]).toEqual([201, 409]);
        const { clientSubscriptionId, hmac } = winner.json<{
          clientSubscriptionId: string;
          hmac: { keyId: string };
        }>();
        expect(errorOf(loser.body)).toEqual({
          error: 'invalid_request',
          message: `subscription already exist with ${clientSubscriptionId}`,
        });
        expect(setSecret.mock.calls.map(([name]) => name)).toEqual([hmac.keyId]);
        const rows = await database.db.selectFrom('client').selectAll().where('client_id', '=', clientId).execute();
        expect(rows.map((row) => row.subscription_id)).toEqual([clientSubscriptionId]);
        // Three lookups: both duplicate checks passed, and the loser looked the winner up after the insert failed.
        if (lookups.mock.calls.length === 3) raced++;
      }
      expect(raced).toBeGreaterThan(0);
    } finally {
      setSecret.mockRestore();
      lookups.mockRestore();
    }
  });

  it('answers 409 when the insert loses the race after the duplicate check, without writing a secret', async () => {
    const first = (await create()).json<{ clientSubscriptionId: string; hmac: { secret: string } }>();
    // The second create's duplicate check runs before the first has committed.
    vi.spyOn(
      t.subscriptions as unknown as { findClientByClientId: () => Promise<unknown> },
      'findClientByClientId',
    ).mockResolvedValueOnce(undefined);
    const setSecret = vi.spyOn(t.secrets, 'setSecret');
    try {
      const res = await create();
      expect(res.statusCode).toBe(409);
      expect(errorOf(res.body).message).toBe(`subscription already exist with ${first.clientSubscriptionId}`);
      expect(setSecret).not.toHaveBeenCalled();
      expect(await t.secrets.getSecret('any')).toBe(first.hmac.secret);
      expect(await database.db.selectFrom('client_hmac').selectAll().execute()).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('stores nothing when the secret cannot be written', async () => {
    const setSecret = vi.spyOn(t.secrets, 'setSecret').mockRejectedValueOnce(new Error('vault unavailable'));
    try {
      const res = await create();
      expect(res.statusCode).toBe(500);
      expect(errorOf(res.body)).toEqual({ error: 'internal_error', message: 'An unexpected error occurred' });
      expect(await database.db.selectFrom('client').selectAll().execute()).toEqual([]);
      expect(await database.db.selectFrom('client_hmac').selectAll().execute()).toEqual([]);
      expect((await create()).statusCode).toBe(201);
    } finally {
      setSecret.mockRestore();
    }
  });

  describe('when the transaction fails after the secret is written', () => {
    const { logger, lines } = capturingLogger();
    let logged: TestApp;
    beforeAll(async () => {
      logged = await buildTestApp(database, { logger });
    });
    afterAll(() => logged.close());

    // Lets the create's transaction run to the end, secret write included, then fails it as a
    // failed COMMIT would: the rows are rolled back after the secret is in the vault.
    const failNextCommit = () => {
      const transaction = database.db.transaction.bind(database.db);
      return vi.spyOn(database.db, 'transaction').mockImplementationOnce(() => {
        const builder = transaction();
        return {
          execute: (fn: Parameters<typeof builder.execute>[0]) =>
            builder.execute(async (tx) => {
              await fn(tx);
              throw new Error('could not commit');
            }),
        } as unknown as ReturnType<typeof transaction>;
      });
    };
    const postCreate = () =>
      logged.app.inject({
        method: 'POST',
        url: '/client-subscriptions',
        headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
        payload: JSON.stringify(validRequest),
      });

    it('deletes the secret, logs it, and answers 500', async () => {
      failNextCommit();
      const setSecret = vi.spyOn(logged.secrets, 'setSecret');
      const deleteSecret = vi.spyOn(logged.secrets, 'deleteSecret');
      try {
        const res = await postCreate();
        expect(res.statusCode).toBe(500);
        expect(errorOf(res.body)).toEqual({ error: 'internal_error', message: 'An unexpected error occurred' });
        expect(await database.db.selectFrom('client').selectAll().execute()).toEqual([]);
        const keyId = setSecret.mock.calls[0]![0];
        expect(deleteSecret.mock.calls).toEqual([[keyId]]);
        const messages = lines().map((line) => `${String(line.level)} ${String(line.message)}`);
        const deleted = messages.indexOf(
          `WARN createClientSubscription not committed clientId:${CLIENT_A}; deleted its secret keyId:${keyId}`,
        );
        expect(deleted).toBeGreaterThan(-1);
        expect(messages.indexOf('ERROR Exception could not commit')).toBeGreaterThan(deleted);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('logs a failed delete and still answers with the original error', async () => {
      failNextCommit();
      const setSecret = vi.spyOn(logged.secrets, 'setSecret');
      vi.spyOn(logged.secrets, 'deleteSecret').mockRejectedValueOnce(new Error('vault unavailable'));
      try {
        const res = await postCreate();
        expect(res.statusCode).toBe(500);
        expect(errorOf(res.body).message).toBe('An unexpected error occurred');
        const keyId = setSecret.mock.calls[0]![0];
        const failure = lines().find((line) => String(line.message).includes('could not delete its secret'));
        expect(failure).toMatchObject({
          level: 'ERROR',
          message: `createClientSubscription not committed clientId:${CLIENT_A}; could not delete its secret keyId:${keyId}`,
          err: { message: 'vault unavailable' },
        });
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('does not delete anything when the secret was never written', async () => {
      vi.spyOn(logged.secrets, 'setSecret').mockRejectedValueOnce(new Error('vault unavailable'));
      const deleteSecret = vi.spyOn(logged.secrets, 'deleteSecret');
      try {
        expect((await postCreate()).statusCode).toBe(500);
        expect(deleteSecret).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
      }
    });
  });

  it.each([
    [{ eventTypes: ['WEE_Remand'] }, 'notificationEndpoint is required'],
    [
      { ...validRequest, notificationEndpoint: { callbackUrl: 'http://insecure' } },
      'notificationEndpoint.callbackUrl must be a valid HTTPS URL',
    ],
    [{ ...validRequest, notificationEndpoint: {} }, 'notificationEndpoint.callbackUrl must be a valid HTTPS URL'],
    [{ ...validRequest, eventTypes: [] }, 'eventTypes must contain at least one value'],
    [{ notificationEndpoint: validRequest.notificationEndpoint }, 'eventTypes must contain at least one value'],
    [{ ...validRequest, eventTypes: null }, 'eventTypes must not be null'],
  ])('validates %j', async (body, message) => {
    const res = await create(body);
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body)).toEqual({ error: 'invalid_request', message });
  });

  it('lists every field error', async () => {
    const res = await create({ notificationEndpoint: { callbackUrl: 'ftp://x' }, eventTypes: [] });
    expect(errorOf(res.body).message.split('; ').sort()).toEqual([
      'eventTypes must contain at least one value',
      'notificationEndpoint.callbackUrl must be a valid HTTPS URL',
    ]);
  });

  it('rejects unknown event types, listed in sorted order', async () => {
    const res = await create({ ...validRequest, eventTypes: ['ZZZ', 'WEE_Remand', 'AAA'] });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body).message).toBe('Invalid event type(s): AAA, ZZZ');
  });

  it('answers malformed JSON, a missing body and a wrong content type like Spring', async () => {
    const malformed = await t.app.inject({
      method: 'POST',
      url: '/client-subscriptions',
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
      payload: '{oops',
    });
    expect(malformed.statusCode).toBe(400);
    expect(errorOf(malformed.body).message).toBe('Malformed JSON request body');

    const missing = await t.app.inject({
      method: 'POST',
      url: '/client-subscriptions',
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
    });
    expect(missing.statusCode).toBe(400);
    expect(errorOf(missing.body).message).toMatch(/^Required request body is missing/);

    const text = await t.app.inject({
      method: 'POST',
      url: '/client-subscriptions',
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'text/plain' },
      payload: 'x',
    });
    expect(text.statusCode).toBe(415);
    expect(errorOf(text.body)).toEqual({
      error: 'unsupported_media_type',
      message: "Content-Type 'text/plain' is not supported",
    });
  });
});

describe('GET, PUT and DELETE /client-subscriptions/{id}', () => {
  it('reads a subscription without the secret', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    const res = await t.app.inject({
      url: `/client-subscriptions/${created.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body.hmac).toBeUndefined();
    expect(body.eventTypes).toEqual(['PRISON_COURT_REGISTER_GENERATED', 'WEE_Remand']);
  });

  it("returns 404 for another client's subscription", async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    const res = await t.app.inject({
      url: `/client-subscriptions/${created.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_B) },
    });
    expect(res.statusCode).toBe(404);
    expect(errorOf(res.body)).toEqual({
      error: 'not_found',
      message: 'Client not found for the provided clientId and subscriptionId',
    });
  });

  // Java's message is Spring's conversion message, which names java.lang.String and java.util.UUID.
  it('rejects a malformed id, naming the parameter', async () => {
    const res = await t.app.inject({
      url: '/client-subscriptions/abc',
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body)).toEqual({ error: 'invalid_request', message: 'clientSubscriptionId must be a UUID' });
  });

  // A row the Java service wrote: Hibernate stores microseconds, and Java returns them.
  it('returns the stored timestamps with their microseconds', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    await database.pool.query(
      "UPDATE client SET created_at = '2026-10-31 18:21:30.792429', updated_at = '2026-10-31 18:21:30.792434'",
    );
    const res = await t.app.inject({
      url: `/client-subscriptions/${created.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.json()).toMatchObject({
      createdAt: '2026-10-31T18:21:30.792429Z',
      updatedAt: '2026-10-31T18:21:30.792434Z',
    });
  });

  // Java's UUID.fromString accepts it (a 404 there); MS05 review.
  it('refuses an id that is not a canonical UUID', async () => {
    const res = await t.app.inject({
      url: '/client-subscriptions/1-1-1-1-1',
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body)).toEqual({ error: 'invalid_request', message: 'clientSubscriptionId must be a UUID' });
  });

  it('looks the subscription up once, and answers 404 before checking the event types', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    const selectFrom = vi.spyOn(database.db, 'selectFrom');
    try {
      await t.app.inject({
        url: `/client-subscriptions/${created.clientSubscriptionId}`,
        headers: { authorization: tokenFor(CLIENT_A) },
      });
      expect(selectFrom.mock.calls.filter(([table]) => table === 'client')).toHaveLength(1);
    } finally {
      selectFrom.mockRestore();
    }
    const res = await t.app.inject({
      method: 'PUT',
      url: `/client-subscriptions/${CLIENT_B}`,
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
      payload: { notificationEndpoint: { callbackUrl: 'https://client.example.org/v2' }, eventTypes: ['NOPE'] },
    });
    expect(res.statusCode).toBe(404);
  });

  it('replaces the callback URL and event types', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string; createdAt: string }>();
    const res = await t.app.inject({
      method: 'PUT',
      url: `/client-subscriptions/${created.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
      payload: {
        notificationEndpoint: { callbackUrl: 'https://client.example.org/v2' },
        eventTypes: ['WEE_Detention'],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      clientSubscriptionId: created.clientSubscriptionId,
      createdAt: created.createdAt,
      eventTypes: ['WEE_Detention'],
      notificationEndpoint: { callbackUrl: 'https://client.example.org/v2' },
    });
    const events = await database.db.selectFrom('client_events').select('event_type_id').execute();
    expect(events).toEqual([{ event_type_id: 39 }]);
  });

  it('deletes a subscription and everything attached to it', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    const url = `/client-subscriptions/${created.clientSubscriptionId}`;
    const res = await t.app.inject({ method: 'DELETE', url, headers: { authorization: tokenFor(CLIENT_A) } });
    expect(res.statusCode).toBe(204);
    expect(await database.db.selectFrom('client_hmac').selectAll().execute()).toEqual([]);
    const again = await t.app.inject({ url, headers: { authorization: tokenFor(CLIENT_A) } });
    expect(again.statusCode).toBe(404);
  });

  // Spring ignores a DELETE's body and content type; Fastify parsed it (400 for an empty JSON body).
  it.each([
    ['an empty JSON body', 'application/json', undefined],
    ['a body that is not JSON', 'text/plain', 'not json'],
  ])('ignores a delete with %s, as Java does', async (_name, contentType, payload) => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    const res = await t.app.inject({
      method: 'DELETE',
      url: `/client-subscriptions/${created.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': contentType },
      ...(payload !== undefined && { payload }),
    });
    expect(res.statusCode).toBe(204);
    expect(await database.db.selectFrom('client').selectAll().execute()).toEqual([]);
  });
});

describe('POST /client-subscriptions/{id}/secret/rotate', () => {
  it('issues a new secret for the current key id', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string; hmac: { keyId: string; secret: string } }>();
    const res = await t.app.inject({
      method: 'POST',
      url: `/client-subscriptions/${created.clientSubscriptionId}/secret/rotate`,
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
      payload: { keyId: created.hmac.keyId },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ keyId: string; secret: string }>();
    expect(body.keyId).toBe(created.hmac.keyId);
    expect(body.secret).not.toBe(created.hmac.secret);
    expect(await t.secrets.getSecret(body.keyId)).toBe(body.secret);
  });

  it('returns 404 for a key id that is not the current one, and 400 without one', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    const url = `/client-subscriptions/${created.clientSubscriptionId}/secret/rotate`;
    const headers = { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' };
    const wrong = await t.app.inject({ method: 'POST', url, headers, payload: { keyId: 'kid-v1-other' } });
    expect(wrong.statusCode).toBe(404);
    expect(errorOf(wrong.body)).toEqual({
      error: 'not_found',
      message: 'Provided keyId does not match the current key for this subscription',
    });
    const missing = await t.app.inject({ method: 'POST', url, headers, payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(errorOf(missing.body).message).toBe('keyId must not be null');
  });
});

describe('auditing', () => {
  it('sends a REQUEST and a RESPONSE message for an audited operation', async () => {
    const correlationId = 'b5c0ad7e-4b4f-4d5f-9d6a-111111111111';
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    t.audit.messages.length = 0;
    await t.app.inject({
      url: `/client-subscriptions/${created.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': correlationId, cjscppuid: 'user-1' },
    });
    expect(t.audit.messages).toHaveLength(2);
    type AuditMessage = ReturnType<typeof buildAuditMessage>;
    const [request, response] = t.audit.messages as unknown as [AuditMessage, AuditMessage];
    expect(Object.keys(request)).toEqual(['origin', 'component', 'timestamp', 'content', '_metadata']);
    expect(request._metadata).toMatchObject({ name: 'audit.events.audit-recorded', context: { user: 'user-1' } });
    expect(request._metadata.id).toBe(response._metadata.id);
    expect(request.content).toEqual({
      eventName: 'hrds.get-client-subscription',
      eventType: 'REQUEST',
      action: 'View',
      clientId: CLIENT_A,
      materialId: null,
      caseId: null,
      hearingId: null,
      courtDocumentId: null,
      correlationId,
      responseStatus: null,
      pathParams: { clientSubscriptionId: created.clientSubscriptionId },
    });
    expect(response.content).toMatchObject({ eventType: 'RESPONSE', responseStatus: 200 });
  });

  it('audits an upper-case correlation id in lower case', async () => {
    const res = await t.app.inject({
      url: '/event-types',
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': '3FA85F64-5717-4562-B3FC-2C963F66AFA6' },
    });
    expect(res.statusCode).toBe(200);
    const [request] = t.audit.messages as { content: { correlationId: string } }[];
    expect(request!.content.correlationId).toBe('3fa85f64-5717-4562-b3fc-2c963f66afa6');
  });

  // Java audits "1-1-1-1-1" as 00000001-0001-0001-0001-000000000001; MS05 review.
  it('refuses a non-canonical correlation id on an audited route', async () => {
    const res = await t.app.inject({
      url: '/event-types',
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': '1-1-1-1-1' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).toBe('X-Correlation-Id is not a valid UUID');
    expect(t.audit.messages).toEqual([]);
  });

  it('audits an empty correlation id as absent, with a generated one', async () => {
    const res = await t.app.inject({
      url: '/event-types',
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': '' },
    });
    expect(res.statusCode).toBe(200);
    const [request] = t.audit.messages as { content: { correlationId: string } }[];
    expect(request!.content.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('refuses an invalid correlation id on an audited route with 403', async () => {
    const res = await t.app.inject({
      url: '/event-types',
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': 'not-a-uuid' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.body).toBe('X-Correlation-Id is not a valid UUID');
    expect(t.audit.messages).toEqual([]);
  });

  it('refuses the unannotated hearing-events route, as the audit library does', async () => {
    const res = await t.app.inject({
      url: `/client-subscriptions/${CLIENT_A}/hearing-events/${CLIENT_B}`,
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.statusCode).toBe(403);
    // The reason is logged; Java returns it ("No @AuditDetail annotation on handler").
    expect(res.body).toBe('Audit failure');
  });

  it('still serves the request when the broker is down, unless block-on-failure is set', async () => {
    t.audit.failAfter = 0;
    try {
      const res = await t.app.inject({ url: '/event-types', headers: { authorization: tokenFor(CLIENT_A) } });
      expect(res.statusCode).toBe(200);
    } finally {
      t.audit.failAfter = Infinity;
    }
  });
});

// With AUDIT_BLOCK_ON_FAILURE=true a write sends its RESPONSE message inside its transaction, before
// the commit, so a failed message rolls the write back: a 403 never answers a committed write.
// Java (and the parity port on main) commit first and then answer 403 (MS05 review, finding F01).
describe('a failed RESPONSE audit message on a write, with AUDIT_BLOCK_ON_FAILURE=true', () => {
  let blocking: TestApp;
  beforeAll(async () => {
    blocking = await buildTestApp(database, { env: { AUDIT_BLOCK_ON_FAILURE: 'true' } });
  });
  afterAll(() => blocking.close());

  const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
    blocking.app.inject({
      method,
      url,
      headers: {
        authorization: tokenFor(CLIENT_A),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { payload: JSON.stringify(body) }),
    });
  // Lets the REQUEST message through and fails the RESPONSE message of the next request.
  const failNextResponse = async (request: () => ReturnType<typeof send>) => {
    blocking.audit.messages.length = 0;
    blocking.audit.failAfter = 1;
    try {
      return await request();
    } finally {
      blocking.audit.failAfter = Infinity;
    }
  };
  const auditedEvents = () =>
    blocking.audit.messages.map((m) => {
      const { eventType, responseStatus } = (m as { content: { eventType: string; responseStatus: number | null } })
        .content;
      return `${eventType} ${responseStatus}`;
    });
  const expectRefused = (res: Awaited<ReturnType<typeof send>>) => {
    expect(res.statusCode).toBe(403);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.body).toBe('Audit failure');
    expect(auditedEvents()).toEqual(['REQUEST null']);
  };
  const clientRow = () =>
    database.db
      .selectFrom('client')
      .leftJoin('client_hmac', 'client_hmac.subscription_id', 'client.subscription_id')
      .select(['client.subscription_id', 'client.callback_url', 'client.updated_at', 'client_hmac.key_id'])
      .where('client.client_id', '=', CLIENT_A)
      .executeTakeFirst();
  const eventNames = async (subscriptionId: string) =>
    (
      await database.db
        .selectFrom('client_events as ce')
        .innerJoin('event_type as et', 'et.id', 'ce.event_type_id')
        .select('et.event_name')
        .where('ce.subscription_id', '=', subscriptionId)
        .orderBy('et.event_name')
        .execute()
    ).map((e) => e.event_name);
  const subscribe = async () =>
    (await send('POST', '/client-subscriptions', validRequest)).json<{
      clientSubscriptionId: string;
      hmac: { keyId: string; secret: string };
    }>();

  it('create: 403, and nothing is stored (no rows, no secret); the retry is a 201', async () => {
    const setSecret = vi.spyOn(blocking.secrets, 'setSecret');
    try {
      const res = await failNextResponse(() => send('POST', '/client-subscriptions', validRequest));
      expectRefused(res);
      expect(await clientRow()).toBeUndefined();
      expect(setSecret).not.toHaveBeenCalled();
    } finally {
      setSecret.mockRestore();
    }
    const retry = await send('POST', '/client-subscriptions', validRequest);
    expect(retry.statusCode).toBe(201);
    expect(retry.json<{ hmac: { keyId: string } }>().hmac.keyId).toBe((await clientRow())?.key_id);
  });

  it('update: 403, and the callback URL and event types are unchanged', async () => {
    const { clientSubscriptionId } = await subscribe();
    const before = await clientRow();
    const res = await failNextResponse(() =>
      send('PUT', `/client-subscriptions/${clientSubscriptionId}`, {
        notificationEndpoint: { callbackUrl: 'https://client.example.org/v2' },
        eventTypes: ['WEE_Detention'],
      }),
    );
    expectRefused(res);
    expect(await clientRow()).toEqual(before);
    expect(await eventNames(clientSubscriptionId)).toEqual([...validRequest.eventTypes].sort());
  });

  it('rotate: 403, and the secret the client holds is still the current one', async () => {
    const { clientSubscriptionId, hmac } = await subscribe();
    const before = await clientRow();
    const res = await failNextResponse(() =>
      send('POST', `/client-subscriptions/${clientSubscriptionId}/secret/rotate`, { keyId: hmac.keyId }),
    );
    expectRefused(res);
    expect(await blocking.secrets.getSecret(hmac.keyId)).toBe(hmac.secret);
    expect(await clientRow()).toEqual(before);
  });

  it('delete: 403, and the subscription is still there; the retry is a 204', async () => {
    const { clientSubscriptionId } = await subscribe();
    const res = await failNextResponse(() => send('DELETE', `/client-subscriptions/${clientSubscriptionId}`));
    expectRefused(res);
    expect((await clientRow())?.subscription_id).toBe(clientSubscriptionId);
    const retry = await send('DELETE', `/client-subscriptions/${clientSubscriptionId}`);
    expect(retry.statusCode).toBe(204);
  });

  it('sends one RESPONSE message per write when the broker accepts it', async () => {
    blocking.audit.messages.length = 0;
    const created = await subscribe();
    await send('DELETE', `/client-subscriptions/${created.clientSubscriptionId}`);
    expect(auditedEvents()).toEqual(['REQUEST null', 'RESPONSE 201', 'REQUEST null', 'RESPONSE 204']);
  });

  // The RESPONSE message announced 201, then the secret could not be stored and the create rolled
  // back: a second RESPONSE message records the 500 the client actually got.
  it('records the actual status when the write fails after its RESPONSE message was sent', async () => {
    blocking.audit.messages.length = 0;
    const setSecret = vi.spyOn(blocking.secrets, 'setSecret').mockRejectedValueOnce(new Error('vault down'));
    try {
      const res = await send('POST', '/client-subscriptions', validRequest);
      expect(res.statusCode).toBe(500);
    } finally {
      setSecret.mockRestore();
    }
    expect(await clientRow()).toBeUndefined();
    expect(auditedEvents()).toEqual(['REQUEST null', 'RESPONSE 201', 'RESPONSE 500']);
  });

  it('refuses a read whose RESPONSE message fails, as before', async () => {
    const res = await failNextResponse(() =>
      blocking.app.inject({ url: '/event-types', headers: { authorization: tokenFor(CLIENT_A) } }),
    );
    expectRefused(res);
  });

  // With the default (false) the port returns the handler's response. Java runs the handler again
  // on a request body it has already read: create, update and rotate answer 400 "Required request
  // body is missing: ..." after committing, and delete answers 404 (README, deliberate differences).
  it('with the default (false) the client gets the committed response', async () => {
    t.audit.messages.length = 0;
    t.audit.failAfter = 1;
    try {
      const res = await create();
      expect(t.config.audit.blockOnFailure).toBe(false);
      expect(res.statusCode).toBe(201);
      expect(res.json<{ hmac: { secret: string } }>().hmac.secret).toBeDefined();
    } finally {
      t.audit.failAfter = Infinity;
    }
  });
});

// The dashboards count GlobalExceptionHandler lines by their text (support/dashboard-kql).
describe('error log lines', () => {
  const { logger, lines } = capturingLogger();
  let logged: TestApp;
  beforeAll(async () => {
    logged = await buildTestApp(database, { logger });
  });
  afterAll(() => logged.close());

  const errorLines = () => lines().filter((line) => line.logger_name === 'GlobalExceptionHandler');
  const post = (body: unknown, clientId = CLIENT_A) =>
    logged.app.inject({
      method: 'POST',
      url: '/client-subscriptions',
      headers: { authorization: tokenFor(clientId), 'content-type': 'application/json' },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('logs each error as the Java handler does, without a stack for a 4xx', async () => {
    const first = (await post(validRequest)).json<{ clientSubscriptionId: string }>();
    await post(validRequest);
    await post({ ...validRequest, eventTypes: ['ZZZ'] }, CLIENT_B);
    await logged.app.inject({
      url: `/client-subscriptions/${first.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_B) },
    });
    await post({ ...validRequest, eventTypes: [] }, CLIENT_B);

    expect(errorLines().map((line) => [line.level, line.message, 'err' in line])).toEqual([
      [
        'ERROR',
        `ResponseStatusException: 409 CONFLICT "subscription already exist with ${first.clientSubscriptionId}"`,
        false,
      ],
      ['ERROR', 'IllegalArgumentException: Invalid event type(s): ZZZ', false],
      ['ERROR', 'NotFoundException Client not found for the provided clientId and subscriptionId', false],
      ['ERROR', 'Validation failed: eventTypes must contain at least one value', false],
    ]);
  });

  // MS05 review: the client gets a generic message, the log keeps the detail.
  it('logs the detail of a 500 and answers with a generic message', async () => {
    const setSecret = vi.spyOn(logged.secrets, 'setSecret').mockRejectedValueOnce(new Error('vault unavailable'));
    try {
      const res = await post(validRequest, '99999999-9999-4999-8999-999999999999');
      expect(res.statusCode).toBe(500);
      expect(errorOf(res.body)).toEqual({ error: 'internal_error', message: 'An unexpected error occurred' });
      expect(res.body).not.toContain('vault');
    } finally {
      setSecret.mockRestore();
    }
    expect(errorLines().at(-1)).toMatchObject({
      level: 'ERROR',
      message: 'Exception vault unavailable',
      err: { message: 'vault unavailable' },
    });
  });

  it('logs an unknown path at DEBUG', async () => {
    const res = await logged.app.inject({ url: '/actuator/env' });
    expect(res.statusCode).toBe(404);
    expect(errorLines().at(-1)).toMatchObject({ level: 'DEBUG', message: 'No resource found for actuator/env' });
  });

  it('answers a body over 1 MiB with 413, not 500', async () => {
    const res = await post(JSON.stringify({ ...validRequest, padding: 'x'.repeat(1_100_000) }));
    expect(res.statusCode).toBe(413);
    expect(errorOf(res.body)).toEqual({ error: 'invalid_request', message: 'Request body is too large' });
  });
});
