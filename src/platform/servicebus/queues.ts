import { randomUUID } from 'node:crypto';
import { currentCorrelationId } from '../context.js';
import { PermanentError } from '../errors.js';
import { HttpStatusError } from '../http/client.js';

// Queue names and the message envelope, shared with the Java service: either can read the other's
// messages.

export const NOTIFICATIONS_INBOUND_QUEUE = 'hrds.notifications.inbound';
export const NOTIFICATIONS_OUTBOUND_QUEUE = 'hrds.notifications.outbound';
export const QUEUE_NAMES = [NOTIFICATIONS_INBOUND_QUEUE, NOTIFICATIONS_OUTBOUND_QUEUE] as const;

// Every attempt, first or retry, is a new message carrying its failure count. All four fields are
// written, including a null targetUrl.
export interface WrappedMessage {
  correlationId: string;
  failureCount: number;
  targetUrl: string | null;
  message: string;
}

export interface QueueSender {
  queueMessage(queueName: string, targetUrl: string | null, message: string, failureCount: number): Promise<void>;
}

// The request's correlation id (already a canonical UUID, see tracing.ts), or a new one.
export function queueCorrelationId(): string {
  return currentCorrelationId() ?? randomUUID();
}

// The delay before attempt n+1; past the end of the list, the last delay repeats.
export function retryDelayMs(retryDelaysMs: number[], failureCount: number): number {
  return retryDelaysMs[Math.min(failureCount, retryDelaysMs.length - 1)]!;
}

// Responses from Material or a subscriber that a later try may not get: 404 (Material does not have
// the document yet), 408 and 429. Every other 4xx means the request itself is wrong.
const RETRYABLE_STATUSES = new Set([404, 408, 429]);

// The retry policy. Retried: network errors and timeouts, 5xx, 404, 408 and 429, and any error not
// listed below (a database or Key Vault failure, say). Not retried, because no later try can
// succeed: a PermanentError (a message this service cannot process: unreadable, an unknown event
// type, an event without custody details, a subscriber without a key), unreadable JSON, and any
// other 4xx.
export function isRetryable(err: unknown): boolean {
  if (err instanceof PermanentError || err instanceof SyntaxError) return false;
  if (err instanceof HttpStatusError) return err.statusCode >= 500 || RETRYABLE_STATUSES.has(err.statusCode);
  return true;
}

export interface FailedAttempt {
  failureCount: number;
  retryable: boolean;
  // The message is dead-lettered: the error is permanent or this was the last try.
  final: boolean;
}

export interface RetryPolicy {
  maxTries: number;
  requeue: QueueSender;
  onError: (err: unknown, attempt: FailedAttempt) => void;
}

// Runs the handler. On a retryable failure, re-queues a copy with the next failure count (and so the
// next delay) and completes this delivery. On a permanent failure, or after the last try, rethrows,
// so that the delivery is abandoned and, with maxDeliveryCount 1, dead-lettered.
export async function processWithRetry(
  queueName: string,
  wrapped: WrappedMessage,
  handler: (queueName: string, targetUrl: string | null, message: string) => Promise<void>,
  policy: RetryPolicy,
): Promise<void> {
  try {
    await handler(queueName, wrapped.targetUrl, wrapped.message);
  } catch (err) {
    const failureCount = wrapped.failureCount + 1;
    const retryable = isRetryable(err);
    const final = !retryable || failureCount >= policy.maxTries;
    policy.onError(err, { failureCount, retryable, final });
    if (final) throw err;
    await policy.requeue.queueMessage(queueName, wrapped.targetUrl, wrapped.message, failureCount);
  }
}
