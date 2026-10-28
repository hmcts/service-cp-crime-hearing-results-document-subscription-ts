import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { randomUUID } from 'node:crypto';
import { startStubServer, type StubServer } from './stub-server.js';

// Entra-like signed access tokens and a JWKS endpoint serving the matching public key.

export const TENANT_ID = '72f988bf-86f1-41af-91ab-2d7cd011db47';
export const AUDIENCE = 'c6d0b3c4-4e1e-4a63-9a5a-0b7c3c9a1f10';
export const ISSUER = `https://login.microsoftonline.com/${TENANT_ID}/v2.0`;

export interface TokenFactory {
  jwks: StubServer;
  jwksUri: string;
  mint(claims?: Record<string, unknown>, options?: { alg?: string; kid?: string; expiresIn?: string }): Promise<string>;
}

export async function createTokenFactory(): Promise<TokenFactory> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const kid = randomUUID();
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, use: 'sig' };
  const jwks = await startStubServer();
  jwks.routes.push(() => ({
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keys: [jwk] }),
  }));

  return {
    jwks,
    jwksUri: `${jwks.url}/keys`,
    async mint(claims = {}, options = {}) {
      const servicePrincipal = randomUUID();
      const jwt = new SignJWT({
        iss: ISSUER,
        aud: AUDIENCE,
        tid: TENANT_ID,
        ver: '2.0',
        azp: '11111111-1111-1111-1111-111111111111',
        oid: servicePrincipal,
        sub: servicePrincipal,
        roles: ['app.read'],
        ...claims,
      })
        .setProtectedHeader({ alg: options.alg ?? 'RS256', kid: options.kid ?? kid, typ: 'JWT' })
        .setIssuedAt()
        .setExpirationTime(options.expiresIn ?? '10m');
      return jwt.sign(privateKey);
    },
  };
}

// An unsigned-looking token whose claims are read without verification (AUTH_MODE OFF).
export function unverifiedToken(claims: Record<string, unknown>): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part(claims)}.c2ln`;
}
