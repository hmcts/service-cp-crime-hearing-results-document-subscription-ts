# Java vs TypeScript: code size, tests and coverage

Java measured on 2026-10-28 against `service-cp-crime-hearing-results-document-subscription` at `main`
(c8b083f), without the pooled-client fixes (they change three classes and do not change the counts
below in any material way). TS figures re-measured on 2026-10-31, after the second review. Performance figures are in [BENCHMARKS.md](BENCHMARKS.md).

## Lines of code

"Code" excludes blank lines and comments; the figure in brackets includes comments. Generated OpenAPI code is excluded on both sides (Java
generates its interfaces and models at build time; TS has `src/generated/api.ts`, 630 lines). The
SQL migrations are the same 16 files in both and are not counted.

| | Java files | Java code (with comments) | TS files | TS code (with comments) |
|---|---|---|---|---|
| Production code | 84 | 3,060 (3,290) | 33 | 3,107 (3,422) |
| Config | `application.yaml`, `logback.xml` | 119 | in `config.ts` / `logger.ts` | — |
| Unit + integration tests | 94 | 6,696 (6,836) | 11 | 1,866 (1,914) |
| Test helpers | (in test classes and base classes) | | 5 | 297 (305) |
| API tests (docker-compose) | 10 | 602 (754) | — | — |
| Parity and benchmark scripts | — | | 11 | 984 |
| **Test : production ratio** | | **2.2 : 1** | | **0.7 : 1** |

Production code is about the same size in TS (2% larger), in 33 files instead of 84. It was 12% smaller before the second review: matching Java exactly on timestamp parsing (Jackson's `InstantDeserializer`, `time.ts`), `UUID.fromString` (`uuid.ts`), Flyway's baseline and validation, and Nimbus's key-set caching added about 400 lines. Most of the difference is
structure rather than language: the Java service has separate classes for each entity, repository,
mapper, wrapper message, properties object and configuration bean, which in TS become plain object
types, Kysely queries and one validated `Config`. Java gets several things from libraries or
configuration that TS has to write: Flyway (TS has a compatible migrator, `db/migrate.ts`), Bean Validation
messages (`validation.ts`) and Hibernate's `@Email` rules (`email.ts`), Spring's error formats, and the Service Bus processor's concurrency and
lifecycle.

Test code is about a third of Java's while covering the same behaviour (below). The Java suite is mostly
Spring Boot integration tests that each start an application context, plus Mockito unit tests per
class that repeat much of the same ground. The TS tests are almost all HTTP-level tests against
`app.inject()` with a real Postgres and stub servers for Material, callbacks and Entra keys, plus
integration tests against the real Artemis and Service Bus emulator.

## Dependencies

| | Java | TypeScript |
|---|---|---|
| Direct runtime dependencies | Spring Boot starters and libraries in `build.gradle` | 12 in `package.json` |
| Runtime packages shipped | 164 jars | 171 npm packages |
| Image | 206 MB | 75 MB |

## Coverage

| | Java original, c8b083f (JaCoCo) | TypeScript (V8) |
|---|---|---|
| Tests | 383: 382 run, 1 skipped (the original service; the fix branch has 387) | 216 |
| Line coverage | 92.1% (1,026/1,114) | 90.0% (1,202/1,336) |
| Line coverage, excluding entry points¹ | 92.3% (1,025/1,111) | 95.7% (1,202/1,256) |
| Branch coverage | 75.3% (165/219) | 85.9% (751/874) |
| Method / function coverage | 94.6% (263/278) | 90.0% (279/310) |

¹ `Application.java`; `server.ts` and `jobs.ts`, which wire the services together and schedule the
cron jobs. The TS tests build the app with `buildApp()` and call the job bodies directly, so they
never run these two files.

The TS figures include the Artemis and Service Bus integration tests
(`TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1 npm run coverage`). Without them, line coverage
is 84.1%: `service-bus.ts` has no other tests.

Gaps that remain:

- Both: the Azure Key Vault secret store (Java `SecretStoreServiceAzureImpl` 18%, TS
  `secret-store.ts` 63%) and the managed-identity path to Service Bus, which need Azure.
- Java: `ArtemisConnectivityChecker` 13% and `SecretStoreServiceDebug` 44%.
- TS: the queue size logger (the emulator does not return message counts; see below) and the
  processor's error callback in `service-bus.ts`; the Fastify-raised error branch in `app.ts`.

The tools count differently, so treat the percentages as indicative: JaCoCo counts bytecode lines and
branches, while V8 counts source statements and also counts `??`, `?.` and default values as
branches.

## Scenarios

Tests by area. Java counts are the original service's (c8b083f) executed tests from the JUnit reports, so
382 of its 383; TS counts from Vitest, at e785324.

| Area | Java | TS |
|---|---|---|
| Auth: Entra token validation, key-set caching, roles, client id, `AUTH_MODE` | 91 | 38 |
| Subscriptions and event types (API, validation, storage) | 77 | 22 |
| Notifications, documents, callbacks, Material, mock callback, purge | 83 | 31 |
| Service Bus: send, process, retry, dead-letter, admin | 50 | 8 |
| Audit to Artemis | 6 | 12 |
| HMAC | 10 | 2 |
| Errors, tracing, logging, actuator, config, migrations, formats | 65 | 103 |
| **Total** | **382** | **216** |

On top of the tests, the parity scripts compare the two services directly, with token checks off
(`AUTH_MODE=OFF`): 55 requests on status, content type, three named headers and normalised body,
and 56 audit messages (`scripts/parity-check.ts`; 52 requests and 54 messages before the companion
review), and 10 events through the queues to signed callbacks (`scripts/queue-flow-check.ts`), all
matching. Enforced token validation is covered by the TS tests but was not compared with Java.

The counts differ by a factor of three but the behaviour covered is close, because one TS HTTP test
usually covers what Java tests three times (controller unit test with mocks, service unit test,
MockMvc integration test). Where coverage differs:

- **Only in Java.** Repository tests on their own (TS covers its queries through the API tests
  against Postgres); a test that every log fragment used in the KQL alerts and dashboards
  (`support/`) still exists in the source; tests of Spring wiring (bean configuration and
  properties binding), whose TS equivalent is the smaller `config.test.ts`.
- **Both.** The Service Bus path against the emulator: delivery to the handler, retries until the
  last try, then the dead-letter queue, and the dead-letter purge. Java's separate end-to-end
  `ServiceBusQueueTest` (in `apiTest`) is `@Disabled`.
- **Only in TS.** The exact bytes of the queued envelope (what the other service reads), the
  scheduled time of a retry, the correlation id reaching the handler, and the dead-letter purge
  keeping messages newer than the retention (Java's test drains everything it seeded). Also a test
  that the migrator writes Flyway's exact checksums.
- **Checked by hand for TS.** All 9 KQL log fragments from Java's contract test appear in the TS
  source, and every `failureCount:` error line includes the queue name, as the failure-count
  alerts need. The queries also filter on `ContainerName == "springboot-app"`, so a TS deployment
  must keep that container name or the queries must change.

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

A companion review (2026-11-18, at e785324) added five findings and two corrections. Java's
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

## Re-running

```sh
# TypeScript (stack/up.sh first)
TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1 npm run coverage   # report: coverage/index.html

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
