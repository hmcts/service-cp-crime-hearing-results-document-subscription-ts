# Java vs TypeScript benchmarks

> **Branch labels.** Every figure on this page was measured before 1 December 2026, when `main` was the
> like-for-like port. Read `main` and `hrds-ts:latest` here, and in `bench-results/2026-11-*`, as what is now the
> **`parity`** branch. Today's `main` is the reviewed port (formerly `code-review`, plus the 2 December fixes in
> [REVIEW-DEC02.md](REVIEW-DEC02.md)) and has **not** been benchmarked; no figure here describes it. `main` in the
> Java repository (`hrds-java:original`, c8b083f) is unaffected.

## Current figures: 2026-11-19, Linux

Run with `scripts/benchmark.sh` and `scripts/doc-memory/docmem.py`. Raw results, the exact commands and the load
record are in [`bench-results/2026-11-19-linux`](bench-results/2026-11-19-linux/README.md).

- **TS:** `hrds-ts:latest` at 981da15 (Node 22.23.5).
- **Java:** `hrds-java:fixed`, c8b083f plus [`java-fix/pooled-clients.patch`](java-fix/pooled-clients.patch)
  (OpenJDK 25).
- **Machine:** Linux amd64 workstation (6 cores, 12 threads), 62 GiB, Linux 7.0, Docker 29, cgroup v2, with a desktop in
  use.
- **Pinning:** the service is pinned to its own cores (`--cpuset-cpus 4`, or `4,5`, as well as `--cpus 1` or `2`,
  `--memory 1g`, with the hyperthread siblings left idle). wrk runs on 2,3,8,9 (3 threads, 50 connections, 30 s
  measured), and Postgres, Artemis and WireMock run on 1,7.
- **Repetitions:** each scenario has one warm-up, then 3 measured runs on the same container. A scenario that
  spread by more than 10% was repeated.
- **Load check:** run before every scenario. No scenario had to be skipped for outside load.
- **Errors:** every request in every run returned 2xx, with no socket errors and no out-of-memory kills.

Java is reported with a 180 s warm-up, because after 30 s its JIT is still compiling. With a 30 s warm-up, each of
its repetitions was faster than the last.

Sizing from these figures (below): **TS (`parity`, then `main`) 100 Mi request, 720 Mi limit**; Java 768 Mi / 1,344 Mi. This
supersedes the 128 MiB statement in earlier reports. `idiomatic`, which streams chunked documents, measured
105 Mi / 230 Mi (IDIOMATIC.md); today's `main` (from `code-review`) has the same download path and is not yet
measured (below).

### MS05 review branch (`ms05-review`): not yet measured

The figures on this page are for the like-for-like port (981da15, now `parity`). `ms05-review` changes the error bodies, the audit order of a
blocking write, UUID and timestamp parsing and the inbound document id, none of which the HTTP scenarios or the
document downloads exercise heavily, but it has not been benchmarked. To measure it with the same harness, in a quiet
session, build the image and run the same commands with `hrds-ts:ms05` (see
[`bench-results/2026-11-19-linux`](bench-results/2026-11-19-linux/README.md) for the pinning and the doc-memory
setup):

```sh
stack/up.sh                                    # then wait for the emulator: docker logs hrds-servicebus
docker rm -f hrds-java hrds-ts                 # the benchmark starts each image alone
git checkout ms05-review && docker build -t hrds-ts:ms05 . && docker build -t bench-wrk scripts/wrk
R=bench-results/<date>-ms05
IM="java-fixed:hrds-java:fixed ts:hrds-ts:latest ts-ms05:hrds-ts:ms05"
CPUS=1 APP_CPUSET=4   WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
CPUS=1 APP_CPUSET=4   WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" \
  OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" \
  OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
# document-download memory (bench-blob and the stubs as in 2026-11-19-linux/README.md)
scripts/doc-memory/docmem.py $R/doc-memory ts-ms05 hrds-ts:ms05 --cpus 2 --cpuset 4,5 --client-cpuset 2,3,8,9 \
  --mem 2g --modes declared,chunked --sizes 10 --conc 10,25 --reps 3 --rate 2M
```

