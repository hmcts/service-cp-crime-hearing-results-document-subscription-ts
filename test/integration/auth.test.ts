import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../helpers/db.js';
import { buildTestApp, type TestApp } from '../helpers/test-app.js';
import { AUDIENCE, createTokenFactory, TENANT_ID, unverifiedToken, type TokenFactory } from '../helpers/tokens.js';

let database: TestDatabase;
let tokens: TokenFactory;
let enforce: TestApp;
let observe: TestApp;
let off: TestApp;

beforeAll(async () => {
  database = await createTestDatabase();
  tokens = await createTokenFactory();
  const env = (mode: string) => ({ AUTH_MODE: mode, AUTH_TENANT_ID: TENANT_ID, AUTH_AUDIENCE: AUDIENCE });
  enforce = await buildTestApp(database, { env: env('ENFORCE'), jwksUri: tokens.jwksUri, audit: false });
  observe = await buildTestApp(database, { env: env('OBSERVE'), jwksUri: tokens.jwksUri, audit: false });
  off = await buildTestApp(database, { env: { AUTH_MODE: 'OFF' }, audit: false });
});
afterAll(async () => {
  await Promise.all([enforce.close(), observe.close(), off.close()]);
  await tokens.jwks.close();
  await database.drop();
});

const get = (app: TestApp, authorization?: string, url = '/event-types') =>
  app.app.inject({ url, headers: authorization === undefined ? {} : { authorization } });

describe('AUTH_MODE=ENFORCE', () => {
  it('accepts a valid app-only token', async () => {
    const res = await get(enforce, `Bearer ${await tokens.mint()}`);
    expect(res.statusCode).toBe(200);
  });

  it('accepts the scheme in any case', async () => {
    const res = await get(enforce, `bEaReR ${await tokens.mint()}`);
    expect(res.statusCode).toBe(200);
  });

  it.each([
    [undefined, 401, 'invalid_token', 'missing authorization header'],
    ['Basic abc', 401, 'invalid_token', 'authorization scheme must be Bearer'],
    ['Bearer   ', 401, 'invalid_token', 'empty bearer token'],
    ['Bearer not.a.jwt', 401, 'invalid_token', 'malformed token'],
  ])('rejects %j', async (authorization, status, error, message) => {
    const res = await get(enforce, authorization);
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ error, message });
    expect(res.headers['www-authenticate']).toBe(
      authorization === undefined ? 'Bearer' : `Bearer error="${error}", error_description="${message}"`,
    );
  });

  it.each<[string, Record<string, unknown>, { alg?: string; kid?: string; expiresIn?: string }, number, string]>([
    ['wrong tenant', { tid: '00000000-0000-0000-0000-000000000000' }, {}, 401, 'token claims failed validation'],
    ['v1 token', { ver: '1.0' }, {}, 401, 'token claims failed validation'],
    ['delegated scp claim', { scp: 'user.read' }, {}, 401, 'token claims failed validation'],
    ['wrong audience', { aud: 'api://other' }, {}, 401, 'token claims failed validation'],
    ['expired', {}, { expiresIn: '-10m' }, 401, 'token claims failed validation'],
    ['unknown key', {}, { kid: 'other-key' }, 401, 'invalid signature'],
    ['sub differs from oid', { sub: 'user' }, {}, 403, 'app-only token required'],
    ['no roles', { roles: [] }, {}, 403, 'token carries no application role'],
    ['unrecognised role', { roles: ['app.admin'] }, {}, 403, 'token lacks the role required for this operation'],
    ['no azp', { azp: undefined }, {}, 401, 'token has no azp claim'],
    ['azp not a uuid', { azp: 'client-app' }, {}, 401, 'azp claim is not a uuid'],
  ])('rejects a token with %s', async (_name, claims, options, status, message) => {
    const res = await get(enforce, `Bearer ${await tokens.mint(claims, options)}`);
    expect(res.statusCode).toBe(status);
    expect(res.json<{ message: string }>().message).toBe(message);
  });

  it('rejects a token signed with another key', async () => {
    const other = await createTokenFactory();
    try {
      const res = await get(enforce, `Bearer ${await other.mint()}`);
      expect(res.statusCode).toBe(401);
    } finally {
      await other.jwks.close();
    }
  });

  it('counts outcomes in the Prometheus metrics', async () => {
    const res = await enforce.app.inject({ url: '/actuator/prometheus' });
    expect(res.body).toMatch(/cp_auth_success_total \d+/);
    expect(res.body).toContain('cp_auth_failure_total{reason="MISSING_AUTHORIZATION_HEADER"}');
  });

  it('exempts /, /actuator/* and /notifications from validation', async () => {
    expect((await get(enforce, undefined, '/')).statusCode).toBe(200);
    expect((await get(enforce, undefined, '/actuator/health')).statusCode).toBe(200);
    for (const probe of ['liveness', 'readiness']) {
      const res = await get(enforce, undefined, `/actuator/health/${probe}`);
      expect([res.statusCode, res.json()]).toEqual([200, { status: 'UP' }]);
    }
    const notify = await enforce.app.inject({ method: 'POST', url: '/notifications', payload: {} });
    expect(notify.statusCode).toBe(400);
    // A trailing slash is still exempt, then not found: Spring 6 no longer matches trailing slashes.
    const slash = await enforce.app.inject({ method: 'POST', url: '/notifications/', payload: {} });
    expect(slash.statusCode).toBe(404);
  });

  it('requires a token on unknown paths too (deny by default)', async () => {
    expect((await get(enforce, undefined, '/nope')).statusCode).toBe(401);
  });
});

describe('AUTH_MODE=OBSERVE', () => {
  it('lets a failing token through with the unverified client id, and counts it', async () => {
    const res = await get(observe, `Bearer ${unverifiedToken({ azp: '11111111-1111-1111-1111-111111111111' })}`);
    expect(res.statusCode).toBe(200);
    const metrics = await observe.app.inject({ url: '/actuator/prometheus' });
    expect(metrics.body).toContain('cp_auth_observed_failure_total{reason="INVALID_SIGNATURE"} 1');
  });

  it('still rejects a request with no token', async () => {
    expect((await get(observe)).statusCode).toBe(401);
  });
});

describe('AUTH_MODE=OFF', () => {
  it('takes the client id from the unverified token', async () => {
    expect(
      (await get(off, `Bearer ${unverifiedToken({ azp: '11111111-1111-1111-1111-111111111111' })}`)).statusCode,
    ).toBe(200);
    expect((await get(off, `Bearer ${unverifiedToken({})}`)).statusCode).toBe(401);
  });
});
