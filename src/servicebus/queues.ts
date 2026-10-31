import { randomUUID } from 'node:crypto';
import { currentCorrelationId } from '../context.js';
import { illegalArgument } from '../errors.js';
import { parseJavaUuid } from '../uuid.js';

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

// The message's correlation id: UUID.fromString(MDC correlationId).toString() in Java, so canonical
// and lower case from here on. An empty X-Correlation-Id fails here, as in Java, with a 400.
export function queueCorrelationId(): string {
  const parsed = parseJavaUuid(currentCorrelationId() ?? randomUUID());
  if ('error' in parsed) throw illegalArgument(parsed.error);
  return parsed.uuid;
}

// The delay before attempt n+1; past the end of the list, the last delay repeats.
export function retryDelayMs(retryDelaysMs: number[], failureCount: number): number {
  return retryDelaysMs[Math.min(failureCount, retryDelaysMs.length - 1)]!;
}

export interface RetryPolicy {
  maxTries: number;
  requeue: QueueSender;
  onError: (err: unknown, failureCount: number) => void;
}

// ServiceBusProcessorService.handleMessage: run the handler; on failure re-queue a copy with the next
// failure count (and so the next retry delay) and swallow the error, so this delivery completes.
// Once the tries are used up, rethrow so the message is abandoned and, with maxDeliveryCount 1,
// dead-lettered.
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
    policy.onError(err, failureCount);
    if (failureCount >= policy.maxTries) throw err;
    await policy.requeue.queueMessage(queueName, wrapped.targetUrl, wrapped.message, failureCount);
  }
}
