# 2026-11-19, Linux: throughput, start-up, memory and document-download memory

Summarised in [BENCHMARKS.md](../../BENCHMARKS.md). These runs replace the stopped 2026-11-18 run, which was taken at
f0857b0 (`../superseded-2026-11-18-6e5f6c5/`, not to be used).

## Machine

- Linux amd64 workstation (6 cores, 12 threads; core N's sibling is N+6), 62 GiB, Linux 7.0.0-43, Docker 29.1.3,
  cgroup v2, CPU governor `powersave`.
- A desktop in use during the runs. Other containers up: the stack (`hrds-*`), the
  idle CaseMan stack (`caseman-oracle`, `caseman-wiremock`) and an unrelated `unrelated-db` (not touched).

## Pinning

| What | CPUs (`--cpuset-cpus`) | Limit |
|---|---|---|
| Service under test, 1 CPU | 4 (sibling 10 left idle) | `--cpus 1 --memory 1g` (doc memory: 2 CPUs, 2g) |
| Service under test, 2 CPUs | 4,5 (siblings 10,11 left idle) | `--cpus 2 --memory 1g` |
| wrk, and the curl clients of the doc-memory test | 2,3,8,9 | `--cpus 3` (wrk) |
| `hrds-db`, `hrds-artemis`, `hrds-wiremock`, `bench-blob` | 1,7 | — |
| `hrds-servicebus`, `hrds-sqledge`, `caseman-*` | 0,6 | — |

A probe with Java at 2 CPUs (200% CPU) had Postgres and Artemis at about 50% each, so the service, not the stack,
is the bottleneck.

## Code and images

| | Commit | Image |
|---|---|---|
| TS | b60532f (`companion-review-fixes`) | `hrds-ts:latest`, `sha256:ddc8f599f6e0…`, Node 22.23.5. A build from `git archive b60532f` gives the same image ID. |
| Java fixed | c8b083f + `java-fix/pooled-clients.patch` (branch `fix/pooled-clients`, b55ecc9) | `hrds-java:fixed`, `sha256:b4c8ef30acc5…`, OpenJDK 25 |

## Commands

```sh
R=bench-results/2026-11-19-linux
IM="java-fixed:hrds-java:fixed ts:hrds-ts:latest"
CPUS=1 APP_CPUSET=4   WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
# Java with a 180 s warm-up (JIT)
CPUS=1 APP_CPUSET=4   ... WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 ... WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
# Repeats (see below)
CPUS=1 APP_CPUSET=4   ... ONLY="health event-types get-subscription create" IMPLS=java-fixed:… OUT=$R/cpu1-java-repeat
CPUS=2 APP_CPUSET=4,5 ... ONLY="health event-types get-subscription create" IMPLS=java-fixed:… OUT=$R/cpu2-java-repeat
CPUS=1 APP_CPUSET=4   ... WARMUP=180 ONLY="event-types create" IMPLS=java-fixed:… OUT=$R/cpu1-java-warmup180-repeat

# Document-download memory: bench-blob serves the PDFs (scripts/doc-memory/mkpdf.py 1|10|25 doc-Nm.pdf; docmem.py
# checks the byte sizes 1042957, 10434549 and 26092762 of the files used here)
docker run -d --name bench-blob --network hrds --cpuset-cpus 1,7 -v <pdf dir>:/pdf:ro \
  -v $PWD/scripts/doc-memory/blob-server.mjs:/srv.mjs:ro --entrypoint node hrds-ts:latest /srv.mjs
scripts/doc-memory/register-stubs.sh
for e in java-fixed:hrds-java:fixed ts:hrds-ts:latest; do
  scripts/doc-memory/docmem.py $R/doc-memory ${e%%:*} ${e#*:} --cpus 2 --cpuset 4,5 --client-cpuset 2,3,8,9 --mem 2g \
    --modes declared,chunked --sizes 10 --conc 10,25 --reps 3 --rate 2M
  scripts/doc-memory/docmem.py $R/doc-memory ${e%%:*} ${e#*:} --cpus 2 --cpuset 4,5 --client-cpuset 2,3,8,9 --mem 2g \
    --modes declared --sizes 1,25 --conc 10 --reps 3 --rate 2M
done
```

Defaults otherwise: 30 s warm-up, 30 s measured, 50 connections, 3 wrk threads; 5 measured starts after one
unmeasured start (migrations). Each scenario has one warm-up and then 3 measured repetitions (`LOAD_RUNS=3`) on the
same container.

## Load record

`scripts/loadcheck.py` ran before the start-ups and before every scenario and doc-memory case (`precheck.log` in
each directory). It records `uptime` and the top 5 processes outside the benchmark, by CPU over 10 s, and the
"outside load": CPU cores used by processes outside the benchmark's containers (and, from the repeat runs on,
outside Docker's own daemons, which relay the containers' logs). It waits up to 5 minutes if that is above 2 and
skips the scenario if it stays there. It also sampled the outside load during every measured run.

