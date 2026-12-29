# Java vs TypeScript: code size, tests and coverage

> **Branch labels.** Written before 1 December 2026. Where this page says `main` for the TypeScript port it means
> the like-for-like port at 3d10720, now the **`parity`** branch; today's `main` is the reviewed port
> ([CODE-REVIEW-COMBINED.md](CODE-REVIEW-COMBINED.md), [REVIEW-DEC02.md](REVIEW-DEC02.md)). Java's `main` (c8b083f)
> means the Java repository's branch.

Java measured on 2026-10-28 against `service-cp-crime-hearing-results-document-subscription` at `main`
(c8b083f), without the pooled-client fixes (they change three classes and do not change the counts
below in any material way). TS figures re-measured on 2026-11-19, after the third review (the
section "Found by the third review" below). Performance figures are in [BENCHMARKS.md](BENCHMARKS.md).

On `ms05-review` (the MS05 code review applied) the production code is 3,405 lines against 3,515 on `parity` at
3d10720 (both measured on 30 Nov 2026), and there are 295 tests against 280: see [MS05-REVIEW.md](MS05-REVIEW.md).
That branch drops the `UUID.fromString` port, the epoch-seconds half of `time.ts` and the number-source JSON parser
from "What parity costs" below. The figures on this page are for `parity` (then `main`).

On `code-review`, the port "with the code review" (the 19 Nov and MS05 reviews as one: `idiomatic` plus the MS05
changes), the production code is 3,058 lines (−457, −13.0% against `parity`; Java 3,060) and there are 322 tests:
see [CODE-REVIEW-COMBINED.md](CODE-REVIEW-COMBINED.md). That is today's `main`; the 2 December fixes
([REVIEW-DEC02.md](REVIEW-DEC02.md)) add the versioned secret rotation and the bounded error body, with 342 tests.

## Lines of code

"Code" excludes blank lines and comments; the figure in brackets includes comments. Generated OpenAPI code is excluded on both sides (Java
generates its interfaces and models at build time; TS has `src/generated/api.ts`, 630 lines). The
SQL migrations are the same 16 files in both and are not counted.

| | Java files | Java code (with comments) | TS files | TS code (with comments) |
|---|---|---|---|---|
| Production code | 84 | 3,060 (3,290) | 44 | 3,473 (3,922) |
| Config | `application.yaml`, `logback.xml` | 119 | in `config.ts` / `logger.ts` | — |
| Unit + integration tests | 94 | 6,696 (6,836) | 15 | 2,987 (3,103) |
| Test helpers | (in test classes and base classes) | | 8 | 349 (367) |
| API tests (docker-compose) | 10 | 602 (754) | — | — |
| Parity and benchmark scripts | — | | 11 | 984 |
| **Test : production ratio** | | **2.2 : 1** | | **1.0 : 1** |

