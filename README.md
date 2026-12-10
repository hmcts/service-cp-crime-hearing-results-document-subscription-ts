# service-cp-crime-hearing-results-document-subscription (TypeScript)

> **Branches.** `main` is the port with every code review applied, as one combined review: the
> 19 Nov review's parity-breaking items (TypeBox schemas, structured log events, categorised retries,
> a module layout) with every MS05 review change on top. What it contains, item by item, the parity
> results, the behaviour differences from Java and the test and size figures are in
> [CODE-REVIEW-COMBINED.md](CODE-REVIEW-COMBINED.md); the 19 Nov items in detail in
> [IDIOMATIC.md](IDIOMATIC.md) and the MS05 items in [MS05-REVIEW.md](MS05-REVIEW.md). `parity` is
> the like-for-like port (`9cbeb4d`, also tagged `pre-review-main`). Much of the rest of this README
> describes the parity port; where it names files (`src/validation.ts`, `src/time.ts`, `src/uuid.ts`,
> `src/http/...`) or Java-identical behaviour, IDIOMATIC.md says what replaced them, and the
> "Deliberate differences" below are those of `main`. The 1 December review's two findings (secret
> rotation across the database and Key Vault, and the unbounded upstream error body) are fixed on
> `main` from `review-dec02`: see [REVIEW-DEC02.md](REVIEW-DEC02.md). Older sections and results
> written before 1 December use `main` for what is now `parity`; they say so where it matters.

A TypeScript port of the Common Platform Java service that lets consumers subscribe to hearing
result documents (for example prison court registers). It implements the same API contract
(`api-cp-crime-hearing-results-document-subscription` 2.0.14, in `openapi/`), uses the same
Postgres schema and Flyway migrations, the same Service Bus queues and message formats, the same
HMAC-signed callbacks and the same audit messages to Artemis, so either service can take over from
the other on the same database and queues. (`parity` does exactly that. `main` adds one migration of
its own, V1.017, a nullable `client_hmac.secret_version` for recoverable secret rotation, which Java
ignores; REVIEW-DEC02.md, "Side by side with Java", says what that means while both run.)

Node 22, Fastify 5, Kysely + pg, `@azure/service-bus`, `@azure/keyvault-secrets`, jose, rhea, croner,
prom-client, pino. Tests with Vitest against a real Postgres.

## Running

```sh
npm ci
stack/up.sh                # Postgres :5433, Service Bus emulator, WireMock :8081/:8443, Artemis (TLS) :61616
npm run dev                # watch mode on :4550
npm test                   # needs the stack's Postgres; TEST_ARTEMIS_HOST=localhost and TEST_SERVICE_BUS=1
                           # add the Artemis and Service Bus emulator tests
npm run test:unit          # test/unit only: nothing outside the process
docker build -t hrds-ts .
stack/run-ts.sh            # the image on :4552 against the stack; stack/run-java.sh runs a Java image on :4551
scripts/smoke-image.sh     # starts the image against Postgres and Artemis and checks real requests
```

Tests are in `test/unit` (no external dependency) and `test/integration` (Postgres, and for some
suites Artemis, the broker certificates or the Service Bus emulator), two Vitest projects; shared
helpers are in `test/helpers`. The Artemis, certificate and Service Bus tests skip when what they need is missing.
`TEST_REQUIRE` (comma-separated: `certs`, `artemis`, `service-bus`) names the ones that must run:
a missing one is then a failing test, not a skip.

CI (`.github/workflows/ci.yml`) runs, on every push and pull request: the runtime dependency scan
(`npm audit --omit=dev --audit-level=high`; all dependencies are reported without failing the
build), type checking, linting, formatting, and the tests with
coverage against Postgres and a TLS Artemis started by `stack/artemis.sh` (`TEST_REQUIRE=certs,artemis`).
A second job builds the image, starts it against Postgres and Artemis (`scripts/smoke-image.sh`:
health, the event types, a subscription created and read back, all audited) and scans it with
Trivy (fixable high and critical). A third job (`service-bus-smoke`, MS05 review) runs the Service
Bus tests on every pull request and push, against the emulator alone (`stack/servicebus.sh`): the
raw AMQP body and envelope, retry with the failure count and delay, dead-lettering after the last try
and on a permanent failure, and the dead-letter purge. The whole suite runs against the whole stack
with nothing skipped in a fourth job (`service-bus`), on weekday nights and by hand
(`workflow_dispatch`).

