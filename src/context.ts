import { AsyncLocalStorage } from 'node:async_hooks';

// Per-request (or per-message) context: the Node equivalent of SLF4J's MDC. The keys are the
// Java service's MDC keys, so log lines carry the same field names.
export interface RequestContext {
  'X-Correlation-Id'?: string;
  clientId?: string;
}

export const CORRELATION_ID_HEADER = 'X-Correlation-Id';

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function currentCorrelationId(): string | undefined {
  return requestContext.getStore()?.['X-Correlation-Id'];
}

export function currentClientId(): string | undefined {
  return requestContext.getStore()?.clientId;
}
