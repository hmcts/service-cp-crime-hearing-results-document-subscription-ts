import { createLocalJWKSet, decodeJwt, errors, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import { request } from 'undici';
import type { AuthConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { UUID_PATTERN } from '../validation.js';

// EntraTokenValidator: validates a Microsoft Entra app-only (client credentials) access token.
//
// The algorithm is pinned to RS256 and keys only ever come from the configured JWKS, which rules out
// alg:none, RSA/HMAC confusion and token-supplied keys. Claims checked, as in the Java service:
// signature, exp (required) and nbf with clock skew, iss/tid/ver exact match, aud, no scp (so no
// delegated tokens), sub == oid, at least one role, and azp as a UUID.

export type Reason =
  | 'MISSING_AUTHORIZATION_HEADER'
  | 'UNSUPPORTED_SCHEME'
  | 'EMPTY_TOKEN'
  | 'MALFORMED_TOKEN'
  | 'INVALID_SIGNATURE'
  | 'INVALID_CLAIMS'
  | 'DELEGATED_TOKEN'
  | 'MISSING_CLIENT_ID'
  | 'MALFORMED_CLIENT_ID'
  | 'MISSING_ROLE'
  | 'INSUFFICIENT_ROLE';

// RFC 6750 error code, safe description, and whether it is 401 (authentication) rather than 403.
export const REASONS: Record<Reason, { errorCode: string; description: string; authentication: boolean }> = {
  MISSING_AUTHORIZATION_HEADER: {
    errorCode: 'invalid_token',
    description: 'missing authorization header',
    authentication: true,
  },
  UNSUPPORTED_SCHEME: {
    errorCode: 'invalid_token',
    description: 'authorization scheme must be Bearer',
    authentication: true,
  },
  EMPTY_TOKEN: { errorCode: 'invalid_token', description: 'empty bearer token', authentication: true },
  MALFORMED_TOKEN: { errorCode: 'invalid_token', description: 'malformed token', authentication: true },
  INVALID_SIGNATURE: { errorCode: 'invalid_token', description: 'invalid signature', authentication: true },
  INVALID_CLAIMS: { errorCode: 'invalid_token', description: 'token claims failed validation', authentication: true },
  DELEGATED_TOKEN: { errorCode: 'insufficient_scope', description: 'app-only token required', authentication: false },
  MISSING_CLIENT_ID: { errorCode: 'invalid_token', description: 'token has no azp claim', authentication: true },
  MALFORMED_CLIENT_ID: { errorCode: 'invalid_token', description: 'azp claim is not a uuid', authentication: true },
  MISSING_ROLE: {
    errorCode: 'insufficient_scope',
    description: 'token carries no application role',
    authentication: false,
  },
  INSUFFICIENT_ROLE: {
    errorCode: 'insufficient_scope',
    description: 'token lacks the role required for this operation',
    authentication: false,
  },
};

export class TokenValidationError extends Error {
  constructor(
    readonly reason: Reason,
    options?: ErrorOptions,
  ) {
    super(REASONS[reason].description, options);
    this.name = 'TokenValidationError';
  }
}

export interface ValidatedCaller {
  clientId: string;
  roles: string[];
  verified: boolean;
}

const BEARER_PREFIX = 'bearer ';

export class EntraTokenValidator {
  constructor(
    private readonly config: AuthConfig,
    private readonly keys: JwksCache,
  ) {}

  async validate(authorizationHeader: string | undefined): Promise<ValidatedCaller> {
    const token = extractBearerToken(authorizationHeader);
    const claims = await this.verify(token);
    if (typeof claims.sub !== 'string' || claims.sub !== claims.oid) throw new TokenValidationError('DELEGATED_TOKEN');
    const roles = claims.roles ?? [];
    if (!Array.isArray(roles) || roles.some((role) => typeof role !== 'string')) {
      throw new TokenValidationError('INVALID_CLAIMS');
    }
    if (roles.length === 0) throw new TokenValidationError('MISSING_ROLE');
    return { clientId: toClientId(claims), roles: roles as string[], verified: true };
  }

  // Reads azp WITHOUT verifying the token, for AUTH_MODE OFF and OBSERVE only. Every claim here is
  // attacker-controlled; never use it on an enforcing path.
  unverifiedClientIdForNonEnforcingModesOnly(authorizationHeader: string | undefined): string {
    const token = extractBearerToken(authorizationHeader);
    let claims: JWTPayload;
    try {
      claims = decodeJwt(token);
    } catch (err) {
      throw new TokenValidationError('MALFORMED_TOKEN', { cause: err });
    }
    return toClientId(claims);
  }

  private async verify(token: string): Promise<JWTPayload> {
    try {
      decodeJwt(token);
    } catch (err) {
      throw new TokenValidationError('MALFORMED_TOKEN', { cause: err });
    }
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, (header) => this.keys.getKey(header), {
        algorithms: ['RS256'],
        issuer: this.config.issuer,
        audience: this.config.audience,
        requiredClaims: ['exp'],
        clockTolerance: this.config.clockSkewSeconds,
      }));
    } catch (err) {
      if (err instanceof errors.JWTClaimValidationFailed || err instanceof errors.JWTExpired) {
        throw new TokenValidationError('INVALID_CLAIMS', { cause: err });
      }
      throw new TokenValidationError('INVALID_SIGNATURE', { cause: err });
    }
    if (payload.tid !== this.config.tenantId || payload.ver !== '2.0' || payload.scp !== undefined) {
      throw new TokenValidationError('INVALID_CLAIMS');
    }
    return payload;
  }
}

