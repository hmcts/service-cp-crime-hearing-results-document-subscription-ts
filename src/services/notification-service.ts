import type { CallbackClient } from '../clients/callback-client.js';
import type { MaterialClient } from '../clients/material-client.js';
import type { Db } from '../db/database.js';
import type { components } from '../generated/api.js';
import type { HmacManager } from '../hmac.js';
import { namedLogger, type Logger } from '../logger.js';
import {
  NOTIFICATIONS_INBOUND_QUEUE,
  NOTIFICATIONS_OUTBOUND_QUEUE,
  PermanentMessageError,
  type QueueSender,
} from '../servicebus/queues.js';
import type { EventPayload } from '../validation.js';
import type { DocumentService } from './document-service.js';
import { optional } from '../optional.js';

// NotificationManager, NotificationService and CallbackDeliveryService: the two queue stages.
//
//   inbound:  look up the material, store a document mapping, then queue one signed notification
//             per subscriber to the event type
//   outbound: POST the notification to the subscriber's callback URL
//
// Queue message bodies are JSON with the Java service's field names and order, so the Java service
// and this one can process each other's messages during a cut-over.

// The spec marks prisonEmailAddress as required, but Java's NotificationMapper leaves it out when the
// event has no email address, and so does the port.
export type EventNotificationPayload = Omit<components['schemas']['EventNotificationPayload'], 'prisonEmailAddress'> & {
  prisonEmailAddress?: string;
};

export interface EventNotificationPayloadWrapper {
  keyId: string;
  signature: string;
  payload: EventNotificationPayload;
}

// Subscriptions created against this placeholder URL (the spec's example) are never called.
const EXAMPLE_ENDPOINT = 'https://example.com';

export class NotificationService {
  // One logger per Java class whose lines this class writes, so that each line keeps its
  // logger_name (the KQL queries match on the whole line).
  private readonly handlersLog: Logger;
  private readonly managerLog: Logger;
  private readonly serviceLog: Logger;
  private readonly materialLog: Logger;
  private readonly deliveryLog: Logger;

  constructor(
    private readonly db: Db,
    private readonly material: MaterialClient,
    private readonly documents: DocumentService,
    private readonly hmac: HmacManager,
    private readonly callbacks: CallbackClient,
    private readonly queues: QueueSender,
    logger: Logger,
  ) {
    this.handlersLog = namedLogger(logger, 'ServiceBusHandlers');
    this.managerLog = namedLogger(logger, 'NotificationManager');
    this.serviceLog = namedLogger(logger, 'NotificationService');
    this.materialLog = namedLogger(logger, 'MaterialService');
    this.deliveryLog = namedLogger(logger, 'CallbackDeliveryService');
  }

  // POST /notifications: queue the event for the inbound stage.
  async queueInboundEvent(event: EventPayload): Promise<void> {
    await this.queues.queueMessage(NOTIFICATIONS_INBOUND_QUEUE, null, JSON.stringify(eventPayloadJson(event)), 0);
  }

  async handleMessage(queueName: string, targetUrl: string | null, message: string): Promise<void> {
    if (queueName === NOTIFICATIONS_INBOUND_QUEUE) {
      // Casts kept (here and below): a queue message was written by this service or the Java one from a validated payload, and Java binds it without re-validating, as here.
      const event = JSON.parse(message) as EventPayload;
      this.handlersLog.info(`handleMessageType ${queueName} eventId:${event.eventId}`);
      await this.processInboundEvent(event);
    } else if (queueName === NOTIFICATIONS_OUTBOUND_QUEUE) {
      const wrapper = JSON.parse(message) as EventNotificationPayloadWrapper;
      this.handlersLog.info(`handleMessageType ${queueName}`);
      await this.callbacks.sendNotification(
        targetUrl!,
        wrapper.keyId,
        wrapper.signature,
        JSON.stringify(wrapper.payload),
      );
    } else {
      throw new Error(`Invalid queue name ${queueName}`);
    }
    this.handlersLog.info('handleMessageType completed OK');
  }