Production code is 13% larger in TS, in 44 files instead of 84. It was 12% smaller before the second review: matching Java exactly on timestamp parsing (Jackson's `InstantDeserializer`, `time.ts`), `UUID.fromString` (`uuid.ts`), Flyway's baseline and validation, and Nimbus's key-set caching added about 400 lines. The companion review added about 100 more (the streamed download, the concurrent-create handling) and the third about 270 (the shutdown, secret-cleanup and log fixes, named constants with their Java origin, the one-object configuration defaults, and eleven new files: `app.ts` and `server.ts` split into smaller modules, `db/schema.ts`, `optional.ts`). About 610 lines of the TS exist only to match Java (see "What parity costs" below). Most of the difference is
structure rather than language: the Java service has separate classes for each entity, repository,
mapper, wrapper message, properties object and configuration bean, which in TS become plain object
types, Kysely queries and one validated `Config`. Java gets several things from libraries or
configuration that TS has to write: Flyway (TS has a compatible migrator, `db/migrate.ts`), Bean Validation
messages (`validation.ts`) and Hibernate's `@Email` rules (`email.ts`), Spring's error formats, and the Service Bus processor's concurrency and
lifecycle.

Test code is under half of Java's while covering the same behaviour (below). The Java suite is mostly
Spring Boot integration tests that each start an application context, plus Mockito unit tests per
class that repeat much of the same ground. The TS tests are almost all HTTP-level tests against
`app.inject()` with a real Postgres and stub servers for Material, callbacks and Entra keys, plus
integration tests against the real Artemis and Service Bus emulator. `test/unit` needs nothing
outside the process (`npm run test:unit`); `test/integration` needs the stack.

## Dependencies

| | Java | TypeScript |
|---|---|---|
| Direct runtime dependencies | Spring Boot starters and libraries in `build.gradle` | 12 in `package.json` |
| Runtime packages shipped | 164 jars | 171 npm packages |
| Image | 206 MB | 75 MB |

## Coverage

| | Java original, c8b083f (JaCoCo) | TypeScript (V8) |
|---|---|---|
| Tests | 383: 382 run, 1 skipped (the original service; the fix branch has 387) | 280 |
| Line coverage | 92.1% (1,026/1,114) | 94.8% (1,376/1,452) |
| Line coverage, excluding entry points¹ | 92.3% (1,025/1,111) | 96.5% (1,371/1,421) |
| Branch coverage | 75.3% (165/219) | 86.1% (731/849) |
| Method / function coverage | 94.6% (263/278) | 92.9% (327/352) |

¹ `Application.java`; `server.ts` (eight lines that read the configuration and call `bootstrap()`
and `runService()`) and `jobs.ts`, which schedules the cron jobs. The tests run `bootstrap()`,
`createService()` and `runService()` themselves (`test/unit/server.test.ts`,
`test/integration/server.test.ts`) and call the job bodies directly. Before the third review the
whole of the wiring was in `server.ts` and untested; the TS figures were then 90.0% of lines
(95.7% without the entry points), 85.9% of branches and 90.0% of functions, with 216 tests.

The TS figures include the Artemis and Service Bus integration tests
(`TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1 npm run coverage`, nothing skipped). Without them,
line coverage is 93.0%: `service-bus.ts` drops from 85.4% to 63.1%, which the log-contract test
reaches with stand-in SDK clients.

Gaps that remain:

- Both: the Azure Key Vault secret store (Java `SecretStoreServiceAzureImpl` 18%, TS
  `secret-store.ts` 63%) and the managed-identity path to Service Bus, which need Azure.
- Java: `ArtemisConnectivityChecker` 13% and `SecretStoreServiceDebug` 44%.
- TS: the queue size logger (the emulator does not return message counts; see below); the
  Fastify-raised error branch in `http/error-handler.ts`; `jobs.ts`'s scheduling.

The tools count differently, so treat the percentages as indicative: JaCoCo counts bytecode lines and
branches, while V8 counts source statements and also counts `??`, `?.` and default values as
branches.

## Scenarios

Tests by area. Java counts are the original service's (c8b083f) executed tests from the JUnit reports, so
382 of its 383; TS counts from Vitest, after the third review (in brackets: at 8620a9b, before the
companion review's 15 tests and the third review's 49).

| Area | Java | TS |
|---|---|---|
| Auth: Entra token validation, key-set caching, roles, client id, `AUTH_MODE` | 91 | 39 (38) |
| Subscriptions and event types (API, validation, storage) | 77 | 35 (22) |
| Notifications, documents, callbacks, Material, mock callback, purge | 83 | 36 (31) |
| Service Bus: send, process, retry, dead-letter, admin | 50 | 8 (8) |
| Audit to Artemis | 6 | 12 (12) |
| HMAC | 10 | 2 (2) |
| Errors, tracing, logging and the KQL log lines, actuator, config, migrations, formats, start-up and shutdown | 65 | 148 (103) |
| **Total** | **382** | **280 (216)** |

On top of the tests, the parity scripts compare the two services directly, with token checks off
(`AUTH_MODE=OFF`): 55 requests on status, content type, three named headers and normalised body,
and 56 audit messages (`scripts/parity-check.ts`; 52 requests and 54 messages before the companion
review), and 10 events through the queues to signed callbacks (`scripts/queue-flow-check.ts`), all
matching. Enforced token validation is covered by the TS tests but was not compared with Java.

The counts differ by a factor of three but the behaviour covered is close, because one TS HTTP test
usually covers what Java tests three times (controller unit test with mocks, service unit test,
MockMvc integration test). Where coverage differs:

- **Only in Java.** Repository tests on their own (TS covers its queries through the API tests
  against Postgres); tests of Spring wiring (bean configuration and properties binding), whose TS
  equivalent is the smaller `config.test.ts`.
- **Both.** The Service Bus path against the emulator: delivery to the handler, retries until the
  last try, then the dead-letter queue, and the dead-letter purge. Java's separate end-to-end
  `ServiceBusQueueTest` (in `apiTest`) is `@Disabled`.
- **Only in TS.** The exact bytes of the queued envelope (what the other service reads), the
  scheduled time of a retry, the correlation id reaching the handler, and the dead-letter purge
  keeping messages newer than the retention (Java's test drains everything it seeded). Also a test
  that the migrator writes Flyway's exact checksums.
- **KQL log lines.** Java's `KqlLogMessageContractTest` searches its source for the 9 fragments
  the alerts and log queries match. TS's `test/integration/log-contract.test.ts` runs the code
  instead and asserts on the lines written: the 9 fragments, the three the dashboards add
  (`getDocument request`, `Sending notification to`, `processInboundEvent eventId`),
  `failureCount:<n>` with the queue name for both queues and both kinds of failure, `handleMessage
  FAILED FINALLY` and the DLQ line at ERROR with the queue name the chart extracts, the event type
  where the by-type dashboards extract it, and a `ResponseStatusException` at ERROR. Until the
  third review this was checked by hand, and the check had missed that the port never wrote
  `processInboundEvent` (see below). The queries also filter on `ContainerName ==
  "springboot-app"`, so a TS deployment must keep that container name or the queries must change.

## Found while writing the tests

- The Service Bus SDK for JavaScript parses a message body that holds JSON unless the receiver sets
  `skipParsingBodyAsJson`. The port worked only because it turned the parsed object back into JSON
  before parsing it again, which would not survive large numbers or duplicate keys. It now reads
  the raw bytes, as the Java SDK does. The queue-flow check still matches Java on all 10 events.
- `getQueueRuntimeProperties` fails against the emulator: its queue description has no message
  counts, and the JavaScript SDK refuses to parse it. The queue size job logs the failure and
  carries on. Azure returns the counts. Java tests its `QueueSizeLogger` only with a mock, so its
  behaviour against the emulator is unknown.
- Kysely's `destroy()` ends the `pg` pool only if Kysely has run a query itself. The test helper
  and the shutdown in `server.ts` now end the pool directly. Before, a test that used only the pool
  ended with an unhandled "terminating connection" error when its database was dropped.

## Found by the independent review

A separate review compared the port with the Java source on 2026-10-28. What it found, and what was
done:

- **Audit broker errors crashed the service.** If Artemis closed the audit link or the connection
  with an error (for example a missing SEND permission), rhea threw on an unhandled event and the
  process exited; with a lasting broker-side error every replica would crash in a loop. Java logs
  "Audit failed" and carries on. The sender now logs these, reopens the link and keeps
  reconnecting. The test for it also showed that every reconnect left one extra sender link open
  (rhea re-attaches its links itself and the port opened another); fixed.
- **Error log text.** Error lines now use the Java handler's text (`ResponseStatusException: 409
  CONFLICT "..."`, `IllegalArgumentException: ...`, `NotFoundException ...`, `Validation failed:
  ...`), which the dashboards count, without a stack trace for a 4xx. An unknown path is logged at
  DEBUG, as Java does.
- **A 404 retry is a warning**, as in Java: Material answering 404 is the normal "not ready yet"
  case, and logging it as an error added it to the error queries.
- **Redirects.** GET requests to Material now follow redirects within the same protocol, as
  `HttpURLConnection` does.
- **Email validation** is now Hibernate Validator's `@Email` algorithm; 38 test addresses give the
  same result as Hibernate Validator 9.1.3.
- **Smaller ones:** correlation ids are lowercased as Java's `UUID.fromString` does; the Artemis
  connectivity check logs Java's lines and stops at the first failure;
  `/actuator/health/liveness` and `/readiness` exist; booleans and durations accept Spring's other
  forms (`yes`/`on`/`1`, `PT5M`); a body over 1 MiB is a 413, not a 500.
- **Kept as differences** (README): callback URLs are not re-encoded as URI templates, the 1 MiB
  body limit, and the missing Micrometer metrics.

## Found by the second review

A second review (2026-10-31) listed ten findings on the port. Each was first sent to the running
Java service (`hrds-java:original`) with the same input:

- **Timestamps (two findings, and more found by probing).** The port parsed `timestamp` with `Date`,
  which rolls impossible dates over (`2024-02-30` became 1 March; Java: 400), accepted `HH:mm`
  without seconds and offsets beyond ±18:00 (Java: 400), and refused epoch seconds, which Jackson's
  `InstantDeserializer` accepts as a number or numeric string (`1730368800.5`, with nanoseconds read
  exactly from the request text). `src/time.ts` now follows Jackson and `ISO_INSTANT`; 8,206
  generated values give the same result and output as the Java service's jars.
- **Empty `X-Correlation-Id`.** Spring treats an empty optional header as absent; the port answered
  400. Now the same, including what follows in Java: the queue stage fails on `UUID.fromString("")`
  (400 for a known event type, 202 for an unknown one), and an empty header is sent on outbound
  calls. Probing also showed Spring and the audit library parse ids with `UUID.fromString`, which
  accepts `1-1-1-1-1`; path ids, the header, `azp` and audit correlation ids now use the same rules
  and messages (`src/uuid.ts`, checked on 2,997 inputs).
- **Microseconds.** A subscription Java wrote returns `createdAt` with microseconds from Java; the
  port read `timestamp` columns as `Date` and returned milliseconds. They are now read as text.
- **Flyway.** `baseline-on-migrate: true` is set in Java: a non-empty schema without history is
  baselined at version 1. The migrator now does the same, ignores migrations applied by a newer
  release, and refuses an out-of-order pending migration (all three checked by starting the Java
  image against the same databases).
- **JWKS refresh.** After the cache TTL, a failing JWKS endpoint made every request wait for a new
  attempt (15 s timeout). The cache now follows the Nimbus source Java builds: one fetch per 30 s,
  the last keys kept for another TTL after a failed refresh, refresh-ahead in the last 30 s, and
  Nimbus's 500 ms HTTP timeouts.
- **Audit with the broker down.** Java answered audited requests after about 2 s; the port waited the
  15 s call timeout (once: the RESPONSE message is skipped when REQUEST fails). A send now fails
  after 3 s when there is no connection (one retry interval and a second, so that failover to
  the second broker still completes). The connectivity probe also closes a socket that never
  finished connecting.
- **Key Vault lookups** for the subscribers of an event are now made together. Messages are still
  queued one at a time in subscriber order, and a failure stops at the same subscriber as in Java.
- **Duplicate lookup.** The subscription routes no longer check the subscription before the service
  loads it again; the 404 still comes before event-type validation.
- **Timeouts.** The document download has its own 5-minute timeout (`MATERIAL_DOCUMENT_TIMEOUT_MS`),
  as the Java fix now does, instead of the 30 s of the Material lookups.

After these, the TS suite has 216 tests (all passing with the Artemis and Service Bus tests on); the
Java fix branch has 387 (386 run, 1 skipped; the original has 383). The TS line counts, coverage and test areas above were measured
again after these changes; the Java figures are from `main`. The parity checks still match: all 52 responses and
54 audit messages against both Java images (reported by the script as 53/53), and 10/10 events
through the queues.

## Found by the companion review

A companion review (2026-11-18, at 8620a9b) added five findings and two corrections. Java's
behaviour was checked on this stack before anything changed:

- **A committed write answered 403 (F01).** Kept as Java does it, at the service's decision, and
  documented in the README's known issues. Java's `AuditFilter` sends REQUEST, runs the handler
  into a `ContentCachingResponseWrapper`, sends RESPONSE and only then copies the body out; when
  RESPONSE throws (`AuditSenderService` rethrows as `IllegalStateException`) with
  `block-on-failure` it writes 403 `Audit failure` to the response instead. Run against
  `hrds-java:original` and the TS image with an Artemis address limited to two messages
  (`address-full-policy` FAIL, one filler message, so REQUEST is accepted and RESPONSE refused),
  create, update, rotate and delete were all committed and answered 403 by both. With the default
  (false), Java re-runs the handler on the consumed body (400 `Required request body is
  missing: ...`, or 404 for a delete) and the port returns the committed response, as already
  listed in the deliberate differences. Five tests in `subscriptions.test.ts` (one per write, and
  the default).
- **Whole-document buffering (F03).** Both services held each PDF in memory before answering. The
  port now streams the download when Material declares the length, and reads a chunked one whole
  (bounded by the new `MATERIAL_DOCUMENT_MAX_BYTES`, off by default) so that the response carries
  the same Content-Length as Java's. The parity check now downloads a document both ways (WireMock
  serves it with a Content-Length and chunked) and compares status, content type, content
  disposition, Content-Length and the bytes: identical. A test holds back the second half of a
  document until the client has received the first, which fails if the body is buffered. The
  differences on failure part way through and on the timeout are in the README. Memory under
  concurrent downloads has not been measured again.
- **CI skipped the tests that protect the audit fix and the queue path (F04).** CI now generates
  the throwaway certificates and starts a TLS Artemis, so the two audit broker-error tests and the
  two Artemis integration tests run on every push; the Service Bus emulator tests run in a nightly
  and manual job against the whole stack. `TEST_REQUIRE` turns a skip into a failure where CI
  expects the tests to run. A job builds the image, starts it against Postgres and Artemis and
  sends it real requests, then scans it with Trivy; the runtime dependencies are scanned with
  `npm audit`. Getting both scans clean took a lock file update (`@azure/msal-node`,
  `fast-xml-parser`) and removing the base image's unused npm from the runtime stage. The
  workflow was checked with actionlint and its steps run locally; it has not run on GitHub.
- **Concurrent creates (F02).** Two simultaneous creates for one client both pass the duplicate
  check; the second insert violates `client_pkey`. Java answered 201 + 500 in 30 of 30 runs (28
  times the duplicate key message, twice a foreign key violation on `client_events`), with the
  losing request's secret already written. The port now answers the loser 409, as for a sequential
  duplicate, and writes the secret inside the transaction after the rows, so the loser writes none.
  This is a deliberate difference (README); tests: `answers 409, not 500, to the loser of two
  concurrent creates` and the two after it in `subscriptions.test.ts`.

## Found by the third review

A third review (written against 8620a9b) listed 32 points on the TS code itself. The decision was
to keep exact parity with Java, so every change below leaves what a client, the database, the
queues, the audit messages and the dashboards' log lines see as it was. The parity check matched
before and after (56/56 against both Java images). Commits are on `companion-review-fixes`.

Fixed:

- **Log injection (#15, 572db98).** The tracing hook still stores and echoes `X-Correlation-Id` as
  received, as Java's `TracingFilter` does (normalising it would change the echoed header and the
  logs' correlation field). CR and LF are instead replaced in every log message that carries
  request text: the outbound call line, the error handler's line (an invalid path id or header),
  and the event type in the notification controller's lines. Valid values log unchanged. Node
  itself refuses a header line broken by CR LF with 400; `log-injection.test.ts` shows that, and
  that a value which gets past it (through `inject()`), a `%0d%0a` path id, a CR LF event type and
  an outbound call each log one line.
- **Orphaned secret (#17, 318a7cb).** If a create's transaction fails after its secret is written,
  the secret is deleted on a best-effort basis and the outcome logged; the original error still
  answers. Key Vault's delete is soft (recoverable for the vault's retention).
- **JWKS failures (#19, 40dcf33).** Each failed fetch was already logged; it is now also counted,
  `cp_auth_jwks_fetch_failure_total{outcome="served_stale"|"no_keys"}`. Auth outcomes unchanged.
- **Shutdown (#21, 7ca814f).** Each cleanup that fails is logged by name and the process exits 1.
- **ROLLBACK guard (#22, 74e6949).** A failed ROLLBACK, or a failed advisory unlock, is logged and
  no longer replaces the migration's error; a connection whose unlock failed is closed, not pooled.
- **TLS host check (#24, 742e151).** Kept, as the Java library does it; a security note at
  `tlsOptions()` and in the README's known issues.
- **Defaults and secrets (#25, 55d66af).** Configuration errors no longer repeat a URL or JDBC URL,
  which can carry a password; no log line carries a connection string (tested from start-up to
  shutdown).
- **Magic numbers (#10, 785b38d).** Named constants, each with its Java origin.
- **Start-up and shutdown tests (#28, 7ca814f, 4cc265a).** `server.ts` is split (#2) so that the
  order (migrations, Service Bus, jobs, HTTP), SIGTERM and SIGINT, failed cleanups, failed
  start-up and uncaught errors are tested with a stand-in process, and the real `bootstrap()` runs
  from an empty database to SIGTERM. The SIGTERM test found a real fault (d391884): a keep-alive
  connection whose request was in flight at SIGTERM stayed open for Fastify's 72 s keep-alive
  timeout after the request finished, so the shutdown outlasted a 30 s grace period. Responses sent
  during shutdown now carry `Connection: close`.
- **Log-line contract test (7d11872)**, as described under Scenarios. It found that the port never
  wrote Java's `processInboundEvent ... eventType:...` lines, which the outbound-events-by-type
  dashboard counts (empty for a TS pod), nor `getMaterialMetadata`; both are now written (7208856),
  with the inbound stage's lines under Java's class names.

Refactors, behaviour unchanged: `app.ts` split into body handling, the three hooks, error mapping
and route registration (#1, 22906cd); `server.ts` into `bootstrap()`, `createService()` and
`signals.ts` (#2, 0549512); tests in `test/unit` and `test/integration` as two Vitest projects, with
a setup file and one shared silent logger (#11, #29, #30, 1e712db); table types in
`src/db/schema.ts` (#18, e877e45); `optional()` for the DTOs' optional fields (#12, 1eaeb93); one
typed `DEFAULTS` object for the configuration (#26, 38faefb).

Considered, not done: a module-per-feature layout (#3). With four route files and five services
the flat layout is still easy to navigate; it is a call for a larger codebase.

Log differences noticed while writing the contract test, not changed because no query in
`support/` reads them: Java's `logger_name` is the fully qualified class name
(`uk.gov.hmcts.cp.subscription.services.NotificationService`), TS's the simple name; the Service
Bus, subscription-validation and outbound-client lines use the TS class's logger name rather than
Java's (`ServiceBusProcessorService`, `SubscriptionValidationService`, ...); TS does not write
Java's `retry delay PT1S`, `RetryConfigService using retryDelays ...` or `ServiceBusProperties
initialised with connectionString starting:"..."` lines (the last logs the first 20 characters of
the connection string, which #25 rules out), nor the `enqueuedAt` of a purged dead-letter message;
`nextTryTime` has milliseconds where Java prints nanoseconds.

## What parity costs: review items deliberately not applied

These review points would make sense in a standalone TypeScript service. Each would change what a
client, a dashboard or the other service sees, so none was applied. Line counts are TS code lines
(not blank, not comments), counted with the rules of `scripts/count-lines.ts` over the lines that
exist only to match Java.

| # | Reviewer's proposal | What Java does | What would change if applied | TS lines |
|---|---|---|---|---|
| 5 | Error classes without Java names (`NotFoundError`, `BadRequestError`, ...) | `GlobalExceptionHandler` picks the error code and the log text by exception type, not status: `EntityNotFoundException` is 404 `not_found` logged `NotFoundException ...`; `ResponseStatusException` keeps its status with `invalid_request` and logs `ResponseStatusException: 403 FORBIDDEN "..."` | A status-based mapping answers a `ResponseStatusException(404)` with `not_found` instead of `invalid_request`, which clients matching on `error` see; the log loses `ResponseStatusException`, which the error-rate-by-hour and todays-summary dashboards count | 23 (`JavaException`, the field, `javaLogLine`) |
| 6 | `Date.parse()` or `Temporal` instead of `time.ts` | Jackson's `InstantDeserializer`: ISO with offset, or epoch seconds as a number or numeric string with nanoseconds; 400 for `2024-02-30`, `HH:mm` without seconds, offsets beyond ±18:00; output in `ISO_INSTANT` | `Date.parse` rolls `2024-02-30` over to 1 March and rejects epoch seconds: some events Java rejects would be queued and some it queues would get 400. `documentGeneratedTimestamp` in the signed callback would be formatted differently, so subscribers would get different bytes from the two services | 215 (all of `time.ts`) |
| 7 | RFC 4122 validation instead of `uuid.ts` | `UUID.fromString`, used by Spring for path ids and headers and by the audit library: accepts `1-1-1-1-1` (read as `00000001-0001-0001-0001-000000000001`), with its own messages (`Invalid UUID string: x`, `UUID string too large`) | Such ids get 400 instead of 200 or 404, the 400 messages change, and the audit messages' and queue envelope's canonical correlation id differs | 46 (all of `uuid.ts`) |
| 8 | `validator.js` instead of `email.ts` | Hibernate Validator's `@Email` on `custodyEstablishmentDetails.emailAddress` | Addresses on the edge of the two rules get 202 from one service and 400 from the other, so an event is queued by one and refused by the other | 32 (all of `email.ts`) |
| 9 | Structured log objects (`log.info({ event, clientId })`) | Logback's JSON lines with the message text SLF4J builds; the alerts, charts and dashboards in `support/` match `LogMessage contains '...'` and extract values from the message (`eventType: (\S+)`, `failureCount:(\d+)`, `handleError unexpected error on (\S+) moving to DLQ`) | Every one of those queries returns nothing for a TS pod unless rewritten, and during a cut-over one set of queries could not watch both services; the duplicate-subscription and failure-count alerts would stop firing | 25 (one logger per Java class in `NotificationService`; the 404 WARN branch). The strings themselves cost nothing extra |
| 13 | Zod or TypeBox schemas instead of `validation.ts` | Jackson binding, then Bean Validation, with the `GlobalExceptionHandler`'s messages: `eventTypes must contain at least one value`, `notificationEndpoint is required`, field errors joined by `; `, Jackson's `JSON parse error: Cannot deserialize value of type ...`; an unreadable body fails before any field check | The 400 bodies' messages, and which error is reported when there are several. Fastify schema validation would also run before the route's own checks, so when a request has a bad path id or header and a bad body, which fault is reported could change (Spring resolves the arguments in parameter order, which the routes follow) | 171 (`validation.ts` less the number-text helper); a schema would replace it, not remove it (perhaps 30 to 40 lines), so the net cost is about 135 |
| 14 | ISO-8601 log timestamps; a schema library for DTO mapping; `BigInt` or `decimal.js` instead of keeping number text | Logback's `yyyy-MM-dd HH:mm:ss.SSS`; Jackson writes responses with fields in alphabetical order and the queued `EventPayload` in model order, nulls left out; Jackson reads a number from its request text, so `1730368800.123456789` keeps its nanoseconds | The timestamp field's format in raw logs (no `support/` query parses it; kept so both services' lines are alike). Field order in responses and in the queued and signed JSON, which the other service and subscribers receive. `JSON.parse` rounds the number before any `BigInt` could see it, so `documentGeneratedTimestamp` would lose digits; the alternative still needs the text | 70 (`timestamp()` 8; `toDto` and `eventPayloadJson` 33; number text in `http/body.ts` and `validation.ts` 29) |
| 16 | A constant 500 body, the detail in the log only | `handleUnknownException` answers `{ error: 'internal_error', message: exception.getMessage() }` (checked in `GlobalExceptionHandler.java`); a backend 4xx (`HttpClientErrorException`) keeps its status and message | 500 bodies lose the message clients and support see today (`vault unavailable`, `Material metadata has no fileName`, a database error); a Material 4xx would become the port's own message. Listed in the README's known issues for both services | 0 |
| 20 | Retryable and fatal error categories | `ServiceBusProcessorService.handleMessage` re-queues every failure the same way, with the same delays, up to `maxTries` (108): a 404 is logged at WARN, anything else at ERROR | Messages Java keeps retrying (an event without `custodyEstablishmentDetails`, 108 times) would dead-letter early; the failure-count charts and the `failureCount:6` alerts would count differently; in a cut-over the two services would treat the same message differently | 0 |
| 23 | Move `StubSecretStore` out of production code | `SecretStoreServiceStubImpl` is in Java's main code, chosen by `vault.enabled=false` in `VaultServiceConfiguration`, with one secret shared by every key id | The stack, the smoke check and CI run the image with `AZURE_VAULT_ENABLED=false`; without the stub in the image they would need Key Vault, and runs would no longer compare like with like | 17 |
| 27 | Hot-reloaded configuration | Read once at start-up (`@Value`; the Spring Cloud BOM is imported but nothing uses `@RefreshScope`) | Nothing for parity, but a running TS pod would change behaviour where a Java pod would not | 0 |
| 31 | Change the delay of the existing message instead of re-queuing | Catches the failure and sends a new scheduled message with `failureCount + 1` (`clientService.queueMessage`), letting the delivery complete | Not possible: neither Service Bus SDK can change a received message's scheduled time. Abandoning redelivers at once (and, with `maxDeliveryCount` 1, dead-letters), deferring has no delay, and scheduling only creates new messages. The envelope is a few kilobytes, re-queued at most 108 times over many hours | 0 |
| 32 | Stream responses in `HttpClient` | The RestTemplates read whole bodies; the download into a `byte[]` | The download already streams (413d346). `send()` reads small JSON and text (Material metadata, the content URL, callback replies), which have to be whole to parse. A chunked document is read whole so that the response carries the Content-Length Java sends | 11 (the chunked read) |
| | **Total** | | | **610**, 18% of the 3,473 production lines; about 575 if `validation.ts` is counted net of a schema |

## Re-running

```sh
# TypeScript (stack/up.sh first)
TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1 npm run coverage   # report: coverage/index.html
npm run test:unit                                                  # test/unit only, no stack
npx tsx scripts/count-lines.ts src test/unit test/integration test/helpers   # line counts (less src/generated)

# Java (JDK 25 in Docker), from a clone of main. The tests expect Postgres on localhost:5432 and the
# Service Bus emulator on localhost:5672 and 5300, so they run in the Postgres container's network
# with two forwarders to the emulator:
docker run -d --name fwd-5672 --network container:hrds-db alpine/socat tcp-listen:5672,fork,reuseaddr tcp-connect:hrds-servicebus:5672
docker run -d --name fwd-5300 --network container:hrds-db alpine/socat tcp-listen:5300,fork,reuseaddr tcp-connect:hrds-servicebus:5300
docker run --rm --network container:hrds-db -v "$PWD:/work/service-cp-crime-hearing-results-document-subscription" \
  -w /work/service-cp-crime-hearing-results-document-subscription eclipse-temurin:25-jdk \
  ./gradlew --no-daemon test jacocoTestReport
# report: build/reports/jacoco/test/html/index.html
```