- **Nothing was skipped.** Outside load before scenarios: 0.64–1.91; during runs: 0.57–1.93, except below.
- The 1-minute load average was 1.1–26 at the checks. It is dominated by the benchmark itself (wrk, the service's
  threads, Postgres); the outside load is the figure the gate uses.
- Top outside processes throughout: desktop applications.
- `cpu2-java-warmup180`, create r1–r3: logged LOADED at 2.18, 2.06 and 2.45. Of that, 0.9–1.0 was `dockerd` and
  `containerd-shim` relaying Java's log output under create load; without them it was 1.1–1.6. The runs are kept,
  and from then on loadcheck counts Docker's daemons as the benchmark's.

## Database reset (changed during this run)

`reset_state` used `delete from client_hmac; delete from client_events; delete from client; delete from
document_mapping`. After a create scenario each table holds about 146,000 rows, and that DELETE ran for over
12 minutes at 100% CPU (after `cpu1-java-warmup180`). It was cancelled, and `reset_state` (and `docmem.py`) now
use `truncate client_hmac, client_events, client, document_mapping restart identity cascade` followed by
`vacuum analyze` on the same tables; `event_type` and `flyway_schema_history` are untouched. The DELETE at the end of
`cpu2-java-warmup180` was also cancelled. No measured run was affected: the script drops and recreates each
service's database before its start-ups, and the slow DELETE only ever ran after an implementation's last scenario,
on a database dropped next.

## Repeats

A scenario whose 3 repetitions spread by more than 10% ((max − min) / median) was repeated.

| Run | Spread | Repeated as | Result |
|---|---|---|---|
| `cpu1` Java, all 4 scenarios | 38–85% | `cpu1-java-repeat` | Same pattern, 28–85%: each repetition faster than the last (JIT still compiling after a 30 s warm-up). Unstable; all 6 values reported. |
| `cpu2` Java, all 4 scenarios | 15–44% | `cpu2-java-repeat` | get-subscription 3.4% (stable); health 39%, event-types 45%, create 18.5%: the first repetition is slow, the next two level. |
| `cpu1-java-warmup180` event-types, create | 10.1%, 14.6% | `cpu1-java-warmup180-repeat` | Worse: 46% and 42%. Unstable at 1 CPU even after 180 s; all 6 values reported. The repeat ran only those two scenarios, so it had less JIT warm-up from earlier scenarios than the original. |
| TS, all | ≤ 2.8% | — | — |

## Files

- `cpu*/`: `startup.csv`, `load.csv` (one row per repetition), wrk JSON, memory samples, `containers.log`,
  `precheck.log`.
- `doc-memory/`: `docmem.csv` (one row per case and repetition), memory samples per case, `precheck.log`.
- `*-console.log`: console output; `delete-cancel.log`: the cancelled DELETE.