function extractBearerToken(header: string | undefined): string {
  if (header === undefined || header.trim() === '') throw new TokenValidationError('MISSING_AUTHORIZATION_HEADER');
  // RFC 6750 s2.1: the scheme is case-insensitive.
  if (!header.toLowerCase().startsWith(BEARER_PREFIX)) throw new TokenValidationError('UNSUPPORTED_SCHEME');
  const token = header.slice(BEARER_PREFIX.length).trim();
  if (token === '') throw new TokenValidationError('EMPTY_TOKEN');
  return token;
}

// The caller's identity is azp, the client application id, not oid/sub (its service principal).
function toClientId(claims: JWTPayload): string {
  const azp = claims.azp;
  if (azp === undefined || azp === null || (typeof azp === 'string' && azp.trim() === '')) {
    throw new TokenValidationError('MISSING_CLIENT_ID');
  }
  if (typeof azp !== 'string' || !UUID_PATTERN.test(azp)) throw new TokenValidationError('MALFORMED_CLIENT_ID');
  return azp.toLowerCase();
}

// Entra's signing keys, fetched once and cached so verification costs no outbound call per request
// (the Nimbus JWKSource in AppConfig). An unknown kid triggers a refresh at most every 30 s, which is
// how key rotation is picked up without a redeploy, and the last good key set is served for up to
// 24 hours while Entra is unreachable.
export class JwksCache {
  private static readonly REFRESH_TIMEOUT_MS = 15_000;
  private static readonly MIN_REFRESH_INTERVAL_MS = 30_000;
  private static readonly OUTAGE_TTL_MS = 24 * 3_600_000;

  private keySet?: ReturnType<typeof createLocalJWKSet>;
  private fetchedAt = 0;
  private lastAttempt = 0;
  private inFlight?: Promise<void>;

  constructor(
    private readonly jwksUri: string,
    private readonly ttlMs: number,
    private readonly log: Logger,
  ) {}

  async getKey(header: Parameters<ReturnType<typeof createLocalJWKSet>>[0]) {
    if (!this.keySet || Date.now() - this.fetchedAt > this.ttlMs) await this.refresh(false);
    try {
      return await this.current()(header);
    } catch (err) {
      if (!(err instanceof errors.JWKSNoMatchingKey)) throw err;
      await this.refresh(true);
      return this.current()(header);
    }
  }

  private current(): ReturnType<typeof createLocalJWKSet> {
    if (!this.keySet) throw new errors.JWKSNoMatchingKey();
    return this.keySet;
  }

  private async refresh(unknownKid: boolean): Promise<void> {
    if (unknownKid && Date.now() - this.lastAttempt < JwksCache.MIN_REFRESH_INTERVAL_MS) return;
    this.inFlight ??= this.fetch().finally(() => (this.inFlight = undefined));
    await this.inFlight;
  }

  private async fetch(): Promise<void> {
    this.lastAttempt = Date.now();
    try {
      const response = await request(this.jwksUri, { signal: AbortSignal.timeout(JwksCache.REFRESH_TIMEOUT_MS) });
      if (response.statusCode !== 200) throw new Error(`JWKS fetch returned ${response.statusCode}`);
      this.keySet = createLocalJWKSet((await response.body.json()) as JSONWebKeySet);
      this.fetchedAt = Date.now();
    } catch (err) {
      const stale = this.keySet !== undefined && Date.now() - this.fetchedAt < JwksCache.OUTAGE_TTL_MS;
      this.log.warn({ err }, stale ? 'JWKS refresh failed; serving cached keys' : 'JWKS fetch failed');
      if (!stale) throw err;
    }
  }
}