The stack uses `docker run` (no Compose). The Service Bus emulator needs SQL Edge, an amd64 image:
on an arm64 Mac start Colima with `--vz-rosetta`. Postgres listens on 5433 so it does not clash
with a local 5432.

## Configuration

The same environment variables and defaults as the Java service (`application.yaml`), for example
`DATASOURCE_URL` (a JDBC URL, converted), `AZURE_SERVICE_BUS_URI` / `AZURE_SERVICE_BUS_ADMIN_URI`,
`MATERIAL_CLIENT_URL`, `AUTH_MODE` (`OFF` / `OBSERVE` / `ENFORCE`), `AUTH_TENANT_ID`, `AUTH_AUDIENCE`,
`AZURE_VAULT_ENABLED`, `ARTEMIS_HOST_PRIMARY`, `AUDIT_ENABLED`, `AUDIT_BLOCK_ON_FAILURE`, the purge
crons and `SERVICE_BUS_RETRY_DURATIONS`. `MATERIAL_DOCUMENT_TIMEOUT_MS` (5 minutes) and
`MATERIAL_DOCUMENT_MAX_BYTES` (0, no limit) apply to the document download. Invalid configuration fails at startup, including `AUTH_MODE=OFF` or
`OBSERVE` in DEV, STE, SIT, PRP or PRD (Java refuses these too).

## Java to TypeScript mapping

| Java | TypeScript |
|---|---|
| Spring MVC controllers, generated interfaces | Fastify routes (`src/routes`), types generated from the same spec |
| JPA entities and repositories, Flyway | Kysely (table types in `src/db/schema.ts`, pool in `src/db/database.ts`), a Flyway-compatible migrator (`src/db/migrate.ts`) over the unchanged SQL files |
| Bean Validation | `src/validation.ts`, same messages |
| Servlet filters (tracing, Entra auth, audit) | Fastify hooks in `src/http/hooks`, added by `src/app.ts`; `src/auth`, `src/audit` |
| `GlobalExceptionHandler` | `src/http/error-handler.ts` |
| `Application.main`, bean wiring, shutdown | `src/bootstrap.ts` (wiring, start-up order, cleanup), `src/signals.ts` (signals, exit code), `src/server.ts` |
| `cp-audit-springboot-annotations` (JMS over Artemis Core) | `src/audit/audit.ts`, AMQP 1.0 over TLS to the same broker and topic |
| Service Bus processors and senders | `src/servicebus` |
| `@Scheduled` jobs | croner (`src/jobs.ts`) |
| Micrometer `cp_auth_*` counters | prom-client (`src/metrics.ts`) |

The migrator writes `flyway_schema_history` exactly as Flyway does: all 16 checksums match, so a
database migrated by either service is accepted by the other.

## Parity with the Java service

Two scripts compare the services, both against the local stack and both with token checks off
(`AUTH_MODE=OFF`, as `stack/run-java.sh` and `stack/run-ts.sh` start them):

- `scripts/parity-check.ts`: 55 requests covering every operation, validation errors, two document
  downloads, and the auth errors of the unverified mode (no or a non-Bearer `Authorization` header,
  a malformed token, a token without a client id, a client id that is not a UUID), plus every audit
  message each service publishes. With token checks off, the 55 requests matched on status,
  content type, three named headers (`WWW-Authenticate`, `X-Correlation-Id`, `Content-Disposition`;
  a generated correlation id is compared as present or absent) and normalised body (generated ids,
  keys, secrets and timestamps replaced), and the downloads also on `Content-Length` and the bytes.
  The 56 audit messages matched too. Enforced token validation (`AUTH_MODE=ENFORCE`, which DEV,
  STE, SIT, PRP and PRD require) is covered by the TypeScript tests, but was not compared with the
  Java service. Before the companion review the check had 52 requests and 54 audit messages; it
  reported "53/53", the requests and the audit stream, which earlier versions of this README
  described as 53 requests.
