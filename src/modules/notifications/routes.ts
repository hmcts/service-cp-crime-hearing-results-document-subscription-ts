import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import type { Config } from '../../config.js';
import { BadRequestError, NotImplementedError } from '../../platform/errors.js';
import { Uuid } from '../../platform/http/schemas.js';
import { componentLogger, sanitize, type Logger } from '../../platform/logging.js';
import type { EventTypeService } from '../subscriptions/event-types.js';
import { EventPayload } from './schemas.js';
import type { NotificationService } from './service.js';

export function notificationRoutes(
  fastify: FastifyInstance,
  config: Config,
  notifications: NotificationService,
  eventTypes: EventTypeService,
  logger: Logger,
): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
  const log = componentLogger(logger, 'notifications');

  // Called by Progression and HearingNows. 202 once the body is valid: an unknown event type is
  // logged and dropped, a known one is queued for the inbound stage.
  app.post(
    '/notifications',
    { schema: { body: EventPayload }, config: { audit: 'exclude' } },
    async (request, reply) => {
      const event = { ...request.body, timestamp: toInstant(request.body.timestamp) };
      const fields = {
        eventId: event.eventId,
        hearingId: event.hearingId,
        materialId: event.materialId,
        eventType: sanitize(event.eventType),
      };
      log.info({ event: 'notification.received', ...fields });
      if (config.hearingEventDisabledInDev && config.environmentName === 'DEV') {
        log.warn({ event: 'notification.dropped', ...fields, reason: 'disabled_in_dev' });
        return reply.status(202).send();
      }
      // A producer once sent a Jackson JsonNode's bean properties instead of the document content.
      if (isJsonNodeIntrospection(event.payload)) {
        log.error({ event: 'notification.rejected', ...fields, reason: 'payload_is_jsonnode_metadata' });
        throw new BadRequestError('payload is serialiser metadata, not document content');
      }
      if (await eventTypes.eventExists(event.eventType)) {
        await notifications.queueInboundEvent(event);
      } else {
        log.warn({ event: 'notification.dropped', ...fields, reason: 'unknown_event_type' });
      }
      return reply.status(202).send();
    },
  );

  // In the spec but not implemented.
  app.get(
    '/client-subscriptions/:clientSubscriptionId/hearing-events/:hearingEventId',
    { schema: { params: Type.Object({ clientSubscriptionId: Uuid, hearingEventId: Uuid }) } },
    () => {
      throw new NotImplementedError();
    },
  );
}

// The timestamp in UTC (ISO-8601 with milliseconds and Z), as it is queued and sent to subscribers.
// The schema has checked the date-time form; a value Date cannot represent (a leap second, a year
// out of range) is refused here.
function toInstant(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) throw new BadRequestError('body/timestamp must be a valid date-time');
  return date.toISOString();
}

function isJsonNodeIntrospection(payload: Record<string, unknown> | undefined): boolean {
  return payload !== undefined && 'nodeType' in payload && 'containerNode' in payload && 'object' in payload;
}