### Code-review branch (`code-review`): not yet measured

`code-review` is the port "with the code review": `idiomatic` (19 Nov review) plus the MS05 changes
(CODE-REVIEW-COMBINED.md). Its request path is `idiomatic`'s plus, for writes, nothing unless
`AUDIT_BLOCK_ON_FAILURE=true` (the before-commit audit message; the benchmark runs with the default,
false), and for inbound events a SHA-1 of two UUIDs instead of a random UUID. The download path is
`idiomatic`'s (chunked documents streamed), so its sizing is expected to be `idiomatic`'s
(105 Mi / 230 Mi, IDIOMATIC.md) until measured. To measure it with the same harness, in a quiet
session, with the parity port and Java alongside as in the other sessions:

```sh
stack/up.sh                                    # then wait for the emulator: docker logs hrds-servicebus
docker rm -f hrds-java hrds-ts                 # the benchmark starts each image alone
git checkout code-review && docker build -t hrds-ts:code-review . && docker build -t bench-wrk scripts/wrk
R=bench-results/<date>-code-review
IM="ts-code-review:hrds-ts:code-review ts:hrds-ts:latest"
CPUS=1 APP_CPUSET=4   WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
# Java in the same session, 180 s warm-up
CPUS=1 APP_CPUSET=4   WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" \
  OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" \
  OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
# document-download memory (bench-blob and the stubs as in 2026-11-19-linux/README.md); chunked is
# the case the 19 Nov review's streaming changed
scripts/doc-memory/docmem.py $R/doc-memory ts-code-review hrds-ts:code-review --cpus 2 --cpuset 4,5 \
  --client-cpuset 2,3,8,9 --mem 2g --modes declared,chunked --sizes 10 --conc 10,25 --reps 3 --rate 2M
```

`bench-results/2026-11-20-idiomatic/run.sh` is the same sequence for `idiomatic` (it also pins the stack
containers); copying it with `IM` set as above runs the same phases. The
stack's container pinning (Postgres, Artemis and WireMock on 1,7; Service Bus and SQL Edge on 0,6) is
described in [`bench-results/2026-11-19-linux`](bench-results/2026-11-19-linux/README.md).

### Footprint

| | Java | TS | Java / TS |
|---|---|---|---|
| Start-up to first healthy response, 1 CPU (median of 5) | 22.8 s | 1.66 s | 13.7× |
| Start-up, 2 CPUs | 12.5 s | 1.53 s | 8.1× |
| Memory at rest, 5 s after healthy (memory.current less inactive file, median of 5) | 303–309 MiB | 53 MiB | 5.8× |
| Peak under HTTP load, `memory.peak`, 1 CPU | 523 MiB | 75 MiB | 7.0× |
| Peak under HTTP load, `memory.peak`, 2 CPUs | 610 MiB | 79 MiB | 7.7× |

### Throughput and latency (median of the repetitions)

| Scenario | CPU | Java req/s | TS req/s | TS / Java | Java p99 | TS p99 |
|---|---|---|---|---|---|---|
| `GET /actuator/health` | 1 | 5,705 (5,624–5,784) | 7,477 (7,407–7,619) | 1.31 | 63.9 ms | 8.0 ms |
| | 2 | 11,571 (11,487–11,618) | 7,573 (7,527–7,698) | 0.65 | 27.6 ms | 9.4 ms |
| `GET /event-types` | 1 | **unstable**: 1,594 (1,034–1,789; 6 runs) | 1,710 (1,706–1,719) | 1.07 | 220 ms | 76.5 ms |
| | 2 | 2,899 (2,872–2,901) | 1,755 (1,748–1,783) | 0.61 | 112 ms | 49.3 ms |
| `GET /client-subscriptions/{id}` | 1 | 1,528 (1,514–1,538) | 1,218 (1,214–1,226) | 0.80 | 216 ms | 90.0 ms |
| | 2 | 2,759 (2,759–2,769) | 1,242 (1,229–1,245) | 0.45 | 102 ms | 61.7 ms |
| `POST /client-subscriptions` | 1 | **unstable**: 640 (573–850; 6 runs) | 631 (627–636) | 0.99 | 199 ms | 126 ms |
| | 2 | 1,350 (1,264–1,358) | 648 (648–656) | 0.48 | 95.6 ms | 103 ms |

