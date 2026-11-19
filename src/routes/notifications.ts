import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import { currentClientId } from '../context.js';
import { HttpError, statusError } from '../errors.js';
import { namedLogger, sanitize, type Logger } from '../logger.js';
import type { DocumentService } from '../services/document-service.js';
import type { EventTypeService } from '../services/event-type-service.js';
import type { NotificationService } from '../services/notification-service.js';
import type { SubscriptionService } from '../services/subscription-service.js';
import { parseEventPayload } from '../validation.js';
import { correlationIdArgument, uuidArgument } from './params.js';

// NotificationController.

type DocumentParams = { clientSubscriptionId: string; documentId: string };
type HearingEventParams = { clientSubscriptionId: string; hearingEventId: string };

export function notificationRoutes(
  app: FastifyInstance,
  config: Config,
  notifications: NotificationService,
  subscriptions: SubscriptionService,
  documents: DocumentService,
  eventTypes: EventTypeService,
  logger: Logger,
): void {
  const log = namedLogger(logger, 'NotificationController');

  // Called by Progression and HearingNows. Always 202 once the body is valid: unknown event types
  // are logged and dropped, known ones are queued for the inbound stage.
  app.post('/notifications', { config: { audit: 'exclude' } }, async (request, reply) => {
    const event = parseEventPayload(request.body);
    correlationIdArgument(request.headers['x-correlation-id']);
    log.info(
      `Received notification request from Progression/HearingNows Service - eventId: ${event.eventId}, ` +
        `hearingId: ${event.hearingId}, materialId: ${event.materialId}, eventType: ${sanitize(event.eventType)}`,
    );
    if (config.hearingEventDisabledInDev && config.environmentName === 'DEV') {
      log.warn(`Notification processing disabled in DEV swallowing eventId:${event.eventId}`);
      return reply.status(202).send();
    }
    if (isJsonNodeIntrospection(event.payload)) {
      log.error(
        'Rejecting notification: payload is Jackson JsonNode introspection metadata, not document content ' +
          `(producer serialisation regression). eventId: ${event.eventId}, eventType: ${sanitize(event.eventType)}`,
      );
      return reply.status(400).send();
    }
    if (await eventTypes.eventExists(event.eventType)) {
      await notifications.queueInboundEvent(event);
    } else {
      log.warn(`Received notification with unknown event type: ${sanitize(event.eventType)}`);
    }
    return reply.status(202).send();
  });

  app.get<{ Params: DocumentParams }>(
    '/client-subscriptions/:clientSubscriptionId/documents/:documentId',
    { config: { audit: 'exclude' } },
    async (request, reply) => {
      const subscriptionId = uuidArgument('clientSubscriptionId', request.params.clientSubscriptionId);
      const documentId = uuidArgument('documentId', request.params.documentId);
      correlationIdArgument(request.headers['x-correlation-id']);
      const clientId = currentClientId()!;
      log.info(
        `getDocument request clientId:${clientId} clientSubscriptionId:${subscriptionId} documentId:${documentId}`,
      );

      await subscriptions.assertClientOwnsSubscription(clientId, subscriptionId);
      const eventType = await documents.getEventTypeForDocument(documentId);
      if (!(await subscriptions.hasAccess(subscriptionId, eventType))) {
        log.error(`getDocumentContent access denied clientSubscriptionId:${subscriptionId} eventType:${eventType}`);
        throw statusError(403, 'Access denied: subscription does not have access to this document');
      }
      const content = await documents.getDocumentContent(documentId);
      if (content.fileName === undefined) {
        if (!Buffer.isBuffer(content.body)) content.body.destroy();
        throw new HttpError(500, 'Material metadata has no fileName', 'internal_error', 'Exception');
      }
      // Streamed when Material declared the length (see DocumentContent). If the transfer fails part
      // way, the connection is closed short of Content-Length; Java, having read the whole document
      // first, answers 500 instead.
      return reply
        .type('application/pdf')
        .header('content-length', content.length)
        .header('content-disposition', `attachment; filename="${formUrlEncode(content.fileName)}"`)
        .send(content.body);
    },
  );

  // In the spec but not implemented by the Java service: the generated default answers 501. With
  // auditing on, the audit hook refuses it first (no @AuditDetail), as the Java library does.
  app.get<{ Params: HearingEventParams }>(
    '/client-subscriptions/:clientSubscriptionId/hearing-events/:hearingEventId',
    async (_request, reply) => reply.status(501).send(),
  );
}

// The producer once sent a Jackson JsonNode's bean properties instead of its content.
function isJsonNodeIntrospection(payload: Record<string, unknown> | undefined): boolean {
  return payload !== undefined && 'nodeType' in payload && 'containerNode' in payload && 'object' in payload;
}

// URLEncoder.encode(name, UTF_8).replace("+", " "): form encoding, with spaces kept as spaces.
function formUrlEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, ' ');
}