  private async processInboundEvent(event: EventPayload): Promise<void> {
    this.managerLog.info(`processNotification eventId:${event.eventId} materialId:${event.materialId}`);
    // NotificationService.processInboundEvent and MaterialService.getMaterialMetadata. The
    // outbound-events-by-type dashboard reads the event type from the first line.
    this.serviceLog.info(
      `processInboundEvent eventId:${event.eventId} materialId:${event.materialId} eventType:${event.eventType}`,
    );
    // Checked before anything is looked up or stored: retrying cannot fix it, so the message is
    // dead-lettered at once. Java fails in its mapper on every retry, 108 times in all.
    if (!event.defendant.custodyEstablishmentDetails) {
      throw new PermanentMessageError('defendant.custodyEstablishmentDetails is null');
    }
    this.materialLog.info(`getMaterialMetadata materialId:${event.materialId}`);
    // A 404 here means Material has not got the document yet; the queue retries later.
    const metadata = await this.material.getMetadata(event.materialId);
    const documentId = await this.documents.saveDocumentMapping(event.eventId, metadata.materialId, event.eventType);
    this.serviceLog.info(`processInboundEvent complete eventId:${event.eventId} documentId:${documentId}`);

    const subscribers = await this.db
      .selectFrom('client as c')
      .innerJoin('client_events as ce', 'ce.subscription_id', 'c.subscription_id')
      .innerJoin('event_type as et', 'et.id', 'ce.event_type_id')
      .leftJoin('client_hmac as ch', 'ch.subscription_id', 'c.subscription_id')
      .select(['c.subscription_id', 'c.callback_url', 'ch.key_id'])
      .where('et.event_name', '=', event.eventType)
      .execute();
    const payload = toNotificationPayload(documentId, event);
    const payloadJson = JSON.stringify(payload);
    this.deliveryLog.info(`sending ${subscribers.length} outbound notifications`);

    // The secrets are fetched from Key Vault for all subscribers at once rather than one after the
    // other. The messages are still queued one at a time in subscriber order, and a failure stops at
    // the same subscriber as in Java, after queueing the ones before it.
    const signatures = subscribers.map((subscriber) =>
      subscriber.key_id ? this.hmac.calculateSignature(subscriber.key_id, payloadJson) : undefined,
    );
    for (const signature of signatures) signature?.catch(() => undefined);

    for (const [i, subscriber] of subscribers.entries()) {
      if (!subscriber.key_id) throw new Error('Hmac not found for client subscriptionId');
      const signature = await signatures[i]!;
      if (subscriber.callback_url.startsWith(EXAMPLE_ENDPOINT)) {
        this.deliveryLog.info(`Skipping notification for EXAMPLE callback endpoint:${subscriber.callback_url}`);
        continue;
      }
      const wrapper: EventNotificationPayloadWrapper = { keyId: subscriber.key_id, signature, payload };
      await this.queues.queueMessage(NOTIFICATIONS_OUTBOUND_QUEUE, subscriber.callback_url, JSON.stringify(wrapper), 0);
    }
    this.managerLog.info(`processNotification complete eventId:${event.eventId} documentId:${documentId}`);
  }
}

// NotificationMapper. Like the Java mapper this needs custodyEstablishmentDetails, which
// processInboundEvent has checked.
function toNotificationPayload(documentId: string, event: EventPayload): EventNotificationPayload {
  const custody = event.defendant.custodyEstablishmentDetails;
  if (!custody) throw new PermanentMessageError('defendant.custodyEstablishmentDetails is null');
  return {
    eventType: event.eventType,
    hearingId: event.hearingId,
    masterDefendantId: event.defendant.masterDefendantId,
    documentId,
    documentGeneratedTimestamp: event.timestamp,
    cases: event.defendant.cases.map((c) => ({ urn: c.urn })),
    ...optional('prisonEmailAddress', custody.emailAddress),
  };
}

// EventPayload as Jackson writes it: fields in model order, nulls omitted, payload defaulting to {}.
function eventPayloadJson(event: EventPayload): EventPayload {
  const { masterDefendantId, name, dateOfBirth, custodyEstablishmentDetails, cases } = event.defendant;
  return {
    eventType: event.eventType,
    eventId: event.eventId,
    hearingId: event.hearingId,
    materialId: event.materialId,
    timestamp: event.timestamp,
    defendant: {
      masterDefendantId,
      name,
      ...optional('dateOfBirth', dateOfBirth),
      ...optional('custodyEstablishmentDetails', custodyEstablishmentDetails),
      cases,
    },
    payload: event.payload ?? {},
  };
}