**Unstable at 1 CPU.** Java at 1 CPU is unstable on event-types and create, even after a 180 s warm-up. The first
run of 3 spread by 10.1% and 14.6%. The repeat run (which ran only those two scenarios) spread by 46% and 42%:

| Scenario | Repetitions |
|---|---|
| event-types | 1,748, 1,789, 1,612, then 1,034, 1,180, 1,577 |
| create | 702, 616, 612, then 573, 665, 850 |

The medians above are of all six. They are not a stable figure, and neither run is preferred.

**Java with the 30 s warm-up** (the earlier method; two runs of 3 each, all six values in the raw data):

| CPU | health | event-types | get-subscription | create |
|---|---|---|---|---|
| 1 | 3,011 (2,017–4,862) | 850 (666–1,031) | 1,181 (871–1,558) | 478 (419–598) |
| 2 | 11,568 (7,067–11,763) | 2,892 (1,685–3,109) | 2,775 (2,362–2,849) | 1,404 (1,034–1,440) |

At 1 CPU, every one of these spread by 37% to 94%, rising with each repetition. At 2 CPUs, the first repetition of
each run is slow and the later ones level off.

### Document-download memory (review F03)

**Method:**
- **Service:** each case uses a fresh container, 2 CPUs on cores 4,5, `--memory 2g`, warmed with three unthrottled
  downloads, then left idle for 10 s.
- **Clients:** N curl clients on cores 2,3,8,9 each download the same Material PDF at once, throttled to 2 MiB/s
  (`--limit-rate 2M`).
- **Material:** WireMock answers the content request with the blob URL. `bench-blob` serves the PDF either with a
  Content-Length ("declared") or chunked.
- **Measure:** the figure is memory above idle. "Current" is the highest `memory.current` sampled every 50 ms, and
  "peak" is `memory.peak`. Each value is the median of 3 repetitions, with the range in brackets.
- **Result:** all downloads were complete and returned 200. There were no out-of-memory kills.

| Case | Java current | Java peak | TS current | TS peak |
|---|---|---|---|---|
| 1 MiB, declared, 10 clients | 8.9 (7.6–9.7) | 8.9 (7.6–10.2) | 18.5 (18.1–18.8) | 35.5¹ |
| 10 MiB, declared, 10 clients | 178 (175–186) | 178 (176–187) | 70.3 (69.4–70.7) | 71.4 (69.8–71.9) |
| 10 MiB, declared, 25 clients | 444 (436–452) | 445 (437–452) | 94.8 (85.1–103) | 98.6 (85.6–104) |
| 10 MiB, chunked, 10 clients | 177 (160–191) | 178 (160–191) | 172 (159–210) | 191 (160–211) |
| 10 MiB, chunked, 25 clients | 439 (430–439) | 440 (431–440) | 465 (464–494) | 466 (465–494) |
| 25 MiB, declared, 10 clients | 376 (375–379) | 377 (376–380) | 66.5 (61.0–69.9) | 67.6 (61.9–70.4) |

All figures are MiB above idle. Idle after warm-up was 367–419 MiB for Java and 45–63 MiB for TS.

¹ This TS `memory.peak` was set during start-up and warm-up (81 MiB), not by the download, so the "current"
figure is the one to use.

