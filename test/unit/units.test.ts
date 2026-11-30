import { mapError } from '../../src/http/error-handler.js';
import { describe, expect, it, vi } from 'vitest';
import { buildAuditMessage } from '../../src/audit/audit.js';
import { isExemptFromValidation } from '../../src/auth/policy.js';
import { HttpClient, HttpStatusError } from '../../src/clients/http.js';
import { MaterialClient } from '../../src/clients/material-client.js';
import { isValidEmail } from '../../src/email.js';
import { isValidSignature, sign } from '../../src/hmac.js';
import { fullSecretName } from '../../src/secret-store.js';
import {
  PermanentMessageError,
  processWithRetry,
  retryDelayMs,
  type WrappedMessage,
} from '../../src/servicebus/queues.js';
import { documentIdFor } from '../../src/services/document-service.js';
import { instantFromJson, InstantParseError, instantString, timestampToInstant } from '../../src/time.js';
import { canonicalUuid } from '../../src/uuid.js';
import { silentLogger } from '../helpers/logging.js';
import { startStubServer } from '../helpers/stub-server.js';

// Expected values are what the Java service's Jackson 3 InstantDeserializer and Jackson 2 writer
// produce for the same JSON value (checked against the jars in the Java image, 8,206 values in all).
describe('Instant parsing and formatting (Jackson InstantDeserializer, ISO_INSTANT)', () => {
  it.each([
    ['2024-01-15T10:30:00Z', '2024-01-15T10:30:00Z'],
    ['2024-01-15T10:30:00.000Z', '2024-01-15T10:30:00Z'],
    ['2024-01-15T10:30:00.120Z', '2024-01-15T10:30:00.120Z'],
    ['2024-01-15T10:30:00.1234Z', '2024-01-15T10:30:00.123400Z'],
    ['2024-01-15T10:30:00.123456789Z', '2024-01-15T10:30:00.123456789Z'],
    ['2024-01-15T11:30:00+01:00', '2024-01-15T10:30:00Z'],
    ['2024-01-15t10:30:00z', '2024-01-15T10:30:00Z'],
    ['2024-01-15T24:00:00Z', '2024-01-16T00:00:00Z'],
    ['2024-12-31T23:59:60Z', '2024-12-31T23:59:59Z'],
    ['2024-01-15T10:00:00+01:00:30', '2024-01-15T08:59:30Z'],
    ['2024-01-15T10:00:00+0000', '2024-01-15T10:00:00Z'],
    ['2024-01-15T10:00:00+00', '2024-01-15T10:00:00Z'],
    ['2024-01-15T10:00:00.Z', '2024-01-15T10:00:00Z'],
    ['\t2024-01-15T10:00:00Z ', '2024-01-15T10:00:00Z'],
    ['+10000-01-01T00:00:00Z', '+10000-01-01T00:00:00Z'],
    ['-0001-01-01T00:00:00Z', '-0001-01-01T00:00:00Z'],
  ])('reads the string %s as %s', (input, expected) => {
    expect(instantFromJson(input)).toBe(expected);
  });

  it.each([
    '2024-02-30T10:00:00Z',
    '2023-02-29T10:00:00Z',
    '2024-01-15T24:00:01Z',
    '2024-06-30T22:59:60Z',
    '2024-01-15T10:60:00Z',
    '2024-01-15T10:00Z',
    '2024-01-15T10:00:00+0100',
    '2024-01-15T10:00:00+19:00',
    '2024-01-15T10:00:00.1234567890Z',
    '+2024-01-15T10:00:00Z',
    '10000-01-01T00:00:00Z',
    '2024-01-15',
    '2024-01-15T10:30:00',
    '1.2.3',
    '1e9',
    '99999999999999999999',
    'yesterday',
    // Epoch seconds, which Jackson reads (MS05 review: ISO-8601 only).
    '1730368800',
    '1730368800.5',
    '-1.5',
    '+5',
    '.5',
  ])('rejects the string %s', (input) => {
    expect(() => instantFromJson(input)).toThrow(InstantParseError);
  });

  it('reads an empty or blank string as null', () => {
    expect(instantFromJson('')).toBeUndefined();
    expect(instantFromJson('  ')).toBeUndefined();
  });

  // Jackson reads a JSON number as epoch seconds (MS05 review: ISO-8601 strings only).
  it.each([1730368800, 1730368800.5, -5, true, {}, ['2024-01-15T10:00:00Z']])('rejects the JSON value %j', (value) => {
    expect(() => instantFromJson(value)).toThrow(InstantParseError);
  });

  it('formats a Date with millisecond precision', () => {
    expect(instantString(new Date('2026-10-20T16:50:07.950Z'))).toBe('2026-10-20T16:50:07.950Z');
    expect(instantString(new Date('2026-10-20T16:50:07.000Z'))).toBe('2026-10-20T16:50:07Z');
  });

  it('keeps the microseconds of a Postgres timestamp', () => {
    expect(timestampToInstant('2026-10-31 18:21:30.792429')).toBe('2026-10-31T18:21:30.792429Z');
    expect(timestampToInstant('2026-10-31 18:21:30.79')).toBe('2026-10-31T18:21:30.790Z');
    expect(timestampToInstant('2026-10-31 18:21:30')).toBe('2026-10-31T18:21:30Z');
  });
});

