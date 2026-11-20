# The idiomatic variant

Branch `idiomatic`, from `companion-review-fixes` at 2bdf021 (code at 981da15). This is the service
written as a TypeScript team would write it once it no longer has to match the Java service byte for
byte: the third review's parity-breaking items applied, and the other Java-mimicking code tidied.
`companion-review-fixes` is unchanged and remains the port to run side by side with Java.

Measured on 2026-11-20 on the Linux machine of the 2026-11-19 run. Raw results, commands and the load
record: [`bench-results/2026-11-20-idiomatic`](bench-results/2026-11-20-idiomatic/README.md).

<!-- SUMMARY -->

## What changed, item by item

Review item numbers are those of the third review (CODE-COMPARISON.md, "What parity costs").

| # | Change | Where |
|---|---|---|
| 13, 8 | `validation.ts` (224 lines) and `email.ts` are gone. Request bodies, path ids and the mock callback's headers are TypeBox schemas, validated by Fastify's Ajv before the handler runs; the request and response types are `Static<>` of the same schemas. A failure is `400 { error: "invalid_request", message }` with Ajv's message for the first error (`body/eventTypes must NOT have fewer than 1 items`). Email is ajv-formats' `format: email`; `dateOfBirth` is `format: date`. Values are not coerced (Fastify's default `coerceTypes: 'array'` is off), unknown fields are dropped (`additionalProperties: false` with Fastify's `removeAdditional`) | `src/modules/*/schemas.ts`, `src/platform/http/schemas.ts` |
| 6 | `time.ts` (269 lines, Jackson's `InstantDeserializer`) is gone. `timestamp` is RFC 3339 `format: date-time` (offset required, real calendar dates); it is normalised with `Date` to UTC, ISO-8601 with milliseconds, and queued and sent to subscribers in that form. Stored `timestamp` columns are read as UTC `Date`s, so responses carry milliseconds | `modules/notifications/routes.ts`, `platform/db/database.ts` |
| 7 | `uuid.ts` (Java's `UUID.fromString`) is gone. Path ids and body ids are `format: uuid`, overridden in Ajv to RFC 4122's 8-4-4-4-12 hexadecimal form (ajv-formats' own also accepts `urn:uuid:`). `X-Correlation-Id` is checked by the same rule in the tracing hook, before the auth and audit hooks, so the request context only ever holds a canonical lower-case UUID; an invalid one is 400, an empty one counts as absent | `platform/http/tracing.ts`, `app.ts` (`AJV_OPTIONS`) |
| 5, 16 | The Java exception names (`JavaException`, `statusError`, `illegalArgument`, `javaLogLine`) are gone. `AppError` subclasses carry the status and code: `BadRequestError` 400 `invalid_request`, `ForbiddenError` 403 `forbidden`, `NotFoundError` 404 `not_found`, `ConflictError` 409 `conflict`, `NotImplementedError` 501, `BadGatewayError` 502 `bad_gateway`, `InternalError` 500. Every 500 answers `{ "error": "internal_error", "message": "Internal server error" }`; the detail is logged only. Material's answers are never passed on: its 404 is `404 Document content not found`, any other failure `502 Could not fetch the document from Material` | `platform/errors.ts`, `platform/http/error-handler.ts`, `modules/documents/service.ts` |
| 9, 14 | Every log line is a structured event: `{"level":"info","time":"2026-11-20T12:00:00.000Z","correlationId":"…","clientId":"…","component":"subscriptions","event":"client_subscription.created","subscriptionId":"…","eventTypeCount":2}`. ISO-8601 `time`, lower-case `level`, a `component` instead of Java logger names, no message strings, values in fields. The JSON body parser no longer re-parses bodies to keep number text (`http/body.ts`'s `recordNumberSources`) | `platform/logging.ts`, every module |
| 9 | The KQL log-line contract test is replaced by `test/integration/log-events.test.ts`, which runs the same paths and asserts each event and the fields a query would read. The dashboard mapping is [below](#operational-impact) | `test/integration/log-events.test.ts` |
| 20 | Queue failures are categorised. Retried (with the same delays, up to `SERVICE_BUS_MAX_TRIES`): network errors and timeouts, 5xx, 404 (Material has no document yet), 408, 429, and anything unclassified (database, Key Vault). Dead-lettered at once: `PermanentError` (an unreadable message, an unknown event type, an event without `custodyEstablishmentDetails`, a subscriber without an HMAC key, an outbound message without a target URL), unreadable JSON, and any other 4xx from Material or a subscriber | `platform/servicebus/queues.ts` (`isRetryable`) |
| 3 | Module layout. `src/modules/{subscriptions,notifications,documents,actuator}` each hold their routes, service, schemas and clients; `src/platform/{http,db,servicebus,audit,auth,secrets}` plus `logging.ts`, `context.ts`, `errors.ts`, `metrics.ts` are shared. `app.ts` is wiring only: Fastify options, the hooks in order, the error handler, each module's routes | `src/` |
| 32 | The general HTTP client no longer buffers what it does not need: callback replies are discarded unread (`body.dump()`), an error response keeps at most 2 KiB for the log, and `getText()` reads only the small Material JSON and URL. A document Material sends chunked is now streamed chunked, instead of being read whole to send a Content-Length; `MATERIAL_DOCUMENT_MAX_BYTES` cuts such a stream off part way | `platform/http/client.ts`, `modules/documents/service.ts` |

### Other Java-mimicking code tidied

| Was | Now |
|---|---|
| `text/plain` parser removed so that a text body is Spring's 415 | Fastify's default parsers: a text body reaches schema validation and gets 400 `body must be object`; other types are still 415 |
| Spring's 415, 400 and 413 messages rebuilt from Fastify's error codes | Fastify's own message, `{ error, message }`, with the code taken from the status |
| `NoResourceFoundException` text for an unknown path | `404 { "error": "not_found", "message": "Route not found" }` |
| Actuator content type `application/vnd.spring-boot.actuator.v3+json` | `application/json` (same paths and bodies) |
| Mock callback: a missing header was 500 (Spring's catch-all); 401 with no body | 400 from the header schema; 401 `{ "error": "unauthorized", … }` |
| Audit refusals as `text/plain` (`No @AuditDetail annotation on handler`, `Audit failure`, `X-Correlation-Id is not a valid UUID`) | JSON error bodies; the invalid correlation id is now the tracing hook's 400 |
| Hearing-events route: empty 501 | `501 { "error": "not_implemented" }` |
| Stub secret store: one secret shared by every key id (Java's stub) | one secret per key id, warning logged once at start-up |
| Callback `Accept: text/plain, application/json, application/*+json, */*` (RestTemplate's converters) | `Accept: */*` |
| GET redirects followed up to 20 (`HttpURLConnection`'s default) | up to 5 |
| `HttpStatusError` message in RestTemplate's format, with the backend body | `<origin/path> answered <status>`; the body is a field for the log |
| Outbound request line at INFO with the full URL (including a pre-signed blob URL's signature) | `http.outbound.request` at DEBUG with origin and path only; the callback events likewise drop the query |
| `optional()` helper and hand-ordered DTOs (Jackson's alphabetical and model order) | response schemas order and filter the fields (fast-json-stringify) |
| `src/generated/api.ts` and `openapi-typescript` | types from the TypeBox schemas; `test/integration/openapi-contract.test.ts` checks real responses against the spec |
| Config comments naming Spring properties, `logback`, Hikari | plain descriptions; the variable names and accepted forms are unchanged |
| Event types: Jackson's alphabetical field order | schema order (`eventName`, `displayName`, `category`) |

## What stayed fixed, and why

Other systems depend on these, so they are as on `companion-review-fixes`:

- **The HTTP API**: paths, methods, success statuses and success bodies (fields and values) as in
  `openapi/`. Only field order changes, which no JSON client sees.
- **Postgres**: the schema and the 16 Flyway migrations, applied by the same Flyway-compatible
  migrator with the same checksums, so either service still accepts a database the other migrated.
- **Service Bus**: the queue names, the envelope (`correlationId`, `failureCount`, `targetUrl`,
  `message`) and the inbound and outbound payloads' fields. Two values differ in form, not meaning:
  the queued `timestamp` and the callback's `documentGeneratedTimestamp` always carry milliseconds
  (`2024-01-15T10:30:00.000Z`, Java `2024-01-15T10:30:00Z`).
- **HMAC callback signing**: unchanged; the queue-flow check verifies every signature.
- **Audit messages to Artemis**: the same envelope, field order, nulls and `CPPNAME`. The parity
  check's 56 audit messages are identical to Java's.
- **Environment variables**: the same names and accepted values.
- **The security fixes**: log-injection sanitising (now structural too: request text only in JSON
  fields, the correlation id validated before anything logs it; `sanitize()` still applied to the
  path and event type), the orphaned-secret clean-up, the TLS host-verification note, the shutdown
  handling (`Connection: close` after SIGTERM, named cleanup failures, exit 1), and the 409 on
  concurrent creates.

## Behaviour differences from Java

### The parity check, run on purpose

`scripts/parity-check.ts` against `hrds-java:original` and `hrds-ts:idiomatic`, both with
`AUTH_MODE=OFF` (`parity-check.log`): **12 of 55 requests identical, and all 56 audit messages
identical** (the script reports "13/56", the audit stream counting as one). The 43 differences:

| Kind | Count | Requests |
|---|---|---|
| Error message text only (same status, same `error` code) | 25 | unknown path; create with no endpoint, an http URL, empty, absent or null event types, two errors, unknown event types, malformed JSON, no body, event types not a list; get another client's, an unknown and a malformed id; update invalid and unknown id; rotate with a wrong key and with none; document with a malformed id; notification with missing fields, a bad UUID, a bad timestamp, nested errors; get after delete; delete again |
| Error body: a different `error` code, or a body where Java had none or plain text (same status) | 7 | create duplicate (409 `invalid_request` → `conflict`); unknown document (404 `invalid_request` → `not_found`); another client's document (403 `invalid_request` → `forbidden`); hearing-events with auditing on (403 `text/plain` → JSON); document with an invalid correlation id (400, own message, and a new id echoed instead of `zzz`); introspection payload (400 empty → JSON); mock callback bad signature (401 empty → JSON) |
| Status code | 3 | invalid correlation id on an audited route 403 → 400; create as `text/plain` 415 → 400; mock callback without headers 500 → 400 |
| Success body field order only (same fields and values) | 6 | event types; create; create for client B; get; update; get after update |
| Headers only | 2 | health: `Content-Type` `application/vnd.spring-boot.actuator.v3+json` → `application/json`; chunked document download: no `Content-Length` (streamed chunked; same bytes, status and other headers) |
| Input one accepts and the other refuses | 0 | none of the parity cases; see the probe below |
| Audit messages | 0 | 56 identical |
| Log lines | not compared by the script | every line differs by design (see the dashboard mapping) |

Error codes used: `invalid_request` (400), `unauthorized` (401, mock callback), `forbidden` (403),
`not_found` (404), `conflict` (409), `payload_too_large` (413), `unsupported_media_type` (415),
`internal_error` (500), `not_implemented` (501), `bad_gateway` (502). The auth hook's 401 and 403
bodies and `WWW-Authenticate` challenges are unchanged.

### Inputs accepted or refused differently

`scripts/accept-probe.ts` sent 31 edge inputs to both services (`accept-probe.log`); 22 are answered
differently:

| Input | Java | Idiomatic |
|---|---|---|
| Path id `1-1-1-1-1` | accepted (404 for no such subscription) | 400 |
| `X-Correlation-Id: 1-1-1-1-1` | 200 | 400 |
| `X-Correlation-Id:` empty, `/event-types` (audited) | 403 (the audit filter finds no id) | 200, a new id |
| `X-Correlation-Id:` empty, a known event type | 400 `Invalid UUID string: ` at the queue stage | 202, queued with a new id |
| `timestamp` as epoch seconds, number or numeric string | 202 | 400 |
| `timestamp` with offset `+0100` | 400 | 202 (RFC 3339 allows it in ajv-formats' rule) |
| `timestamp` with a leap second (`23:59:60`) or `24:00:00` | 202 | 400 |
| `eventType` or `defendant.name` as a number | 202 (coerced to text) | 400 |
| email without a dot in the domain, quoted local part, non-ASCII domain, IP literal | 202 (Hibernate `@Email`) | 400 (ajv-formats `email`) |
| `dateOfBirth`, `custodyEstablishmentDetails` or `cases` as `null` | 202 (null is absent) | 400 (`must be string/object/array`) |
| subscription `eventTypes: [1]`, rotate `keyId: 5` | accepted (coerced) | 400 |
| a JSON body sent as `text/plain` | 415 | 400 |
| `PATCH` on a subscription | 500 | 404 (as on the parity branch) |

The same in both: an upper-case id, `urn:uuid:` ids (400), nanosecond timestamps (accepted; the
variant keeps milliseconds), `+01` offsets (400), an empty timestamp (400), unknown fields (ignored),
`payload` as an array (400).

Not visible in a status: an event's timestamp is queued and sent to subscribers to the millisecond
(Java keeps up to nanoseconds); `createdAt`/`updatedAt` of a subscription Java wrote come back to the
millisecond (Java: microseconds).

### The queue flow

`scripts/queue-flow-check.ts`, one service at a time, 5 runs each (`queue-flow-*.json`): the same
Material requests and headers, the same callback paths, the same stored document mapping, no callback
to the other event type's subscriber, and every signature valid in both. Each callback differs in
two ways only: `documentGeneratedTimestamp` is `2024-01-15T10:30:00.000Z` (Java
`2024-01-15T10:30:00Z`) and `Accept` is `*/*` (Java
`text/plain, application/json, application/*+json, */*`). The variant's stub secret store keeps a
secret per key, so the check runs with `SHARED_STUB_SECRET=false`.

## Operational impact

### Dashboards and alerts

The KQL in the Java repository's `support/` matches Java's message text, so none of it finds a line
from this variant. Each fragment (from Java's `KqlLogMessageContractTest`, the dashboards, and the
parity branch's `log-contract.test.ts`) maps to an event; `test/integration/log-events.test.ts` checks
every event and field below. `LogJson` is `parse_json(LogMessage)` as in the existing queries.

| Old fragment (queries using it) | New event | Rewritten condition |
|---|---|---|
| `Received notification request from Progression/HearingNows Service`, `Received notification request` (incoming-events-by-type, received-notifications-by-day/-hour, todays-summary, inbound-counts-by-day, logs-inbound-notifications, counts-by-message-type-weekly) | `notification.received` {eventId, hearingId, materialId, eventType} | `LogJson.event == "notification.received"`; event type `tostring(LogJson.eventType)` instead of `extract("eventType: (\\S+)", 1, Message)` |
| `processInboundEvent eventId` with `eventType:(\S+)` (outbound-events-by-type); `processInboundEvent` (errors-inbound, Java contract) | `notification.inbound.processing` {eventId, materialId, eventType}; then `notification.inbound.processed` {documentId, subscriberCount, queued} | `LogJson.event == "notification.inbound.processing"`, `tostring(LogJson.eventType)` |
| `Sending notification to`, `Sending notification` (counts-by-message-type-weekly, errors-outbound, Java contract) | `callback.sending` {target, keyId}; `callback.delivered` {target, statusCode} | `LogJson.event == "callback.sending"` |
| `getDocument request` (get-documents-by-day/-hour, counts-by-message-type-weekly) | `document.requested` {subscriptionId, documentId} | `LogJson.event == "document.requested"` |
| `handleMessage FAILED FINALLY` (dlq-failures-by-day, counts-by-message-type-weekly, Java contract) | `servicebus.message.dead_lettered` {queue, failureCount, maxTries, retryable, cause: `max_tries` or `permanent`, statusCode?} | `LogJson.event == "servicebus.message.dead_lettered"` |
| `handleError unexpected error on (\S+) moving to DLQ` (dlq-failures-by-queue-by-day, Java contract) | `servicebus.processor.error` {queue} | `LogJson.event == "servicebus.processor.error"`, `tostring(LogJson.queue)` |
| `failureCount:` with `notifications.inbound`/`.outbound` (failure-counts-inbound/-outbound-by-number-weekly, Java contract) | `servicebus.message.failed` (will retry, warn) and `servicebus.message.dead_lettered` (error), both {queue, failureCount} | `LogJson.event in ("servicebus.message.failed", "servicebus.message.dead_lettered") and LogJson.queue == "hrds.notifications.inbound"`, `toint(LogJson.failureCount)` |
| `failureCount:6` with the queue (amp-hrds-inbound/outbound-failure-count-6 alerts) | the same events | `toint(LogJson.failureCount) == 6 and LogJson.queue == "..."`. A permanent failure now dead-letters at `failureCount` 1, so also alert on `LogJson.event == "servicebus.message.dead_lettered" and LogJson.cause == "permanent"` |
| `duplicate subscription request` (amp-hrds-duplicate-subscription alert, Java contract) | `client_subscription.duplicate` {clientId, subscriptionId} | `LogJson.event == "client_subscription.duplicate"` |
| `ResponseStatusException` at `LogLevel == 'error'` (error-rate-by-hour, todays-summary) | 4xx: `http.request.rejected` at **warn** {method, path, statusCode, code, reason}; 5xx: `http.request.failed` at error, with `err` | `LogJson.event == "http.request.rejected"` (and `toint(LogJson.statusCode)` to split); a `LogLevel == 'error'` filter no longer counts client errors |
| `NotificationService`, `CallbackClient`, `CallbackDeliveryService` (errors-inbound, errors-outbound: logger names) | `component`: `notifications`, `callbacks`, `servicebus`, `documents`, `material`, `subscriptions`, `http`, `auth`, `audit`, `db`, `service`, `job.*` | `LogJson.component == "notifications"` etc. |
| `LogJson["X-Correlation-Id"]` (every `project`, trace-correlation, trace-event-id) | `correlationId` | `tostring(LogJson.correlationId)` |
| `LogJson.message`, `LogJson.level` (`ERROR`) | `event` plus fields; `level` lower case (`error`) | `tostring(LogJson.event)`; `LogJson.level == "error"` |
| `ContainerName == "springboot-app"` | unchanged (a deployment setting) | — |

During a side-by-side migration one set of queries cannot watch both services; that is the reason
the parity branch keeps Java's lines.

### Error bodies clients might parse

Clients that only check the status are unaffected except for the three status changes above. A
client that matches `error` sees `conflict` for a duplicate create, `forbidden` for a document it may
not read, and `not_found` for an unknown document (all `invalid_request` from Java). A client that
matches `message` text sees new text everywhere (Ajv's messages for validation, this service's own
for the rest), and no longer receives Material's response body or a 500's internal detail.

### Retry policy

`isRetryable()` in `src/platform/servicebus/queues.ts`:

| Failure | Retried? | Why |
|---|---|---|
| Network error, timeout, 5xx from Material or a subscriber | yes | transient |
| 404 from Material | yes | the document may not be in Material yet (the usual case) |
| 408, 429 | yes | the other side asks to try later |
| Any other 4xx from Material or a subscriber (400, 401, 403, 410, ...) | no | the request itself is wrong; the same request gets the same answer |
| Unreadable message JSON (`SyntaxError`) | no | |
| `PermanentError`: unknown event type at the inbound stage, no `custodyEstablishmentDetails`, a subscriber with no HMAC key, an outbound message with no target URL, an unknown queue | no | data, not timing |
| Anything else (database, Key Vault, a secret not found) | yes | unclassified errors keep Java's behaviour |

A retried failure is re-queued with the next delay from `SERVICE_BUS_RETRY_DURATIONS`, as before, and
logged as `servicebus.message.failed` (warn). After `SERVICE_BUS_MAX_TRIES`, or at once for a
permanent failure, the delivery is abandoned and Service Bus dead-letters it (`maxDeliveryCount` 1),
logged as `servicebus.message.dead_lettered` (error) with `cause`. The dead-letter queue and its purge
are unchanged. Effect: an event without custody details goes to the dead-letter queue on its first try
instead of after 108 tries over about a day; a subscriber answering 400 or 401 is not called again.

<!-- RESULTS -->