- `scripts/queue-flow-check.ts`: the asynchronous path end to end, one service at a time (they
  share the emulator's queues). POST /notifications, the inbound queue, the Material metadata call,
  the outbound queue and the signed callback to each subscriber, observed through WireMock. All 10
  events matched on the Material request and headers, the callback paths and headers, the exact
  callback body, valid HMAC signatures, the stored document mapping, and no callback to a subscriber
  of another event type.

On `code-review` (1 Dec 2026, against `hrds-java:original`) `parity-check.ts` gives 13/56: the 56
audit messages match and 12 of the 55 requests are identical; the 43 that differ are error bodies,
3 status codes, field order and 2 headers, all from the 19 Nov review (the MS05 items that show in
these cases were already changed by it). The like-for-like port, now `parity` (then `main`,
`hrds-ts:latest`), gave 56/56 in the same session. Re-run on 2 Dec for `review-dec02` (now `main`):
13/56 again, identical to `code-review` (REVIEW-DEC02.md). The queue flow
matches except for the millisecond `documentGeneratedTimestamp`, `Accept: */*`, and an event sent
again reusing its document mapping (MS05). Details in [CODE-REVIEW-COMBINED.md](CODE-REVIEW-COMBINED.md)
and `parity-results/20261201-code-review/`; for `ms05-review` alone (47/56), MS05-REVIEW.md.

These are bounded checks of the cases they contain, not a proof of full equivalence. This branch
does not write the Java service's log lines: `test/integration/log-events.test.ts` checks the
structured events instead, and `support/kql/` has the Java repository's 26 KQL queries rewritten
for them (`test/unit/kql.test.ts` checks every event, queue and component they name).

Deliberate differences (those of this branch; IDIOMATIC.md lists the 19 Nov review's in full, with
the dashboard mapping):

- `/event-types` is ordered by id. Java returns rows in Postgres heap order, which after migration
  V1.008's updates puts ids 17, 21, 22, 23, 26 and 27 last.
- An unsupported method such as PATCH returns 404 (Java returns 500).
- Timestamps the port generates (the `createdAt`/`updatedAt` of a create or update response, audit
  timestamps) have millisecond precision; Java's have up to nanoseconds. Stored timestamps are
  returned with the microseconds Postgres keeps, as Java returns them.
- The HMAC signature is compared in constant time (Java used `String.equals`).
- The audit broker's host name is verified (MS05 review). Both services connect to Artemis over TLS
  and check the certificate chain against the trust store; the Java audit library connects with
  `verifyHost=false`, so any certificate from a trusted CA is accepted for either broker host. The
  port uses Node's default host check: the broker's certificate must name the host in
  `ARTEMIS_HOST_PRIMARY` / `ARTEMIS_HOST_SECONDARY` (the stack's certificate names `hrds-artemis`
  and `localhost`), otherwise the audit connection is refused and logged
  (`test/integration/audit-sender.test.ts` checks a matching certificate, a trusted certificate for
  another host and a connection by IP address). Before deployment, confirm the brokers'
  certificates name the hosts the service is configured with.
- If sending the RESPONSE audit message fails and `AUDIT_BLOCK_ON_FAILURE` is false (the default),
  the Java audit library runs the request handler a second time, on a request body it has already
  read. Against `hrds-java:original`, with a broker that refused the RESPONSE message, a create,
  update or rotate was committed and then answered 400 `Required request body is missing: ...`
  (the create's secret is lost), and a delete was committed and answered 404. The port does not
  re-run the handler and returns the committed response.
- With `AUDIT_BLOCK_ON_FAILURE=true` (MS05 review, finding F01), a write (create, update, rotate,
  delete) sends its RESPONSE audit message inside its transaction, just before the commit, with the
  status it is about to return. If the message fails, the write is rolled back (a create stores no
  secret, a rotate keeps the old secret) and the client gets 403
  `{"error":"forbidden","message":"Audit failure"}`, so a
  403 never answers a committed write and a retry behaves as a first attempt. Java commits first and
  then replaces the response with 403: a create's key id and secret are lost and its retry is a 409,
  an update, rotate or delete is applied but answered 403. If the write fails after its RESPONSE
  message was sent (the secret cannot be stored, the commit fails), a second RESPONSE message
  records the status actually returned. A read is refused with 403 as before. The setting defaults
  to false in both services, and with false nothing changes.
- Secret rotation is recoverable (1 December review). A rotation writes the new secret as a new
  Key Vault version and records it in `client_hmac.secret_version` (migration V1.017) in the same
  transaction; signing reads the recorded version, so a rotation that fails at any point, even
  after the secret write, leaves the client's old secret active, and a retry works. The replaced
  version is disabled after the commit. Concurrent rotations of one subscription queue on a row
  lock; both succeed and the later is active. Java overwrites the secret before its database update,
  so a later failure leaves the client without the secret callbacks are signed with. Rows with no
  recorded version (existing data, rows Java writes) use the latest version, as before. Details and
  the side-by-side caveats in [REVIEW-DEC02.md](REVIEW-DEC02.md).
- An error response from Material or a subscriber is read only up to its first 2 KiB, for the log;
  the rest of the stream is cancelled, not buffered (1 December review). Java (RestTemplate's default error
  handler) reads the whole body into its exception.
- Java's `CallbackClient` logs the signature and the full notification payload, which contains
  case data (defendant id, case URNs, prison email address), at INFO. The port logs only the callback URL.
- Callback URLs are sent as stored. Java passes them to `RestTemplate` as URI templates, so an
  encoded character is encoded again (`%2F` is sent as `%252F`) and a URL containing `{` fails on
  every retry.
- The document download is streamed. Java reads the whole PDF into a `byte[]` before answering;
  the port passes it on as Material sends it when Material declares its length, with the same
  status and headers (Content-Length included) and the same bytes. A document Material sends
  chunked is read whole first, as Java does, so that the response still carries its
  Content-Length. If the download from Material fails after the headers have been sent, the
  client's connection is closed short of Content-Length; Java, which had not started answering,
  returns 500. The 5-minute download timeout covers the whole transfer to the client, which a very
  slow client could exceed; Java's covers only the read from Material.
- `MATERIAL_DOCUMENT_MAX_BYTES` (default 0, no limit, as in Java) refuses a larger document with
  500 `Document is larger than MATERIAL_DOCUMENT_MAX_BYTES (<n>)`, before anything is sent.
- A request body over 1 MiB gets 413 (Fastify's limit; Spring has none for JSON).
- UUIDs in path ids, the `X-Correlation-Id` header and the token's `azp` claim must be canonical
  (8-4-4-4-12 hex, either case; MS05 review). Java parses them with `UUID.fromString`, which also
  accepts forms such as `1-1-1-1-1` (read as `00000001-0001-0001-0001-000000000001`); the port
  answers 400 (path id, header, audited or not) or 401 (token) as for any other invalid value.
- An event's `timestamp` must be an RFC 3339 date-time string, with an offset (19 Nov review, item
  6; MS05 review). Java's Jackson `InstantDeserializer` also reads epoch seconds, as a JSON number
  or a numeric string (`1730368800`, `"1730368800.5"`), a leap second and `24:00:00`; the port
  answers all of them 400 `body/timestamp must match format "date-time"`. It is normalised to UTC
  with milliseconds (`2024-01-15T10:30:00.000Z`) and queued and sent to subscribers in that form.
- Inbound retries reuse the document id (MS05 review). The `documentId` is a name-based (v5) UUID
  of the event id and the material id, and the mapping is inserted with `ON CONFLICT DO NOTHING`,
  so processing an event again stores no second mapping and sends subscribers the same document id
  and the same signed notification. Java stores a new random `documentId` on every attempt, so each
  retry sends new notifications for the same document.
- An event without `custodyEstablishmentDetails` is dead-lettered on its first attempt, before the
  Material lookup (`PermanentError`, logged as `servicebus.message.dead_lettered` with
  `cause: "permanent"`; 19 Nov review item 20 and MS05). Java fails in its mapper after storing a
  mapping, and retries it until the tries run out (108 attempts with the default settings). Other
  failures no retry can fix (an unknown event type, a subscriber without an HMAC key, any 4xx but
  404, 408 and 429) are dead-lettered at once too (IDIOMATIC.md, "Retry policy").
- An empty `X-Correlation-Id` header counts as absent and a correlation id is generated (19 Nov
  review item 7; MS05 review). Java keeps the empty value: an audited route is refused (403), and `POST /notifications`
  fails when the event is queued (`UUID.fromString("")`), 400 `Invalid UUID string: ` for a known
  event type and 202 for an unknown one.
- Error responses carry no internal details (19 Nov review items 5, 13 and 16; MS05 review). Java's
  include exception and database messages, Java type and class names and Material's response body.
  Every error is `{ error, message }` with an `error` code that follows the status
  (`invalid_request`, `forbidden`, `not_found`, `conflict`, ...): a 5xx answers
  `Internal server error`, a Material 404 `Document content not found` and any other Material
  failure 502 `Could not fetch the document from Material`, a malformed JSON body Fastify's
  `Body is not valid JSON but content-type is set to 'application/json'`, and a schema failure
  Ajv's message for the first error (`body/eventTypes must be array`, `params/clientSubscriptionId
  must match format "uuid"`). The audit hook's refusals are JSON (`This route is not configured for
  auditing`, `Audit failure`). The detail is logged (`http.request.failed` with `err`).
  `/mock-callback` answers a missing signature or key id header with 400 (Java: 500).
- Log lines are structured events, not Java's message text (19 Nov review items 9 and 14); the
  Java repository's KQL queries are rewritten for them in `support/kql/`.
- If a create's transaction fails after its HMAC secret is written (a failed COMMIT, say), the
  port deletes the secret (best effort; Key Vault's delete is soft) and logs the outcome; the
  request still gets the 500 it got before. Java writes the secret before its inserts and leaves it.
- Graceful shutdown: a response sent after SIGTERM carries `Connection: close`, so that a
  keep-alive client does not hold the server open after its request; a resource that fails to
  close is logged by name and the process exits 1.
- CR and LF in request text that goes into a log message (an invalid path id or
  `X-Correlation-Id`, an event type) are logged as spaces; Java's JSON lines escape them. The
  response body and the correlation id field are unchanged, and valid values log identically.
- A configuration error names the variable without repeating a URL or JDBC URL, which can carry a
  password.
- Two simultaneous creates for one client: both pass the duplicate check, and the second insert
  violates `client_pkey`. Java answers that request 500 with the database's message (`could not
  execute statement [ERROR: duplicate key value violates unique constraint "client_pkey" ...`, 30
  of 30 runs against `hrds-java:original`) and has already written its HMAC secret to the vault.
  The port answers 409 `subscription already exist with <id>`, as for a sequential duplicate. It
  writes the secret inside the create's transaction, after the rows are inserted, so the losing
  request writes no secret and a failed vault write leaves no subscription behind.

Not ported: Micrometer's `http_server_requests_seconds`, `logback_events_total`, `hikaricp_*` and
`jvm_*` metrics. `/actuator/prometheus` has the three `cp_auth_*` counters, Node's default
metrics, and one counter Java does not have, `cp_auth_jwks_fetch_failure_total{outcome}`
(`served_stale` when the last good signing keys are kept, `no_keys` when token validation fails
until a fetch succeeds). No alert in `support/` uses the missing ones.

The third review's points that would have broken parity (Java exception names, `time.ts`,
`uuid.ts`, `email.ts`, structured logs, a schema library, the 500 body, retry categories and
others) are listed in CODE-COMPARISON.md, "What parity costs", with what each would change and
the lines of TypeScript that exist only for parity (610 in all).

## Known issues in both services

What remains after the code review's fixes (listed under "Deliberate differences"); Java has these too.

- An inbound retry that fails after some subscribers' notifications were queued queues them again
  (at-least-once delivery, as in Java). In the port the repeated notification is byte-identical,
  same `documentId` and signature, so a subscriber can de-duplicate on `documentId`; removing the
  repeat altogether would need Service Bus duplicate detection on the queues, which both services
  create without.
- With the audit broker down, every audited request waits about 2 s for the library to try the
  broker again before it is served (or refused with block-on-failure). The port waits up to 3 s
  (one retry interval and a second, so that failover to the second broker still completes).

## Java fixes

On branch `fix/pooled-clients` in the Java repo:

- `AppConfig` built `new RestTemplate()`, which uses `HttpURLConnection` and exhausts ephemeral
  ports under load (found in the small comparison). The RestTemplates are now built from
  `RestTemplateBuilder` on the JDK `HttpClient` (`spring.http.clients.imperative.factory: jdk`,
  HTTP/1.1 through a `ClientHttpRequestFactoryBuilderCustomizer`), with the `spring.http.clients`
  timeouts. There are three, so that each keeps the behaviour it had: the Material lookups (GET,
  redirects followed, 30 s read timeout), the subscriber callbacks (POST, redirects not followed, as
  `HttpURLConnection` never followed them for a POST) and the document download (GET, 5-minute read
  timeout, `HTTP_CLIENT_DOCUMENT_READ_TIMEOUT`, because the JDK client's read timeout covers the
  whole body).
- `ServiceBusClientService` opened and closed a Service Bus sender for every message. Senders are now
  cached per queue inside `ServiceBusClientFactory` (`sendMessage(queue, message)`; the senders are
  not handed out, so no caller can close a shared one), built from one builder so they share one
  AMQP connection, and closed on shutdown after the processors are stopped, each in its own
  try/catch; after that the factory refuses to create new ones.
- `IgnoreSSLCertificatesForWiremockTest` (test only) trusted WireMock's certificate only for
  `HttpsURLConnection`. It now gives a trust-all `SSLContext` to the application's JDK `HttpClient`
  through a `ClientHttpRequestFactoryBuilderCustomizer`, without changing JVM-wide defaults.

With these, the branch has 387 Java tests: 386 run and pass against the local stack and 1 is
skipped (JUnit's total of 387 includes the skipped test; 386 is the number run). On the Linux
machine used for the companion review, 385 of the 386 passed: `AppConfigRestTemplateTest.material_template_follows_a_get_redirect`,
which the branch adds, timed out on its 500 ms read timeout every time (`HttpTimeoutException`).
The original service at c8b083f has 383 (382 run, all passing, 1 skipped). PMD reports 6
violations, none of them in lines the branch adds (the README previously recorded 7 on `main`). The branch's changes are
kept as [`java-fix/pooled-clients.patch`](java-fix/pooled-clients.patch).

## Benchmarks and code comparison

See [BENCHMARKS.md](BENCHMARKS.md) and [CODE-COMPARISON.md](CODE-COMPARISON.md). Pod sizing for the
tested worst case (25 concurrent 10 MiB downloads): for `parity` (measured at c694f07, when it was
`main`) a **100 Mi request and 720 Mi limit**
(768 Mi / 1,344 Mi for Java; about 230 Mi if Material always declares the document's length); the
128 MiB figure in earlier reports is superseded. `idiomatic` streams chunked documents, which brings
the worst case to about 166 MiB and the sizing to a **105 Mi request and 230 Mi limit**
(IDIOMATIC.md). `main` (the reviewed port, formerly `code-review`) has the same download path as
`idiomatic` but has not been benchmarked yet; BENCHMARKS.md, "Code-review branch", has the commands.
