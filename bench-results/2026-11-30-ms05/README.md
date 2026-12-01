# 30 November – 1 December 2026: Java, TS without the MS05 review, TS with it

One same-session comparison of three images, by the method of [`2026-11-19-linux`](../2026-11-19-linux/README.md)
(same machine, pinning, harness, repetitions and doc-memory test), following [BENCHMARKS.md](../../BENCHMARKS.md)
"MS05 review branch". `run.sh` is the session as run.

| Label | Image | Code |
|---|---|---|
| `java-fixed` | `hrds-java:fixed` (`sha256:b4c8ef30acc5…`), OpenJDK 25 | c8b083f + `java-fix/pooled-clients.patch` |
| `ts` (without the review) | `hrds-ts:latest` (`sha256:ddc8f599f6e0…`), Node 22.23.5 | 981da15 (`main` / `companion-review-fixes`) |
| `ts-ms05` (with the review) | `hrds-ts:ms05` (`sha256:5128e97c9aba…`) | `ms05-review` (see [MS05-REVIEW.md](../../MS05-REVIEW.md)) |

## Method

- Linux amd64 workstation (6 cores / 12 threads), Linux 7.0.0-43, Docker 29.1.3, cgroup v2, governor `powersave`; desktop in use; `caseman-oracle` and `unrelated-db` idle.
- Service on core 4 (`--cpus 1`) or 4,5 (`--cpus 2`), `--memory 1g`; wrk on 2,3,8,9; `hrds-db`, `hrds-artemis`,
  `hrds-wiremock`, `bench-blob` on 1,7; `hrds-servicebus` on 0,6. **`hrds-sqledge` unpinned** (below).
- 5 timed starts per image after one unmeasured start (migrations); per scenario one 30 s warm-up and 3 measured 30 s
  runs; Java also with a 180 s warm-up. Memory from the container's cgroup (`memory.current` less `inactive_file`,
  and `memory.peak`).
- Load gate `scripts/loadcheck.py` at the `8a312df` version (also counts user.slice CPU), brought onto `ms05-review`
  in `4019e08`; before the start-ups, each scenario and each doc-memory case, and during each measured run.
- Doc memory: `scripts/doc-memory/docmem.py`, 2 CPUs on 4,5, `--memory 2g`, 10 MiB PDF (`bench-pdfs/doc-10m.pdf`,
  10,434,549 bytes) declared and chunked, 10 and 25 concurrent clients on 2,3,8,9 at 2 MiB/s, 3 repetitions, for
  **all three** images (BENCHMARKS.md lists only `ts-ms05`; the other two were added for a same-session comparison).

## Invalidated, aborted and repeated

- **First attempt aborted (00:34 UTC), no data kept.** `hrds-sqledge` (SQL Server) crashed with a core dump twice,
  each time within ~90 s of being re-pinned with `docker update --cpuset-cpus 0,6`; the emulator then failed
  ("Waiting for cache refresh timed out") and the harness's queue purge aborted the run before any measurement. The
  emulator pair was restarted with SQL Edge left unpinned (idle at ~1.4% CPU during the session); its console is
  `console-aborted-sqledge.log`. A fresh emulator also has no queues until a service creates them, which the
  harness's first purge needs: `stack/run-ts.sh` was run once and removed before the session (`run.sh` header).
- **Load gate:** nothing skipped, no measured run LOADED. Outside load before scenarios 0.16–0.63, during runs ≤ 0.6.
- **Repeat (spread > 10%):** Java 1 CPU, 180 s warm-up, event-types: 1,250 / 1,586 / 1,956 (44.5%). Repeated as
  `cpu1-java-warmup180-repeat`: 1,234 / 1,593 / 1,901, the same rising pattern. **Unstable**, as on 19 November; the
  figure below is the median of all six. Every other Java 180 s scenario spread ≤ 7.5%.
- Java with the 30 s warm-up spread 29–88% at 1 CPU and 5–81% at 2 CPUs (create at 2 CPUs: 273, 1,457, 1,458), so
  the headline Java figures are the 180 s ones, as in BENCHMARKS.md. All TS scenarios spread ≤ 5.6%.

## Summary

req/s: median of 3 runs (min–max); p99: median of the runs' p99.

### Throughput and latency

| Scenario | CPU | Java (180 s warm-up) | TS without review | TS with review | With vs without |
|---|---|---|---|---|---|
| `GET /actuator/health` | 1 | 6,378 (6,361–6,416), p99 60.0 ms | 7,758 (7,755–7,794), p99 8.0 ms | 7,813 (7,786–7,939), p99 8.5 ms | **+0.7%** |
| | 2 | 12,565 (12,312–12,661), p99 26.8 ms | 7,775 (7,735–7,900), p99 13.2 ms | 7,677 (7,548–7,980), p99 12.7 ms | **−1.3%** |
| `GET /event-types` | 1 | **unstable**: 1,590 (1,234–1,956; 6 runs), p99 224 ms | 1,778 (1,739–1,796), p99 74.3 ms | 1,946 (1,928–1,979), p99 70.3 ms | **+9.4%** |
| | 2 | 3,224 (3,191–3,432), p99 99.2 ms | 1,856 (1,854–1,884), p99 44.5 ms | 2,023 (1,990–2,050), p99 42.2 ms | **+9.0%** |
| `GET /client-subscriptions/{id}` | 1 | 1,748 (1,738–1,749), p99 194 ms | 1,265 (1,252–1,265), p99 86.2 ms | 1,465 (1,458–1,470), p99 80.2 ms | **+15.8%** |
| | 2 | 3,168 (3,148–3,168), p99 90.5 ms | 1,312 (1,309–1,325), p99 61.1 ms | 1,498 (1,481–1,517), p99 52.5 ms | **+14.2%** |
| `POST /client-subscriptions` | 1 | 935 (928–941), p99 139 ms | 667 (665–675), p99 128 ms | 702 (699–706), p99 120 ms | **+5.2%** |
| | 2 | 1,507 (1,500–1,514), p99 96.1 ms | 687 (681–695), p99 98.9 ms | 727 (719–730), p99 91.4 ms | **+5.8%** |

