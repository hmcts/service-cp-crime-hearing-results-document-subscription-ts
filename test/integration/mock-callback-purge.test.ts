import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sign } from '../../src/platform/secrets/hmac.js';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { silentLogger } from '../helpers/logging.js';
import { unverifiedToken } from '../helpers/tokens.js';
import { DocumentService } from '../../src/modules/documents/service.js';
import { MaterialClient } from '../../src/modules/documents/material-client.js';
import { HttpClient } from '../../src/platform/http/client.js';

const CLIENT = '33333333-3333-3333-3333-333333333333';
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

describe('mock callback (DEVELOPER, DEV and SIT only)', () => {
  const post = (body: string, headers: Record<string, string>) =>
    t.app.inject({
      method: 'POST',
      url: '/mock-callback',
      headers: { 'content-type': 'application/json', ...headers },
      payload: body,
    });

  it('accepts a correctly signed body, verbatim, and lists what it received', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/client-subscriptions',
      headers: { authorization: `Bearer ${unverifiedToken({ azp: CLIENT })}`, 'content-type': 'application/json' },
      payload: { notificationEndpoint: { callbackUrl: 'https://client.example.org/cb' }, eventTypes: ['WEE_Remand'] },
    });
    const { hmac } = created.json<{ hmac: { keyId: string; secret: string } }>();
    const secret = Buffer.from(hmac.secret, 'base64');
    const body = '{"eventType":"WEE_Remand", "spacing":"kept"}';
    const ok = await post(body, { 'x-key-id': hmac.keyId, 'x-signature': sign(secret, body) });
    expect(ok.statusCode).toBe(200);
    const bad = await post(body, { 'x-key-id': hmac.keyId, 'x-signature': sign(secret, `${body} `) });
    expect(bad.statusCode).toBe(401);
    expect(bad.json()).toEqual({ error: 'unauthorized', message: 'Unknown key or invalid signature' });
    // A key id with no subscription.
    const unknown = await post(body, { 'x-key-id': 'kid-v1-b', 'x-signature': sign(secret, body) });
    expect(unknown.statusCode).toBe(401);

    const received = await t.app.inject({ url: '/mock-callback/received' });
    expect(received.headers['content-type']).toMatch(/^application\/json/);
    expect(received.body).toBe(`[${body}]`);
    await t.app.inject({ method: 'DELETE', url: '/mock-callback/received' });
    expect((await t.app.inject({ url: '/mock-callback/received' })).body).toBe('[]');
  });

  it('answers a missing signature header with 400', async () => {
    const res = await post('{}', { 'x-key-id': 'kid-v1-a' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'invalid_request',
      message: "headers must have required property 'x-signature'",
    });
  });

  it('is not registered outside DEVELOPER, DEV and SIT', async () => {
    const ste = await buildTestApp(database, {
      env: { ENVIRONMENT_NAME: 'UNKNOWN' },
      audit: false,
    });
    try {
      expect((await ste.app.inject({ url: '/mock-callback/received' })).statusCode).toBe(404);
    } finally {
      await ste.close();
    }
  });
});

describe('document purge', () => {
  it('deletes mappings older than the cutoff in batches and keeps newer ones', async () => {
    const http = new HttpClient(silentLogger(), 1000);
    const documents = new DocumentService(
      database.db,
      new MaterialClient(http, 'http://127.0.0.1:9', 'x', silentLogger()),
      silentLogger(),
    );
    const old = new Date('2026-01-01T00:00:00Z');
    const rows = Array.from({ length: 5 }, (_, i) => ({
      document_id: `00000000-0000-4000-8000-00000000000${i}`,
      material_id: '6c198796-08bb-4803-b456-fa0c29ca6021',
      event_type_id: 1,
      created_at: i < 4 ? old : new Date(),
    }));
    await database.db.insertInto('document_mapping').values(rows).execute();

    expect(await documents.purgeOlderThan(new Date('2026-02-01T00:00:00Z'), 3)).toBe(4);
    expect(await documents.count()).toBe(1);
    await http.close();
  });
});
