import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventPayload } from '../../src/modules/notifications/schemas.js';
import { ClientSubscriptionRequest, SubscriptionParams } from '../../src/modules/subscriptions/schemas.js';
import { registerErrorHandlers } from '../../src/platform/http/error-handler.js';
import { AJV_OPTIONS } from '../../src/platform/http/schemas.js';
import { silentLogger } from '../helpers/logging.js';

// The request schemas, compiled by Fastify with the service's Ajv options and answered by its error
// handler, without the rest of the app.

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ ajv: AJV_OPTIONS });
  registerErrorHandlers(app, silentLogger());
  app.post('/event', { schema: { body: EventPayload } }, (request) => request.body);
  app.post('/subscription', { schema: { body: ClientSubscriptionRequest } }, (request) => request.body);
  app.get(
    '/subscription/:clientSubscriptionId',
    { schema: { params: SubscriptionParams } },
    (request) => request.params,
  );
  await app.ready();
});

afterAll(() => app.close());

const event = {
  eventId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  materialId: '6c198796-08bb-4803-b456-fa0c29ca6021',
  hearingId: '7f3b0726-ab6e-8579-2bb4-dd0870bcbf5a',
  eventType: 'PRISON_COURT_REGISTER_GENERATED',
  timestamp: '2024-01-15T10:30:00Z',
  defendant: {
    masterDefendantId: '8b8f1c3a-9a41-4f0f-b8a0-1c23d9e8a111',
    name: 'John Doe',
    dateOfBirth: '1990-02-28',
    custodyEstablishmentDetails: { emailAddress: 'prison@example.com' },
    cases: [{ urn: 'CT98KRYCAP' }],
  },
};

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
const withEvent = (patch: Record<string, unknown>, defendant: Record<string, unknown> = {}) => ({
  ...event,
  ...patch,
  defendant: { ...event.defendant, ...defendant },
});

describe('EventPayload', () => {
  it('accepts a valid event', async () => {
    expect((await post('/event', event)).statusCode).toBe(200);
  });

  it.each([
    '2024-01-15T10:30:00Z',
    '2024-01-15T10:30:00.123456789Z',
    '2024-01-15T11:30:00+01:00',
    '2024-02-29T10:30:00Z',
    '2024-01-15t10:30:00z',
  ])('accepts the timestamp %s (RFC 3339 date-time)', async (timestamp) => {
    expect((await post('/event', withEvent({ timestamp }))).statusCode).toBe(200);
  });

  it.each<[string | number, string]>([
    ['2024-02-30T10:30:00Z', 'no 30 February'],
    ['2023-02-29T10:30:00Z', 'not a leap year'],
    ['2024-01-15T10:30Z', 'no seconds'],
    ['2024-01-15T10:30:00', 'no offset'],
    ['2024-01-15', 'a date'],
    ['1730368800', 'epoch seconds as a string'],
    [1730368800, 'epoch seconds as a number'],
  ])('rejects the timestamp %s (%s)', async (timestamp) => {
    const response = await post('/event', withEvent({ timestamp }));
    expect(response.statusCode).toBe(400);
    const body = response.json<{ error: string; message: string }>();
    expect(body.error).toBe('invalid_request');
    expect(body.message).toContain('timestamp');
  });

  it.each([
    ['1-1-1-1-1', 'short groups'],
    ['urn:uuid:3fa85f64-5717-4562-b3fc-2c963f66afa6', 'a URN'],
    ['{3fa85f64-5717-4562-b3fc-2c963f66afa6}', 'braces'],
    ['3fa85f6457174562b3fc2c963f66afa6', 'no hyphens'],
    ['3fa85f64-5717-4562-b3fc-2c963f66afaz', 'not hexadecimal'],
  ])('rejects the id %s (%s)', async (eventId) => {
    expect((await post('/event', withEvent({ eventId }))).statusCode).toBe(400);
  });

  it('accepts an upper-case id', async () => {
    expect((await post('/event', withEvent({ eventId: event.eventId.toUpperCase() }))).statusCode).toBe(200);
  });

  it.each([
    ['prison@example.com', 200],
    ['first.last+tag@sub.example.co.uk', 200],
    ['not an email', 400],
    ['a@b', 400],
    ['@example.com', 400],
  ])('validates the email address %s', async (emailAddress, status) => {
    const response = await post('/event', withEvent({}, { custodyEstablishmentDetails: { emailAddress } }));
    expect(response.statusCode).toBe(status);
  });

  it.each(['1990-02-30', '1990-2-3', '19900203'])('rejects the date of birth %s', async (dateOfBirth) => {
    expect((await post('/event', withEvent({}, { dateOfBirth }))).statusCode).toBe(400);
  });

  it('rejects a number where a string is expected, rather than converting it', async () => {
    expect((await post('/event', withEvent({ eventType: 42 }))).statusCode).toBe(400);
  });

  it('rejects null for an optional field', async () => {
    expect((await post('/event', withEvent({}, { dateOfBirth: null }))).statusCode).toBe(400);
  });

  it('drops fields the schema does not know', async () => {
    const response = await post('/event', withEvent({ extra: 1 }, { extra: 2 }));
    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty('extra');
    expect(response.json<{ defendant: object }>().defendant).not.toHaveProperty('extra');
  });

  it('reports the first missing field', async () => {
    const response = await post('/event', { eventType: 'WEE_Remand' });
    expect(response.json()).toEqual({
      error: 'invalid_request',
      message: "body must have required property 'eventId'",
    });
  });
});

