import { TokenValidationError, type ValidatedCaller } from './entra.js';

// AuthorizationPolicy: deny by default. Every request needs a token unless its path is listed here.

const KNOWN_ROLES = ['app.read', 'app.write'];
// Infrastructure and non-production endpoints, carrying no case data.
const PUBLIC_EXACT_PATHS = new Set(['/', '']);
const PUBLIC_PATH_ROOTS = ['/actuator', '/mock-callback'];
// Called by platform producers that send no token; protected by network and gateway controls, not by
// this service. Adding an entry is a security change.
const INTERNAL_UNVALIDATED_PATHS = new Set(['/notifications']);

export function isExemptFromValidation(requestPath: string): boolean {
  const trimmed = requestPath.trim();
  const path = trimmed.length > 1 && trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
  if (PUBLIC_EXACT_PATHS.has(path) || INTERNAL_UNVALIDATED_PATHS.has(path)) return true;
  return PUBLIC_PATH_ROOTS.some((root) => path === root || path.startsWith(`${root}/`));
}

// Any recognised role satisfies any operation, matching the gateway policy.
export function assertAuthorized(caller: ValidatedCaller): void {
  if (!KNOWN_ROLES.some((role) => caller.roles.includes(role))) throw new TokenValidationError('INSUFFICIENT_ROLE');
}
