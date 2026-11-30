import type { FastifyInstance, FastifyRequest } from 'fastify';
import { currentClientId } from '../context.js';
import { namedLogger, type Logger } from '../logger.js';
import type { EventTypeService } from '../services/event-type-service.js';
import type { SubscriptionService } from '../services/subscription-service.js';
import { parseClientSubscriptionRequest, parseRotateSecretRequest } from '../validation.js';
import { correlationIdArgument, uuidArgument } from './params.js';

// SubscriptionController. Java's controller checks the subscription exists (404) and then the service
// loads it again; here the service's own load gives the same 404, at the same point.

type SubscriptionParams = { clientSubscriptionId: string };

// What a write runs before it commits: the audit hook's RESPONSE message for the status the route
// answers with, when AUDIT_BLOCK_ON_FAILURE is true (see src/http/hooks/audit.ts).
const beforeCommit = (request: FastifyRequest, status: number) => () =>
  request.auditBeforeCommit?.(status) ?? Promise.resolve();

export function subscriptionRoutes(
  app: FastifyInstance,
  subscriptions: SubscriptionService,
  eventTypes: EventTypeService,
  logger: Logger,
): void {
  const log = namedLogger(logger, 'SubscriptionController');
  const clientId = () => currentClientId()!;

  app.get('/event-types', { config: { audit: { eventName: 'hrds.get-event-types' } } }, async () =>
    eventTypes.getAllEventTypes(),
  );

  app.post(
    '/client-subscriptions',
    { config: { audit: { eventName: 'hrds.create-client-subscription', action: 'Create' } } },
    async (request, reply) => {
      const body = parseClientSubscriptionRequest(request.body);
      correlationIdArgument(request.headers['x-correlation-id']);
      log.info(`createClientSubscription callbackUrl:${body.notificationEndpoint.callbackUrl} clientId:${clientId()}`);
      const response = await subscriptions.createClientSubscription(clientId(), body, beforeCommit(request, 201));
      log.info(`createClientSubscription created subscription:${response.clientSubscriptionId}`);
      return reply.status(201).send(response);
    },
  );

  app.put<{ Params: SubscriptionParams }>(
    '/client-subscriptions/:clientSubscriptionId',
    {
      config: {
        audit: { eventName: 'hrds.update-client-subscription', action: 'Update', pathParams: ['clientSubscriptionId'] },
      },
    },
    async (request) => {
      const subscriptionId = uuidArgument('clientSubscriptionId', request.params.clientSubscriptionId);
      const body = parseClientSubscriptionRequest(request.body);
      correlationIdArgument(request.headers['x-correlation-id']);
      log.info(`updateClientSubscription clientSubscriptionId:${subscriptionId} clientId:${clientId()}`);
      return subscriptions.updateClientSubscription(clientId(), subscriptionId, body, beforeCommit(request, 200));
    },
  );

  app.get<{ Params: SubscriptionParams }>(
    '/client-subscriptions/:clientSubscriptionId',
    { config: { audit: { eventName: 'hrds.get-client-subscription', pathParams: ['clientSubscriptionId'] } } },
    async (request) => {
      const subscriptionId = uuidArgument('clientSubscriptionId', request.params.clientSubscriptionId);
      correlationIdArgument(request.headers['x-correlation-id']);
      log.info(`getClientSubscription clientSubscriptionId:${subscriptionId} clientId:${clientId()}`);
      return subscriptions.getClientSubscription(clientId(), subscriptionId);
    },
  );

  app.delete<{ Params: SubscriptionParams }>(
    '/client-subscriptions/:clientSubscriptionId',
    {
      config: {
        audit: { eventName: 'hrds.delete-client-subscription', action: 'Delete', pathParams: ['clientSubscriptionId'] },
      },
    },
    async (request, reply) => {
      const subscriptionId = uuidArgument('clientSubscriptionId', request.params.clientSubscriptionId);
      correlationIdArgument(request.headers['x-correlation-id']);
      log.info(`deleteClientSubscription clientSubscriptionId:${subscriptionId} clientId:${clientId()}`);
      await subscriptions.deleteClientSubscription(clientId(), subscriptionId, beforeCommit(request, 204));
      return reply.status(204).send();
    },
  );

  app.post<{ Params: SubscriptionParams }>(
    '/client-subscriptions/:clientSubscriptionId/secret/rotate',
    {
      config: {
        audit: {
          eventName: 'hrds.rotate-client-subscription-secret',
          action: 'Update',
          pathParams: ['clientSubscriptionId'],
        },
      },
    },
    async (request) => {
      const subscriptionId = uuidArgument('clientSubscriptionId', request.params.clientSubscriptionId);
      const body = parseRotateSecretRequest(request.body);
      correlationIdArgument(request.headers['x-correlation-id']);
      log.info(`rotateClientSubscriptionSecret clientSubscriptionId:${subscriptionId} clientId:${clientId()}`);
      return subscriptions.rotateSubscriptionSecret(clientId(), subscriptionId, body, beforeCommit(request, 200));
    },
  );
}