// Canonical form only (MS05 review). The rejected non-canonical forms are ones Java's
// UUID.fromString accepts ("1-1-1-1-1", "+1-1-1-1-1", "7fffffffffffffff-1-1-1-1").
describe('canonicalUuid', () => {
  it('accepts the canonical form, in lower case', () => {
    expect(canonicalUuid('3FA85F64-5717-4562-B3FC-2C963F66AFA6')).toBe('3fa85f64-5717-4562-b3fc-2c963f66afa6');
    expect(canonicalUuid('3fa85f64-5717-4562-b3fc-2c963f66afa6')).toBe('3fa85f64-5717-4562-b3fc-2c963f66afa6');
  });

  it.each([
    '',
    '1-1-1-1-1',
    '+1-1-1-1-1',
    '7fffffffffffffff-1-1-1-1',
    '3fa85f64-5717-4562-b3fc-2c963f66afa',
    '3fa85f64-5717-4562-b3fc-2c963f66afa6a',
    '3fa85f6457174562b3fc2c963f66afa6',
    '{3fa85f64-5717-4562-b3fc-2c963f66afa6}',
    ' 3fa85f64-5717-4562-b3fc-2c963f66afa6',
    'g fa85f64-5717-4562-b3fc-2c963f66afa6',
  ])('rejects %j', (input) => {
    expect(canonicalUuid(input)).toBeUndefined();
  });
});

describe('HMAC', () => {
  it('signs with HMAC-SHA256 and base64, as HmacSigningService does (checked with openssl)', () => {
    const secret = Buffer.from('stub-hmac-secret-key-for-testing');
    expect(sign(secret, '{"a":1}')).toBe('nVL6fNeTIeZQV6opBZP2YRoiJuNPqeP+3qCdUW3AI7g=');
    expect(isValidSignature(secret, '{"a":1}', sign(secret, '{"a":1}'))).toBe(true);
    expect(isValidSignature(secret, '{"a":2}', sign(secret, '{"a":1}'))).toBe(false);
    expect(isValidSignature(secret, '{"a":1}', 'short')).toBe(false);
  });

  it('names Key Vault secrets hrds-<keyId>-hmac and rejects other characters', () => {
    expect(fullSecretName('kid-v1-abc')).toBe('hrds-kid-v1-abc-hmac');
    expect(() => fullSecretName('kid/../x')).toThrow();
  });
});

