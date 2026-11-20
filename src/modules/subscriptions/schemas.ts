import { Type, type Static } from 'typebox';
import { ErrorResponse, Uuid } from '../../platform/http/schemas.js';

// The subscription API's request and response bodies, from openapi/openapi-spec.yml. Unknown
// request fields are dropped (additionalProperties false, with Fastify's removeAdditional).

const NotificationEndpoint = Type.Object(
  { callbackUrl: Type.String({ pattern: '^https://.*$' }) },
  { additionalProperties: false },
);

export const ClientSubscriptionRequest = Type.Object(
  {
    notificationEndpoint: NotificationEndpoint,
    eventTypes: Type.Array(Type.String(), { minItems: 1 }),
  },
  { additionalProperties: false },
);
export type ClientSubscriptionRequest = Static<typeof ClientSubscriptionRequest>;

export const RotateSecretRequest = Type.Object({ keyId: Type.String() }, { additionalProperties: false });
export type RotateSecretRequest = Static<typeof RotateSecretRequest>;

export const HmacCredentials = Type.Object({ keyId: Type.String(), secret: Type.String() });
export type HmacCredentials = Static<typeof HmacCredentials>;

export const ClientSubscription = Type.Object({
  clientSubscriptionId: Uuid,
  notificationEndpoint: Type.Object({ callbackUrl: Type.String() }),
  eventTypes: Type.Array(Type.String()),
  createdAt: Type.String({ format: 'date-time' }),
  updatedAt: Type.String({ format: 'date-time' }),
  // Only in the create response: the one time the secret is returned.
  hmac: Type.Optional(HmacCredentials),
});
export type ClientSubscription = Static<typeof ClientSubscription>;

export const EventTypeResponse = Type.Object({
  events: Type.Array(Type.Object({ eventName: Type.String(), displayName: Type.String(), category: Type.String() })),
});
export type EventTypeResponse = Static<typeof EventTypeResponse>;

export const SubscriptionParams = Type.Object({ clientSubscriptionId: Uuid });

export { ErrorResponse };