Java with the 30 s warm-up (unstable, for reference): 1 CPU 3,475 / 868 / 1,396 / 521; 2 CPUs 12,341 / 2,985 /
3,074 / 1,457 (health / event-types / get-subscription / create). No non-2xx and no socket errors in any run.

### Start-up and memory

| | CPU | Java | TS without review | TS with review | With vs without |
|---|---|---|---|---|---|
| Start-up to first healthy response (median of 5) | 1 | 21.7 s (21.2–21.7) | 1,670 ms (1,537–1,804) | 1,529 ms (1,499–1,709) | −8.4% |
| | 2 | 12.3 s (11.8–12.4) | 1,554 ms (1,357–1,598) | 1,523 ms (1,407–1,573) | −2.0% |
| Memory at rest, 5 s after healthy (median of 5) | 1 | 308 MiB | 52.8 MiB | 52.9 MiB | +0.2% |
| | 2 | 313 MiB | 53.5 MiB | 53.2 MiB | −0.6% |
| Peak under HTTP load, `memory.peak` (30 s warm-up run) | 1 | 473 MiB | 76.7 MiB | 75.3 MiB | −1.8% |
| | 2 | 517 MiB | 78.7 MiB | 79.3 MiB | +0.8% |

With the 180 s warm-up Java's peak was 498 MiB (1 CPU) and 621 MiB (2 CPUs); start-up 21.7 s / 12.0 s and rest
307 / 301 MiB, as above.

### Document-download memory (2 CPUs, 10 MiB document, memory above idle, median of 3 (min–max))

| Mode, clients | Java: delta `memory.peak` | TS without review | TS with review | With vs without |
|---|---|---|---|---|
| idle (before the downloads) | 388–400 MiB | 45–46 MiB | 45–46 MiB | 0 |
| declared, 10 | 175 (174–176) MiB | 61 (42–70) MiB | 70 (68–72) MiB | +9 MiB, within the without-review range |
| declared, 25 | 438 (438–450) MiB | 101 (94–105) MiB | 107 (86–115) MiB | +6 MiB, ranges overlap |
| chunked, 10 | 168 (167–174) MiB | 180 (177–182) MiB | 183 (156–196) MiB | +3 MiB, ranges overlap |
| chunked, 25 | 432 (427–435) MiB | 452 (412–464) MiB | 468 (464–473) MiB | +16 MiB (+3.5%) |

All 630 downloads completed with 200 and the full byte count; no OOM kills. Download times were the same for all
(median 4.95 s, the 2 MiB/s throttle).

### What the review changed

- **Throughput on the database-backed endpoints is higher with the review**: get-subscription +15.8% / +14.2%,
  event-types +9.4% / +9.0%, create +5.2% / +5.8% (1 / 2 CPUs), each well beyond the runs' spreads (≤ 3.2%), with
  p99 5–14% lower. `/health` is unchanged (+0.7% / −1.3%, within spread). This run does not attribute the gain to a
  particular change; MS05-REVIEW.md lists them (error bodies, audit order, UUID/timestamp parsing, inbound id).
- Start-up 2–8% faster; memory at rest and at peak unchanged (±2%); document-download memory unchanged within noise
  (the with-review figures are 3–16 MiB higher, inside or next to the without-review ranges).
- **Java vs TS:** the review narrows the gap but does not change its direction. At 1 CPU TS with the review is
  ahead on health (1.22×) and event-types (1.22× the unstable Java median) and behind on get-subscription (0.84×)
  and create (0.75×); at 2 CPUs Java leads on every scenario (TS 0.47–0.63×), since Node uses one core. TS starts
  14× (1 CPU) / 8× (2 CPUs) faster and uses 5.8× less memory at rest and 6–8× less at peak.

## Files

- `cpu1/`, `cpu2/`: all three images. `cpu{1,2}-java-warmup180/`: Java, 180 s warm-up.
  `cpu1-java-warmup180-repeat/`: the event-types repeat. Each has `startup.csv`, `load.csv` (one row per
  repetition), wrk JSON, memory samples, `precheck.log`, `containers.log` (no OOM kills).
- `doc-memory/`: `docmem.csv` (36 rows: 3 images × 2 modes × 2 concurrencies × 3 repetitions), samples, logs,
  `precheck.log`.
- `console.log` (session), `repeat-console.log`, `console-aborted-sqledge.log` (the aborted first attempt);
  `run.sh`; `summarise.py` (medians and ranges from `load.csv`/`startup.csv`); `session-start.txt`.
