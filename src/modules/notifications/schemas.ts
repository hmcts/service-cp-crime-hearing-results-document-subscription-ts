import { Type, type Static } from 'typebox';
import { Uuid } from '../../platform/http/schemas.js';

// POST /notifications's body (the spec's EventPayload), and the callback a subscriber receives
// (EventNotificationPayload). Unknown request fields are dropped.

const Case = Type.Object({ urn: Type.String() }, { additionalProperties: false });

export const EventPayload = Type.Object(
  {
    eventType: Type.String(),
    eventId: Uuid,
    hearingId: Uuid,
    materialId: Uuid,
    timestamp: Type.String({ format: 'date-time' }),
    defendant: Type.Object(
      {
        masterDefendantId: Uuid,
        name: Type.String(),
        dateOfBirth: Type.Optional(Type.String({ format: 'date' })),
        custodyEstablishmentDetails: Type.Optional(
          Type.Object(
            { emailAddress: Type.Optional(Type.String({ format: 'email' })) },
            { additionalProperties: false },
          ),
        ),
        cases: Type.Optional(Type.Array(Case)),
      },
      { additionalProperties: false },
    ),
    // The document's structured content, of any shape.
    payload: Type.Optional(Type.Unsafe<Record<string, unknown>>({ type: 'object', additionalProperties: true })),
  },
  { additionalProperties: false },
);
export type EventPayload = Static<typeof EventPayload>;

// The spec lists prisonEmailAddress as required, but an event without an email address has none to
// send, so it is left out.
export interface EventNotificationPayload {
  eventType: string;
  hearingId: string;
  masterDefendantId: string;
  documentId: string;
  documentGeneratedTimestamp: string;
  cases: { urn: string }[];
  prisonEmailAddress?: string;
}

// The outbound queue message: the payload, with the key id and signature to send it with.
export interface EventNotificationPayloadWrapper {
  keyId: string;
  signature: string;
  payload: EventNotificationPayload;
}

export const MockCallbackHeaders = Type.Object({
  'x-key-id': Type.String({ minLength: 1 }),
  'x-signature': Type.String({ minLength: 1 }),
});
