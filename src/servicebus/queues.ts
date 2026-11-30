import { randomUUID } from 'node:crypto';
import { currentCorrelationId } from '../context.js';
import { illegalArgument } from '../errors.js';
import { canonicalUuid } from '../uuid.js';

// Queue names and the message envelope shared with the Java service (ServiceBusProperties,
// ServiceBusWrappedMessage, ServiceBusRetryService).

export const NOTIFICATIONS_INBOUND_QUEUE = 'hrds.notifications.inbound';
export const NOTIFICATIONS_OUTBOUND_QUEUE = 'hrds.notifications.outbound';
export const QUEUE_NAMES = [NOTIFICATIONS_INBOUND_QUEUE, NOTIFICATIONS_OUTBOUND_QUEUE] as const;

// Every attempt, first or retry, is a new message carrying its failure count; Jackson's default
// ObjectMapper writes all four fields, including a null targetUrl.
export interface WrappedMessage {
  correlationId: string;
  failureCount: number;
  targetUrl: string | null;
  message: string;
}

export interface QueueSender {
  queueMessage(queueName: string, targetUrl: string | null, message: string, failureCount: number): Promise<void>;
}

// The message's correlation id, canonical and lower case. The routes have already refused one that
// is not a UUID, and the tracing hook generates one for an empty header; Java fails an empty header
// here (UUID.fromString(""), a 400 "Invalid UUID string: ").
export function queueCorrelationId(): string {
  const uuid = canonicalUuid(currentCorrelationId() ?? randomUUID());
  if (uuid === undefined) throw illegalArgument('X-Correlation-Id must be a UUID');
  return uuid;
}

// The delay before attempt n+1; past the end of the list, the last delay repeats.
export function retryDelayMs(retryDelaysMs: number[], failureCount: number): number {
  return retryDelaysMs[Math.min(failureCount, retryDelaysMs.length - 1)]!;
}

// A failure no retry can fix (a message the handler can never process): dead-lettered on the first
// attempt instead of being re-queued until maxTries (MS05 review; Java retries every failure).
export class PermanentMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentMessageError';
  }
}

export interface RetryPolicy {
  maxTries: number;
  requeue: QueueSender;
  // final: no further attempt will be made; the message is dead-lettered.
  onError: (err: unknown, failureCount: number, final: boolean) => void;
}

// ServiceBusProcessorService.handleMessage: run the handler; on failure re-queue a copy with the next
// failure count (and so the next retry delay) and swallow the error, so this delivery completes.
// Once the tries are used up, or for a PermanentMessageError, rethrow so the message is abandoned
// and, with maxDeliveryCount 1, dead-lettered.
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
    const final = failureCount >= policy.maxTries || err instanceof PermanentMessageError;
    policy.onError(err, failureCount, final);
    if (final) throw err;
    await policy.requeue.queueMessage(queueName, wrapped.targetUrl, wrapped.message, failureCount);
  }
}