describe('queue retries', () => {
  const delays = [0, 1000, 5000];
  const wrapped = (failureCount: number): WrappedMessage => ({
    correlationId: 'c',
    failureCount,
    targetUrl: 'https://cb',
    message: '{}',
  });

  it('repeats the last delay once the list runs out', () => {
    expect([0, 1, 2, 3, 50].map((n) => retryDelayMs(delays, n))).toEqual([0, 1000, 5000, 5000, 5000]);
  });

  it('re-queues a failed attempt with the next failure count and completes this one', async () => {
    const requeue = { queueMessage: vi.fn(() => Promise.resolve()) };
    const onError = vi.fn();
    await processWithRetry('q', wrapped(2), () => Promise.reject(new Error('boom')), { maxTries: 5, requeue, onError });
    expect(requeue.queueMessage).toHaveBeenCalledWith('q', 'https://cb', '{}', 3);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 3, false);
  });

  it('throws once the tries are used up, so the message dead-letters', async () => {
    const requeue = { queueMessage: vi.fn(() => Promise.resolve()) };
    await expect(
      processWithRetry('q', wrapped(4), () => Promise.reject(new Error('boom')), {
        maxTries: 5,
        requeue,
        onError: () => {},
      }),
    ).rejects.toThrow('boom');
    expect(requeue.queueMessage).not.toHaveBeenCalled();
  });

  // Java re-queues every failure until maxTries (MS05 review).
  it('dead-letters a permanent failure on its first attempt', async () => {
    const requeue = { queueMessage: vi.fn(() => Promise.resolve()) };
    const onError = vi.fn();
    const failure = new PermanentMessageError('cannot be processed');
    await expect(
      processWithRetry('q', wrapped(0), () => Promise.reject(failure), { maxTries: 5, requeue, onError }),
    ).rejects.toBe(failure);
    expect(onError).toHaveBeenCalledWith(failure, 1, true);
    expect(requeue.queueMessage).not.toHaveBeenCalled();
  });
});

describe('documentIdFor', () => {
  const event = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
  const material = '6c198796-08bb-4803-b456-fa0c29ca6021';

  it('gives the same version 5 UUID for the same event and material', () => {
    const id = documentIdFor(event, material);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(documentIdFor(event, material)).toBe(id);
  });

  it('gives different ids for a different event or material', () => {
    const id = documentIdFor(event, material);
    expect(documentIdFor(material, event)).not.toBe(id);
    expect(documentIdFor('3fa85f64-5717-4562-b3fc-2c963f66afa7', material)).not.toBe(id);
    expect(documentIdFor(event, '6c198796-08bb-4803-b456-fa0c29ca6022')).not.toBe(id);
  });
});

describe('audit message', () => {
  it('matches the library’s wire format', () => {
    const message = buildAuditMessage(
      {
        eventName: 'hrds.update-client-subscription',
        action: 'Update',
        pathParams: ['clientSubscriptionId', 'missing'],
      },
      {
        correlationId: '0b9a3c1e-6c55-4e8a-9d1e-222222222222',
        userId: undefined,
        clientId: 'not-a-uuid',
        pathParams: { clientSubscriptionId: 'AA12F3DD-4CC1-4DA7-B9EA-552FA3B9BC44' },
      },
      'f0f0f0f0-0000-4000-8000-000000000000',
      'RESPONSE',
      204,
      new Date('2026-08-13T12:58:50.352Z'),
    );
    expect(JSON.stringify(message)).toBe(
      JSON.stringify({
        origin: 'hearing-results-document',
        component: 'QUERY_API',
        timestamp: '2026-08-13T12:58:50.352Z',
        content: {
          eventName: 'hrds.update-client-subscription',
          eventType: 'RESPONSE',
          action: 'Update',
          clientId: null,
          materialId: null,
          caseId: null,
          hearingId: null,
          courtDocumentId: null,
          correlationId: '0b9a3c1e-6c55-4e8a-9d1e-222222222222',
          responseStatus: 204,
          pathParams: { clientSubscriptionId: 'aa12f3dd-4cc1-4da7-b9ea-552fa3b9bc44' },
        },
        _metadata: {
          id: 'f0f0f0f0-0000-4000-8000-000000000000',
          name: 'audit.events.audit-recorded',
          createdAt: '2026-08-13T12:58:50.352Z',
          context: { user: null },
        },
      }),
    );
  });
});

describe('HttpStatusError', () => {
  it('formats like RestTemplate’s HttpClientErrorException', () => {
    expect(new HttpStatusError(404, '{"x":1}').message).toBe('404 Not Found: "{"x":1}"');
    expect(new HttpStatusError(502, '').message).toBe('502 Bad Gateway: [no body]');
  });

  // MS05 review: the backend's 4xx is kept, its body is logged but not returned.
  it('maps an upstream 4xx to its status without the upstream body', () => {
    expect(mapError(new HttpStatusError(404, '{"secret":"internal"}'), undefined)).toEqual({
      status: 404,
      code: 'invalid_request',
      message: 'Upstream request failed: 404 Not Found',
      log: 'HttpClientErrorException 404 Not Found: "{"secret":"internal"}"',
    });
  });
});

