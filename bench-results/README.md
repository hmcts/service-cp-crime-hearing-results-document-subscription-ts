# Benchmark results

Raw output of `scripts/benchmark.sh` and `scripts/queue-flow-check.ts`, summarised in
[BENCHMARKS.md](../BENCHMARKS.md). The runs below are from 2026-10-27, on the code of the
first commit (6741371), on an arm64 Mac: they predate both reviews and the companion review (see
BENCHMARKS.md).

| Directory | What |
|---|---|
| `20261027-cpu1`, `20261027-cpu2` | The reported run: Java original, Java fixed and TS, `--memory 1g`, 1 and 2 CPUs |
| `20261027-cpu1.log`, `20261027-cpu2.log` | Console output of those runs |
| `queue-flow/` | 10 events per service through the queues to signed callbacks (`java-original`, `java-fixed`, `ts`); `rerun-java-original` and `rerun-ts`, a second pair after the review fixes |
| `failed-512m/` | The first run, at `--memory 512m`, where the Java original container stopped under `/event-types` load |

In each run directory:

- `startup.csv`: time from `docker run` to a healthy `/actuator/health`, and memory at rest, per start.
- `load.csv`: requests a second, p50/p90/p99 latency, non-2xx responses, socket errors and peak
  memory, per scenario.
- `containers.log`: how each container ended (status, out-of-memory kill, exit code).
- `<impl>-<scenario>.json`: wrk's summary; `<impl>-<scenario>-mem.txt`: memory samples during the run.
- `drain.csv`: empty unless `QUEUE_LOAD=true` (queue throughput needs a real Service Bus namespace).
