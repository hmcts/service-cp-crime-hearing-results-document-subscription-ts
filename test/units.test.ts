import { describe, expect, it, vi } from 'vitest';
import { buildAuditMessage } from '../src/audit/audit.js';
import { isExemptFromValidation } from '../src/auth/policy.js';
import { HttpClient, HttpStatusError } from '../src/clients/http.js';
import { isValidEmail } from '../src/email.js';
import { isValidSignature, sign } from '../src/hmac.js';
import { fullSecretName } from '../src/secret-store.js';
import { processWithRetry, retryDelayMs, type WrappedMessage } from '../src/servicebus/queues.js';
import { instantString, toInstantString } from '../src/time.js';
import { silentLogger } from './helpers/logging.js';
import { startStubServer } from './helpers/stub-server.js';

describe('Instant formatting (Jackson ISO_INSTANT)', () => {
  it.each([
    ['2024-01-15T10:30:00Z', '2024-01-15T10:30:00Z'],
    ['2024-01-15T10:30:00.000Z', '2024-01-15T10:30:00Z'],
    ['2024-01-15T10:30:00.120Z', '2024-01-15T10:30:00.120Z'],
    ['2024-01-15T10:30:00.1234Z', '2024-01-15T10:30:00.123400Z'],
    ['2024-01-15T10:30:00.123456789Z', '2024-01-15T10:30:00.123456789Z'],
    ['2024-01-15T11:30+01:00', '2024-01-15T10:30:00Z'],
    ['2024-01-15t10:30:00z', '2024-01-15T10:30:00Z'],
  ])('%s -> %s', (input, expected) => {
    expect(toInstantString(input)).toBe(expected);
  });

  it.each(['2024-01-15', '2024-01-15T10:30:00', '2024-13-15T10:30:00Z', 'yesterday'])('rejects %s', (input) => {
    expect(toInstantString(input)).toBeUndefined();
  });

  it('formats a Date with millisecond precision', () => {
    expect(instantString(new Date('2026-10-20T16:50:07.950Z'))).toBe('2026-10-20T16:50:07.950Z');
    expect(instantString(new Date('2026-10-20T16:50:07.000Z'))).toBe('2026-10-20T16:50:07Z');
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
    expect(onError).toHaveBeenCalledWith(expect.any(Error), 3);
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