**Java** holds every document in a `byte[]`, so it needs about 1.7–1.8× the document size per concurrent download,
declared or chunked. **TS** streams a declared document: 10 to 25 concurrent 10 MiB downloads add 70–100 MiB, and a
25 MiB document adds no more than a 10 MiB one. A chunked document is read whole first, so that the response
carries a Content-Length as Java's does, and then it costs about as much as Java (about 1.9× the document per
download).

### Sizing

- **Request** is the steady figure plus 25%. The steady figure is `memory.peak` under the HTTP scenarios at 2 CPUs.
- **Limit** is the combined peak plus 25%. The combined peak is that steady figure plus the largest download
  increase measured: 25 concurrent 10 MiB documents.

| | Steady | Worst download increase | Combined peak | Request | Limit |
|---|---|---|---|---|---|
| Java | 610 MiB | +452 MiB (10 MiB × 25, declared) | 1,062 MiB | **768 Mi** | **1,344 Mi** (1.3 Gi) |
| TS | 79 MiB | +494 MiB (10 MiB × 25, chunked) | 573 MiB | **100 Mi** | **720 Mi** |

These limits cover 25 concurrent 10 MiB downloads, or 10 concurrent 25 MiB downloads. Larger documents or more
concurrent clients need more, roughly in proportion:
- **Java:** about 1.8× the document size per download.
- **TS:** the same for chunked documents. For declared documents it is far less.

If Material always sends a Content-Length, TS's worst case is about 100 MiB, and a limit of about 230 Mi would do.
`MATERIAL_DOCUMENT_MAX_BYTES` caps a document in TS.

### What this shows

- **Footprint.** TS starts 8–14× faster and uses about a sixth of Java's memory at rest. It uses about a seventh
  at peak under HTTP load.
- **1 CPU.** With a 180 s warm-up:
  - TS leads on health (1.3×).
  - The two are level on event-types and create, where Java is unstable.
  - Java leads on the subscription read (1.25×).

  With the old 30 s warm-up, TS led on everything. TS's p99 is 1.6–8× lower in every scenario.
- **2 CPUs.** Java has 1.5–2.2× TS's throughput. Node runs the application on one thread, so TS gains almost
  nothing from the second CPU (1–3%), while Java roughly doubles. On create, Java's p99 at 2 CPUs (96 ms) is now
  slightly below TS's (103 ms); elsewhere TS's is lower.
- **Downloads.** TS streams declared downloads, so it needs far less memory than Java for them. Chunked downloads
  cost both services about the same.

### Against the earlier Mac figures (below)

- **Absolute figures:** every rate here is lower than on the Mac. For example, TS health is 7.5k here against
  24.8k, and Java's at 2 CPUs is 11.6k against 28.1k. Start-up is slower too: Java 12.5 s against 4.9 s, and TS
  1.5 s against 0.6 s. That reflects this CPU, which runs at 3.6 GHz under the `powersave` governor, against Apple
  Silicon. Compare ratios, not absolute figures.
- **1 CPU:** TS's lead is smaller here. On the Mac it led everywhere by 1.4–2.8×. Here it leads 1.3× on health, is
  level on event-types and create, and is behind on the subscription read once Java has had 180 s to warm up.
- **2 CPUs:** Java's lead is larger here: 1.5–2.2×, against 1.1–1.6× on the Mac.
- **Memory:** Java at rest is lower (303 MiB against 376), and TS's is the same (53 against 52). Peaks are similar.
- **New:** the document-download figures and the sizing are new in this run.

### Limits

- **Machine:** one machine with a desktop in use. The load check gates on outside load of 2 cores or less. Results
  stand only when the repetitions' spread is 10% or less, and the two unstable Java cases are marked.
- **Stack:** local, with latency far below Azure's. Authentication was off (`AUTH_MODE=OFF`). Queue throughput is
  not measured, because the Service Bus emulator cannot carry it.

