import { collectDefaultMetrics, Counter, Registry } from 'prom-client';

// The Java service exposes Micrometer metrics at /actuator/prometheus, including counters for token
// validation outcomes. Same counters here, plus Node process metrics.
export class Metrics {
  readonly registry = new Registry();
  readonly authSuccess = new Counter({
    name: 'cp_auth_success_total',
    help: 'Requests whose access token passed validation',
    registers: [this.registry],
  });
  readonly authFailure = new Counter({
    name: 'cp_auth_failure_total',
    help: 'Requests rejected by token validation',
    labelNames: ['reason'],
    registers: [this.registry],
  });
  readonly authObservedFailure = new Counter({
    name: 'cp_auth_observed_failure_total',
    help: 'Requests that would have been rejected, in AUTH_MODE=OBSERVE',
    labelNames: ['reason'],
    registers: [this.registry],
  });

  // Not in Java (Nimbus does not report its fetch failures): a failed fetch of Entra's signing keys,
  // labelled by what the cache did next. served_stale keeps the last good keys; no_keys means token
  // validation fails until a fetch succeeds.
  readonly jwksFetchFailure = new Counter({
    name: 'cp_auth_jwks_fetch_failure_total',
    help: 'Failed fetches of the Entra signing keys (JWKS)',
    labelNames: ['outcome'],
    registers: [this.registry],
  });

  constructor(collectDefaults = true) {
    if (collectDefaults) collectDefaultMetrics({ register: this.registry });
  }
}
