import { AsyncLocalStorage } from 'node:async_hooks';

// Per-request (or per-message) context, added to every log line by the logger's mixin.
export interface RequestContext {
  correlationId?: string;
  clientId?: string;
}

export const CORRELATION_ID_HEADER = 'X-Correlation-Id';

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function currentCorrelationId(): string | undefined {
  return requestContext.getStore()?.correlationId;
}

export function currentClientId(): string | undefined {
  return requestContext.getStore()?.clientId;
}