### Reproducing

See `bench-results/2026-11-19-linux/README.md` for the exact commands and pinning.

## Earlier figures: 2026-10-27, Mac arm64 (superseded)

These are kept for comparison only. They were measured on an earlier build and do not reflect the code above.

Run on 2026-10-27 with `scripts/benchmark.sh`. The figures are in `bench-results/20261027-cpu{1,2}`.

**These figures are for an earlier build.** They were measured on the code of the first commit
(6741371), before both reviews' fixes (28 and 31 October) and the companion review's (18
November), and before the final Java fix. Changes since then are on measured paths: JSON bodies go
through a parser that keeps the text of each number, and a create writes its secret inside the
transaction (`POST /client-subscriptions`); the audit hook converts every correlation id with
Java's UUID rules (every audited request); path ids are parsed with Java's UUID rules and stored
timestamps are read as text (`GET /client-subscriptions/{id}`). The effect is probably small but
has not been measured. None of the four scenarios downloads a document, so the memory figures do
not include downloads (streamed by the port since the companion review; Java holds each one in a
`byte[]`), and should not be used alone to size a pod. The re-run on Linux, with the current TS build and the final Java fix, is above.
They compare three images on the same local stack (`stack/up.sh`: Postgres, the Service Bus
emulator, WireMock for Material and callbacks, Artemis for audit):

- **Java original**: `hrds-java:original`, built from the Java repository's `main` (c8b083f).
- **Java fixed**: `hrds-java:fixed`, the same with the pooled-client fixes from branch
  `fix/pooled-clients` ([`java-fix/pooled-clients.patch`](java-fix/pooled-clients.patch)):
  `RestTemplate` from `RestTemplateBuilder` with the JDK `HttpClient`, and Service Bus senders
  cached per queue instead of opened and closed per message. These runs used the branch as it was
  on 2026-10-27. A later review (2026-10-31) split the `RestTemplate` in three (callbacks no longer
  follow redirects, the document download has a 5-minute timeout), made the senders share one
  connection and shut them down after the processors; that version was not benchmarked again.
- **TypeScript**: `hrds-ts:latest`, this repository.

| | Java | TypeScript |
|---|---|---|
| Runtime | OpenJDK 25.0.4, Spring Boot 4.1.1 | Node 22.23.3, Fastify 5 |
| Image | `eclipse-temurin:25-jre` + fat jar, 206 MB | `node:22-alpine`, 75 MB |
| Database | JPA / Hibernate, HikariCP | Kysely, `pg` pool |
| Auth in the runs | `AUTH_MODE=OFF` (token read, signature not checked) | the same |
| Audit | on, JMS to Artemis | on, AMQP to Artemis |

Each service ran on its own with `--memory 1g` and `--cpus 1` or `--cpus 2`, with its own database.
wrk ran in a separate container limited to 3 CPUs, with 3 threads and 50 connections: 30 s warm-up,
then 30 s measured. Startup and idle memory are medians of 5 starts after one unmeasured start that
runs the migrations. Every request in every run returned 2xx, with no socket errors, and no container
was killed (`containers.log`).

### Results

#### Footprint

| | Java original | Java fixed | TS |
|---|---|---|---|
| Startup to healthy `/actuator/health`, 1 CPU | 8.39 s | 8.61 s | 0.60 s |
| Startup, 2 CPU | 4.71 s | 4.89 s | 0.61 s |
| Memory at rest | 364 MiB | 376 MiB | 52 MiB |
| Peak memory under load, 1 CPU | 559 MiB | 563 MiB | 74 MiB |
| Peak memory under load, 2 CPU | 624 MiB | 625 MiB | 73 MiB |
| Image size | 206 MB | 206 MB | 75 MB |

#### Throughput and latency