describe('outbound redirects', () => {
  it('follows a GET’s redirects within the protocol, as HttpURLConnection does, but not a POST’s', async () => {
    const stub = await startStubServer();
    const http = new HttpClient(silentLogger(), 2_000);
    stub.routes.push((request) => {
      if (request.url === '/doc') return { status: 302, headers: { location: '/moved' } };
      if (request.url === '/moved') return { status: 301, headers: { location: `${stub.url}/final` } };
      if (request.url === '/final') return { body: 'pdf' };
      if (request.url === '/to-https') return { status: 302, headers: { location: 'https://127.0.0.1:1/final' } };
      return undefined;
    });
    try {
      const followed = await http.send('GET', `${stub.url}/doc`, { 'x-test': '1' });
      expect([followed.statusCode, followed.body.toString()]).toEqual([200, 'pdf']);
      expect(stub.requests.at(-1)).toMatchObject({ url: '/final', headers: { 'x-test': '1' } });

      expect((await http.send('GET', `${stub.url}/to-https`)).statusCode).toBe(302);
      expect((await http.send('POST', `${stub.url}/doc`, {}, '{}')).statusCode).toBe(302);
    } finally {
      await http.close();
      await stub.close();
    }
  });
});

describe('outbound timeouts', () => {
  it('gives the document download its own, longer timeout than the Material metadata calls', async () => {
    const stub = await startStubServer();
    const http = new HttpClient(silentLogger(), 200);
    const material = new MaterialClient(http, stub.url, 'user', silentLogger(), 3_000);
    stub.routes.push(() => ({ body: '{"materialId":"m"}', delayMs: 500 }));
    try {
      await expect(material.getMetadata('m')).rejects.toThrow();
      const document = await material.openDocument(`${stub.url}/blob`);
      expect(Buffer.concat((await document.body.toArray()) as Buffer[]).toString()).toBe('{"materialId":"m"}');
    } finally {
      await http.close();
      await stub.close();
    }
  });
});

describe('authorization policy exemptions', () => {
  it.each([
    ['/', true],
    ['/actuator', true],
    ['/actuator/health', true],
    ['/actuatorx', false],
    ['/mock-callback/received', true],
    ['/notifications', true],
    ['/notifications/', true],
    ['/notifications/x', false],
    ['/event-types', false],
  ])('%s -> %s', (path, exempt) => {
    expect(isExemptFromValidation(path)).toBe(exempt);
  });
});

// Results from Hibernate Validator 9.1.3's EmailValidator for the same strings.
describe('@Email', () => {
  const valid = [
    'a@b',
    'a@b.com',
    'prison.office@hmps.gsi.gov.uk',
    '"x y"@c.com',
    '"a@b"@c.com',
    '"a\\"b"@c.com',
    'a@b_c.com',
    'a@[127.0.0.1]',
    'a@[IPv6:::1]',
    'josé@exämple.com',
    'a@例え.テスト',
    'a#b@c.com',
    'a@c#d.com',
    'a@c/d.com',
    'a@b.c%d',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@b.com',
    'a@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.com',
    'A@B.COM',
    'a+tag@b.co.uk',
    'a@b--c.com',
  ];
  const invalid = [
    'a,b@c.com',
    'a@b..com',
    'a@-b.com',
    'a@b-.com',
    'a..b@c.com',
    '.a@c.com',
    'a.@c.com',
    'a@[::1]',
    'a b@c.com',
    'a@b c.com',
    'a@b.com.',
    '@b.com',
    'a@',
    'a@b@c.com',
    '😀@b.com',
    'a@😀.com',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@b.com',
    'a@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.com',
  ];
  it('accepts and rejects what Hibernate Validator does', () => {
    expect(valid.filter((value) => !isValidEmail(value))).toEqual([]);
    expect(invalid.filter((value) => isValidEmail(value))).toEqual([]);
  });
});
