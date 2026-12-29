# The idiomatic variant

Branch `idiomatic`, from `companion-review-fixes` at 3d10720 (code at b60532f). This is the service
written as a TypeScript team would write it once it no longer has to match the Java service byte for
byte: the third review's parity-breaking items applied, and the other Java-mimicking code tidied.
`companion-review-fixes` is unchanged and remains the port to run side by side with Java.

Measured on 2026-11-20 on the Linux machine of the 2026-11-19 run. Raw results, commands and the load
record: [`bench-results/2026-11-20-idiomatic`](bench-results/2026-11-20-idiomatic/README.md).

**In short.** 521 fewer lines of production code (2,994 against 3,515; Java 3,060), 285 tests
passing with 94.6% line coverage, and real responses validated against the OpenAPI spec. Against the
Java service, 12 of 55 parity requests are now identical, every difference is an error body, a status
code (3), field order or a header, and all 56 audit messages still match. 22 of 31 edge inputs are
accepted or refused differently (strict UUIDs and timestamps, no type coercion, ajv-formats email).
On the same machine and session the variant serves 1–41% more requests per second than the parity
port (21% on `/event-types`, 41% on a subscription read at 1 CPU), starts 0.1–0.2 s slower and uses
7 MiB more at rest; Java at 2 CPUs still has 1.5–1.9× its throughput. Streaming chunked documents
cuts 25 concurrent 10 MiB chunked downloads from 510 MiB to 166 MiB. The KQL dashboards need
rewriting before it is deployed (mapping below).

## What changed, item by item

Review item numbers are those of the third review (CODE-COMPARISON.md, "What parity costs").