| Scenario | Impl | CPU | req/s | p50 | p90 | p99 |
|---|---|---|---|---|---|---|
| `GET /actuator/health` | Java original | 1 | 9,547 | 2.3 ms | 66.4 ms | 87.1 ms |
| | Java fixed | 1 | 8,260 | 2.8 ms | 68.1 ms | 89.8 ms |
| | TS | 1 | **24,824** | 1.9 ms | 2.1 ms | 4.4 ms |
| | Java original | 2 | **29,173** | 0.9 ms | 43.3 ms | 62.0 ms |
| | Java fixed | 2 | 28,094 | 0.9 ms | 43.2 ms | 62.2 ms |
| | TS | 2 | 25,551 | 1.9 ms | 2.1 ms | 2.3 ms |
| `GET /event-types` (DB read, 41 rows) | Java original | 1 | 2,245 | 16.8 ms | 89.2 ms | 180.3 ms |
| | Java fixed | 1 | 2,230 | 16.8 ms | 89.0 ms | 179.1 ms |
| | TS | 1 | **6,281** | 6.2 ms | 17.2 ms | 38.1 ms |
| | Java original | 2 | **7,909** | 2.7 ms | 38.4 ms | 56.2 ms |
| | Java fixed | 2 | 7,618 | 2.8 ms | 39.4 ms | 58.0 ms |
| | TS | 2 | 7,391 | 6.4 ms | 6.9 ms | 9.8 ms |
| `GET /client-subscriptions/{id}` (DB read, owner check) | Java original | 1 | 2,828 | 8.7 ms | 71.3 ms | 87.5 ms |
| | Java fixed | 1 | 2,872 | 8.6 ms | 70.9 ms | 87.5 ms |
| | TS | 1 | **4,000** | 10.2 ms | 19.4 ms | 43.6 ms |
| | Java original | 2 | **7,482** | 4.7 ms | 31.5 ms | 45.2 ms |
| | Java fixed | 2 | 7,188 | 4.9 ms | 31.9 ms | 46.3 ms |
| | TS | 2 | 4,626 | 10.3 ms | 11.3 ms | 14.1 ms |
| `POST /client-subscriptions` (DB writes, new HMAC secret) | Java original | 1 | 1,653 | 15.4 ms | 80.4 ms | 96.1 ms |
| | Java fixed | 1 | 1,670 | 15.3 ms | 80.1 ms | 95.8 ms |
| | TS | 1 | **2,278** | 18.4 ms | 27.6 ms | 51.5 ms |
| | Java original | 2 | **4,151** | 8.9 ms | 34.7 ms | 49.8 ms |
| | Java fixed | 2 | 3,968 | 9.3 ms | 36.1 ms | 51.7 ms |
| | TS | 2 | 2,611 | 18.1 ms | 19.5 ms | 22.9 ms |

Every request also sends REQUEST and RESPONSE audit messages to Artemis, in both services.

#### Queue path, low volume

`scripts/queue-flow-check.ts` posts one event at a time to `POST /notifications` and times it to the
last of the subscribers' callbacks, from WireMock's own timestamps. The path is the inbound queue,
the Material metadata call, the outbound queue and two signed HTTPS callbacks. 10 events per service,
without CPU or memory limits:

| | Java original | Java fixed | TS |
|---|---|---|---|
| Median, event to last callback | 54 ms | 60 ms | 21 ms |
| Range | 40–150 ms | 50–168 ms | 16–120 ms |

The first event is the slowest in each run (150, 168 and 120 ms) as code paths and connections warm
up. The results are in `bench-results/queue-flow/`.

A second pair, run back to back on 2026-10-28 after the review fixes, on a stack that had been up
for a day, was slower on both sides: Java original median 78 ms (60–199 ms), TS 44 ms (39–137 ms),
all 10 events matching (`rerun-java-original.json`, `rerun-ts.json`). The committed TS version
measured 41–44 ms on the same stack, so the slowdown is in the local stack (most likely the
emulator), not the changes. Absolute times here depend on the emulator; compare only runs made
together.

