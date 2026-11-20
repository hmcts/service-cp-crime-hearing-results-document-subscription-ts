import { exportJWK, generateKeyPair } from 'jose';
import { Counter, Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JwksCache } from '../../src/platform/auth/entra.js';
import { capturingLogger, silentLogger } from '../helpers/logging.js';
import { startStubServer, type StubResponse, type StubServer } from '../helpers/stub-server.js';

// The Nimbus JWKSource behaviour the Java service configures: cache for the TTL, at most one fetch
// every 30 s, and the last good keys kept through a failed refresh.
const TTL_MS = 600_000;
const KID = 'key-1';
const HEADER = { alg: 'RS256', kid: KID };

let server: StubServer;
let respond: () => StubResponse;
let keys: object;

beforeAll(async () => {
  const { publicKey } = await generateKeyPair('RS256');
  keys = { keys: [{ ...(await exportJWK(publicKey)), kid: KID, use: 'sig', alg: 'RS256' }] };
  server = await startStubServer();
  server.routes.push(() => respond());
});
afterAll(() => server.close());
beforeEach(() => {
  server.requests.length = 0;
  respond = ok;
});

const ok = (): StubResponse => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(keys) });
const down = (): StubResponse => ({ status: 503 });

function cache() {
  let now = 1_000_000;
  const jwks = new JwksCache(`${server.url}/keys`, TTL_MS, silentLogger(), () => now);
  return { jwks, advance: (ms: number) => (now += ms) };
}

describe('JwksCache', () => {
  it('fetches once and serves from the cache until the TTL ends', async () => {
    const { jwks, advance } = cache();
    await jwks.getKey(HEADER);
    advance(TTL_MS - 31_000);
    await jwks.getKey(HEADER);
    expect(server.requests).toHaveLength(1);
    await jwks.close();
  });

  it('keeps the last keys through a failed refresh, and tries again only after another TTL', async () => {
    const { jwks, advance } = cache();
    await jwks.getKey(HEADER);
    respond = down;
    advance(TTL_MS + 1);
    await expect(jwks.getKey(HEADER)).resolves.toBeDefined();
    expect(server.requests).toHaveLength(2);

    // Every request in the next TTL is served the stale keys without another attempt.
    for (let i = 0; i < 20; i++) {
      advance(10_000);
      await jwks.getKey(HEADER);
    }
    expect(server.requests).toHaveLength(2);

    respond = ok;
    advance(TTL_MS);
    await jwks.getKey(HEADER);
    expect(server.requests).toHaveLength(3);
    await jwks.close();
  });

  it('refreshes in the background in the last 30 s of the TTL', async () => {
    const { jwks, advance } = cache();
    await jwks.getKey(HEADER);
    advance(TTL_MS - 10_000);
    await jwks.getKey(HEADER);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.requests).toHaveLength(2);
    await jwks.close();
  });

  it('refetches for an unknown kid at most once every 30 s', async () => {
    const { jwks, advance } = cache();
    await jwks.getKey(HEADER);
    advance(31_000);
    await expect(jwks.getKey({ alg: 'RS256', kid: 'rotated' })).rejects.toThrow();
    await expect(jwks.getKey({ alg: 'RS256', kid: 'rotated' })).rejects.toThrow();
    expect(server.requests).toHaveLength(2);
    advance(31_000);
    await expect(jwks.getKey({ alg: 'RS256', kid: 'rotated' })).rejects.toThrow();
    expect(server.requests).toHaveLength(3);
    await jwks.close();
  });

  it('logs and counts each failed fetch, by whether stale keys were served', async () => {
    const registry = new Registry();
    const failures = new Counter({ name: 'f', help: 'f', labelNames: ['outcome'], registers: [registry] });
    const { logger, lines } = capturingLogger();
    let now = 1_000_000;
    const jwks = new JwksCache(`${server.url}/keys`, TTL_MS, logger, () => now, failures);
    const counts = async () =>
      Object.fromEntries((await failures.get()).values.map((v) => [String(v.labels.outcome), v.value]));

    respond = down;
    await expect(jwks.getKey(HEADER)).rejects.toThrow('JWKS fetch returned 503');
    expect(await counts()).toEqual({ no_keys: 1 });

    respond = ok;
    now += 31_000;
    await jwks.getKey(HEADER);
    respond = down;
    // A background refresh in the last 30 s: the request is served, the failure still recorded.
    now += TTL_MS - 10_000;
    await expect(jwks.getKey(HEADER)).resolves.toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await counts()).toEqual({ no_keys: 1, served_stale: 1 });
    expect(lines().map((line) => [line.level, line.event, line.outcome])).toEqual([
      ['warn', 'auth.jwks.fetch_failed', 'no_keys'],
      ['warn', 'auth.jwks.fetch_failed', 'served_stale'],
    ]);
    await jwks.close();
  });

  it('gives up on an unresponsive JWKS endpoint after Nimbus’s 500 ms read timeout', async () => {
    const { jwks, advance } = cache();
    await jwks.getKey(HEADER);
    respond = () => ({ ...ok(), delayMs: 5_000 });
    advance(TTL_MS + 1);
    const started = Date.now();
    await expect(jwks.getKey(HEADER)).resolves.toBeDefined();
    expect(Date.now() - started).toBeLessThan(2_000);
    await jwks.close();
  });
});
