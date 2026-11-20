# 2026-11-20: the idiomatic variant against the parity port and Java

Summarised in [IDIOMATIC.md](../../IDIOMATIC.md). Same machine, scripts, pinning and settings as
[`../2026-11-19-linux`](../2026-11-19-linux/README.md); what differs is listed under "Method".

## Code and images

| | Commit | Image |
|---|---|---|
| Idiomatic TS | `idiomatic` at 1605925 (later commits change only scripts, results and documents) | `hrds-ts:idiomatic`, `sha256:6d9410100e48…`, Node 22 |
| Parity TS (control) | 981da15 (`companion-review-fixes`) | `hrds-ts:latest`, `sha256:ddc8f599f6e0…` (the 2026-11-19 image) |
| Java fixed | c8b083f + `java-fix/pooled-clients.patch` | `hrds-java:fixed`, `sha256:b4c8ef30acc5…` (the 2026-11-19 image) |
| Java original (parity check only) | c8b083f | `hrds-java:original`, `sha256:f829e6a8bc61…` |

## Method

`run.sh` pins the stack as on
2026-11-19 (`hrds-db`, `hrds-artemis`, `hrds-wiremock` on 1,7; `hrds-servicebus`, `hrds-sqledge` on
0,6; before the run Artemis and WireMock were on 0,6 and were put back there afterwards). Then, with `scripts/benchmark.sh`:

```sh
R=bench-results/2026-11-20-idiomatic
IM="ts-idiomatic:hrds-ts:idiomatic ts-parity:hrds-ts:latest"
CPUS=1 APP_CPUSET=4   WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
# repeat (spread above 10%)
CPUS=1 APP_CPUSET=4 ... ONLY=create IMPLS="$IM" OUT=$R/cpu1-create-repeat scripts/benchmark.sh
# Java again in this session (see "Control"), 180 s warm-up as on 2026-11-19
CPUS=1 APP_CPUSET=4   ... WARMUP=180 IMPLS=java-fixed:hrds-java:fixed OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
CPUS=2 APP_CPUSET=4,5 ... WARMUP=180 IMPLS=java-fixed:hrds-java:fixed OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
```

Defaults otherwise: 30 s warm-up (TS), 30 s measured, 50 connections, 3 wrk threads, 5 measured
start-ups after one unmeasured one, 3 measured repetitions per scenario on the same container,
TRUNCATE reset between implementations. `summarise.py` gives the medians, ranges and spread.

### The load check, changed during this run

The first attempt (`superseded-first-attempt/`, not to be used) ran while short bursts of outside load (seconds to a minute each, up to 9 cores, on the
service's cores 4, 5, 10 and 11) shared the machine. `loadcheck.py`
reported the outside load as 0.2–1.0 throughout, because it samples per-process CPU time at the start
and end of its window and so never sees a process that starts and exits inside it. The idiomatic
image's repetitions spread by 13–37% and the parity control's by up to 31%. The run was stopped,
`loadcheck.py` now also measures the CPU time of the desktop session's cgroup (`user.slice`) over the
window and gates on the larger figure (8a312df), and everything was run again. In the second attempt
the gate held the first start-ups back for about 1.5 minutes until the encodes paused (`busy,
waiting` in `cpu1/precheck.log`); nothing was skipped and no measured run was LOADED (outside load during runs 0.1–0.6).

### Control

The parity port measured in this session against its 2026-11-19 figures (medians):

| | 1 CPU 2026-11-19 | 1 CPU today | | 2 CPUs 2026-11-19 | 2 CPUs today | |
|---|---|---|---|---|---|---|
| start-up | 1.66 s | 1.67 s | +1% | 1.53 s | 1.51 s | −1% |
| health | 7,477 | 7,906 | +5.7% | 7,573 | 7,886 | +4.1% |
| event-types | 1,710 | 1,769 | +3.5% | 1,755 | 1,846 | +5.2% |
| get-subscription | 1,218 | 1,252 | +2.8% | 1,242 | 1,324 | +6.6% |
| create | 631 | 663 (6 runs) | +5.1% | 648 | 685 | +5.7% |

Five of the eight are above 5%, all in the same direction: the machine ran 3–7% faster than on
2026-11-19 (it had been rebooted; more desktop applications were open on 2026-11-19). Java
was therefore measured again in this session, and the tables in IDIOMATIC.md use today's Java. Java
also moved: at 1 CPU it was stable this time (spread ≤ 3%, against 10–46% on 2026-11-19).

<!-- RESULTS -->

## Files

- `cpu1/`, `cpu2/`, `cpu1-create-repeat/`, `cpu*-java-warmup180/`: `startup.csv`, `load.csv`, wrk
  JSON, memory samples, `containers.log`, `precheck.log`.
- `doc-memory/`: `docmem.csv`, memory samples per case, `precheck.log`.
- `parity-check.log`, `accept-probe.log`, `queue-flow-*.json|log`, `coverage.log`: the checks in
  IDIOMATIC.md.
- `*-console.log`, `run.sh`, `summarise.py`.