| # | Change | Where |
|---|---|---|
| 13, 8 | `validation.ts` (224 lines) and `email.ts` are gone. Request bodies, path ids and the mock callback's headers are TypeBox schemas, validated by Fastify's Ajv before the handler runs; the request and response types are `Static<>` of the same schemas. A failure is `400 { error: "invalid_request", message }` with Ajv's message for the first error (`body/eventTypes must NOT have fewer than 1 items`). Email is ajv-formats' `format: email`; `dateOfBirth` is `format: date`. Values are not coerced (Fastify's default `coerceTypes: 'array'` is off), unknown fields are dropped (`additionalProperties: false` with Fastify's `removeAdditional`) | `src/modules/*/schemas.ts`, `src/platform/http/schemas.ts` |
| 6 | `time.ts` (269 lines, Jackson's `InstantDeserializer`) is gone. `timestamp` is RFC 3339 `format: date-time` (offset required, real calendar dates); it is normalised with `Date` to UTC, ISO-8601 with milliseconds, and queued and sent to subscribers in that form. Stored `timestamp` columns are read as UTC `Date`s, so responses carry milliseconds | `modules/notifications/routes.ts`, `platform/db/database.ts` |
| 7 | `uuid.ts` (Java's `UUID.fromString`) is gone. Path ids and body ids are `format: uuid`, overridden in Ajv to RFC 4122's 8-4-4-4-12 hexadecimal form (ajv-formats' own also accepts `urn:uuid:`). `X-Correlation-Id` is checked by the same rule in the tracing hook, before the auth and audit hooks, so the request context only ever holds a canonical lower-case UUID; an invalid one is 400, an empty one counts as absent | `platform/http/tracing.ts`, `app.ts` (`AJV_OPTIONS`) |
| 5, 16 | The Java exception names (`JavaException`, `statusError`, `illegalArgument`, `javaLogLine`) are gone. `AppError` subclasses carry the status and code: `BadRequestError` 400 `invalid_request`, `ForbiddenError` 403 `forbidden`, `NotFoundError` 404 `not_found`, `ConflictError` 409 `conflict`, `NotImplementedError` 501, `BadGatewayError` 502 `bad_gateway`, `InternalError` 500. Every 500 answers `{ "error": "internal_error", "message": "Internal server error" }`; the detail is logged only. Material's answers are never passed on: its 404 is `404 Document content not found`, any other failure `502 Could not fetch the document from Material` | `platform/errors.ts`, `platform/http/error-handler.ts`, `modules/documents/service.ts` |
| 9, 14 | Every log line is a structured event: `{"level":"info","time":"2026-11-20T12:00:00.000Z","correlationId":"…","clientId":"…","component":"subscriptions","event":"client_subscription.created","subscriptionId":"…","eventTypeCount":2}`. ISO-8601 `time`, lower-case `level`, a `component` instead of Java logger names, no message strings, values in fields (the one exception is Fastify's own `Server listening at …` line, with `msg`). The JSON body parser no longer re-parses bodies to keep number text (`http/body.ts`'s `recordNumberSources`) | `platform/logging.ts`, every module |
| 9 | The KQL log-line contract test is replaced by `test/integration/log-events.test.ts`, which runs the same paths and asserts each event and the fields a query would read. The dashboard mapping is [below](#operational-impact) | `test/integration/log-events.test.ts` |
| 20 | Queue failures are categorised. Retried (with the same delays, up to `SERVICE_BUS_MAX_TRIES`): network errors and timeouts, 5xx, 404 (Material has no document yet), 408, 429, and anything unclassified (database, Key Vault). Dead-lettered at once: `PermanentError` (an unreadable message, an unknown event type, an event without `custodyEstablishmentDetails`, a subscriber without an HMAC key, an outbound message without a target URL), unreadable JSON, and any other 4xx from Material or a subscriber | `platform/servicebus/queues.ts` (`isRetryable`) |
| 3 | Module layout. `src/modules/{subscriptions,notifications,documents,actuator}` each hold their routes, service, schemas and clients; `src/platform/{http,db,servicebus,audit,auth,secrets}` plus `logging.ts`, `context.ts`, `errors.ts`, `metrics.ts` are shared. `app.ts` is wiring only: Fastify options, the hooks in order, the error handler, each module's routes | `src/` |
| 32 | The general HTTP client no longer buffers what it does not need: callback replies are discarded unread (`body.dump()`), an error response's body is read only up to its first 2 KiB (bytes, cut on a character boundary) and the rest of the stream is then destroyed unread, so a large error body is never buffered (corrected after the 1 December review: until then the whole body was read with `body.text()` and only the kept copy was truncated; see [REVIEW-DEC02.md](REVIEW-DEC02.md)), and `getText()` reads only the small Material JSON and URL. A document Material sends chunked is now streamed chunked, instead of being read whole to send a Content-Length; `MATERIAL_DOCUMENT_MAX_BYTES` cuts such a stream off part way | `platform/http/client.ts`, `modules/documents/service.ts` |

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
  (From 2 December `main` adds a 17th, V1.017, `client_hmac.secret_version`, for recoverable secret rotation;
  Java ignores it. See REVIEW-DEC02.md.)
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

## Test results

All with the whole stack (Postgres :5433, the Service Bus emulator, TLS Artemis, WireMock),
`TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1 TEST_REQUIRE=certs,artemis,service-bus npm run coverage`
(`bench-results/2026-11-20-idiomatic/coverage.log`):

| | Parity port (b60532f) | Idiomatic |
|---|---|---|
| Test files | 15 | 17 (new: `test/unit/schemas.test.ts`, `test/integration/openapi-contract.test.ts`; `log-contract` became `log-events`) |
| Tests | 280, 0 skipped | 285, 0 skipped |
| Line coverage | 94.8% (1,376/1,452) | 94.6% (1,039/1,098) |
| Lines, without `server.ts` and `jobs.ts` | 96.5% (1,371/1,421) | 96.5% (1,034/1,071) |
| Branch coverage | 86.1% (731/849) | 87.9% (459/522) |
| Function coverage | 92.9% (327/352) | 92.3% (287/311) |
| Statement coverage | 92.8% | 92.8% (1,145/1,234) |

Typecheck, ESLint and Prettier are clean; `npm audit --omit=dev` finds nothing.

- **OpenAPI contract** (`test/integration/openapi-contract.test.ts`): 17 real responses (every
  operation, and each 4xx the spec documents with a body) validate against `openapi/openapi-spec.yml`
  with Ajv 2020; a deliberately broken body is refused.
- **Queue flow** (`scripts/queue-flow-check.ts`): 5/5 runs end to end; the differences from Java are
  the two listed above.
- **Image smoke check** (`scripts/smoke-image.sh hrds-ts:idiomatic`): healthy; event types, create
  and read back, audited.
- **Parity check**: as classified above; audit messages 56/56 identical.

## Throughput, start-up and memory

Same machine, scripts, pinning and settings as the 2026-11-19 run (the service on core 4 or 4,5,
`--memory 1g`; wrk on 2,3,8,9; Postgres, Artemis and WireMock on 1,7; Service Bus and SQL Edge on
0,6; 30 s warm-up for TS, 180 s for Java, 3 measured repetitions of 30 s, 50 connections). All three
were measured in this session: the parity control ran 3–7% faster than on 2026-11-19, so Java was run
again rather than taken from that day (details, and a first attempt discarded because of another
workload on the machine, in the [bench README](bench-results/2026-11-20-idiomatic/README.md)). Every
request in every run returned 2xx, with no socket errors and no OOM kills.

### Footprint

| | Java (fixed) | Parity TS | Idiomatic TS | Idiomatic / parity | Java / idiomatic |
|---|---|---|---|---|---|
| Start-up to first healthy response, 1 CPU (median of 5) | 21.4 s | 1.67 s | 1.80 s | 1.08 | 11.9× |
| Start-up, 2 CPUs | 12.0 s | 1.51 s | 1.73 s | 1.15 | 6.9× |
| Memory at rest, 1 CPU (memory.current less inactive file, 5 s after healthy) | 300 MiB | 52.7 MiB | 59.7 MiB | +7.0 MiB | 5.0× |
| Memory at rest, 2 CPUs | 304 MiB | 53.3 MiB | 60.2 MiB | +6.9 MiB | 5.0× |
| `memory.peak` under HTTP load, 1 CPU | 543 MiB | 75.6 MiB | 101 MiB (81.9 without create) | 1.34 | 5.4× |
| `memory.peak` under HTTP load, 2 CPUs | 625 MiB | 79.9 MiB | 108 MiB (83.9 without create) | 1.35 | 5.8× |
| Image (compressed content) | 194.6 MB | 74.9 MB | 75.2 MB | +0.2 MB | 2.6× |

The extra start-up time and the 7 MiB at rest are Ajv compiling the request schemas and
fast-json-stringify compiling the response serialisers at start-up, plus TypeBox's module. The higher
peak is the create scenario only, and only with the stub secret store: the variant's stub keeps one
secret per key id (the parity port's, like Java's, keeps one for all), and each 30 s create run adds
about 22,000 subscriptions, so the peak climbs 6–8 MiB per repetition. With Key Vault the secrets are
not held in the process.

### Throughput and latency (median of the repetitions, requests per second)

| Scenario | CPU | Java | Parity TS | Idiomatic TS | Idiomatic / parity | Idiomatic / Java | p99 Java / parity / idiomatic |
|---|---|---|---|---|---|---|---|
| `GET /actuator/health` | 1 | 6,308 | 7,906 | 7,960 | 1.01 | 1.26 | 58.0 / 7.9 / 9.3 ms |
| | 2 | 12,401 | 7,886 | 8,140 | 1.03 | 0.66 | 26.5 / 11.3 / 11.2 ms |
| `GET /event-types` | 1 | 1,916 | 1,769 | 2,147 | 1.21 | 1.12 | 184 / 74.1 / 73.2 ms |
| | 2 | 3,206 | 1,846 | 2,127 | 1.15 | 0.66 | 99.4 / 46.0 / 44.4 ms |
| `GET /client-subscriptions/{id}` | 1 | 1,745 | 1,252 | 1,769 | 1.41 | 1.01 | 195 / 86.8 / 80.2 ms |
| | 2 | 3,131 | 1,324 | 1,767 | 1.33 | 0.56 | 91.0 / 59.8 / 52.1 ms |
| `POST /client-subscriptions` | 1 | 947 | 663 (6 runs) | 753 (6 runs) | 1.14 | 0.80 | 137 / 125 / 132 ms |
| | 2 | 1,442 | 685 | 778 | 1.14 | 0.54 | 98.7 / 99.9 / 98.9 ms |

Spread ((max − min) / median) was 0.5–8.6% everywhere except the 1-CPU create, whose first repetition
was slow for both TS images in both its runs (idiomatic 382, 762, 751 then 679, 755, 757; parity
652, 659, 667 then 586, 685, 687); all six values are in the medians. Java was stable at 1 CPU this
time (spread ≤ 3%), unlike on 2026-11-19.

Why the variant is faster than the parity port on the same Node and Fastify:

- **Fewer log lines.** The parity port writes Java's INFO lines. Under wrk (no `X-Correlation-Id`)
  `/event-types` logs four per request (the generated correlation id, `getAllEventTypes`, and the
  audit REQUEST and RESPONSE notes), a read of a subscription five, a create seven. The variant logs
  one event per change (`client_subscription.created`) and nothing for a read. pino's JSON
  serialisation and the write to stdout are a large part of a request's CPU in Node. `/actuator/health`
  logs nothing in either, and is level.
- **Compiled serialisation.** Response bodies go through fast-json-stringify, compiled from the
  response schemas, instead of `JSON.stringify` of hand-ordered objects (41 objects per
  `/event-types` response).
- **Compiled validation.** Ajv validates a create body in one compiled function; the parity port's
  hand-written checks and the second `JSON.parse` for number text are gone.

Against Java nothing changes in kind: at 1 CPU the variant is level with or ahead of Java on the reads
and 20% behind on create; at 2 CPUs Java has 1.5–1.9× its throughput, because Node runs the
application on one thread (the variant gains 0–4% from the second CPU, as the parity port does).

### Document-download memory

The download path changed (#32: a chunked document now streams), so the 2026-11-19 test was run again
for the variant: same method (a fresh container per case, 2 CPUs on 4,5, `--memory 2g`, three
unthrottled warm-up downloads, 10 s idle, then N curl clients on 2,3,8,9 at 2 MiB/s each; bench-blob
on 1,7 serving the PDF with a Content-Length or chunked; median of 3 repetitions). The parity port's
and Java's figures are from 2026-11-19 (that path is unchanged in both). Every download completed with
200; no OOM kills.

Increase over idle (MiB; median, range in brackets), and the highest `memory.current` in absolute terms:

| Case | Java | Parity TS | Idiomatic TS | Parity TS, highest | Idiomatic TS, highest |
|---|---|---|---|---|---|
| 1 MiB, declared, 10 clients | +8.9 | +18.5 | +14.0 (13.1–15.9) | 64 | 86 |
| 1 MiB, chunked, 10 clients | — | — | +14.1 (11.0–17.2) | — | 84 |
| 10 MiB, declared, 10 clients | +178 | +70.3 | +24.1 (18.5–29.6; 2 runs) | 116 | 115 |
| 10 MiB, declared, 25 clients | +444 | +94.8 | +96.4 (82.0–98.9) | 148 | 166 |
| 10 MiB, **chunked**, 10 clients | +177 | +172 | **+29.4** (24.2–30.9) | 255 | **121** |
| 10 MiB, **chunked**, 25 clients | +439 | +465 | **+74.3** (58.8–75.2) | 510 | **166** |
| 25 MiB, declared, 10 clients | +376 | +66.5 | +63.6 (35.7–64.3) | 124 | 132 |
| 25 MiB, chunked, 10 clients | — | — | not measured (see below) | — | |

A chunked document now costs what a declared one does: 25 concurrent 10 MiB chunked downloads went
from +465 MiB (510 MiB in all) to +74 MiB (166 MiB). Declared downloads are unchanged in substance.
The variant's idle after the warm-up downloads was often higher (51–102 MiB against 45–106 for the
parity port on 2026-11-19), which makes the "increase over idle" figures move by tens of MiB from
run to run; the absolute highest figure is the steadier comparison. Outside load ran on the machine for
most of the afternoon; the load check skipped one repetition of the 10 MiB declared
10-client case and all three of the 25 MiB chunked case, and skipped them again when they were
retried (`doc-memory/skipped-first-pass.txt`, `skipped.txt`). The 10 MiB chunked cases show the
change.

**Sizing.** With chunked documents streamed, the worst case measured is 25 concurrent 10 MiB
downloads at about 166 MiB in all, against 510 MiB for the parity port. Using the 2026-11-19 rule
(request = steady HTTP peak + 25%; limit = steady peak + worst download increase, + 25%), with the
create scenario's stub-only growth left out of the steady figure (84 MiB at 2 CPUs): request
**105 Mi**, limit (84 + 100) × 1.25 ≈ **230 Mi**, against 100 Mi and 720 Mi for the parity port and
768 Mi and 1,344 Mi for Java.


## Code size

Counted with `scripts/count-lines.ts` (code lines: not blank, not comments; physical lines in
brackets). Java from CODE-COMPARISON.md (c8b083f). The parity port's `src/generated/api.ts` (630
lines) is left out, as Java's generated code is.

| | Java | Parity TS (b60532f) | Idiomatic TS | Idiomatic − parity |
|---|---|---|---|---|
| Production code | 3,060 (84 files) | 3,515 (44 files) | 2,994 (41 files) | −521 (−14.8%) |
| Unit and integration tests | 6,696 (94 files) | 2,987 (15 files) | 3,333 (17 files) | +346 |
| Test helpers | (in test classes) | 349 | 341 | −8 |
| Test : production | 2.2 : 1 | 0.85 : 1 | 1.1 : 1 | |

The production code is now 2% smaller than Java's, against 15% larger for the parity port. The
521 lines saved are close to the 575–610 lines CODE-COMPARISON.md attributed to parity (some went into
schemas, the error classes and the retry policy). The largest removals: `time.ts` (215 code lines),
`validation.ts` (171 net of the schemas), `uuid.ts` (46), `email.ts` (32), the number-text parsing,
`optional.ts` and the hand-ordered DTOs, the Java exception mapping and log text. The tests grew by
the schema unit tests (170 lines), the OpenAPI contract test (191) and the retry-category cases,
less the Jackson, `UUID.fromString` and `@Email` tables they replace.

### Dependencies

| | Parity TS | Idiomatic TS |
|---|---|---|
| Direct runtime dependencies | 12 | 15: + `typebox` 1.4.4, `@fastify/type-provider-typebox` 6.3.0, `ajv-formats` (already shipped through Fastify; now declared, as the type provider's peer) |
| Direct dev dependencies | 16 | 14: − `openapi-typescript`, `ajv-formats` moved to runtime |
| npm packages in the image | 171 | 173 |

TypeBox over Zod: TypeBox schemas are JSON Schema, which Fastify validates natively with its own Ajv
(compiled, run before the handler) and serialises with fast-json-stringify, and which can be checked
against the OpenAPI spec directly. Zod would need a separate validator compiler and serialiser
(`fastify-type-provider-zod`), runs its own interpreter rather than compiled Ajv code, and gives
Fastify no response serialiser. Zod's richer refinements (custom checks, transforms) were not needed:
the one transform here (normalising the timestamp to UTC) is one line in the handler.

## What this means

- **Parity port, during a side-by-side migration.** While Java and TypeScript pods share the
  database, the queues and the dashboards, the parity port is the one to run: either service can
  process the other's messages, one set of KQL queries watches both, and a client cannot tell which
  answered. Its cost is 521 lines of TypeScript that exist to match Java and a slower request path
  (more log lines, hand-written validation).
- **Idiomatic variant, after cut-over.** Once Java is switched off, the variant is the better
  service to own: 15% less code, standard schema validation with the types derived from it, error
  bodies and codes that follow the status, no internal detail in 500s, no Material bodies passed on,
  structured logs, retries that stop on errors that cannot succeed, and 14–41% more throughput than
  the parity port on the same hardware, for 7 MiB more memory and 0.1–0.2 s more start-up.
- **Migration path.**
  1. Cut over on the parity port (as planned), with the parity checks green against Java.
  2. Switch Java off. From here nothing needs to match it.
  3. Before deploying the variant: rewrite the KQL alerts, charts and dashboards with the mapping
     above (the `log-events` test lists every event and field they need); tell clients that error
     `message` text and three `error` codes change (`conflict`, `forbidden`, `not_found`) and that
     the three status changes apply; confirm with Progression and HearingNows that they send RFC 3339
     timestamps (not epoch seconds), canonical UUIDs and, if any, valid `X-Correlation-Id`s, and
     check their recent traffic against `scripts/accept-probe.ts`'s list.
  4. Deploy the variant; the database, queues, audit messages, HMAC and environment are compatible,
     so a rollback to the parity port is a redeploy. Messages left in the dead-letter queue by the
     parity port (those that failed 108 times) can be inspected as before.
  5. Watch `servicebus.message.dead_lettered` with `cause: permanent`: it shows at once what the
     parity port retried for a day.

## Not done

- The KQL queries themselves were not rewritten (they live in the Java repository); the mapping
  above is what a rewrite needs.
- Enforced token validation (`AUTH_MODE=ENFORCE`) was compared with Java by neither branch's parity
  check; the variant's auth hook is unchanged.
- The 25 MiB chunked doc-memory case, and one repetition of the 10 MiB declared 10-client case, were
  skipped by the load check twice because of another workload on the machine.
- `MATERIAL_DOCUMENT_MAX_BYTES` on a chunked document now cuts the stream off part way (the client
  sees a short response), where the parity port answered 500 before sending anything.


