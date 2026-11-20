import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { startStubServer, type StubServer } from '../helpers/stub-server.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { unverifiedToken } from '../helpers/tokens.js';

// Real responses, checked against openapi/openapi-spec.yml: each status the spec documents with a
// JSON body is validated against that response's schema. The service's own schemas are derived from
// the spec by hand, so this is what catches them drifting apart.

interface Spec {
  paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, unknown> }> }>>;
}

const spec = parse(readFileSync(new URL('../../openapi/openapi-spec.yml', import.meta.url), 'utf8')) as Spec;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addSchema({ ...spec, $id: 'spec' });

const CLIENT = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const MATERIAL_ID = '6c198796-08bb-4803-b456-fa0c29ca6021';
const authorization = `Bearer ${unverifiedToken({ azp: CLIENT })}`;
const json = { authorization, 'content-type': 'application/json' };
const pointer = (part: string) => part.replaceAll('~', '~0').replaceAll('/', '~1');

const checked: string[] = [];

// Validates the body against the spec's schema for this path, method and status.
function expectConforms(path: string, method: string, response: LightMyRequestResponse): void {
  const documented = spec.paths[path]?.[method]?.responses[String(response.statusCode)];
  expect(documented, `${method.toUpperCase()} ${path} ${response.statusCode} is not in the spec`).toBeDefined();
  checked.push(`${method.toUpperCase()} ${path} ${response.statusCode}`);
  if (!documented?.content?.['application/json']) return;
  expect(response.headers['content-type']).toMatch(/^application\/json/);
  const ref = `spec#/paths/${pointer(path)}/${method}/responses/${response.statusCode}/content/application~1json/schema`;
  const validate = ajv.getSchema(ref);
  expect(validate, ref).toBeDefined();
  const valid = validate!(response.json());
  expect(valid ? [] : validate!.errors, `${method.toUpperCase()} ${path} ${response.statusCode}`).toEqual([]);
}

let database: TestDatabase;
let material: StubServer;
let t: TestApp;

beforeAll(async () => {
  database = await createTestDatabase();
  material = await startStubServer();
  material.routes.push((req) =>
    req.url.includes('/metadata')
      ? {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ materialId: MATERIAL_ID, fileName: 'a.pdf' }),
        }
      : req.url.includes('/content')
        ? { body: `${material.url}/blob` }
        : req.url === '/blob'
          ? { headers: { 'content-type': 'application/pdf' }, body: '%PDF' }
          : undefined,
  );
  t = await buildTestApp(database, { materialUrl: material.url, audit: false });
});

afterAll(async () => {
  await t.close();
  await material.close();
  await database.drop();
});