describe('ClientSubscriptionRequest', () => {
  const valid = { notificationEndpoint: { callbackUrl: 'https://client.example.org/cb' }, eventTypes: ['WEE_Remand'] };

  it.each([
    [
      { ...valid, notificationEndpoint: { callbackUrl: 'http://x' } },
      'body/notificationEndpoint/callbackUrl must match pattern "^https://.*$"',
    ],
    [{ ...valid, eventTypes: [] }, 'body/eventTypes must NOT have fewer than 1 items'],
    [{ notificationEndpoint: valid.notificationEndpoint }, "body must have required property 'eventTypes'"],
    [{ ...valid, eventTypes: null }, 'body/eventTypes must be array'],
    [{ ...valid, eventTypes: 'WEE_Remand' }, 'body/eventTypes must be array'],
    [{ ...valid, eventTypes: [null] }, 'body/eventTypes/0 must be string'],
  ])('rejects %j with "%s"', async (body, message) => {
    expect((await post('/subscription', body)).json()).toEqual({ error: 'invalid_request', message });
  });

  it('accepts a valid request', async () => {
    expect((await post('/subscription', valid)).statusCode).toBe(200);
  });
});

describe('path ids', () => {
  it.each([
    ['aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44', 200],
    ['AA12F3DD-4CC1-4DA7-B9EA-552FA3B9BC44', 200],
    ['abc', 400],
    ['1-1-1-1-1', 400],
  ])('%s -> %i', async (id, status) => {
    const response = await app.inject({ url: `/subscription/${id}` });
    expect(response.statusCode).toBe(status);
    if (status === 400) {
      expect(response.json()).toEqual({
        error: 'invalid_request',
        message: 'params/clientSubscriptionId must match format "uuid"',
      });
    }
  });
});

describe('Fastify request errors', () => {
  it.each([
    ['malformed JSON', '{oops', 'application/json', 400, 'invalid_request'],
    ['an empty JSON body', '', 'application/json', 400, 'invalid_request'],
    ['an unsupported content type', '<x/>', 'application/xml', 415, 'unsupported_media_type'],
    ['a text body where an object is expected', 'x', 'text/plain', 400, 'invalid_request'],
  ])('answers %s with %i %s', async (_name, payload, contentType, status, error) => {
    const response = await app.inject({
      method: 'POST',
      url: '/subscription',
      headers: { 'content-type': contentType },
      payload,
    });
    expect(response.statusCode).toBe(status);
    expect(response.json<{ error: string }>().error).toBe(error);
  });

  it('answers an unknown route with 404 not_found', async () => {
    expect((await app.inject({ url: '/nope' })).json()).toEqual({ error: 'not_found', message: 'Route not found' });
  });
});
