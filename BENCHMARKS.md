# Java vs TypeScript benchmarks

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
`byte[]`), and should not be used alone to size a pod. A re-run of the four scenarios on Linux,
with the current TS build and the final Java fix, is pending.
They compare three images on the same local stack (`stack/up.sh`: Postgres, the Service Bus
emulator, WireMock for Material and callbacks, Artemis for audit):

- **Java original**: `hrds-java:original`, built from `main` (c8b083f).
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

## Results

### Footprint

| | Java original | Java fixed | TS |
|---|---|---|---|
| Startup to healthy `/actuator/health`, 1 CPU | 8.39 s | 8.61 s | 0.60 s |
| Startup, 2 CPU | 4.71 s | 4.89 s | 0.61 s |
| Memory at rest | 364 MiB | 376 MiB | 52 MiB |
| Peak memory under load, 1 CPU | 559 MiB | 563 MiB | 74 MiB |
| Peak memory under load, 2 CPU | 624 MiB | 625 MiB | 73 MiB |
| Image size | 206 MB | 206 MB | 75 MB |

### Throughput and latency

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

### Queue path, low volume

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

### Queue throughput: not measured

The Service Bus emulator cannot carry a throughput test. Sending with the SDK directly, with no
service involved (`scripts/sb-emulator-probe.ts`), it managed 29–55 messages a second at 1, 10 and
50 concurrent senders, and stalled for about 31 s at a time (the slowest send took 31,294 ms)
at every level. Any queue load test against it measures the emulator. `scripts/benchmark.sh` has
the scenarios (`QUEUE_LOAD=true`: a drain test and `POST /notifications` under wrk) for a run
against a real Service Bus namespace.

## What this shows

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

## 512 MiB is not enough for Java

The first run used `--memory 512m`, the limit used for the small comparison. The Java original
container stopped during the `/event-types` load at both 1 and 2 CPUs: memory reached 511.6 MiB, after
which wrk could no longer resolve the container (`unable to resolve bench-app:4550`) and recorded
4,049 socket errors at 1 CPU. Run again by hand it survived at 508 of 512 MiB. With 1 GiB, Java peaked
at 559–625 MiB, so it needs more than 512 MiB under this load, while TS stays under 75 MiB.

The first run is kept in `bench-results/failed-512m/`. The script now records each container's end
state, including any out-of-memory kill, in `containers.log`.

## Limits

- One machine (Mac arm64, Colima with 8 CPUs, the amd64 Service Bus emulator under Rosetta), one
  run per configuration. Differences of under 10% between runs are noise.
- The stack runs locally, so database and network latency are far lower than in Azure. With real
  latency both services would wait more and compute less, and the gap would narrow.
- Authentication is off, so JWT verification against Entra keys is not measured.
- Queue throughput needs a real Service Bus namespace (above).
- Neither service has had its JVM, pool or Node settings tuned; both use their defaults.

## Reproducing

```sh
stack/up.sh
docker rm -f hrds-java hrds-ts   # the benchmark starts each image alone; they share the emulator's queues
docker build -t hrds-ts . && docker build -t bench-wrk scripts/wrk
# hrds-java:original from the Java repo's main; hrds-java:fixed from fix/pooled-clients
CPUS=1 scripts/benchmark.sh
CPUS=2 scripts/benchmark.sh
SERVICE_URL=http://localhost:4552 SERVICE_DB=appdb_ts OUT=bench-results/queue-flow/ts.json npx tsx scripts/queue-flow-check.ts
```
