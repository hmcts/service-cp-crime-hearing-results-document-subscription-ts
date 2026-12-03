import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { buildAuditMessage } from '../../src/platform/audit/audit.js';
import { isExemptFromValidation } from '../../src/platform/auth/policy.js';
import { ERROR_BODY_LIMIT, HttpClient, HttpStatusError, readErrorBody } from '../../src/platform/http/client.js';
import { MaterialClient } from '../../src/modules/documents/material-client.js';
import { documentIdFor } from '../../src/modules/documents/service.js';
import { isValidSignature, sign } from '../../src/platform/secrets/hmac.js';
import { fullSecretName, KeyVaultSecretStore, StubSecretStore } from '../../src/platform/secrets/secret-store.js';
import { PermanentError } from '../../src/platform/errors.js';
import {
  isRetryable,
  processWithRetry,
  retryDelayMs,
  type WrappedMessage,
} from '../../src/platform/servicebus/queues.js';
import { silentLogger } from '../helpers/logging.js';
import { startStubServer } from '../helpers/stub-server.js';

describe('HMAC', () => {
  it('signs with HMAC-SHA256 and base64 (checked with openssl)', () => {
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

describe('versioned secrets', () => {
  // The Key Vault adapter against a stand-in for SecretClient: no vault is reachable from the tests.
  function keyVaultStore() {
    const store = new KeyVaultSecretStore({ enabled: true, uri: 'https://vault.example.org', clientId: 'client' });
    const notFound = Object.assign(new Error('SecretNotFound'), { statusCode: 404 });
    const client = {
      getSecret: vi.fn((name: string, options: { version?: string }) =>
        name === 'hrds-missing-hmac'
          ? Promise.reject(notFound)
          : Promise.resolve({ name, value: `value-${options.version ?? 'latest'}`, properties: { version: 'v9' } }),
      ),
      setSecret: vi.fn((name: string) => Promise.resolve({ name, properties: { version: 'v10' } })),
      updateSecretProperties: vi.fn(() => Promise.resolve({})),
    };
    (store as unknown as { client: typeof client }).client = client;
    return { store, client };
  }

  it('Key Vault: writes a new version and reads, finds and disables versions by id', async () => {
    const { store, client } = keyVaultStore();
    expect(await store.setSecret('kid-v1-a', 's')).toBe('v10');
    expect(client.setSecret).toHaveBeenCalledWith('hrds-kid-v1-a-hmac', 's');
    expect(await store.getSecret('kid-v1-a', 'v3')).toBe('value-v3');
    expect(client.getSecret).toHaveBeenLastCalledWith('hrds-kid-v1-a-hmac', { version: 'v3' });
    expect(await store.getSecret('kid-v1-a')).toBe('value-latest');
    expect(await store.latestVersion('kid-v1-a')).toBe('v9');
    expect(await store.getSecret('missing')).toBeUndefined();
    expect(await store.latestVersion('missing')).toBeUndefined();
    await store.disableSecretVersion('kid-v1-a', 'v3');
    expect(client.updateSecretProperties).toHaveBeenCalledWith('hrds-kid-v1-a-hmac', 'v3', { enabled: false });
  });

  it('Key Vault: fails a write that returns no version, and passes on errors other than 404', async () => {
    const { store, client } = keyVaultStore();
    client.setSecret.mockResolvedValueOnce({ name: 'hrds-kid-v1-a-hmac', properties: { version: undefined } } as never);
    await expect(store.setSecret('kid-v1-a', 's')).rejects.toThrow('Key Vault returned no version');
    client.getSecret.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { statusCode: 403 }));
    await expect(store.getSecret('kid-v1-a', 'v1')).rejects.toThrow('Forbidden');
  });

  it('stub: keeps every version until it is retired; the latest is the newest still kept', async () => {
    const store = new StubSecretStore(silentLogger());
    const v1 = await store.setSecret('k', 'one');
    const v2 = await store.setSecret('k', 'two');
    expect(v1).not.toBe(v2);
    expect([await store.getSecret('k', v1), await store.getSecret('k'), await store.latestVersion('k')]).toEqual([
      'one',
      'two',
      v2,
    ]);
    await store.disableSecretVersion('k', v2);
    expect([await store.getSecret('k', v2), await store.getSecret('k'), store.versionCount('k')]).toEqual([
      undefined,
      'one',
      1,
    ]);
    await store.deleteSecret('k');
    expect([await store.getSecret('k'), await store.latestVersion('k'), store.versionCount('k')]).toEqual([
      undefined,
      undefined,
      0,
    ]);
  });

  // Every create stores a secret; an unbounded stub grew ~12 MiB per 30 s create benchmark run.
  it('stub: holds at most maxSecrets, dropping the least recently used', async () => {
    const store = new StubSecretStore(silentLogger(), 3);
    for (const name of ['a', 'b', 'c']) await store.setSecret(name, name);
    await store.getSecret('a');
    await store.setSecret('d', 'd');
    expect(store.size).toBe(3);
    expect([await store.getSecret('a'), await store.getSecret('b'), await store.getSecret('d')]).toEqual([
      'a',
      undefined,
      'd',
    ]);
    for (let i = 0; i < 1000; i++) await store.setSecret(`k${i}`, 's');
    expect(store.size).toBe(3);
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
    expect(onError).toHaveBeenCalledWith(expect.any(Error), { failureCount: 3, retryable: true, final: false });
  });

  it('does not re-queue a permanent failure, so the message dead-letters at once', async () => {
    const requeue = { queueMessage: vi.fn(() => Promise.resolve()) };
    const onError = vi.fn();
    const failure = new HttpStatusError(400, 'bad', 'https://cb');
    await expect(
      processWithRetry('q', wrapped(0), () => Promise.reject(failure), { maxTries: 5, requeue, onError }),
    ).rejects.toBe(failure);
    expect(requeue.queueMessage).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(failure, { failureCount: 1, retryable: false, final: true });
  });

  it.each([
    ['a network error', new Error('ECONNRESET'), true],
    ['a 500', new HttpStatusError(500, '', 't'), true],
    ['a 503', new HttpStatusError(503, '', 't'), true],
    ['a 404 (Material has no document yet)', new HttpStatusError(404, '', 't'), true],
    ['a 408', new HttpStatusError(408, '', 't'), true],
    ['a 429', new HttpStatusError(429, '', 't'), true],
    ['a 400', new HttpStatusError(400, '', 't'), false],
    ['a 401', new HttpStatusError(401, '', 't'), false],
    ['a 403', new HttpStatusError(403, '', 't'), false],
    ['a 410', new HttpStatusError(410, '', 't'), false],
    ['unreadable JSON', new SyntaxError('Unexpected token'), false],
    ['a PermanentError', new PermanentError('no custody details'), false],
  ])('retries %s: %s', (_name, err, retryable) => {
    expect(isRetryable(err)).toBe(retryable);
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
  it('keeps the audit library’s wire format', () => {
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
  it('names the target and status, not the body (which is kept for the log)', () => {
    const err = new HttpStatusError(404, '{"x":1}', 'https://material/m/metadata');
    expect(err.message).toBe('https://material/m/metadata answered 404');
    expect(err.body).toBe('{"x":1}');
  });
});

describe('outbound redirects', () => {
  it('follows a GET’s redirects within the protocol, but not a POST’s', async () => {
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
      expect(await http.getText(`${stub.url}/doc`, { 'x-test': '1' })).toBe('pdf');
      expect(stub.requests.at(-1)).toMatchObject({ url: '/final', headers: { 'x-test': '1' } });

      expect(await http.getText(`${stub.url}/to-https`)).toBe('');
      expect(await http.post(`${stub.url}/doc`, {}, '{}')).toBe(302);
    } finally {
      await http.close();
      await stub.close();
    }
  });
});

describe('error response bodies', () => {
  // 50 MiB of error body, written slowly (64 KiB at a time, waiting for the client to take each one)
  // and chunked: no Content-Length.
  const TOTAL = 50 * 1024 * 1024;
  const CHUNK = 64 * 1024;

  async function startLargeErrorServer(status: number) {
    let onClose = () => {};
    const served = { bytes: 0, closedEarly: false, closed: new Promise<void>((resolve) => (onClose = resolve)) };
    const server = createServer((_req, res: ServerResponse) => {
      res.writeHead(status, { 'content-type': 'text/plain' });
      const chunk = Buffer.alloc(CHUNK, 'x');
      const writeMore = () => {
        if (res.destroyed) return;
        if (served.bytes >= TOTAL) return void res.end();
        served.bytes += CHUNK;
        if (res.write(chunk)) setTimeout(writeMore, 1);
        else res.once('drain', writeMore);
      };
      res.on('close', () => {
        served.closedEarly = served.bytes < TOTAL;
        onClose();
      });
      writeMore();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { url, served, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
  }

  it.each([500, 400])(
    'keeps %i for retry classification, reads only the first 2 KiB and cancels the rest of a 50 MiB body',
    async (status) => {
      const server = await startLargeErrorServer(status);
      const http = new HttpClient(silentLogger(), 30_000);
      try {
        const err = await http.getText(`${server.url}/big`).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HttpStatusError);
        expect((err as HttpStatusError).statusCode).toBe(status);
        expect((err as HttpStatusError).body).toBe('x'.repeat(ERROR_BODY_LIMIT));
        expect(isRetryable(err)).toBe(status >= 500);
        // The client closed the connection: the server saw it go long before the 50 MiB were sent.
        // What it did send is bounded by the socket buffers, not by the body.
        await server.served.closed;
        expect(server.served.closedEarly).toBe(true);
        expect(server.served.bytes).toBeLessThan(16 * 1024 * 1024);
      } finally {
        await http.close();
        await server.close();
      }
    },
  );

  it('stops reading at the limit, without buffering the rest of the stream', async () => {
    let pulled = 0;
    const body = new Readable({
      read() {
        pulled += 1;
        this.push(Buffer.alloc(1024, 'y'));
      },
    });
    expect(await readErrorBody(body, 4096)).toBe('y'.repeat(4096));
    expect(body.destroyed).toBe(true);
    // Four 1 KiB reads plus at most the stream's read-ahead (16 KiB high-water mark).
    expect(pulled).toBeLessThanOrEqual(4 + 16);
  });

  it('drops a multi-byte character cut by the limit, also one split across chunks', async () => {
    // '€' is three bytes: 2048 = 682 × 3 + 2, so the last one is cut.
    const euros = Buffer.from('€'.repeat(1000));
    expect(await readErrorBody(Readable.from([euros]))).toBe('€'.repeat(682));
    const split = [euros.subarray(0, 1), euros.subarray(1, 5), euros.subarray(5, 30)];
    expect(await readErrorBody(Readable.from(split), 30)).toBe('€'.repeat(10));
    expect(await readErrorBody(Readable.from([Buffer.from('short')]))).toBe('short');
  });

  it('keeps what arrived when the body fails part way', async () => {
    const body = new Readable({ read() {} });
    body.push(Buffer.from('partial'));
    setTimeout(() => body.destroy(new Error('ECONNRESET')), 5);
    expect(await readErrorBody(body)).toBe('partial');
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