#### Queue throughput: not measured

The Service Bus emulator cannot carry a throughput test. Sending with the SDK directly, with no
service involved (`scripts/sb-emulator-probe.ts`), it managed 29–55 messages a second at 1, 10 and
50 concurrent senders, and stalled for about 31 s at a time (the slowest send took 31,294 ms)
at every level. Any queue load test against it measures the emulator. `scripts/benchmark.sh` has
the scenarios (`QUEUE_LOAD=true`: a drain test and `POST /notifications` under wrk) for a run
against a real Service Bus namespace.

### What this shows

- **Footprint.** TS starts in 0.6 s against 4.7–8.6 s for Java, and uses a seventh of the memory at
  rest and an eighth under load. Java's startup halves with a second CPU; TS's does not change,
  because it spends little of it computing.
- **One CPU.** TS is ahead in every scenario: 2.6 times Java's rate on `/actuator/health`, 2.8 times
  on `/event-types`, 1.4 times on the subscription read and create.
- **Two CPUs.** Java is ahead on throughput: about 1.1 times TS's rate on health and `/event-types`,
  1.6 times on the subscription read and create. Java gains 2.5–3.5 times from the second CPU; TS
  gains 3–18%, because Node runs the application on one thread. The second CPU only helps it with
  garbage collection, I/O and TLS. Running two Node processes (cluster mode, or two replicas) would
  use it, but was not tested.
- **Tail latency.** TS's p99 is 2–20 times lower than Java's in every case, including the ones where
  Java is faster. Java's p50 is low but its p90 is 30–90 ms. That pattern fits the container's CPU
  quota running out within the 100 ms scheduling period with Java's many threads busy, then the
  whole process waiting; this was not investigated further.
- **The Java fixes** change only outbound calls (Material, callbacks, Service Bus), so the HTTP
  scenarios are the same within noise. They cost about 0.2 s of startup and 11 MiB at rest. The
  queue path is 6 ms slower at the median, within the spread of 10 samples. Their benefit is under
  load (no port exhaustion, no sender per message), which the emulator cannot show.

### 512 MiB is not enough for Java

The first run used `--memory 512m`, the limit used for the small comparison. The Java original
container stopped during the `/event-types` load at both 1 and 2 CPUs: memory reached 511.6 MiB, after
which wrk could no longer resolve the container (`unable to resolve bench-app:4550`) and recorded
4,049 socket errors at 1 CPU. Run again by hand it survived at 508 of 512 MiB. With 1 GiB, Java peaked
at 559–625 MiB, so it needs more than 512 MiB under this load, while TS stays under 75 MiB.

The first run is kept in `bench-results/failed-512m/`. The script now records each container's end
state, including any out-of-memory kill, in `containers.log`.

### Limits

- One machine (Mac arm64, Colima with 8 CPUs, the amd64 Service Bus emulator under Rosetta), one
  run per configuration. Differences of under 10% between runs are noise.
- The stack runs locally, so database and network latency are far lower than in Azure. With real
  latency both services would wait more and compute less, and the gap would narrow.
- Authentication is off, so JWT verification against Entra keys is not measured.
- Queue throughput needs a real Service Bus namespace (above).
- Neither service has had its JVM, pool or Node settings tuned; both use their defaults.

### Reproducing

```sh
stack/up.sh
docker rm -f hrds-java hrds-ts   # the benchmark starts each image alone; they share the emulator's queues
docker build -t hrds-ts . && docker build -t bench-wrk scripts/wrk
# hrds-java:original from the Java repo's main; hrds-java:fixed from fix/pooled-clients
CPUS=1 scripts/benchmark.sh
CPUS=2 scripts/benchmark.sh
SERVICE_URL=http://localhost:4552 SERVICE_DB=appdb_ts OUT=bench-results/queue-flow/ts.json npx tsx scripts/queue-flow-check.ts
```
