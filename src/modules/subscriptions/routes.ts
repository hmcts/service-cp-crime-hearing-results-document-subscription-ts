import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { currentClientId } from '../../platform/context.js';
import type { EventTypeService } from './event-types.js';
import {
  ClientSubscription,
  ClientSubscriptionRequest,
  ErrorResponse,
  EventTypeResponse,
  HmacCredentials,
  RotateSecretRequest,
  SubscriptionParams,
} from './schemas.js';
import type { SubscriptionService } from './service.js';

// What a write runs before it commits: the audit hook's RESPONSE message for the status the route
// answers with, when AUDIT_BLOCK_ON_FAILURE is true (see src/platform/audit/hook.ts).
const beforeCommit = (request: FastifyRequest, status: number) => () =>
  request.auditBeforeCommit?.(status) ?? Promise.resolve();

// The subscription API. Requests are validated against the schemas before a handler runs; the
// caller's client id comes from the auth hook.
export function subscriptionRoutes(
  fastify: FastifyInstance,
  subscriptions: SubscriptionService,
  eventTypes: EventTypeService,
): void {
  const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
  // Set by the auth hook for every route that is not exempt from it.
  const clientId = () => currentClientId()!;
  const errors = { 400: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse };

  app.get(
    '/event-types',
    { schema: { response: { 200: EventTypeResponse } }, config: { audit: { eventName: 'hrds.get-event-types' } } },
    () => eventTypes.getAllEventTypes(),
  );

  app.post(
    '/client-subscriptions',
    {
      schema: { body: ClientSubscriptionRequest, response: { 201: ClientSubscription, 409: ErrorResponse, ...errors } },
      config: { audit: { eventName: 'hrds.create-client-subscription', action: 'Create' } },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(await subscriptions.createClientSubscription(clientId(), request.body, beforeCommit(request, 201))),
  );

  app.put(
    '/client-subscriptions/:clientSubscriptionId',
    {
      schema: {
        params: SubscriptionParams,
        body: ClientSubscriptionRequest,
        response: { 200: ClientSubscription, ...errors },
      },
      config: {
        audit: { eventName: 'hrds.update-client-subscription', action: 'Update', pathParams: ['clientSubscriptionId'] },
      },
    },
    (request) =>
      subscriptions.updateClientSubscription(
        clientId(),
        request.params.clientSubscriptionId,
        request.body,
        beforeCommit(request, 200),
      ),
  );

  app.get(
    '/client-subscriptions/:clientSubscriptionId',
    {
      schema: { params: SubscriptionParams, response: { 200: ClientSubscription, ...errors } },
      config: { audit: { eventName: 'hrds.get-client-subscription', pathParams: ['clientSubscriptionId'] } },
    },
    (request) => subscriptions.getClientSubscription(clientId(), request.params.clientSubscriptionId),
  );

  app.delete(
    '/client-subscriptions/:clientSubscriptionId',
    {
      schema: { params: SubscriptionParams },
      config: {
        audit: { eventName: 'hrds.delete-client-subscription', action: 'Delete', pathParams: ['clientSubscriptionId'] },
      },
    },
    async (request, reply) => {
      await subscriptions.deleteClientSubscription(
        clientId(),
        request.params.clientSubscriptionId,
        beforeCommit(request, 204),
      );
      return reply.status(204).send();
    },
  );

  app.post(
    '/client-subscriptions/:clientSubscriptionId/secret/rotate',
    {
      schema: { params: SubscriptionParams, body: RotateSecretRequest, response: { 200: HmacCredentials, ...errors } },
      config: {
        audit: {
          eventName: 'hrds.rotate-client-subscription-secret',
          action: 'Update',
          pathParams: ['clientSubscriptionId'],
        },
      },
    },
    (request) =>
      subscriptions.rotateSubscriptionSecret(
        clientId(),
        request.params.clientSubscriptionId,
        request.body.keyId,
        beforeCommit(request, 200),
      ),
  );
}
