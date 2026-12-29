# MS05 code review: what was done

> **Branch labels.** Written on 30 November 2026, when `main` was the like-for-like port. Throughout this page
> `main` means that port at 3d10720, now the **`parity`** branch (tagged `pre-review-main`). Today's `main` is the
> reviewed port: [CODE-REVIEW-COMBINED.md](CODE-REVIEW-COMBINED.md) and [REVIEW-DEC02.md](REVIEW-DEC02.md).

Review: `reviews/ms05/MS05-typescript-medium-poc-code-review.md` (23 November 2026), written against
`3d10720` (`main`). This branch, `ms05-review`, is `main` with every actionable item applied, so the reports can
show the port without the review (`main`, the like-for-like parity port, unchanged) and with it (`ms05-review`).
Work done on 30 November 2026.

| | `main` | `ms05-review` |
|---|---|---|
| Commit | 3d10720 | see `git log main..ms05-review` (commits listed below) |
| Image | `hrds-ts:latest` (b60532f, the same `src`) | `hrds-ts:ms05` (`sha256:5128e97c9aba…`) |
| Java parity | 56/56 | 47/56 (the 9 differences are intended; below) |

## Findings and what was done

| # | Review item | What was done | Commit | Evidence | Java parity |
|---|---|---|---|---|---|
| 1 | Medium: no hosted CI evidence | Checked the Actions history (it existed; see "Response to the review"), then ran the whole workflow on this branch | — | Run 46476483051 and the final run below | none |
| 2 | Low: Service Bus outside the PR gate | New job `service-bus-smoke` on every pull request and push: the emulator alone (`stack/servicebus.sh`) and `test/integration/service-bus.test.ts` with `TEST_REQUIRE=service-bus`. The full suite stays in the scheduled job | 5710a58 | 6 tests in CI: raw AMQP body and envelope, retry with failure count and delay, dead-letter after the last try and on a permanent failure, 404 retry logging, dead-letter purge | none |
| 3a | TLS: broker host name not verified | `checkServerIdentity` is no longer overridden; Node's default host check applies | 7aab7f7 | `audit-sender.test.ts`: a matching certificate connects and sends; a certificate from the same trusted CA for `other-host` is refused (`Host: localhost. is not in the cert's altnames`); a connection by IP to a certificate without that IP is refused. `scripts/smoke-image.sh hrds-ts:ms05` and the parity run audit through `localhost` / `hrds-artemis`, which the stack certificate names | Java accepts all three (`verifyHost=false`) |
| 3b | F01: a committed write answered 403 with blocking audit | With `AUDIT_BLOCK_ON_FAILURE=true` a write sends its RESPONSE audit message inside its transaction, just before the commit; a failure throws `AuditFailure`, rolls the write back and answers 403 `Audit failure` | d7db116 | `subscriptions.test.ts`, "a failed RESPONSE audit message on a write": create, update, rotate and delete each answer 403 with nothing changed (no rows, no secret written, the old secret kept), and the retry succeeds; one RESPONSE per write when the broker accepts it; a write that fails after its RESPONSE message sends a second one with the real status | Behaviour change, below |
| 3c | Error responses preserve internal Java details | Generic messages to the client, details in the log | cc9ccc9 | 9 parity cases (below); `subscriptions.test.ts` "logs the detail of a 500 and answers with a generic message"; unit test for an upstream 4xx | 9 cases differ |
| 3d | Non-idempotent retries | The inbound document id is a v5 UUID of event id and material id, inserted with `ON CONFLICT DO NOTHING`; an event without `custodyEstablishmentDetails` is a `PermanentMessageError`, dead-lettered on its first attempt | cd63ff9 | `notifications.test.ts`: processing an event twice gives one mapping and byte-identical notifications; the custody failure looks nothing up and stores nothing. Emulator test: a permanent failure is dead-lettered after one call. Queue flow against the running image (below) | Differs, below |
| 3d | Java-compatible UUID edge cases | Canonical 8-4-4-4-12 UUIDs only (path ids, `X-Correlation-Id`, `azp`); an empty `X-Correlation-Id` is treated as absent | 87aae4d | Unit and integration tests; probes against Java (below) | Differs, below |
| 3d | Java-compatible timestamp edge cases | An event `timestamp` must be an ISO-8601 string; epoch seconds (number or numeric string) are a 400 | ed61134 | Unit and integration tests; probes against Java (below) | Differs, below |
| 4 | Challenged: 128 MiB sizing superseded | README and BENCHMARKS now both state 100 Mi request / 720 Mi limit for TS (768 Mi / 1,344 Mi Java), with the declared-length case (about 230 Mi) | the commit adding this file | BENCHMARKS.md "Sizing"; no other 128 MiB statement exists in the repository | n/a |

Also: parity and queue-flow results committed in `parity-results/20261130-ms05/` (68856e1).

### 3b in detail: blocking audit and committed writes

| | Java, and `main` | `ms05-review` |
|---|---|---|
| Order | REQUEST message; handler commits; RESPONSE message; on failure the response is replaced with 403 | REQUEST message; handler writes; RESPONSE message (with the status about to be returned) inside the transaction; commit |
| Create, RESPONSE fails | 403; subscription and secret stored; key id and secret lost; retry 409 | 403; nothing stored, no secret written; retry 201 |
| Update / delete, RESPONSE fails | 403; change applied | 403; change rolled back |
| Rotate, RESPONSE fails | 403; secret replaced, client has neither | 403; old secret kept (the secret is now replaced inside the transaction, after the message) |
| Write fails after the RESPONSE message (vault write, commit) | n/a | Rolled back, 500; a second RESPONSE message records the 500 |
| Read, RESPONSE fails | 403 | 403 (nothing to roll back) |
| `AUDIT_BLOCK_ON_FAILURE=false` (the default) | Java re-runs the handler (README); the port returns the committed response | Unchanged from `main` |

Trade-off: the RESPONSE message is sent before the commit, so the audit stream can say 201 for a create that then
failed; the second RESPONSE message records that, and the audit consumer should take the last message for a
request's `_metadata.id`. The parity suite runs with the default (false), so it does not exercise this; Java's 403
after commit was confirmed against `hrds-java:original` in an earlier session (README, and the `main` tests).

## Parity against Java (30 November 2026)

`scripts/parity-check.ts`, `hrds-java:original` on 4551 and the TS image on 4552, `stack/run-*.sh`, the same
stack and session. Raw output in `parity-results/20261130-ms05/`.

| | Requests | Audit messages | Result |
|---|---|---|---|
| `main` (`hrds-ts:latest`) | 55/55 | 56 = 56 | **56/56** |
| `ms05-review` (`hrds-ts:ms05`) | 46/55 | 56 = 56 | **47/56** |

The 9 cases that now differ, all from 3c (error messages), as intended:

| Case | Java | `ms05-review` |
|---|---|---|
| create: malformed JSON | 400 `JSON parse error: Unexpected character ('o' (code 111)): was expecting double-quote ...` | 400 `Malformed JSON request body` |
| create: event types not a list | 400 ``JSON parse error: Cannot deserialize value of type `java.util.ArrayList<java.lang.String>` ...`` | 400 `Invalid request body: eventTypes must be a list` |
| get: malformed id | 400 `Method parameter 'clientSubscriptionId': Failed to convert value of type 'java.lang.String' to required type 'java.util.UUID'; Invalid UUID string: abc` | 400 `clientSubscriptionId must be a UUID` |
| document: malformed id | as above, for `documentId` | 400 `documentId must be a UUID` |
| document: invalid correlation id (not audited) | as above, for `X-Correlation-Id` | 400 `X-Correlation-Id must be a UUID` |
| hearing events (not implemented) | 403 `No @AuditDetail annotation on handler` | 403 `Audit failure` (reason logged) |
| notification: bad uuid | 400 ``JSON parse error: Cannot deserialize value of type `java.util.UUID` from String "abc" ...`` | 400 `Invalid request body: eventId must be a UUID` |
| notification: bad timestamp | 400 ``JSON parse error: ... `java.time.Instant` ... (java.time.format.DateTimeParseException) ...`` | 400 `Invalid request body: timestamp must be an ISO-8601 date-time` |
| mock callback: no headers | **500** `Required request header 'X-Key-Id' for method parameter type String is not present` | **400** `Missing request header 'X-Key-Id'` |

Status codes, content types, the compared headers and every audit message are unchanged in all other cases.

### Changes the parity suite does not cover

Probed against the same two services (`edge-case-probes-ms05.txt`):

| Request | Java | `ms05-review` | Item |
|---|---|---|---|
| `GET /client-subscriptions/1-1-1-1-1` | 404 (read as `00000001-0001-…`) | 400 `clientSubscriptionId must be a UUID` | 3d UUID |
| `GET /event-types`, `X-Correlation-Id: 1-1-1-1-1` | 200, audited as `00000001-0001-…` | 403 `X-Correlation-Id is not a valid UUID` | 3d UUID |
| `GET /event-types`, empty `X-Correlation-Id` | 403 `Failed to find correlationId in header or MDC` | 200, audited with a generated id | 3d UUID |
| `POST /notifications`, empty `X-Correlation-Id` | 400 `Invalid UUID string: ` | 202, queued with a generated id | 3d UUID |
| `POST /notifications`, `timestamp: 1730368800` | 202 | 400 `... timestamp must be an ISO-8601 date-time` | 3d timestamp |
| `POST /notifications`, `timestamp: "1730368800.5"` | 202 | 400, as above | 3d timestamp |
| `POST /notifications`, `timestamp: 99999999999999999999` | 400 ``Numeric value (...) out of range of `long` ...`` | 400, as above | 3d, 3c |
| Any 500 | `{"error":"internal_error","message":"<exception text>"}` | `{"error":"internal_error","message":"An unexpected error occurred"}` | 3c |
| An upstream 4xx (Material) | `404 Not Found: "<Material's body>"` | `Upstream request failed: 404 Not Found` | 3c |
| A broker certificate for another host | accepted | refused, audit not connected | 3a |
| Blocking audit, RESPONSE fails after a write | 403, write committed | 403, write rolled back | 3b |

Queue flow (`scripts/queue-flow-check.ts`, one service at a time, 5 runs each): Material requests, callback
paths and headers, callback bodies and HMAC signatures are identical. The one difference is intended (3d): the
check re-sends the same event (same event id and material id) five times; Java stores a new document mapping each
time, `ms05-review` stores it once and re-sends the same document id. A subscriber of either gets the same
callbacks.

## Tests, coverage and size

Local run, full stack (Postgres 18, TLS Artemis, Service Bus emulator), `TEST_REQUIRE=certs,artemis,service-bus`
(nothing skipped):

| | `main` | `ms05-review` |
|---|---|---|
| Tests | 280 (127 unit, 153 integration) | 295 (126 unit, 169 integration) |
| Coverage: statements / branches / functions / lines | 92.59 / 86.09 / 93.07 / 94.90 % | 92.81 / 87.82 / 92.89 / 95.03 % |
| Production code, `src` less `src/generated` (code lines; physical) | 3,515 (4,389) in 44 files | 3,405 (4,300) in 44 files, −110 (−3.1%) |
| Test code, unit + integration (helpers unchanged at 349) | 2,987 | 3,204 |

`scripts/count-lines.ts` rules (no blank or comment lines). The production code shrank because the Java
`UUID.fromString` port (`uuid.ts`, 59 → 13 physical lines), the epoch-seconds arithmetic in `time.ts` (269 → 163)
and the number-source JSON parser (`http/body.ts`, 60 → 17) are gone; the before-commit audit, the generic errors and
the permanent-failure path added about 90.

Also run on `ms05-review`: generated API types (no drift), `typecheck`, `lint`, `format:check`,
`npm audit --omit=dev --audit-level=high` (0 vulnerabilities; the full audit reports 9 moderate, development tools
only, as on `main`), `build`, `docker build -t hrds-ts:ms05 .` and `scripts/smoke-image.sh hrds-ts:ms05`
(healthy; event types, create and read back, audited over TLS with host verification).

## CI

| Run | Commit | Event | Jobs |
|---|---|---|---|
| 45451198640 | 3d10720 | push, 24 Nov | build ✔ (275 passed, 5 Service Bus skipped; 93.34% lines), image ✔ (smoke and Trivy), service-bus skipped (push) |
| 45606200697 | 3d10720 | schedule, 25 Nov | service-bus ✔ |
| 45810031043 | 3d10720 | schedule, 26 Nov | service-bus ✔ |
| 45989028847 | 3d10720 | schedule, 27 Nov | service-bus ✔ |
| 46415522564 | 3d10720 | schedule, 30 Nov | service-bus ✔ (280 passed, nothing skipped; 94.9% lines) |
| 46476483051 | 5710a58 (`ms05-review`) | workflow_dispatch, 30 Nov | build ✔ (289 passed, 6 Service Bus skipped), image ✔, service-bus-smoke ✔ (6 passed), service-bus ✔ (295 passed, nothing skipped) |
| 46478271599 | 0e439e8 (`ms05-review`) | workflow_dispatch, 30 Nov | build ✘ (`format:check` on the raw JSON in `parity-results/`; fixed in aafb879 by adding it to `.prettierignore`), image ✔, service-bus-smoke ✔, service-bus ✔ |
| 46479088269 | aafb879 (`ms05-review`, last code, workflow or stack change) | workflow_dispatch, 30 Nov | build ✔ (289 passed, 6 Service Bus skipped; 93.38% lines), image ✔, service-bus-smoke ✔, service-bus ✔ (295 passed, nothing skipped; 95.03% lines) |

On a scheduled run only `service-bus` runs (`build` and `image` are `if: github.event_name != 'schedule'`); on a
push only `build` and `image` ran before this branch. The workflow runs on pushes to `main` and on pull requests,
so `ms05-review` is exercised by `workflow_dispatch` (all four jobs) until it is opened as a pull request.

## Response to the review

- **"GitHub reports zero Actions runs for this repository" is not accurate, and is now stale.** A run existed
  before the review (9 Nov, push of 8620a9b, green). There was no run for 3d10720 on 23 Nov because the workflow runs
  on pushes to `main`, and `main` was fast-forwarded to 3d10720 on 24 Nov; that push ran build and image green
  (45451198640). The Service Bus job has since run green on 3d10720 on every scheduled night, 25, 26, 27 and 30
  Nov, with all 280 tests and nothing skipped. "Hosted assurance was missing" was true of the reviewed SHA on
  23 Nov only.
- **"The five Service Bus integration tests run only in the scheduled/manual job"** was right; they now also run
  on every pull request and push (item 2), with one more test (permanent failure).
- **Required checks** ("make the build and image jobs required checks") were not set: that is a repository
  setting (branch protection), outside this change, and is for the repository owner when the code moves to the
  HMCTS organisation.
- **The audit-failure and TLS items are described in the review as shared Java/TypeScript behaviour.** They are;
  this branch fixes them in the port only. Java still has both (and the other items in 3c and 3d). The TLS fix needs
  the brokers' certificates to name the hosts the service is configured with.
- **"Container startup: ... applied all 16 migrations"** and the other verification results were reproduced on
  `main` in this session (280 tests with the emulator, 56/56 parity).

## Not done, and why

- **Performance benchmarks of `ms05-review`.** Left for a quiet, sequential session. The exact commands are in
  BENCHMARKS.md, "MS05 review branch".
- **Duplicate notifications when an inbound retry follows a partial fan-out.** A retry after some outbound
  messages were queued queues them again. They are now byte-identical (same document id and signature), so a
  subscriber can de-duplicate; removing them needs Service Bus duplicate detection on the queues, which both
  services create without and which changes the queue definition shared with Java.
- **The 2–3 s wait per audited request while the broker is down** (README, known issues) is unchanged; the review
  did not raise it.
- **The other ISO-8601 leniencies** Jackson has (lower-case `t`/`z`, `24:00:00`, a leap second, `+00` offsets) are
  kept: they are valid or harmless ISO forms, and the formatted output stays identical to Java's.
