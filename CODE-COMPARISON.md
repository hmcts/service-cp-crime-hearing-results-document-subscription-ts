# Java vs TypeScript: code size, tests and coverage

Measured on 2026-10-28 against `service-cp-crime-hearing-results-document-subscription` at `main`
(c8b083f), without the pooled-client fixes (they change three classes and do not change the counts
below in any material way). Performance figures are in [BENCHMARKS.md](BENCHMARKS.md).

## Lines of code

"Code" excludes blank lines and comments. Generated OpenAPI code is excluded on both sides (Java
generates its interfaces and models at build time; TS has `src/generated/api.ts`, 630 lines). The
SQL migrations are the same 16 files in both and are not counted.

| | Java files | Java code (physical) | TS files | TS code (physical) |
|---|---|---|---|---|
| Production code | 84 | 3,060 (3,290) | 31 | 2,578 (2,785) |
| Config | `application.yaml`, `logback.xml` | 119 | in `config.ts` / `logger.ts` | — |
| Unit + integration tests | 94 | 6,696 (6,836) | 9 | 1,089 (1,101) |
| Test helpers | (in test classes and base classes) | | 5 | 288 (295) |
| API tests (docker-compose) | 10 | 602 (754) | — | — |
| Parity and benchmark scripts | — | | 11 | 984 |
| **Test : production ratio** | | **2.2 : 1** | | **0.5 : 1** |

Production code is 16% smaller in TS, and in 31 files instead of 84. Most of the difference is
structure rather than language: the Java service has separate classes for each entity, repository,
mapper, wrapper message, properties object and configuration bean, which in TS become plain object
types, Kysely queries and one validated `Config`. Java gets several things from libraries or
configuration that TS has to write: Flyway (TS has a 149-line compatible migrator), Bean Validation
messages (`validation.ts`), Spring's error formats, and the Service Bus processor's concurrency and
lifecycle.

Test code is a fifth of Java's while covering the same behaviour (below). The Java suite is mostly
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

| | Java (JaCoCo) | TypeScript (V8) |
|---|---|---|
| Tests | 383 (1 skipped) | 128 |
| Line coverage | 92.1% (1,026/1,114) | 87.1% (894/1,026) |
| Line coverage, excluding entry points¹ | 92.3% (1,025/1,111) | 94.0% (894/951) |
| Branch coverage | 75.3% (165/219) | 83.6% (474/567) |
| Method / function coverage | 94.6% (263/278) | 87.6% (227/259) |

¹ `Application.java`; `server.ts` and `jobs.ts`, which wire the services together and schedule the
cron jobs. The TS tests build the app with `buildApp()` and call the job bodies directly, so they
never run these two files.

The TS figures include the Artemis and Service Bus integration tests
(`TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1 npm run coverage`). Without them, line coverage is
79.4%: `service-bus.ts` has no other tests.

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

Tests by area. Java counts are executed tests from the JUnit reports; TS counts from Vitest.

| Area | Java | TS |
|---|---|---|
| Auth: Entra token validation, roles, client id, `AUTH_MODE` | 91 | 33 |
| Subscriptions and event types (API, validation, storage) | 77 | 19 |
| Notifications, documents, callbacks, Material, mock callback, purge | 83 | 19 |
| Service Bus: send, process, retry, dead-letter, admin | 50 | 7 |
| Audit to Artemis | 6 | 7 |
| HMAC | 10 | 2 |
| Errors, tracing, logging, actuator, config, migrations, formats | 65 | 41 |
| **Total** | **382** | **128** |

On top of the tests, the parity scripts compare the two services directly: 53 API requests and 54
audit messages (`scripts/parity-check.ts`) and 10 events through the queues to signed callbacks
(`scripts/queue-flow-check.ts`), all matching.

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
