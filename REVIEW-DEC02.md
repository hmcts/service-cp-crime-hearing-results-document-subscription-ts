# Response to the 1 December 2026 review

Review: *MS05 / COE02: TypeScript medium POC code review* (reviewed 23 November, revalidated 1 December 2026),
of `main` at `7f9ce30`. This branch, `review-dec02`, is `main` with its two remaining findings fixed and the
documentation corrected. Work done on 2 December 2026 in one session on the local stack; nothing here is a
performance figure (benchmarks are re-run separately, later).

Branches, as everywhere in this repository from 1 December: **`main`** is the reviewed port (every code review
applied, formerly `code-review`); **`parity`** is the like-for-like port of the Java service (3d10720, tagged
`pre-review-main`). Older results folders keep the labels they were recorded with; see "Labels in older
documents" below.

## Findings, what was done, evidence

| Review finding | What was done | Commit | Evidence |
|---|---|---|---|
| **High: a failed secret-rotation transaction can replace the client's secret** | Versioned secrets. A rotation writes the new secret as a new version and switches `client_hmac.secret_version` (new, V1.017) to it inside its transaction; signing reads the version the database names, so the old secret stays active until the commit, whatever fails. The replaced version is retired after the commit (best effort, 5 s bound). Concurrent rotations serialise on a row lock. Design below | 422437e | `test/integration/subscriptions.test.ts`, "secret rotation across the database and the secret store" (12 tests), including the review's late-failure probe; Key Vault adapter: `test/unit/units.test.ts`, "versioned secrets"; the built image: `parity-results/20261202-review-dec02/image-rotation-check.txt` |
| **Medium: the upstream error-body limit does not bound memory use** | `readErrorBody` reads at most `ERROR_BODY_LIMIT` (2,048) bytes from the stream, drops a UTF-8 character the limit cuts, then destroys the stream, so the rest is never received (undici closes the connection instead of draining it). A body that fails part way keeps what arrived. The status is kept, so retry classification is unchanged. IDIOMATIC.md item 32 corrected | 5bc3774 | `test/unit/units.test.ts`, "error response bodies": a 50 MiB chunked 500 and 400, written 64 KiB at a time under back-pressure, are cut off by the client after 2 KiB; the server sees the connection close with less than 16 MiB written (socket buffers), where the previous code received all 50 MiB (the test fails on 7f9ce30's client: checked). Plus multi-byte cuts at the limit and across chunks, and a body that fails part way |
| Some older passages still use `main` to mean the previous version | README, BENCHMARKS, CODE-COMPARISON, CODE-REVIEW-COMBINED, MS05-REVIEW and `bench-results/README.md` now say `parity` for the like-for-like port, or carry a note where a historic section keeps its original label | this commit | the documents |
| Known risks: duplicate deliveries after a partial fan-out; about 3 s delay with the audit broker down | Unchanged; still documented in the README, "Known issues in both services" | — | — |
| Keep the parity branch's comparison results separate from the latest `main` | The parity harness was re-run for this branch (below) and recorded separately; no earlier result is attributed to it | — | `parity-results/20261202-review-dec02/` |
| Measure the combined build under the intended workload; current-`main` sizing remains open | **Not done here** by instruction: no benchmark was run and no figure is claimed. BENCHMARKS.md has the commands | — | — |
| Validate the new client and logging contracts with their owners; KQL not run in Log Analytics | Open: outside this repository | — | — |

## Rotation design

### The sequence

`SubscriptionService.rotateSubscriptionSecret` (`src/modules/subscriptions/service.ts`):

1. Check the subscription belongs to the caller and the key id is its key (404 otherwise, as before).
2. If the row has no recorded version (see "Existing data"), record the secret's current latest version and
   commit that on its own.
3. In one transaction:
   1. `SELECT ... FROM client_hmac WHERE subscription_id = $1 FOR UPDATE`, and check the key id again (a delete
      that committed while this request waited for the lock gives 404).
   2. Update `client.updated_at`.
   3. Send the RESPONSE audit message (with `AUDIT_BLOCK_ON_FAILURE=true`; a failure is 403 and nothing has been
      written to the secret store).
   4. Write the new secret to the secret store as a **new version** of the same secret (`hrds-<keyId>-hmac`);
      the store returns the version id.
   5. `UPDATE client_hmac SET secret_version = <new version>`.
   6. Commit.
4. After the commit, retire the replaced version (best effort, bounded by 5 s; a failure is logged as
   `client_subscription.secret_version_retire_failed` and the response is still 200).

Everything that signs or verifies reads the version the database names: notification signing
(`NotificationService`, which joins `client_hmac`) and the development mock callback (`SubscriptionService.activeSecret`).
Nothing reads the secret store's "latest" for a row that has a version. The key id does not change, as in Java:
the client keeps sending `X-Key-Id` and verifying with the secret it was last given.

### What a failure leaves

| Fails at | Database | Active secret | Secret store | Client sees |
|---|---|---|---|---|
| Audit message (3.3) | rolled back | old | nothing written | 403, retry works |
| Secret write (3.4) | rolled back | old | nothing written | 500, retry works |
| After the write, before or at commit (3.5, 3.6): **the review's probe** | rolled back | **old** | the unused version is retired | 500 with the generic body; the old secret still verifies; retry works |
| Commit reached the database but its acknowledgement was lost | committed | new | new version kept (the database is read back before retiring, and names it) | 500; the secret it holds is no longer active, so it retries, which works because the key id is unchanged |
| Retiring the replaced version (4) | committed | new | old version left behind (never read again) | 200 |

The old value is never written back during a rollback (the review's warning): the database row simply keeps
pointing at the version that was active, so there is nothing to undo.

### Retries and concurrency

- **Retry**: a failed rotation leaves the subscription exactly as it was, so the client retries the same
  request (same key id). The retry writes another version; the failed attempt's version was retired.
- **Two rotations at once**: the second waits on the `FOR UPDATE` row lock until the first commits, then rotates
  again. Both answer 200; the later secret is the active one and the earlier one's version is retired, exactly as
  two sequential rotations would leave it. (The request carries only the key id, which a rotation does not
  change, so there is no version to compare; refusing the second with 409 would need an API change.)
- **Rotation against a delete**: a rotation that waited on a delete's lock re-reads the row, finds none, and
  answers 404 without writing a secret.
- **In-flight notification**: an inbound event that read the old version from the database just before a
  rotation committed may find it retired by the time it fetches it. That attempt fails (Key Vault: 403 on a
  disabled version; stub: no such version) and is retried by the queue, which reads the new version. Outbound
  messages already queued carry the signature they were given, as in Java.

### Key Vault and the test store

- **Key Vault** keeps versions natively. `setSecret` creates a new version and returns its id
  (`properties.version`); a version is read with `getSecret(name, { version })`; retiring a version disables it
  (`updateSecretProperties(name, version, { enabled: false })`), since Key Vault cannot delete single versions.
  Disabled versions stay until the secret is deleted. `KeyVaultSecretStore` is tested against a stand-in client
  (no vault is reachable from these tests); it has not been run against a real Key Vault.
- **The stub store** (`StubSecretStore`, `AZURE_VAULT_ENABLED=false`) now keeps versions the same way, with
  random 32-hex ids like Key Vault's; retiring removes the version. One difference: in the stub, retiring the
  newest version makes the one before it the latest again, whereas Key Vault's latest stays the disabled
  version. The service never reads "latest" for a row with a version, so this does not change its behaviour.

### Existing data: the migration and the backfill

`db/migration/V1.017__add_client_hmac_secret_version.sql` adds the nullable column `client_hmac.secret_version`.
An SQL migration cannot learn Key Vault version ids, so existing rows are backfilled lazily and safely:

- `NULL` means "the secret's latest version", which is exactly what the service read before. Every existing row,
  and any row the Java service writes, keeps working unchanged.
- The first rotation of such a key records its current latest version and commits that **before** writing a new
  version (step 2). From then on it is a versioned row, so a later failure leaves that recorded version active.
  Two rotations doing this together record the same version (the update applies only while the column is `NULL`).
- A create records the version it writes.

Tested: a `NULL` row signs and verifies with the latest version; a late failure in its first rotation leaves the
recorded original version active; the retry then succeeds; a `NULL` row whose secret is missing from the store
fails the rotation with nothing changed.

### Side by side with Java

V1.017 exists only in this repository. The Java service's Flyway ignores it as a newer migration
(`ignoreMigrationPatterns: "*:future"`), as `test/integration/migrate.test.ts` checks for the port's migrator,
and Java reads and writes `client_hmac` without the column. But Java reads a secret's latest version and
rotates by writing a new one, so with both services on one database and one vault:

- a key the TypeScript service has created or rotated keeps signing with its recorded version if Java later
  rotates it (TypeScript would sign with the stale secret);
- after a failed TypeScript rotation, the vault's latest version is disabled, so Java cannot read that key's
  secret until a rotation succeeds.

This matches the existing guidance (IDIOMATIC.md, "What this means"): side by side with Java, run `parity`;
`main` is the variant for after cut-over. If `main` must share a vault with Java, the Java rotation needs the
same change (or must be routed to one service), and V1.017 should be added to the Java repository's migrations
before Java adds a V1.017 of its own.

## Verification (2 December 2026)

All on this branch, on the local stack (`stack/up.sh`: Postgres 18, TLS Artemis, the Service Bus emulator with
its queues created by `stack/run-ts.sh`, WireMock), Node 22.22.1.

| Check | Result |
|---|---|
| `rm -rf node_modules && npm ci` | clean |
| `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build` | all clean |
| `npm audit --omit=dev` and the full `npm audit` | 0 vulnerabilities each (point-in-time) |
| Full suite with coverage, `TEST_ARTEMIS_HOST=localhost TEST_SERVICE_BUS=1 TEST_REQUIRE=certs,artemis,service-bus` | **342 passed, nothing skipped**, 18 files (161 unit, 181 integration; 7f9ce30 had 322: 153 / 169) |
| Coverage, statements / branches / functions / lines | **93.54 / 89.14 / 93.51 / 95.34 %** (7f9ce30: 92.93 / 88.24 / 92.45 / 94.73 %). Log: `parity-results/20261202-review-dec02/coverage-review-dec02.log` |
| `docker build -t hrds-ts:review-dec02 .` | built, `sha256:70619bb48c71...`; non-root user `node` |
| Trivy 0.76.2, as in CI (`--severity HIGH,CRITICAL --ignore-unfixed`) | 0 findings (`trivy-review-dec02.txt`). The first hosted run of this branch failed this step on 7 Alpine advisories published since 1 December (busybox CVE-2026-140044; OpenSSL CVE-2026-107494, CVE-2026-124709), fixed in Alpine but not yet in `node:22-alpine`; the Dockerfile now runs `apk upgrade --no-cache` in the runtime stage |
| `scripts/smoke-image.sh hrds-ts:review-dec02` | healthy; event types, create and read back, audited (`smoke-image.txt`) |
| Rotation on the built image (`image-rotation-check.txt`) | V1.017 applied; rotate 200; `secret_version` changed; the new secret verifies at the mock callback (200), the old one does not (401); the replaced version retired |

### Parity with Java

`scripts/parity-check.ts` against `hrds-java:fixed` (c8b083f plus the pooled-client patch, which does not
change responses) on 4551, with `hrds-ts:code-review` (the reviewed port as of 7f9ce30) as a control and then
`hrds-ts:review-dec02` on 4552, fresh databases for each, one session (the parity and queue-flow runs used the
first build of this branch, `sha256:21ef87bf0c8a...`, with the same `src`; the rebuild only upgraded Alpine
packages, and the smoke and rotation checks were repeated on it):

| TS image | Requests identical | Audit messages | Result |
|---|---|---|---|
| `hrds-ts:code-review`, control | 12/55 | 56 = 56, identical | **13/56** |
| `hrds-ts:review-dec02` | 12/55 | 56 = 56, identical | **13/56** |

With generated ids, secrets and timestamps normalised, the two outputs are identical: the TypeScript side of every
case is unchanged, and the only lines that differ are Java's own, the order in which Bean Validation lists its
field errors, which changes from run to run. Compared with the recorded run of 1 December
(`parity-results/20261201-code-review/code-review.txt`, against `hrds-java:original`), the same holds. So nothing
new differs from Java beyond what CODE-REVIEW-COMBINED.md classifies. The successful `rotate` case matches
(status, headers and body, with the random secret normalised); its two error cases differ as before (#27, #28).

`scripts/queue-flow-check.ts` (`SHARED_STUB_SECRET=false`, since this variant's stub keeps a secret per key) on
`hrds-ts:review-dec02`: 5 runs, every callback signature valid, and **5/5 runs identical** to the recorded
`code-review` run (`queue-flow-compare-vs-code-review.txt`; in that file "java" and "ts" label the first and
second file compared, here the 1 December `code-review` run and this one).

Raw output: `parity-results/20261202-review-dec02/`.

### Hosted CI

The workflow now also runs on pushes to `review-dec02`.

| Run | Commit | Event | Jobs |
|---|---|---|---|
| 46883053174, 46883077231 | 387573b | push; workflow_dispatch | build ✔, service-bus-smoke ✔, service-bus ✔ (dispatch), **image ✘**: Trivy found 7 fixable high Alpine advisories in the base image (busybox, OpenSSL) published since 1 December. A real failure, not a flake; fixed in 07d5d9d |
| 46884216561 | 07d5d9d | push | build ✔ (336 passed, the 6 Service Bus tests skipped as designed in this job), image ✔ (build, `smoke-image.sh`, Trivy clean), service-bus-smoke ✔ (6 passed), service-bus not run (push) |
| **46884237634** | **07d5d9d** | **workflow_dispatch** | **all four jobs green**: build ✔ (runtime and full `npm audit` 0), image ✔ (Trivy clean), service-bus-smoke ✔ (6 passed), service-bus ✔ (**342 passed, nothing skipped; 93.54 / 89.14 / 93.51 / 95.34 %**, the same as the local run) |

07d5d9d is the last commit that changes code, the image or tests; later commits change documents only.

## Labels in older documents

Until 1 December `main` was the like-for-like port. Documents and results written before then use `main` (and the
image `hrds-ts:latest`) for what is now `parity`: `MS05-REVIEW.md`, the `main` columns of CODE-COMPARISON.md and
CODE-REVIEW-COMBINED.md where they say so, `bench-results/2026-11-*` and the `main-*.txt` files in
`parity-results/2026113*/` and `20261201-code-review/`. Those keep their original labels, with a note where they
are referenced. `main` in the Java repository (c8b083f, `hrds-java:original`) is a different thing and is
unchanged.

## Found by the final benchmarks (3 December)

The final benchmark session (`bench-results/2026-12-02-final/`) found TS main's memory growing by about 12 MiB per
30 s of the `create` scenario (98 → 214 MiB over 10 runs, p99 141 → 224 ms), while parity stayed flat. The cause was
the in-memory secret store used when Key Vault is off (`AZURE_VAULT_ENABLED=false`: local runs, tests and the
benchmarks). With versioned secrets every created subscription stores its own HMAC secret, and the stub kept every one
for the life of the process (about 0.5 KiB each). Parity's stub, like Java's, holds one shared secret. Key Vault
deployments were not affected. Fixed in 6206e2f: the stub holds at most 10,000 secrets and drops the least recently
used; a unit test covers it. Tests 343 (335 run, 8 skipped by configuration); lint, type check and format clean. A
repeat soak (`create-soak-fix`) is flat at 86–88 MiB over 10 runs.

## Not done

- **A real Key Vault**: the versioned-secret calls are tested against a stand-in client only.
- **Java side**: the Java service's rotation and migrations are unchanged (see "Side by side with Java").
- Enforced token validation compared with Java, KQL in Log Analytics, duplicate deliveries after a partial
  fan-out: as before (CODE-REVIEW-COMBINED.md, "Not done").
