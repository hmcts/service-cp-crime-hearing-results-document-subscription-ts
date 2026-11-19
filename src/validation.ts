import { isValidEmail } from './email.js';
import { badRequest } from './errors.js';
import { instantFromJson, InstantParseError } from './time.js';
import { optional } from './optional.js';

// Request body checks equivalent to the Java service's Jackson binding plus Bean Validation on the
// generated OpenAPI models, with GlobalExceptionHandler's messages. Two kinds of failure, as in
// Spring: a body that cannot be bound at all (wrong JSON type, malformed UUID or date) is a
// "JSON parse error"; a bound body that breaks a constraint lists every field error, joined by "; ".

export interface ClientSubscriptionRequest {
  notificationEndpoint: { callbackUrl: string };
  eventTypes: string[];
}

export interface RotateSecretRequest {
  keyId: string;
}

export interface EventPayload {
  eventType: string;
  eventId: string;
  hearingId: string;
  materialId: string;
  timestamp: string;
  defendant: {
    masterDefendantId: string;
    name: string;
    dateOfBirth?: string;
    custodyEstablishmentDetails?: { emailAddress?: string };
    cases: { urn: string }[];
  };
  payload?: Record<string, unknown>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HTTPS_URL = /^https:\/\/.*$/;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

const NOT_NULL = 'must not be null';

type Json = Record<string, unknown>;

// The request text of each top-level number in a parsed JSON body (set by the JSON body parser), so
// that numbers are read as exactly as Jackson reads them.
export const NUMBER_SOURCES = Symbol('numberSources');

function numberSource(json: Json, field: string): string | undefined {
  const sources: unknown = Reflect.get(json, NUMBER_SOURCES);
  const source: unknown = sources instanceof Map ? sources.get(field) : undefined;
  return typeof source === 'string' ? source : undefined;
}

class FieldErrors {
  private readonly messages: string[] = [];

  add(field: string, message: string): void {
    this.messages.push(message.startsWith(field) ? message : `${field} ${message}`);
  }

