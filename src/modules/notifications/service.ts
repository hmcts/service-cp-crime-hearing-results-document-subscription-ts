import type { Db } from '../../platform/db/database.js';
import { PermanentError } from '../../platform/errors.js';
import type { Logger } from '../../platform/logging.js';
import type { HmacManager } from '../../platform/secrets/hmac.js';
import {
  NOTIFICATIONS_INBOUND_QUEUE,
  NOTIFICATIONS_OUTBOUND_QUEUE,
  type QueueSender,
} from '../../platform/servicebus/queues.js';
import type { DocumentService } from '../documents/service.js';
import type { MaterialClient } from '../documents/material-client.js';
import type { CallbackClient } from './callback-client.js';
import type { EventNotificationPayload, EventNotificationPayloadWrapper, EventPayload } from './schemas.js';

// The two queue stages:
//
//   inbound:  look up the material, store a document mapping, then queue one signed notification
//             per subscriber to the event type
//   outbound: POST the notification to the subscriber's callback URL
//
// The queue messages keep the Java service's JSON, so that either service can process the other's
// messages during a cut-over.

// Subscriptions created against this placeholder URL (the spec's example) are never called.
const EXAMPLE_ENDPOINT = 'https://example.com';

export class NotificationService {
  constructor(
    private readonly db: Db,
    private readonly material: MaterialClient,
    private readonly documents: DocumentService,
    private readonly hmac: HmacManager,
    private readonly callbacks: CallbackClient,
    private readonly queues: QueueSender,
    private readonly log: Logger,
  ) {}

  // POST /notifications: queue the event for the inbound stage. An absent payload is sent as {}.
  async queueInboundEvent(event: EventPayload): Promise<void> {
    const message = JSON.stringify({ ...event, payload: event.payload ?? {} });
    await this.queues.queueMessage(NOTIFICATIONS_INBOUND_QUEUE, null, message, 0);
  }

  async handleMessage(queueName: string, targetUrl: string | null, message: string): Promise<void> {
    if (queueName === NOTIFICATIONS_INBOUND_QUEUE) {
      // Casts kept (here and below): queue messages are written from a validated payload, by this
      // service or the Java one. An unreadable one is a SyntaxError, which is not retried.
      await this.processInboundEvent(JSON.parse(message) as EventPayload);
    } else if (queueName === NOTIFICATIONS_OUTBOUND_QUEUE) {
      if (!targetUrl) throw new PermanentError('Outbound message without a target URL');
      const wrapper = JSON.parse(message) as EventNotificationPayloadWrapper;
      await this.callbacks.sendNotification(
        targetUrl,
        wrapper.keyId,
        wrapper.signature,
        JSON.stringify(wrapper.payload),
      );
    } else {
      throw new PermanentError(`Unknown queue ${queueName}`);
    }
  }

  private async processInboundEvent(event: EventPayload): Promise<void> {
    const fields = { eventId: event.eventId, materialId: event.materialId, eventType: event.eventType };
    this.log.info({ event: 'notification.inbound.processing', ...fields });
    // An event without custody details has no prison to notify; no retry can change that.
    const custody = event.defendant.custodyEstablishmentDetails;
    if (!custody) throw new PermanentError('defendant.custodyEstablishmentDetails is missing');
    // A 404 here means Material has not got the document yet; the queue retries later.
    const metadata = await this.material.getMetadata(event.materialId);
    const documentId = await this.documents.saveDocumentMapping(event.eventId, metadata.materialId, event.eventType);

    const subscribers = await this.db
      .selectFrom('client as c')
      .innerJoin('client_events as ce', 'ce.subscription_id', 'c.subscription_id')
      .innerJoin('event_type as et', 'et.id', 'ce.event_type_id')
      .leftJoin('client_hmac as ch', 'ch.subscription_id', 'c.subscription_id')
      .select(['c.subscription_id', 'c.callback_url', 'ch.key_id', 'ch.secret_version'])
      .where('et.event_name', '=', event.eventType)
      .execute();
    const payload: EventNotificationPayload = {
      eventType: event.eventType,
      hearingId: event.hearingId,
      masterDefendantId: event.defendant.masterDefendantId,
      documentId,
      documentGeneratedTimestamp: event.timestamp,
      cases: (event.defendant.cases ?? []).map((c) => ({ urn: c.urn })),
      prisonEmailAddress: custody.emailAddress,
    };
    const payloadJson = JSON.stringify(payload);

    // The secrets are fetched from Key Vault together; the messages are then queued in subscriber
    // order, so a failure stops at the same subscriber as before, after queueing the ones before it.
    const signatures = subscribers.map((subscriber) =>
      subscriber.key_id
        ? this.hmac.calculateSignature(subscriber.key_id, subscriber.secret_version, payloadJson)
        : undefined,
    );
    for (const signature of signatures) signature?.catch(() => undefined);

    let queued = 0;
    for (const [i, subscriber] of subscribers.entries()) {
      if (!subscriber.key_id) throw new PermanentError(`Subscription ${subscriber.subscription_id} has no HMAC key`);
      const signature = await signatures[i]!;
      if (subscriber.callback_url.startsWith(EXAMPLE_ENDPOINT)) continue;
      const wrapper: EventNotificationPayloadWrapper = { keyId: subscriber.key_id, signature, payload };
      await this.queues.queueMessage(NOTIFICATIONS_OUTBOUND_QUEUE, subscriber.callback_url, JSON.stringify(wrapper), 0);
      queued += 1;
    }
    this.log.info({
      event: 'notification.inbound.processed',
      ...fields,
      documentId,
      subscriberCount: subscribers.length,
      queued,
    });
  }
}
