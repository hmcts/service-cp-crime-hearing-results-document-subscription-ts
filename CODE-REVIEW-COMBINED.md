# The port "with the code review"

> **1 Dec 2026:** `code-review` was merged into `main`, so `main` is now this version. The like-for-like port is on the `parity` branch (= `companion-review-fixes`), and the previous `main` is tagged `pre-review-main`.
>
> **Labels below.** This page was written before the merge. In its tables and figures, **`main` means the
> like-for-like port (3d10720, image `hrds-ts:latest`), now `parity`**, and `code-review` means what is now `main`.
> The `main-latest.txt` file in `parity-results/20261201-code-review/` is that like-for-like port's run.
>
> **2 Dec 2026:** the 1 December review's two findings are fixed on `review-dec02`, fast-forwarded into `main`:
> versioned secret rotation and a bounded upstream error body. See [REVIEW-DEC02.md](REVIEW-DEC02.md); its parity
> re-run gives the same 13/56 as below.

Branch `code-review`. The COE02 evaluation compares the TypeScript port of the Java service in two forms:

| | Branch | What it is |
|---|---|---|
| Without the code review | `parity`, `main` until 1 Dec (3d10720; image `hrds-ts:latest`, the same `src` at b60532f) | The like-for-like parity port: matches the Java service byte for byte where a client, the database, the queues, the audit stream or the dashboards can see it |
| **With the code review** | **`code-review`**, `main` from 1 Dec (image `hrds-ts:code-review`) | **Every code-review change, the 19 November review and the MS05 review counted as one combined review** |

`code-review` is `idiomatic` (70ffd53: the 19 Nov review's parity-breaking items, [IDIOMATIC.md](IDIOMATIC.md))
with every change of `ms05-review` (0af9a0a: the MS05 review applied to `main`, [MS05-REVIEW.md](MS05-REVIEW.md))
brought across, and the open item IDIOMATIC.md left (the KQL rewrite) done. `main`, `idiomatic` and `ms05-review`
are unchanged. Work done on 1 December 2026; every figure below was measured that day in one session on the
local stack unless it says otherwise.

**In short.** 3,058 lines of production code (main 3,515, −13%; Java 3,060), 322 tests passing with nothing
skipped and 94.7% line coverage. Against the Java service, 12 of the 55 parity requests and all 56 audit
messages are identical (13/56; `main` 56/56 in the same session); every difference is an error body, one of
three status codes, field order or a header, and each is listed below. Beyond the parity suite: strict UUIDs and
timestamps, structured logs (with the 26 KQL queries rewritten), retries that stop on permanent failures and
reuse the document id, a blocking audit that can no longer refuse a committed write, and TLS host
verification for the audit broker. Not yet benchmarked (BENCHMARKS.md, "Code-review branch").

## How the branch was built

1. `git checkout -b code-review idiomatic`.
2. The MS05 code commits were re-applied one by one onto the idiomatic module layout, rather than merged: `ms05-review`
   edits the parity layout (`src/http/`, `src/routes/`, `src/services/`, `src/validation.ts`, `src/time.ts`,
   `src/uuid.ts`), which `idiomatic` replaced with `src/modules/` and `src/platform/`, so a merge gives
   modify/delete conflicts on 14 deleted files and content conflicts in most of the rest it touches. Where `idiomatic` already did what an
   MS05 commit does, the commit was not re-applied (table below).
3. `ms05-review` was then merged (2f4028b) for its evidence and documents (MS05-REVIEW.md, `parity-results/20261130-ms05/`,
   `bench-results/2026-11-30-ms05/`, the BENCHMARKS and README text). Every source and test conflict in that merge is
   resolved to this branch's side, since its code was already brought across in step 2. The branch therefore
   contains `ms05-review` in its history, and `git diff ms05-review code-review` shows only idiomatic's and
   this branch's own changes.
4. The KQL queries rewritten (dcefd25); README, BENCHMARKS and this file brought up to date; CI run on the branch.

## What "with the code review" contains

### From the 19 November review (on `idiomatic`, kept unchanged)

Item numbers are the 19 Nov review's (`Project Review - service-cp-crime-hearing-results-document-subscription-ts.md`,
also CODE-COMPARISON.md, "What parity costs"). Its items that did not break parity (the `app.ts`/`server.ts` split, type
assertions, shutdown, secret clean-up and others) were already applied on `main` and are in both variants.