  throwIfAny(): void {
    if (this.messages.length > 0) throw badRequest(this.messages.join('; '));
  }
}

export function parseClientSubscriptionRequest(body: unknown): ClientSubscriptionRequest {
  const json = object(body, 'ClientSubscriptionRequest');
  const errors = new FieldErrors();

  const endpoint = optionalObject(json.notificationEndpoint, 'NotificationEndpoint');
  const callbackUrl = endpoint ? optionalString(endpoint.callbackUrl, 'callbackUrl') : undefined;
  if (!endpoint) {
    errors.add('notificationEndpoint', 'notificationEndpoint is required');
  } else if (callbackUrl === undefined || !HTTPS_URL.test(callbackUrl)) {
    errors.add('notificationEndpoint.callbackUrl', 'notificationEndpoint.callbackUrl must be a valid HTTPS URL');
  }

  // An absent list binds to the model's default, an empty list; an explicit null stays null.
  const eventTypes = optionalArray(json.eventTypes === undefined ? [] : json.eventTypes, 'eventTypes')?.map(
    (value, i) => {
      const eventType = optionalString(value, `eventTypes[${i}]`);
      if (eventType === undefined) errors.add(`eventTypes[${i}]`, NOT_NULL);
      return eventType ?? '';
    },
  );
  if (eventTypes === undefined) errors.add('eventTypes', NOT_NULL);
  else if (eventTypes.length === 0) errors.add('eventTypes', 'eventTypes must contain at least one value');

  errors.throwIfAny();
  return { notificationEndpoint: { callbackUrl: callbackUrl! }, eventTypes: eventTypes! };
}

export function parseRotateSecretRequest(body: unknown): RotateSecretRequest {
  const json = object(body, 'RotateSecretRequest');
  const errors = new FieldErrors();
  const keyId = optionalString(json.keyId, 'keyId');
  if (keyId === undefined) errors.add('keyId', NOT_NULL);
  errors.throwIfAny();
  return { keyId: keyId! };
}

export function parseEventPayload(body: unknown): EventPayload {
  const json = object(body, 'EventPayload');
  const errors = new FieldErrors();
  // Every required field is a string. A missing one is recorded, and errors.throwIfAny() below throws
  // before the empty placeholder could be used.
  const required = (field: string, value: string | undefined): string => {
    if (value === undefined) errors.add(field, NOT_NULL);
    return value ?? '';
  };

  const eventType = required('eventType', optionalString(json.eventType, 'eventType'));
  const eventId = required('eventId', optionalUuid(json.eventId, 'eventId'));
  const hearingId = required('hearingId', optionalUuid(json.hearingId, 'hearingId'));
  const materialId = required('materialId', optionalUuid(json.materialId, 'materialId'));
  const timestamp = required('timestamp', optionalInstant(json.timestamp, numberSource(json, 'timestamp')));
  const payload = optionalObject(json.payload, 'payload');

  const defendantJson = optionalObject(json.defendant, 'EventPayloadDefendant');
  let defendant: EventPayload['defendant'] | undefined;
  if (!defendantJson) {
    errors.add('defendant', NOT_NULL);
  } else {
    const custodyJson = optionalObject(defendantJson.custodyEstablishmentDetails, 'custodyEstablishmentDetails');
    const emailAddress = custodyJson ? optionalString(custodyJson.emailAddress, 'emailAddress') : undefined;
    if (emailAddress !== undefined && !isValidEmail(emailAddress)) {
      errors.add('defendant.custodyEstablishmentDetails.emailAddress', 'must be a well-formed email address');
    }
    const dateOfBirth = optionalString(defendantJson.dateOfBirth, 'dateOfBirth');
    if (dateOfBirth !== undefined && !isLocalDate(dateOfBirth)) {
      throw notReadable(`Cannot deserialize value of type \`java.time.LocalDate\` from String "${dateOfBirth}"`);
    }
    // Jackson leaves an absent list at the model's default, an empty list.
    const cases = (optionalArray(defendantJson.cases, 'cases') ?? []).map((value, i) => {
      const caseJson = object(value, 'EventPayloadDefendantCasesInner');
      const urn = optionalString(caseJson.urn, 'urn');
      if (urn === undefined) errors.add(`defendant.cases[${i}].urn`, NOT_NULL);
      return { urn: urn! };
    });
    defendant = {
      masterDefendantId: required(
        'defendant.masterDefendantId',
        optionalUuid(defendantJson.masterDefendantId, 'masterDefendantId'),
      ),
      name: required('defendant.name', optionalString(defendantJson.name, 'name')),
      ...optional('dateOfBirth', dateOfBirth),
      ...optional('custodyEstablishmentDetails', custodyJson && (emailAddress === undefined ? {} : { emailAddress })),
      cases,
    };
  }

  errors.throwIfAny();
  return {
    eventType,
    eventId,
    hearingId,
    materialId,
    timestamp,
    defendant: defendant!,
    ...optional('payload', payload),
  };
}

function notReadable(detail: string) {
  return badRequest(`JSON parse error: ${detail}`);
}

function object(value: unknown, type: string): Json {
  if (value === undefined || value === null) throw badRequest('Required request body is missing');
  if (!isJsonObject(value)) {
    throw notReadable(`Cannot construct instance of \`${type}\` from a non-object value`);
  }
  return value;
}

function isJsonObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalObject(value: unknown, type: string): Json | undefined {
  if (value === undefined || value === null) return undefined;
  return object(value, type);
}

function optionalArray(value: unknown, field: string): unknown[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw notReadable(`Cannot deserialize value of type \`java.util.List\` for "${field}"`);
  const list: unknown[] = value;
  return list;
}

// Jackson coerces JSON scalars to String; objects and arrays are rejected.
function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw notReadable(`Cannot deserialize value of type \`java.lang.String\` from Object value for "${field}"`);
}

function optionalUuid(value: unknown, field: string): string | undefined {
  const text = optionalString(value, field);
  if (text === undefined) return undefined;
  if (!UUID_PATTERN.test(text)) {
    throw notReadable(`Cannot deserialize value of type \`java.util.UUID\` from String "${text}"`);
  }
  return text.toLowerCase();
}

// Jackson's InstantDeserializer: ISO-8601 strings, epoch seconds as numbers or numeric strings, and
// an empty string as null.
function optionalInstant(value: unknown, source: string | undefined): string | undefined {
  try {
    return instantFromJson(value, source);
  } catch (err) {
    if (err instanceof InstantParseError) throw notReadable(err.message);
    throw err;
  }
}

function isLocalDate(value: string): boolean {
  if (!LOCAL_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}
