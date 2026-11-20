import type { FastifyInstance } from 'fastify';
import type { AuthConfig } from '../../config.js';
import { header, pathOf } from '../http/request.js';
import { contextOf } from '../http/tracing.js';
import { componentLogger, sanitize, type Logger } from '../logging.js';
import type { Metrics } from '../metrics.js';
import { REASONS, TokenValidationError, type EntraTokenValidator, type ValidatedCaller } from './entra.js';
import { assertAuthorized, isExemptFromValidation } from './policy.js';

export interface AuthDependencies {
  auth: AuthConfig;
  tokenValidator: EntraTokenValidator;
  metrics: Metrics;
  logger: Logger;
}

// Authenticates the caller from its Entra token and records its client id in the request context.
export function registerAuth(app: FastifyInstance, deps: AuthDependencies): void {
  const authLog = componentLogger(deps.logger, 'auth');
  app.addHook('onRequest', async (request, reply) => {
    if (isExemptFromValidation(pathOf(request.url))) return;
    try {
      const caller = await resolveCaller(deps, header(request.headers.authorization), request.method, request.url);
      contextOf(request).clientId = caller.clientId;
    } catch (err) {
      if (!(err instanceof TokenValidationError)) throw err;
      deps.metrics.authFailure.inc({ reason: err.reason });
      authLog.warn({
        event: 'auth.rejected',
        method: request.method,
        path: sanitize(pathOf(request.url)),
        reason: err.reason,
      });
      const reason = REASONS[err.reason];
      const challenge =
        err.reason === 'MISSING_AUTHORIZATION_HEADER'
          ? 'Bearer'
          : `Bearer error="${reason.errorCode}", error_description="${reason.description}"`;
      // Coarse body only: never the token, a claim value or an internal class name.
      return reply
        .status(reason.authentication ? 401 : 403)
        .header('www-authenticate', challenge)
        .type('application/json')
        .send(JSON.stringify({ error: reason.errorCode, message: reason.description }));
    }
  });
}

async function resolveCaller(
  deps: AuthDependencies,
  authorization: string | undefined,
  method: string,
  url: string,
): Promise<ValidatedCaller> {
  const { auth, tokenValidator, metrics } = deps;
  const unverified = (): ValidatedCaller => ({
    clientId: tokenValidator.unverifiedClientIdForNonEnforcingModesOnly(authorization),
    roles: [],
    verified: false,
  });
  if (auth.mode === 'OFF') return unverified();
  try {
    const caller = await tokenValidator.validate(authorization);
    assertAuthorized(caller);
    metrics.authSuccess.inc();
    return caller;
  } catch (err) {
    if (!(err instanceof TokenValidationError) || auth.mode !== 'OBSERVE') throw err;
    // Records what enforcement would have rejected and lets the request through, with the client id
    // from the unverified token. Logs enough to identify the client, never the token.
    metrics.authObservedFailure.inc({ reason: err.reason });
    const caller = unverified();
    deps.logger.warn({
      event: 'auth.observed_rejection',
      method,
      path: sanitize(pathOf(url)),
      reason: err.reason,
      unverifiedClientId: caller.clientId,
    });
    return caller;
  }
}