| 19 Nov item | Change | Commit |
|---|---|---|
| 3 | Module layout: `src/modules/{subscriptions,notifications,documents,actuator}`, `src/platform/{http,db,servicebus,audit,auth,secrets}`; `app.ts` wiring only | 66af093 |
| 13, 8 | `validation.ts` and `email.ts` replaced by TypeBox schemas validated by Fastify's Ajv; types are `Static<>` of the schemas; no type coercion; ajv-formats `email` and `date` | 66af093 |
| 6 | `time.ts` (Jackson's `InstantDeserializer`) removed: `timestamp` is RFC 3339 `date-time`, normalised to UTC with milliseconds | 66af093 |
| 7 | `uuid.ts` (`UUID.fromString`) removed: canonical 8-4-4-4-12 UUIDs only; `X-Correlation-Id` checked in the tracing hook, an empty one is absent | 66af093 |
| 5, 16 | Java exception names removed: `AppError` subclasses carry status and code; every 500 is `Internal server error`; Material's answers never passed on | 66af093 |
| 9, 14 | Structured log events (`event`, `component`, fields) instead of Java's message text; no number-text re-parse of JSON bodies | 66af093 |
| 9 | The KQL log-line contract test replaced by `test/integration/log-events.test.ts` | 66af093, 1605925 |
| 20 | Retry categories: permanent failures (unknown event type, no custody details, no HMAC key, any 4xx but 404/408/429, unreadable JSON) dead-lettered at once | 66af093 |
| 32 | HTTP client buffers only what it needs; a chunked Material document is streamed chunked | 66af093 |
| — | Other Java-mimicking code tidied (Spring's 415/400/413 texts, actuator content type, `Accept` header, redirect limit, hand-ordered DTOs, `src/generated` replaced by an OpenAPI contract test) | 66af093, 1605925 |

### From the MS05 review (30 November), brought across

| MS05 item | Change on `code-review` | Commit | On `ms05-review` |
|---|---|---|---|
| 3a TLS: broker host name not verified | `checkServerIdentity` no longer overridden; Node's default host check. Tests: a matching certificate connects; a trusted certificate for `other-host` and a connection by IP are refused | c74e675 | 7aab7f7 |
| 3b F01: blocking audit answers 403 after a committed write | With `AUDIT_BLOCK_ON_FAILURE=true` a write (create, update, rotate, delete) sends its RESPONSE audit message inside its transaction, before the commit; a failure rolls the write back and answers 403 `{"error":"forbidden","message":"Audit failure"}`; a write that fails after the message sends a second RESPONSE with the real status | b6d1f38 | d7db116 |
| 3d Non-idempotent retries | The inbound document id is a v5 UUID of event id and material id, inserted with `ON CONFLICT DO NOTHING`; a retry stores one mapping and re-sends byte-identical notifications | 52a3c4a | cd63ff9 (first half) |
| 2 Service Bus outside the PR gate | Job `service-bus-smoke` (emulator alone, `stack/servicebus.sh`, `TEST_REQUIRE=service-bus`) on every pull request and push | 836573a | 5710a58 |
| — Stack scripts leave anonymous volumes | `docker rm -fv` in `stack/up.sh`, `down.sh`, `artemis.sh`, `servicebus.sh` | c4a06c9 | 0e439e8 |
| — `format:check` failed on raw parity JSON | `parity-results` in `.prettierignore` | 7d2fdd6 | aafb879 |
| 4 Sizing statements | README and BENCHMARKS state the same figures: `main` 100 Mi / 720 Mi, `idiomatic` 105 Mi / 230 Mi, `code-review` not yet measured | 075b7f2 | 3391ef1 |
| 1 No hosted CI evidence | CI runs on pushes to `code-review`; green run below | a2cd5bc | c16cb32 |
| Load check counts short-lived processes | Already on `idiomatic` as 77ce68d, same change | — | 8aff5b2 |

### MS05 items `idiomatic` had already resolved differently (one solution kept)

| MS05 item | `ms05-review`'s solution | Kept (from the 19 Nov review) | Why |
|---|---|---|---|
| 3c Generic error responses (cc9ccc9) | Hand-written messages in the parity layer: 5xx `An unexpected error occurred`, upstream 4xx `Upstream request failed: <status>`, `Malformed JSON request body`, `Invalid request body: <field> must be a <type>`, audit hook's reasons as `text/plain` `Audit failure` | `AppError` bodies with codes that follow the status; 5xx `Internal server error`; Material 404 → `404 Document content not found`, other Material failures → `502`; Fastify's and Ajv's messages (`body/eventTypes must be array`); JSON audit refusals | Both satisfy the finding (no Java types, exception, database or upstream text reaches a client); the 19 Nov solution is schema-driven and covers every route, so the MS05 messages would have been a second, parallel set |
| 3d Canonical UUIDs, empty `X-Correlation-Id` absent (87aae4d) | A canonical-only `uuid.ts`; an invalid id on an audited route stays the audit hook's 403 `X-Correlation-Id is not a valid UUID` | Ajv `format: uuid` (RFC 4122 form) and the tracing hook: an invalid `X-Correlation-Id` is 400 on every route, before auth and audit | Same accept/refuse rule; one check, run first, instead of one per hook |
| 3d ISO-8601 timestamps only (ed61134) | Epoch seconds refused; Jackson's other leniencies (lower-case `t`/`z`, `24:00:00`, a leap second, `+00` offsets) kept; output identical to Java's | RFC 3339 `date-time` (offset required, real calendar dates): leap second and `24:00:00` refused, `+0100` accepted, output with milliseconds | Both refuse epoch seconds, which is the finding; the 19 Nov rule is the standard format rather than Jackson's |
| 3d Dead-letter permanent failures at once (second half of cd63ff9) | `PermanentMessageError` for an event without `custodyEstablishmentDetails` only | `PermanentError` plus `isRetryable()`: no custody details, unknown event type, no HMAC key, no target URL, any 4xx but 404/408/429, unreadable JSON; logged `servicebus.message.dead_lettered` with `cause: "permanent"` | The 19 Nov rule is a superset |

### IDIOMATIC.md's open items

| Open item | Done? |
|---|---|
| The KQL alerts, charts and dashboards match Java's message text and find nothing from this branch | **Done** (dcefd25). `support/kql/` has all 26 queries of the Java repository's `support/` (3 alerts, 3 charts, 10 dashboard tiles, 10 log searches) rewritten on `LogJson.event` and fields, with IDIOMATIC.md's mapping. `test/unit/kql.test.ts` checks that every event, queue and component a query names is one the service logs (it fails if one is renamed). Two queries change meaning slightly, noted in their comments: the failure-count-6 alerts also fire on a permanent dead-letter, which never reaches a sixth try; "ResponseStatusException" counts are now `http.request.rejected` (4xx, warn) plus `http.request.failed` (5xx, error). Not run against Log Analytics: no workspace is available here. The Java repository and the Terraform dashboard and alert repositories are not changed |
| Enforced token validation (`AUTH_MODE=ENFORCE`) not compared with Java | Not done: the Java service needs a real Entra tenant to enforce; the TS tests cover it with a local key set, as on every branch |
| 25 MiB chunked document-memory case skipped | Not done: a benchmark, left for the quiet benchmark session (BENCHMARKS.md has the commands) |
| `MATERIAL_DOCUMENT_MAX_BYTES` on a chunked document cuts the stream off part way | Kept as documented: the length is not known before streaming starts; the parity port's 500-before-sending needs the whole document in memory, which is what streaming removed |

## Parity against Java

`scripts/parity-check.ts`, `hrds-java:original` on 4551 and each TS image in turn on 4552, `stack/run-*.sh`
(`AUTH_MODE=OFF`, auditing to the TLS Artemis), the same stack and session. Raw output in
`parity-results/20261201-code-review/`.

| | Requests identical | Audit messages | Result |
|---|---|---|---|
| `main` (`hrds-ts:latest`), control | 55/55 | 56 = 56, identical | **56/56** |
| `code-review` (`hrds-ts:code-review`) | 12/55 | 56 = 56, identical | **13/56** |

The `code-review` output is the same as `idiomatic`'s of 20 November (`bench-results/2026-11-20-idiomatic/parity-check.log`)
apart from generated correlation ids and the order of Java's own field-error lists. None of the MS05-only changes
shows in these 55 requests: the requests where `ms05-review` differs from Java (9, all error messages) already
differ through the 19 Nov changes.

### Every difference, classified

Origin is the review whose change on this branch produces the difference. "Also MS05" marks a difference the
MS05 review asked for too (its item 3c or 3d), which the 19 Nov change already delivers.

| # | Case | Java | `code-review` | Origin |
|---|---|---|---|---|
| 1 | health | `Content-Type: application/vnd.spring-boot.actuator.v3+json` | `application/json` (same body) | 19 Nov (tidy-up) |
| 2 | event types | fields alphabetical | `eventName`, `displayName`, `category` (same values) | 19 Nov (13) |
| 3 | unknown path | Spring's `No static resource ...` | 404 `{"error":"not_found","message":"Route not found"}` | 19 Nov (tidy-up) |
| 4 | invalid correlation id, audited route | 403 `text/plain` `X-Correlation-Id is not a valid UUID`, echoes `zzz` | **400** JSON `X-Correlation-Id must be a UUID`, a new id echoed | 19 Nov (7); also MS05 3c/3d |
| 5 | create | field order | schema order (same fields and values) | 19 Nov (13) |
| 6 | create duplicate | 409 `invalid_request`, `subscription already exist with <id>` | 409 `conflict`, `A subscription already exists for this client: <id>` | 19 Nov (5, 16) |
| 7 | create for client B | field order | schema order | 19 Nov (13) |
| 8–14 | create: no endpoint, http URL, empty / absent / null event types, two errors, unknown event types | Bean Validation messages (all errors, `; `-joined) | Ajv's message for the first error (`body must have required property 'notificationEndpoint'`, ...) or the service's (`Unknown event types: AAA, ZZZ`) | 19 Nov (13) |
| 15 | create: malformed JSON | `JSON parse error: Unexpected character ('o' (code 111)) ...` | `Body is not valid JSON but content-type is set to 'application/json'` | 19 Nov (tidy-up); also MS05 3c |
| 16 | create: no body | `Required request body is missing: public org.springframework...SubscriptionController.createClientSubscription(...)` | `Body cannot be empty when content-type is set to 'application/json'` | 19 Nov (tidy-up); also MS05 3c |
| 17 | create: `text/plain` | **415** | **400** `body must be object` | 19 Nov (tidy-up) |
| 18 | create: event types not a list | ``JSON parse error: Cannot deserialize value of type `java.util.ArrayList<java.lang.String>` ...`` | `body/eventTypes must be array` | 19 Nov (13); also MS05 3c |
| 19 | get | field order | schema order | 19 Nov (13) |
| 20–21 | get: another client's / unknown id | `Client not found for the provided clientId and subscriptionId` | `Subscription not found` | 19 Nov (5, 16) |
| 22 | get: malformed id | `Method parameter 'clientSubscriptionId': Failed to convert value of type 'java.lang.String' to required type 'java.util.UUID'; Invalid UUID string: abc` | `params/clientSubscriptionId must match format "uuid"` | 19 Nov (7, 13); also MS05 3c |
| 23 | update | field order | schema order | 19 Nov (13) |
| 24 | update: invalid | Bean Validation message | Ajv's message | 19 Nov (13) |
| 25 | update: unknown id | `Client not found ...` | `Subscription not found` | 19 Nov (5, 16) |
| 26 | get after update | field order | schema order | 19 Nov (13) |
| 27 | rotate: wrong key | `Provided keyId does not match the current key for this subscription` | `keyId does not match the key of this subscription` | 19 Nov (5, 16) |
| 28 | rotate: no key | `keyId must not be null` | `body must have required property 'keyId'` | 19 Nov (13) |
| 29 | document download, Material sends it chunked | `Content-Length: 8682` | chunked, no `Content-Length` (same status, bytes and other headers) | 19 Nov (32) |
| 30 | document: unknown | 404 `invalid_request`, `Document not found: <material id>` | 404 `not_found`, `Document not found` | 19 Nov (5, 16) |
| 31 | document: another client's subscription | 403 `invalid_request` | 403 `forbidden`, `Subscription does not belong to this client` | 19 Nov (5, 16) |
| 32 | document: malformed id | Spring's conversion message (Java types) | `params/documentId must match format "uuid"` | 19 Nov (7, 13); also MS05 3c |
| 33 | document: invalid correlation id (not audited) | 400, Spring's conversion message, echoes `zzz` | 400 `X-Correlation-Id must be a UUID`, a new id echoed | 19 Nov (7); also MS05 3c |
| 34 | hearing events (not implemented, audited) | 403 `text/plain` `No @AuditDetail annotation on handler` | 403 JSON `This route is not configured for auditing` | 19 Nov (tidy-up); also MS05 3c |
| 35 | notification: missing fields | all field errors, `; `-joined | `body must have required property 'eventId'` | 19 Nov (13) |
| 36 | notification: bad uuid | ``JSON parse error: Cannot deserialize value of type `java.util.UUID` ...`` | `body/eventId must match format "uuid"` | 19 Nov (7, 13); also MS05 3c |
| 37 | notification: bad timestamp | ``JSON parse error: ... `java.time.Instant` ... DateTimeParseException`` | `body/timestamp must match format "date-time"` | 19 Nov (6, 13); also MS05 3c |
| 38 | notification: nested errors | both field errors | the first (`.../emailAddress must match format "email"`) | 19 Nov (13) |
| 39 | notification: introspection payload | 400, empty body | 400 JSON `payload is serialiser metadata, not document content` | 19 Nov (tidy-up) |
| 40 | mock callback: no headers | **500** `Required request header 'X-Key-Id' for method parameter type String is not present` | **400** `headers must have required property 'x-key-id'` | 19 Nov (tidy-up); also MS05 3c |
| 41 | mock callback: bad signature | 401, empty body | 401 JSON `unauthorized` | 19 Nov (tidy-up) |
| 42–43 | get after delete; delete again | `Client not found ...` | `Subscription not found` | 19 Nov (5, 16) |

Three status codes change (#4, #17, #40); every other difference is a message, an error code, field order or a
header. No case is accepted by one service and refused by the other. All 56 audit messages are identical.

### Differences the parity suite does not reach

| Check | Java | `code-review` | Origin |
|---|---|---|---|
| `scripts/accept-probe.ts`, 31 edge inputs (`accept-probe.txt`) | — | 22 answered differently, the same 22 as `idiomatic` (IDIOMATIC.md, "Inputs accepted or refused differently"): non-canonical UUIDs, epoch-second / leap-second / `24:00` timestamps, `+0100` offsets, numbers where text is expected, `null` for optional objects, stricter email, `text/plain` JSON, `PATCH` | 19 Nov (6, 7, 13); the UUID, empty-correlation-id and epoch-timestamp rows also MS05 3d |
| `scripts/queue-flow-check.ts`, 5 runs each (`queue-flow-compare.txt`) | — | Same Material requests, callback paths, bodies and valid HMAC signatures; `documentGeneratedTimestamp` `...00.000Z` (Java `...00Z`); `Accept: */*`; the event re-sent in runs 2–5 reuses its one document mapping (Java stores one per run) | timestamp, `Accept`: 19 Nov; mapping: **MS05** 3d |
| Blocking audit (`AUDIT_BLOCK_ON_FAILURE=true`), RESPONSE message fails after a write | 403, write committed (create's key lost, retry 409) | 403, write rolled back, retry succeeds | **MS05** 3b (`subscriptions.test.ts`) |
| Audit broker certificate for another host | accepted | refused, audit not connected | **MS05** 3a (`audit-sender.test.ts`) |
| An inbound retry | new random `documentId` and new notifications each attempt | same `documentId`, byte-identical notifications | **MS05** 3d (`notifications.test.ts`) |
| An event without custody details; a subscriber answering 400/401 | retried 108 times over about a day | dead-lettered on the first try | 19 Nov (20); custody case also MS05 3d |
| Log lines | Java's message text | structured events; the KQL in `support/kql/` | 19 Nov (9, 14) |

## Behavioural differences from Java, in plain English

- **Error responses are this service's own.** Every error is a JSON body with an error code that matches the
  status (`not_found`, `forbidden`, `conflict`, ...). The messages describe the request ("body/eventTypes must
  be array") and never contain Java class names, database errors, stack details or what Material said. A
  server error always says "Internal server error"; the detail is in the log.
- **Three requests get a different status.** An invalid `X-Correlation-Id` on an audited route is 400 (Java 403);
  a JSON body sent as `text/plain` is 400 (Java 415); the mock callback without its headers is 400 (Java 500).
- **Stricter input.** Ids must be standard UUIDs (Java also takes forms like `1-1-1-1-1`). Event timestamps must be
  RFC 3339 date-times; epoch seconds are refused. Values are not converted between types (a number where text is
  expected is refused). Email addresses follow a stricter rule. An empty `X-Correlation-Id` is treated as absent.
- **Timestamps are sent with milliseconds** (`2024-01-15T10:30:00.000Z`); the meaning is unchanged.
- **Retries are safer.** An event that can never succeed (no custody details, unknown type, a subscriber that
  refuses the request) goes to the dead-letter queue at once instead of after a day of retries. Retrying an
  event reuses its document id, so subscribers receive the same notification rather than a new document each time.
- **Blocking audit no longer refuses a write it has already made.** With `AUDIT_BLOCK_ON_FAILURE=true`, if the
  audit message cannot be sent, the write is undone and the client is told 403; retrying works. Java makes the
  change and then says 403 (a new subscription's secret is lost). With the default (false) nothing changes.
- **The audit connection checks the broker's name.** The broker's certificate must name the host the service is
  configured with; Java accepts any certificate from a trusted authority. Before deployment, confirm the
  brokers' certificates.
- **Large chunked documents are streamed**, using far less memory; such a download has no `Content-Length`.
- **Logs are structured events**, so the existing dashboards and alerts need the rewritten queries in `support/kql/`.
- **Unchanged:** the API paths and success responses, the database schema and migrations (until 2 Dec: `main` now
  adds V1.017, a nullable `client_hmac.secret_version` that Java ignores; REVIEW-DEC02.md, "Side by side with
  Java"), the queues and message
  formats, HMAC signing, every audit message, and the environment variables. Either service can still take over
  the other's database and queues.

## Tests, coverage and size

All four branches' full suites were run in this session, one after the other, on the local stack (Postgres 18,
TLS Artemis, Service Bus emulator, WireMock) with `TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1
TEST_REQUIRE=certs,artemis,service-bus`, so nothing was skipped (`parity-results/20261201-code-review/tests-by-branch.txt`).
Lines counted with `scripts/count-lines.ts` (code lines: no blanks or comments; physical in brackets),
`src/generated` excluded.

| | `main` | `idiomatic` | `ms05-review` | `code-review` |
|---|---|---|---|---|
| Commit | 3d10720 | 70ffd53 | 0af9a0a | this branch |
| Tests, all passing, none skipped | 280 | 285 | 295 | **322** |
| Unit / integration | 127 / 153 | 123 / 162 | 126 / 169 | 153 / 169 (unit includes 28 KQL checks) |
| Test files | 15 | 17 | 15 | 18 |
| Coverage: statements / branches / functions / lines | 92.59 / 86.09 / 93.07 / 94.90 %¹ | 92.8 / 87.9 / 92.3 / 94.6 %¹ | 92.81 / 87.82 / 92.89 / 95.03 %¹ | **92.93 / 88.24 / 92.45 / 94.73 %** |
| Production code, `src` | 3,515 (4,389), 44 files | 2,994 (3,713), 41 files | 3,405 (4,300), 44 files | **3,058 (3,809), 41 files** |
| vs `main` | — | −521 (−14.8%) | −110 (−3.1%) | **−457 (−13.0%)** |
| Unit + integration test code | 2,987 | 3,333 | 3,204 | 3,547 |
| Test helpers | 349 | 341 | 349 | 341 |

¹ From each branch's own write-up (MS05-REVIEW.md, IDIOMATIC.md), measured the same way; the `code-review` figure
is from this session (`coverage-code-review.log`). Java: 3,060 lines of production code (CODE-COMPARISON.md).

`code-review` is 64 lines larger than `idiomatic`: the before-commit audit (audit hook, subscription routes and
service) and the name-based document id.

Also run on `code-review`: `npm run typecheck`, `npm run lint`, `npm run format:check` (clean);
`npm audit --omit=dev --audit-level=high` (0 vulnerabilities; the full `npm audit` also 0 after 3f35747 updated
eslint and typescript-eslint's dependencies, development tools only); `npm run build`; `docker build -t hrds-ts:code-review .`
(`sha256:57a6380cd18f...`) and `scripts/smoke-image.sh hrds-ts:code-review` (healthy; event types, create and read back,
audited over TLS with host verification). Generated-type drift: this branch has no `src/generated` (the 19 Nov review
replaced `openapi-typescript` with types from the TypeBox schemas); its place is taken by
`test/integration/openapi-contract.test.ts`, which validates 17 real responses against `openapi/openapi-spec.yml`
and passes.

## CI

The workflow runs on pull requests and, on this branch only, on pushes to `main` and `code-review` (a2cd5bc); the
full `service-bus` job runs on the schedule and on `workflow_dispatch`.

| Run | Commit | Event | Jobs |
|---|---|---|---|
| 46616760034 | a2cd5bc | push, 1 Dec | build ✔ (316 passed, the 6 Service Bus tests skipped as designed in this job; 92.68% lines), image ✔ (build, `smoke-image.sh`, Trivy), service-bus-smoke ✔ (6 passed), service-bus not run (push) |
| 46616810080 | a2cd5bc | workflow_dispatch, 1 Dec | all four green; the build job's report-only full `npm audit` listed 10 advisories in development tools (1 critical, cross-spawn), fixed in 3f35747 |
| 46617955345 | 3f35747 | push, 1 Dec | build ✔, image ✔, service-bus-smoke ✔, service-bus not run (push) |
| **46617968915** | **3f35747** | **workflow_dispatch, 1 Dec** | **all four jobs green**: build ✔ (runtime and full `npm audit` both 0 vulnerabilities; typecheck, lint, format; 316 passed, 6 Service Bus skipped as designed; 92.68% lines), image ✔ (build, `smoke-image.sh`, Trivy), service-bus-smoke ✔ (6 passed), service-bus ✔ (**322 passed, nothing skipped; 92.93 / 88.24 / 92.45 / 94.73%**, the same as the local run) |

3f35747 is the last commit that changes code, dependencies, tests, the workflow or the stack scripts; the commits
after it change documents only.

## Not done

- **Performance benchmarks of `code-review`.** Left for a quiet, sequential session; BENCHMARKS.md, "Code-review
  branch", has the commands for `hrds-ts:code-review` with the existing harness.
- **The KQL queries were not run against Log Analytics**, and the Java repository and the Terraform dashboard and
  alert repositories were not changed; `support/kql/` is what they need.
- **Enforced token validation compared with Java**, the 25 MiB chunked document-memory case, and removing the
  duplicate notifications that an inbound retry after a partial fan-out can still send (needs Service Bus
  duplicate detection on queues shared with Java): as in IDIOMATIC.md and MS05-REVIEW.md.
