import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { buildAuditMessage } from '../../src/platform/audit/audit.js';
import { HmacManager, sign } from '../../src/platform/secrets/hmac.js';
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

const hmacFor = (app: TestApp) => new HmacManager(app.secrets);

const errorOf = (body: string) => JSON.parse(body) as { error: string; message: string };

// Lets the next transaction run to the end, secret write included, then fails it as a failed COMMIT
// would: the rows are rolled back after the secret is in the vault.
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

describe('GET /event-types', () => {
  it('lists the 41 seeded event types in id order, fields in schema order', async () => {
    const res = await t.app.inject({ url: '/event-types', headers: { authorization: tokenFor(CLIENT_A) } });
    expect(res.statusCode).toBe(200);
    const { events } = res.json<{ events: Record<string, string>[] }>();
    expect(events).toHaveLength(41);
    expect(events[0]).toEqual({
      eventName: 'PRISON_COURT_REGISTER_GENERATED',
      displayName: 'Prison court register',
      category: 'REGISTER',
    });
    expect(Object.keys(events[0]!)).toEqual(['eventName', 'displayName', 'category']);
    // V1.008's corrected display name.
    expect(events[16]!.displayName).toBe('Custody Warrant on Extradition - Category 2 Territory');
  });
});

describe('POST /client-subscriptions', () => {
  it('creates a subscription and returns the HMAC secret once', async () => {
    const res = await create();
    expect(res.statusCode).toBe(201);
    const body = res.json<Record<string, unknown> & { hmac: { keyId: string; secret: string } }>();
    // The response schema's order (the spec's).
    expect(Object.keys(body)).toEqual([
      'clientSubscriptionId',
      'notificationEndpoint',
      'eventTypes',
      'createdAt',
      'updatedAt',
      'hmac',
    ]);
    expect(body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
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
      error: 'conflict',
      message: `A subscription already exists for this client: ${first.clientSubscriptionId}`,
    });
  });

  // Java answers the loser of this race with 500 and the database's duplicate key message; this
  // service answers 409, as for a sequential duplicate.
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
          error: 'conflict',
          message: `A subscription already exists for this client: ${clientSubscriptionId}`,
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
      expect(errorOf(res.body).message).toBe(
        `A subscription already exists for this client: ${first.clientSubscriptionId}`,
      );
      expect(setSecret).not.toHaveBeenCalled();
      const [hmac] = await database.db.selectFrom('client_hmac').select('key_id').execute();
      expect(await t.secrets.getSecret(hmac!.key_id)).toBe(first.hmac.secret);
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
      // The cause is logged, not returned.
      expect(errorOf(res.body)).toEqual({ error: 'internal_error', message: 'Internal server error' });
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

    const postCreate = () =>
      logged.app.inject({
        method: 'POST',
        url: '/client-subscriptions',
        headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
        payload: JSON.stringify(validRequest),
      });

    it('deletes the secret, logs it, and answers 500, logging the original error', async () => {
      failNextCommit();
      const setSecret = vi.spyOn(logged.secrets, 'setSecret');
      const deleteSecret = vi.spyOn(logged.secrets, 'deleteSecret');
      try {
        const res = await postCreate();
        expect(res.statusCode).toBe(500);
        expect(errorOf(res.body)).toEqual({ error: 'internal_error', message: 'Internal server error' });
        expect(await database.db.selectFrom('client').selectAll().execute()).toEqual([]);
        const keyId = setSecret.mock.calls[0]![0];
        expect(deleteSecret.mock.calls).toEqual([[keyId]]);
        const events = lines().map((line) => line.event);
        const deleted = events.indexOf('client_subscription.orphaned_secret_deleted');
        expect(lines()[deleted]).toMatchObject({ level: 'warn', clientId: CLIENT_A, keyId });
        const failed = events.indexOf('http.request.failed');
        expect(failed).toBeGreaterThan(deleted);
        expect(lines()[failed]).toMatchObject({
          level: 'error',
          statusCode: 500,
          err: { message: 'could not commit' },
        });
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
        expect(errorOf(res.body).message).toBe('Internal server error');
        const keyId = setSecret.mock.calls[0]![0];
        const failure = lines().find((line) => line.event === 'client_subscription.orphaned_secret_delete_failed');
        expect(failure).toMatchObject({
          level: 'error',
          clientId: CLIENT_A,
          keyId,
          err: { message: 'vault unavailable' },
        });
        expect(lines().at(-1)).toMatchObject({ event: 'http.request.failed', err: { message: 'could not commit' } });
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

  // Schema validation, before the handler: Fastify's message for the first error.
  it.each([
    [{ eventTypes: ['WEE_Remand'] }, "body must have required property 'notificationEndpoint'"],
    [
      { ...validRequest, notificationEndpoint: { callbackUrl: 'http://insecure' } },
      'body/notificationEndpoint/callbackUrl must match pattern "^https://.*$"',
    ],
    [
      { ...validRequest, notificationEndpoint: {} },
      "body/notificationEndpoint must have required property 'callbackUrl'",
    ],
    [{ ...validRequest, eventTypes: [] }, 'body/eventTypes must NOT have fewer than 1 items'],
    [{ notificationEndpoint: validRequest.notificationEndpoint }, "body must have required property 'eventTypes'"],
    [{ ...validRequest, eventTypes: null }, 'body/eventTypes must be array'],
  ])('validates %j', async (body, message) => {
    const res = await create(body);
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body)).toEqual({ error: 'invalid_request', message });
  });

  it('rejects unknown event types, listed in sorted order', async () => {
    const res = await create({ ...validRequest, eventTypes: ['ZZZ', 'WEE_Remand', 'AAA'] });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body)).toEqual({ error: 'invalid_request', message: 'Unknown event types: AAA, ZZZ' });
  });

  it('answers malformed JSON, a missing body and a non-JSON body with 400', async () => {
    const post = (headers: Record<string, string>, payload?: string) =>
      t.app.inject({
        method: 'POST',
        url: '/client-subscriptions',
        headers: { authorization: tokenFor(CLIENT_A), ...headers },
        ...(payload !== undefined && { payload }),
      });
    const malformed = await post({ 'content-type': 'application/json' }, '{oops');
    expect(malformed.statusCode).toBe(400);
    expect(errorOf(malformed.body).error).toBe('invalid_request');

    const empty = await post({ 'content-type': 'application/json' });
    expect(empty.statusCode).toBe(400);
    expect(errorOf(empty.body).error).toBe('invalid_request');

    const none = await post({});
    expect(errorOf(none.body)).toEqual({ error: 'invalid_request', message: 'body must be object' });

    const text = await post({ 'content-type': 'text/plain' }, 'x');
    expect(errorOf(text.body)).toEqual({ error: 'invalid_request', message: 'body must be object' });

    const xml = await post({ 'content-type': 'application/xml' }, '<x/>');
    expect(xml.statusCode).toBe(415);
    expect(errorOf(xml.body).error).toBe('unsupported_media_type');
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
    expect(errorOf(res.body)).toEqual({ error: 'not_found', message: 'Subscription not found' });
  });

  it('rejects a malformed id before the handler runs', async () => {
    const res = await t.app.inject({
      url: '/client-subscriptions/abc',
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res.body)).toEqual({
      error: 'invalid_request',
      message: 'params/clientSubscriptionId must match format "uuid"',
    });
  });

  // A row the Java service wrote has microseconds; they are returned to the millisecond, in UTC.
  it('returns the stored timestamps as UTC with milliseconds', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    await database.pool.query(
      "UPDATE client SET created_at = '2026-10-31 18:21:30.792429', updated_at = '2026-10-31 18:21:30.792434'",
    );
    const res = await t.app.inject({
      url: `/client-subscriptions/${created.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.json()).toMatchObject({
      createdAt: '2026-10-31T18:21:30.792Z',
      updatedAt: '2026-10-31T18:21:30.792Z',
    });
  });

  it('accepts an upper-case id, and refuses the short forms Java accepts', async () => {
    const created = (await create()).json<{ clientSubscriptionId: string }>();
    const get = (id: string) =>
      t.app.inject({ url: `/client-subscriptions/${id}`, headers: { authorization: tokenFor(CLIENT_A) } });
    expect((await get(created.clientSubscriptionId.toUpperCase())).statusCode).toBe(200);
    expect((await get('1-1-1-1-1')).statusCode).toBe(400);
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

  // No DELETE reads a body; one sent with a content type is not parsed (Fastify would answer 400 for
  // an empty JSON body).
  it.each([
    ['an empty JSON body', 'application/json', undefined],
    ['a body that is not JSON', 'text/plain', 'not json'],
  ])('ignores a delete with %s', async (_name, contentType, payload) => {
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
      message: 'keyId does not match the key of this subscription',
    });
    const missing = await t.app.inject({ method: 'POST', url, headers, payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(errorOf(missing.body).message).toBe("body must have required property 'keyId'");
  });
});

// The secret is versioned: a rotation writes a new version and switches client_hmac.secret_version
// to it in its transaction, so a rotation that fails before its commit leaves the old secret active
// (1 December review, high finding).
describe('secret rotation across the database and the secret store', () => {
  type Created = { clientSubscriptionId: string; hmac: { keyId: string; secret: string } };
  const subscribed = async () => (await create()).json<Created>();
  const rotate = (subscriptionId: string, keyId: string) =>
    t.app.inject({
      method: 'POST',
      url: `/client-subscriptions/${subscriptionId}/secret/rotate`,
      headers: { authorization: tokenFor(CLIENT_A), 'content-type': 'application/json' },
      payload: { keyId },
    });
  const rows = (subscriptionId: string) =>
    database.db
      .selectFrom('client')
      .innerJoin('client_hmac', 'client_hmac.subscription_id', 'client.subscription_id')
      .select(['client.updated_at', 'client_hmac.key_id', 'client_hmac.secret_version'])
      .where('client.subscription_id', '=', subscriptionId)
      .executeTakeFirstOrThrow();
  // What a subscriber holding this secret sees: the mock callback verifies with the active secret.
  const verifies = async (keyId: string, secret: string) => {
    const body = '{"eventType":"WEE_Remand"}';
    const res = await t.app.inject({
      method: 'POST',
      url: '/mock-callback',
      headers: {
        'content-type': 'application/json',
        'x-key-id': keyId,
        'x-signature': sign(Buffer.from(secret, 'base64'), body),
      },
      payload: body,
    });
    return res.statusCode === 200;
  };
  const signsWith = async (keyId: string, version: string | null, secret: string) =>
    (await hmacFor(t).calculateSignature(keyId, version, 'payload')) === sign(Buffer.from(secret, 'base64'), 'payload');

  it('signs with the version the database names, and retires the replaced one after the commit', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    const before = await rows(clientSubscriptionId);
    expect(before.secret_version).toMatch(/^[0-9a-f]{32}$/);
    const res = await rotate(clientSubscriptionId, hmac.keyId);
    expect(res.statusCode).toBe(200);
    const { secret } = res.json<{ secret: string }>();
    const after = await rows(clientSubscriptionId);
    expect(after.secret_version).not.toBe(before.secret_version);
    expect(await signsWith(hmac.keyId, after.secret_version, secret)).toBe(true);
    expect(await verifies(hmac.keyId, secret)).toBe(true);
    expect(await verifies(hmac.keyId, hmac.secret)).toBe(false);
    // The old version is retired: only the new one can be read.
    expect(await t.secrets.getSecret(hmac.keyId, before.secret_version!)).toBeUndefined();
    expect(t.secrets.versionCount(hmac.keyId)).toBe(1);
  });

  it('keeps the old secret when the transaction fails after the new secret is written (late-failure probe)', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    const before = await rows(clientSubscriptionId);
    const setSecret = vi.spyOn(t.secrets, 'setSecret');
    failNextCommit();
    try {
      const res = await rotate(clientSubscriptionId, hmac.keyId);
      expect(res.statusCode).toBe(500);
      expect(errorOf(res.body)).toEqual({ error: 'internal_error', message: 'Internal server error' });
      // The new secret was written before the failure...
      expect(setSecret).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
    // ...but the database is unchanged, the stored active secret is the old one, and the client's
    // old secret still verifies. The unused version was retired.
    expect(await rows(clientSubscriptionId)).toEqual(before);
    expect(await t.subscriptions.activeSecret(hmac.keyId)).toBe(hmac.secret);
    expect(await verifies(hmac.keyId, hmac.secret)).toBe(true);
    expect(t.secrets.versionCount(hmac.keyId)).toBe(1);
    expect(
      t.audit.messages.map((m) => (m as { content: { responseStatus: number | null } }).content.responseStatus),
    ).toEqual([null, 201, null, 500]);
  });

  it('succeeds on a retry after a failed rotation', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    failNextCommit();
    try {
      expect((await rotate(clientSubscriptionId, hmac.keyId)).statusCode).toBe(500);
    } finally {
      vi.restoreAllMocks();
    }
    const retry = await rotate(clientSubscriptionId, hmac.keyId);
    expect(retry.statusCode).toBe(200);
    const { keyId, secret } = retry.json<{ keyId: string; secret: string }>();
    expect(keyId).toBe(hmac.keyId);
    expect(await verifies(keyId, secret)).toBe(true);
    expect(await verifies(keyId, hmac.secret)).toBe(false);
    expect(t.secrets.versionCount(keyId)).toBe(1);
  });

  it('writes nothing when the secret store refuses the new secret', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    const before = await rows(clientSubscriptionId);
    vi.spyOn(t.secrets, 'setSecret').mockRejectedValueOnce(new Error('vault unavailable'));
    const disable = vi.spyOn(t.secrets, 'disableSecretVersion');
    try {
      expect((await rotate(clientSubscriptionId, hmac.keyId)).statusCode).toBe(500);
      expect(disable).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
    expect(await rows(clientSubscriptionId)).toEqual(before);
    expect(await verifies(hmac.keyId, hmac.secret)).toBe(true);
  });

  // The COMMIT reached the database but its acknowledgement did not reach the service: the client
  // gets a 500, the new version is active, and it must not be retired. The client retries.
  it('keeps the new version when the commit succeeded but was reported as failed', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    const transaction = database.db.transaction.bind(database.db);
    vi.spyOn(database.db, 'transaction').mockImplementationOnce(() => {
      const builder = transaction();
      return {
        execute: async (fn: Parameters<typeof builder.execute>[0]) => {
          await builder.execute(fn);
          throw new Error('connection lost after COMMIT');
        },
      } as unknown as ReturnType<typeof transaction>;
    });
    const disable = vi.spyOn(t.secrets, 'disableSecretVersion');
    try {
      expect((await rotate(clientSubscriptionId, hmac.keyId)).statusCode).toBe(500);
      expect(disable).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
    const { secret_version } = await rows(clientSubscriptionId);
    expect(await t.secrets.getSecret(hmac.keyId, secret_version!)).toBeDefined();
    expect(await verifies(hmac.keyId, hmac.secret)).toBe(false);
    const retry = await rotate(clientSubscriptionId, hmac.keyId);
    expect(retry.statusCode).toBe(200);
    expect(await verifies(hmac.keyId, retry.json<{ secret: string }>().secret)).toBe(true);
  });

  it('still answers 200 when the replaced version cannot be retired', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    vi.spyOn(t.secrets, 'disableSecretVersion').mockRejectedValueOnce(new Error('vault unavailable'));
    try {
      const res = await rotate(clientSubscriptionId, hmac.keyId);
      expect(res.statusCode).toBe(200);
      expect(await verifies(hmac.keyId, res.json<{ secret: string }>().secret)).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
    // Left behind, never read.
    expect(t.secrets.versionCount(hmac.keyId)).toBe(2);
  });

  it('serialises two concurrent rotations on the row lock; the later one is active', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    const steps: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const first = t.subscriptions.rotateSubscriptionSecret(CLIENT_A, clientSubscriptionId, hmac.keyId, async () => {
      steps.push('first');
      await held;
    });
    await vi.waitFor(() => expect(steps).toEqual(['first']));
    const second = t.subscriptions.rotateSubscriptionSecret(CLIENT_A, clientSubscriptionId, hmac.keyId, () => {
      steps.push('second');
      return Promise.resolve();
    });
    // The second waits on the lock the first holds until it commits.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(steps).toEqual(['first']);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(steps).toEqual(['first', 'second']);
    expect(a.secret).not.toBe(b.secret);
    expect(await t.subscriptions.activeSecret(hmac.keyId)).toBe(b.secret);
    expect(await verifies(hmac.keyId, a.secret)).toBe(false);
    // The original and the first rotation's versions are both retired.
    expect(t.secrets.versionCount(hmac.keyId)).toBe(1);
  });

  it('answers both of two concurrent rotation requests, leaving one of their secrets active', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    const responses = await Promise.all([
      rotate(clientSubscriptionId, hmac.keyId),
      rotate(clientSubscriptionId, hmac.keyId),
    ]);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
    const secrets = responses.map((r) => r.json<{ secret: string }>().secret);
    const active = await t.subscriptions.activeSecret(hmac.keyId);
    expect(secrets).toContain(active);
    expect(t.secrets.versionCount(hmac.keyId)).toBe(1);
  });

  it('answers 404 to a rotation that waited for a delete of the subscription', async () => {
    const { clientSubscriptionId, hmac } = await subscribed();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let deleting = false;
    const deletion = t.subscriptions.deleteClientSubscription(CLIENT_A, clientSubscriptionId, async () => {
      deleting = true;
      await held;
    });
    await vi.waitFor(() => expect(deleting).toBe(true));
    const setSecret = vi.spyOn(t.secrets, 'setSecret');
    try {
      const rotation = t.subscriptions.rotateSubscriptionSecret(CLIENT_A, clientSubscriptionId, hmac.keyId);
      await new Promise((resolve) => setTimeout(resolve, 100));
      release();
      await deletion;
      await expect(rotation).rejects.toThrow('keyId does not match the key of this subscription');
      expect(setSecret).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  // A row written before V1.017, or by the Java service, has no version: its latest version is used.
  describe('a key with no recorded version', () => {
    const legacy = async () => {
      const created = await subscribed();
      await database.db
        .updateTable('client_hmac')
        .set({ secret_version: null })
        .where('subscription_id', '=', created.clientSubscriptionId)
        .execute();
      return created;
    };

    it('signs with the latest version', async () => {
      const { hmac } = await legacy();
      expect(await signsWith(hmac.keyId, null, hmac.secret)).toBe(true);
      expect(await verifies(hmac.keyId, hmac.secret)).toBe(true);
    });

    it('records the current version before rotating, so a late failure still keeps the old secret', async () => {
      const { clientSubscriptionId, hmac } = await legacy();
      const original = await t.secrets.latestVersion(hmac.keyId);
      failNextCommit();
      try {
        expect((await rotate(clientSubscriptionId, hmac.keyId)).statusCode).toBe(500);
      } finally {
        vi.restoreAllMocks();
      }
      expect((await rows(clientSubscriptionId)).secret_version).toBe(original);
      expect(await verifies(hmac.keyId, hmac.secret)).toBe(true);

      const retry = await rotate(clientSubscriptionId, hmac.keyId);
      expect(retry.statusCode).toBe(200);
      expect(await verifies(hmac.keyId, retry.json<{ secret: string }>().secret)).toBe(true);
      expect(t.secrets.versionCount(hmac.keyId)).toBe(1);
    });

    it('fails the rotation, changing nothing, when the secret store has no secret for the key', async () => {
      const { clientSubscriptionId, hmac } = await legacy();
      await t.secrets.deleteSecret(hmac.keyId);
      expect((await rotate(clientSubscriptionId, hmac.keyId)).statusCode).toBe(500);
      expect((await rows(clientSubscriptionId)).secret_version).toBeNull();
    });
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

  it('audits and echoes an upper-case correlation id in lower case', async () => {
    const res = await t.app.inject({
      url: '/event-types',
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': 'B5C0AD7E-4B4F-4D5F-9D6A-111111111111' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-correlation-id']).toBe('b5c0ad7e-4b4f-4d5f-9d6a-111111111111');
    const [request] = t.audit.messages as { content: { correlationId: string } }[];
    expect(request!.content.correlationId).toBe('b5c0ad7e-4b4f-4d5f-9d6a-111111111111');
  });

  it.each(['not-a-uuid', '1-1-1-1-1'])('refuses the correlation id %s with 400, before auditing', async (id) => {
    const res = await t.app.inject({
      url: '/event-types',
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': id },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'X-Correlation-Id must be a UUID' });
    expect(res.headers['x-correlation-id']).toMatch(UUID);
    expect(t.audit.messages).toEqual([]);
  });

  it('treats an empty correlation id as absent', async () => {
    const res = await t.app.inject({
      url: '/event-types',
      headers: { authorization: tokenFor(CLIENT_A), 'x-correlation-id': '' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-correlation-id']).toMatch(UUID);
  });

  it('refuses a route not configured for auditing', async () => {
    const res = await t.app.inject({
      url: `/client-subscriptions/${CLIENT_A}/hearing-events/${CLIENT_B}`,
      headers: { authorization: tokenFor(CLIENT_A) },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'forbidden', message: 'This route is not configured for auditing' });
  });

  it('answers the hearing-events route with 501 when auditing is off', async () => {
    const unaudited = await buildTestApp(database, { audit: false });
    try {
      const res = await unaudited.app.inject({
        url: `/client-subscriptions/${CLIENT_A}/hearing-events/${CLIENT_B}`,
        headers: { authorization: tokenFor(CLIENT_A) },
      });
      expect(res.statusCode).toBe(501);
      expect(res.json()).toEqual({ error: 'not_implemented', message: 'Not implemented' });
    } finally {
      await unaudited.close();
    }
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
// Java (and the parity port, branch `parity`) commit first and then answer 403 (MS05 review, finding F01).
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
    expect(res.json()).toEqual({ error: 'forbidden', message: 'Audit failure' });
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

  // With the default (false) the client gets the handler's response (Java runs the handler again).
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

// One structured event per error: http.request.rejected at warn for a 4xx, without a stack;
// http.request.failed at error for a 5xx, with it.
describe('error log events', () => {
  const { logger, lines } = capturingLogger();
  let logged: TestApp;
  beforeAll(async () => {
    logged = await buildTestApp(database, { logger });
  });
  afterAll(() => logged.close());

  const errorLines = () => lines().filter((line) => line.component === 'http');
  const post = (body: unknown, clientId = CLIENT_A) =>
    logged.app.inject({
      method: 'POST',
      url: '/client-subscriptions',
      headers: { authorization: tokenFor(clientId), 'content-type': 'application/json' },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('logs each 4xx with its status, code and reason, without a stack', async () => {
    const first = (await post(validRequest)).json<{ clientSubscriptionId: string }>();
    await post(validRequest);
    await post({ ...validRequest, eventTypes: ['ZZZ'] }, CLIENT_B);
    await logged.app.inject({
      url: `/client-subscriptions/${first.clientSubscriptionId}`,
      headers: { authorization: tokenFor(CLIENT_B) },
    });
    await post({ ...validRequest, eventTypes: [] }, CLIENT_B);

    expect(
      errorLines().map((line) => [line.level, line.event, line.statusCode, line.code, line.reason, 'err' in line]),
    ).toEqual([
      [
        'warn',
        'http.request.rejected',
        409,
        'conflict',
        `A subscription already exists for this client: ${first.clientSubscriptionId}`,
        false,
      ],
      ['warn', 'http.request.rejected', 400, 'invalid_request', 'Unknown event types: ZZZ', false],
      ['warn', 'http.request.rejected', 404, 'not_found', 'Subscription not found', false],
      [
        'warn',
        'http.request.rejected',
        400,
        'invalid_request',
        'body/eventTypes must NOT have fewer than 1 items',
        false,
      ],
    ]);
    expect(errorLines()[0]).toMatchObject({ method: 'POST', path: '/client-subscriptions' });
  });

  it('logs an unknown path at debug', async () => {
    const res = await logged.app.inject({ url: '/actuator/env' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found', message: 'Route not found' });
    expect(errorLines().at(-1)).toMatchObject({ level: 'debug', event: 'http.route.not_found', path: '/actuator/env' });
  });

  it('answers a body over 1 MiB with 413', async () => {
    const res = await post(JSON.stringify({ ...validRequest, padding: 'x'.repeat(1_100_000) }));
    expect(res.statusCode).toBe(413);
    expect(errorOf(res.body)).toEqual({ error: 'payload_too_large', message: 'Request body is too large' });
  });
});