describe('responses conform to the OpenAPI spec', () => {
  const SUB = '/client-subscriptions/{clientSubscriptionId}';
  let subscriptionId: string;
  let keyId: string;

  it('GET /event-types', async () => {
    expectConforms('/event-types', 'get', await t.app.inject({ url: '/event-types', headers: { authorization } }));
  });

  it('POST /client-subscriptions: 201, 400', async () => {
    const valid = {
      notificationEndpoint: { callbackUrl: 'https://client.example.org/cb' },
      eventTypes: ['WEE_Remand'],
    };
    const created = await t.app.inject({ method: 'POST', url: '/client-subscriptions', headers: json, payload: valid });
    expectConforms('/client-subscriptions', 'post', created);
    ({ clientSubscriptionId: subscriptionId } = created.json<{ clientSubscriptionId: string }>());
    keyId = created.json<{ hmac: { keyId: string } }>().hmac.keyId;
    for (const payload of [{ eventTypes: [] }, { ...valid, eventTypes: ['NOPE'] }]) {
      expectConforms(
        '/client-subscriptions',
        'post',
        await t.app.inject({
          method: 'POST',
          url: '/client-subscriptions',
          headers: { ...json, authorization: `Bearer ${unverifiedToken({ azp: OTHER })}` },
          payload,
        }),
      );
    }
  });

  it(`GET ${SUB}: 200, 404`, async () => {
    expectConforms(
      SUB,
      'get',
      await t.app.inject({ url: `/client-subscriptions/${subscriptionId}`, headers: { authorization } }),
    );
    expectConforms(
      SUB,
      'get',
      await t.app.inject({ url: `/client-subscriptions/${OTHER}`, headers: { authorization } }),
    );
  });

  it(`PUT ${SUB}: 200, 400, 404`, async () => {
    const body = {
      notificationEndpoint: { callbackUrl: 'https://client.example.org/v2' },
      eventTypes: ['WEE_Detention'],
    };
    expectConforms(
      SUB,
      'put',
      await t.app.inject({
        method: 'PUT',
        url: `/client-subscriptions/${subscriptionId}`,
        headers: json,
        payload: body,
      }),
    );
    expectConforms(
      SUB,
      'put',
      await t.app.inject({ method: 'PUT', url: `/client-subscriptions/${subscriptionId}`, headers: json, payload: {} }),
    );
    expectConforms(
      SUB,
      'put',
      await t.app.inject({ method: 'PUT', url: `/client-subscriptions/${OTHER}`, headers: json, payload: body }),
    );
  });

  it(`POST ${SUB}/secret/rotate: 200, 400, 404`, async () => {
    const url = `/client-subscriptions/${subscriptionId}/secret/rotate`;
    const path = `${SUB}/secret/rotate`;
    expectConforms(path, 'post', await t.app.inject({ method: 'POST', url, headers: json, payload: { keyId } }));
    expectConforms(path, 'post', await t.app.inject({ method: 'POST', url, headers: json, payload: {} }));
    expectConforms(
      path,
      'post',
      await t.app.inject({ method: 'POST', url, headers: json, payload: { keyId: 'kid-v1-x' } }),
    );
  });

  it(`GET ${SUB}/documents/{documentId}: 200, 404`, async () => {
    const path = `${SUB}/documents/{documentId}`;
    const documentId = crypto.randomUUID();
    await database.db
      .insertInto('document_mapping')
      .values({ document_id: documentId, material_id: MATERIAL_ID, event_type_id: 39, created_at: new Date() })
      .execute();
    const ok = await t.app.inject({
      url: `/client-subscriptions/${subscriptionId}/documents/${documentId}`,
      headers: { authorization },
    });
    expect(ok.headers['content-type']).toBe('application/pdf');
    expectConforms(path, 'get', ok);
    expectConforms(
      path,
      'get',
      await t.app.inject({
        url: `/client-subscriptions/${subscriptionId}/documents/${OTHER}`,
        headers: { authorization },
      }),
    );
  });

  it('POST /notifications: 202', async () => {
    const event = {
      eventId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
      materialId: MATERIAL_ID,
      hearingId: '7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a',
      eventType: 'WEE_Remand',
      timestamp: '2024-01-15T10:30:00Z',
      defendant: { masterDefendantId: '8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111', name: 'A', cases: [{ urn: 'X' }] },
    };
    expectConforms(
      '/notifications',
      'post',
      await t.app.inject({ method: 'POST', url: '/notifications', headers: json, payload: event }),
    );
  });

  it(`DELETE ${SUB}: 204, 404`, async () => {
    const url = `/client-subscriptions/${subscriptionId}`;
    expectConforms(SUB, 'delete', await t.app.inject({ method: 'DELETE', url, headers: { authorization } }));
    expectConforms(SUB, 'delete', await t.app.inject({ method: 'DELETE', url, headers: { authorization } }));
  });

  it('the check itself refuses a body that breaks the spec', () => {
    const validate = ajv.getSchema(
      `spec#/paths/${pointer('/client-subscriptions')}/post/responses/201/content/application~1json/schema`,
    )!;
    expect(validate({ clientSubscriptionId: 'x', eventTypes: [] })).toBe(false);
  });

  it('checked every documented response above', () => {
    expect(checked).toHaveLength(17);
  });
});
