# 2–3 December 2026: final session — Java, TS parity, TS main

The final same-session comparison of three images for the hearing-results document subscription service, by the
method of [`2026-11-30-ms05`](../2026-11-30-ms05/README.md) (same machine, pinning, harness, repetitions and
doc-memory test), as the medium phase of the final COE02 session.

**The final tables are the post-restart session of 3 December, 11:20–12:58 UTC** ("Final figures" below), in which
Java, TS parity and TS main (with the stub secret-store fix) were measured in one window on one kernel. Everything
measured before then is kept under "Superseded: before the restart", with the reason.

| Label | Image | Code |
|---|---|---|
| `java-fixed` (Java) | `hrds-java:fixed` (`sha256:b4c8ef30acc5…`), OpenJDK 25 | c8b083f + `java-fix/pooled-clients.patch` |
| `ts` (TS parity) | `hrds-ts:latest` (`sha256:ddc8f599f6e0…`), Node 22.23.5 | branch `parity`, 2bdf021 (service code 981da15): the like-for-like port |
| `ts-main` (TS main, final) | `hrds-ts:fix-create-leak` (`sha256:bc914992d07f…`, built 3 Dec 11:20 UTC), Node 22.23.5 | `main`, 0fe010b: every code review applied (see [REVIEW-DEC02.md](../../REVIEW-DEC02.md), [IDIOMATIC.md](../../IDIOMATIC.md)) and the stub secret store bounded (below) |
| `ts-main` (TS main, before the fix) | `hrds-ts:review-dec02` (`sha256:70619bb48c71…`), Node 22.23.5 | `main`, 5b421f4: the same without the stub fix. Used in the superseded sets, the first create soak and doc-memory |

TS parity is the same image as `ts` in the 30 November session. TS parity and TS main are reported separately
throughout; neither stands in for the other. 0fe010b changes only `src/platform/secrets/secret-store.ts` (the
in-memory store used when `AZURE_VAULT_ENABLED=false`) and a unit test against 5b421f4; 3df9ea8 adds the note in
REVIEW-DEC02.md.

## Sessions

| UTC | Script | Sets | Kernel | Used for |
|---|---|---|---|---|
| 2 Dec 17:38–20:23 | `run.sh` (medium block; `console.log`) | `cpu1`, `cpu2`, `cpu{1,2}-java-warmup180`, `doc-memory` | 7.0.0-43 | `doc-memory` only (below); the rest superseded |
| 3 Dec 04:10–04:48 | `rerun.sh` (`rerun-console.log`) | `cpu1-rerun` (all three), `cpu2-rerun` (Java get-subscription) | 7.0.0-43 | superseded |
| 3 Dec 05:24–05:58 | `rerun-ts.sh` (`rerun-ts-console.log`) | `cpu2-ts-rerun` (both TS builds), `create-soak` (both TS builds, 10 × 30 s create) | 7.0.0-43 | the create-soak finding; otherwise superseded |
| — | host restarted with a kernel update | | 7.0.0-43 → 7.0.0-44 | |
| 3 Dec 11:20–12:09 | `rerun-fix.sh` (`rerun-fix-console.log`) | `create-soak-fix`, `cpu1-ts-fix`, `cpu2-ts-fix` (TS parity and fixed TS main together) | 7.0.0-44 | **final** |
| 3 Dec 12:10–12:58 | `rerun-java.sh` (`rerun-java-console.log`) | `cpu1-java-warmup180-fix`, `cpu2-java-warmup180-fix` (Java, 180 s warm-up) | 7.0.0-44 | **final** |

## Method

- Linux amd64 workstation (6 cores / 12 threads), Docker 29.1.3, cgroup v2; desktop in use. Linux 7.0.0-43 until the restart,
  7.0.0-44 after it.
- Service on core 4 (`--cpus 1`) or 4,5 (`--cpus 2`), `--memory 1g`; wrk on 2,3,8,9; `hrds-db`, `hrds-artemis`,
  `hrds-wiremock`, `bench-blob` on 1,7; `hrds-servicebus` on 0,6; `hrds-sqledge` unpinned (re-pinning it breaks
  SQL Server, see the 30 November README).
- `RUNS=5` timed starts per image after one unmeasured start (migrations); per scenario one 30 s warm-up and
  `LOAD_RUNS=3` measured 30 s runs; Java also with a 180 s warm-up (`WARMUP=180`), which gives its headline
  figures. Scenarios in order: health, event-types, get-subscription, create, on one container per image. Memory from
  the container's cgroup (`memory.current` less `inactive_file`, and `memory.peak`, which covers the container's life).
- Load gate `scripts/loadcheck.py` (limit 2.0 cores of outside load) before the start-ups, each scenario and each
  doc-memory case, and during each measured run; a busy gate waits up to 300 s, then skips (`skipped.txt`); a
  measured run above the limit is marked LOADED in `precheck.log` and not used.
- Doc memory: `scripts/doc-memory/docmem.py`, 2 CPUs on 4,5, `--memory 2g`, 10 MiB PDF declared and chunked, 10
  and 25 concurrent clients on 2,3,8,9 at 2 MiB/s, 3 repetitions, all three images.
- Create soak: `LOAD_RUNS=10 RUNS=1 ONLY=create`, 1 CPU on core 4, ten measured 30 s create runs after the one 30 s
  warm-up, on one container.

## Final figures (3 December, 11:20–12:58 UTC, after the restart)

req/s: median of 3 runs (min–max, spread = (max−min)/median); p50, p99: medians of the runs'. Memory: highest
`memory.current` less `inactive_file` sampled during the scenario's runs, MiB. From `summarise.py cpu1-ts-fix
cpu1-java-warmup180-fix` and `summarise.py --drop-loaded cpu2-ts-fix cpu2-java-warmup180-fix`.

Load gate: nothing skipped. Outside load 0.24–1.70 cores during the measured runs, all under the limit except
**Java get-subscription r2 at 2 CPUs (2.25, LOADED)**, which is left out: that cell is the median of r1 and r3 (3,080
and 3,012; r2 was 2,626). Before three scenarios the gate waited for outside load to clear (TS parity start-up and
health at 1 CPU, 40 s each; Java health at 1 CPU, 80 s), then passed. No non-2xx responses, no socket errors, no OOM
kills, no container exits (`containers.log`).

### 1 CPU (`cpu1-ts-fix`, `cpu1-java-warmup180-fix`)

| Scenario | Java (180 s warm-up) | TS parity | TS main | Main vs parity |
|---|---|---|---|---|
| `GET /actuator/health` | 5,358 (5,347–5,656; 5.8%), p50 6.93, p99 65.4 ms, 374 MiB | 7,516 (7,442–7,611; 2.2%), p50 6.12, p99 10.8 ms, 64 MiB | 7,512 (7,417–7,826; 5.4%), p50 6.13, p99 10.2 ms, 69 MiB | −0.1% |
| `GET /event-types` | 1,709 (1,650–1,821; 10.0%), p50 13.60, p99 208 ms, 463 MiB | 1,522 (1,515–1,530; 1.0%), p50 27.98, p99 80.5 ms, 73 MiB | 1,917 (1,829–1,981; 7.9%), p50 22.36, p99 76.3 ms, 80 MiB | +26.0% |
| `GET /client-subscriptions/{id}` | 1,498 (1,492–1,503; 0.7%), p50 15.42, p99 223 ms, 500 MiB | 1,245 (1,240–1,251; 0.9%), p50 36.11, p99 89.2 ms, 72 MiB | 1,678 (1,629–1,769; 8.3%), p50 26.40, p99 82.7 ms, 78 MiB | +34.8% |
| `POST /client-subscriptions` | 788 (639–790; 19.2%), p50 59.24, p99 163 ms, 526 MiB | 638 (443–642; 31.2%), p50 70.68, p99 131 ms, 74 MiB | 665 (658–683; 3.8%), p50 65.37, p99 138 ms, 88 MiB | +4.2% |

### 2 CPUs (`cpu2-ts-fix`, `cpu2-java-warmup180-fix`)

| Scenario | Java (180 s warm-up) | TS parity | TS main | Main vs parity |
|---|---|---|---|---|
| `GET /actuator/health` | 10,869 (10,781–11,068; 2.6%), p50 3.69, p99 28.6 ms, 366 MiB | 7,319 (7,084–7,546; 6.3%), p50 6.31, p99 11.4 ms, 64 MiB | 7,523 (7,406–7,557; 2.0%), p50 6.11, p99 13.0 ms, 70 MiB | +2.8% |
| `GET /event-types` | 3,108 (2,979–3,253; 8.8%), p50 7.81, p99 104 ms, 571 MiB | 1,741 (1,729–1,745; 0.9%), p50 26.54, p99 47.4 ms, 77 MiB | 1,955 (1,883–1,988; 5.4%), p50 23.44, p99 45.5 ms, 86 MiB | +12.3% |
| `GET /client-subscriptions/{id}` | 3,046 (r1 3,080, r3 3,012; r2 LOADED, left out), p50 8.8, p99 94.0 ms, 593 MiB | 1,193 (1,165–1,205; 3.4%), p50 38.52, p99 65.4 ms, 76 MiB | 1,634 (1,623–1,643; 1.2%), p50 28.14, p99 51.3 ms, 82 MiB | +37.0% |
| `POST /client-subscriptions` | 1,453 (1,429–1,472; 3.0%), p50 30.29, p99 94.2 ms, 613 MiB | 660 (659–679; 3.0%), p50 69.37, p99 105 ms, 75 MiB | 685 (680–700; 2.9%), p50 66.47, p99 110 ms, 95 MiB | +3.8% |

Java with only the 30 s warm-up was not re-run after the restart. From the session before it (2–3 December, for
reference only): spreads 30–87% at 1 CPU and 23–92% at 2 CPUs, each run faster than the last (JIT).

### Throughput ratios (median req/s; above 1, Java is faster)

| Scenario | CPU | Java / TS parity | Java / TS main |
|---|---|---|---|
| health | 1 | 0.71 | 0.71 |
| | 2 | 1.49 | 1.44 |
| event-types | 1 | 1.12 | 0.89 |
| | 2 | 1.79 | 1.59 |
| get-subscription | 1 | 1.20 | 0.89 |
| | 2 | 2.55 | 1.86 |
| create | 1 | 1.24 | 1.18 |
| | 2 | 2.20 | 2.12 |

### Start-up and memory

| | CPU | Java | TS parity | TS main | Main vs parity |
|---|---|---|---|---|---|
| Start-up to first healthy response (median of 5) | 1 | 24.8 s (24.0–25.2) | 2,072 ms (1,613–2,963) | 2,017 ms (1,826–2,238) | −2.7% |
| | 2 | 13.6 s (12.8–13.9) | 1,552 ms (1,422–1,575) | 1,794 ms (1,792–1,916) | +15.6% |
| Memory at rest, 5 s after healthy (median of 5) | 1 | 301.6 MiB | 52.8 MiB | 59.7 MiB | +6.9 MiB |
| | 2 | 301.6 MiB | 53.4 MiB | 60.7 MiB | +7.3 MiB |
| Peak under HTTP load, `memory.peak` (all four scenarios) | 1 | 528.1 MiB | 75.5 MiB | 88.4 MiB | +12.9 MiB |
| | 2 | 613.4 MiB | 78.9 MiB | 95.0 MiB | +16.1 MiB |

Java's start-up and memory are from its 180 s sets (the start-ups do not depend on the warm-up). TS parity's 1-CPU
start-ups spread widely (2,368, 1,670, 1,613, 2,072, 2,963 ms); the gate had waited 40 s for outside load to clear just
before them. The 2-CPU start-ups are the steadier comparison: main starts 0.24 s (16%) later than parity, as it did
before the restart (+8–9%).

### Document-download memory (2 CPUs, 10 MiB document, median of 3 (min–max), MiB)

Not re-run after the restart: from `doc-memory` (2 December, 19:56–20:23 UTC). **Its TS main column is the
`review-dec02` image (5b421f4, before the fix).** The fix changes only the stub secret store, which a download does
not use, so the download path measured is the one in the final image.

Memory above idle (`memory.peak` less idle):

| Mode, clients | Java | TS parity | TS main |
|---|---|---|---|
| idle (before the downloads) | 378–407 | 45–46 | 50–92 ¹ |
| declared, 10 | 178 (159–185) | 63 (62–71) | 29 (28–29) ¹ |
| declared, 25 | 432 (427–434) | 110 (106–129) | 107 (104–111) |
| chunked, 10 | 167 (162–173) | 195 (180–198) | 57 (37–62) ¹ |
| chunked, 25 | 440 (420–443) | 486 (470–519) | 81 (73–106) ¹ |

Absolute `memory.peak`:

| Mode, clients | Java | TS parity | TS main |
|---|---|---|---|
| declared, 10 | 563 (561–565) | 109 (108–117) | 120 (120–121) |
| declared, 25 | 831 (814–831) | 156 (152–174) | 158 (155–162) |
| chunked, 10 | 556 (551–557) | 241 (225–243) | 127 (112–128) |
| chunked, 25 | 824 (823–827) | 532 (514–564) | 165 (157–173) |

¹ TS main's idle varied: 91–92 MiB in 6 of 12 repetitions (all three of declared 10, one of chunked 10, two of
chunked 25), 70 in one more (chunked 10), 50–51 in the rest, so its "above idle" figures for those cases understate
the increase by about 40 MiB; the absolute peaks are the safer comparison.

All 630 downloads completed with 200 and the full byte count; no OOM kills; download times the same for all (median
4.94–4.96 s, the 2 MiB/s throttle). TS main streams a chunked document (IDIOMATIC.md #32) where parity reads it
whole: chunked 25 clients peaks at 165 MiB against parity's 532 MiB and Java's 824 MiB. Parity also kept 301–399
MiB after the chunked 25-client downloads (`after_mib`), TS main 49–83 MiB.

### Sizing

As in BENCHMARKS.md: **request = steady + 25%**, where steady is the highest `memory.peak` under the HTTP scenarios
at 2 CPUs (final sets above); **limit = combined peak + 25%**, where combined peak is steady plus the largest download
increase measured (25 concurrent 10 MiB documents, highest repetition, `doc-memory`). Rounded up to a multiple of 8 Mi.

| | Steady | Worst download increase | Combined peak | Request | Limit |
|---|---|---|---|---|---|
| Java | 613.4 MiB (180 s set) | +443.1 MiB (chunked, 25) | 1,056.5 MiB | 766.8 → **768 Mi** | 1,320.6 → **1,328 Mi** |
| TS parity | 78.9 MiB | +518.5 MiB (chunked, 25) | 597.4 MiB | 98.6 → **104 Mi** | 746.8 → **752 Mi** |
| TS main | 95.0 MiB | +111.4 MiB (declared, 25) | 206.4 MiB | 118.8 → **120 Mi** | 258.0 → **264 Mi** |

TS main's highest absolute peak in the download test was 173 MiB, inside its combined figure. Against the superseded
sizing (below), Java's limit moves from 1,320 to 1,328 Mi and parity's request and limit are unchanged; TS main's steady
figure falls from 136.1 MiB (still rising, the stub leak) to 95.0 MiB, its request from 176 to 120 Mi and its limit
from 312 to 264 Mi.

### What this shows

- **TS main vs TS parity:** main is faster on the database reads, well beyond the runs' spreads: get-subscription
  +34.8% / +37.0%, event-types +26.0% / +12.3% (1 / 2 CPUs). Create +4.2% / +3.8%, and health −0.1% / +2.8%, are
  within or close to the spreads. Main uses 7 MiB more at rest and 13–16 MiB more at the HTTP-load peak, and starts
  0.24 s later at 2 CPUs. Main's spreads at 1 CPU on event-types (7.9%) and get-subscription (8.3%) are wider than
  parity's (≤ 1%).
- **Java (180 s warm-up) vs TS at 2 CPUs:** Java is ahead in every scenario: 1.44–2.12× TS main and 1.49–2.55× TS
  parity. Node runs application code on one thread: from 1 to 2 CPUs TS changes by −4% to +3%, except parity's
  event-types (+14%, from a low 1-CPU figure), while Java gains 1.8–2.0×.
- **At 1 CPU it depends on the scenario and the build.** TS main is ahead of Java on health (1.40×), event-types
  (1.12×) and get-subscription (1.12×), and behind on create (Java 1.18×). TS parity is ahead on health (1.40×) and
  behind on event-types (Java 1.12×), get-subscription (1.20×) and create (1.24×).
- **Tail latency depends on the workload.** At 1 CPU TS's p99 is lower in every scenario (health 10–11 against 65 ms;
  event-types and get-subscription 76–89 against 208–223 ms; create 131–138 against 163 ms). At 2 CPUs TS's p99 is lower
  on the reads (1.4–2.5×) and Java's is lower on create (94 against 105–110 ms). Java's p50 is lower in every scenario
  except health at 1 CPU.
- **Footprint:** TS starts 12× faster at 1 CPU and 7.6–8.8× at 2 CPUs, uses 5.0–5.7× less memory at rest and
  6.0–7.8× less at the HTTP-load peak.

## The create soak and the stub secret-store fix

In the superseded sets TS main's memory rose through the create scenario, about 12–16 MiB a run without levelling off
(102.7 → 114.4 → 130.3 MiB over the three 1-CPU runs of `cpu1-rerun`), with its p99. `create-soak` (3 Dec 05:45–05:58
UTC, before the restart) ran ten 30 s create runs at 1 CPU on each TS build:

| Run | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| TS main (`review-dec02`), MiB | 97.7 | 109.9 | 125.2 | 137.5 | 149.8 | 168.2 | 181.8 | 188.8 | 200.4 | 213.9 |
| TS main, p99 ms | 154 | 141 | 154 | 162 | 177 | 186 | 198 | 208 | 217 | 224 |
| TS main, req/s | 666 | 761 | 758 | 758 | 765 | 765 | 761 | 759 | 758 | 751 |
| TS parity, MiB | 73.9 | 73.9 | 72.9 | 72.6 | 72.9 | 72.8 | 73.0 | 73.2 | 73.0 | 73.6 |
| TS parity, p99 ms | 158 | 122 | 116 | 118 | 118 | 119 | 119 | 121 | 123 | 121 |

**Cause:** the in-memory stub secret store, used when `AZURE_VAULT_ENABLED=false` (local runs, tests and these
benchmarks). With versioned secrets (REVIEW-DEC02.md) every created subscription stores its own HMAC secret, and the
stub kept every one for the life of the process, about 0.5 KiB each. Parity's stub, like Java's, holds one shared
secret. Deployments with Key Vault are not affected: secrets are not held in the process there.

**Fix,** on `main`: 0fe010b bounds the stub at 10,000 secrets and drops the least recently used, with a unit test;
3df9ea8 records it in REVIEW-DEC02.md. Tests 343 (335 run, 8 skipped by configuration); lint, type check and format
clean; hosted CI green on `main` (run 47103106226). Image `hrds-ts:fix-create-leak`.

**Repeat soak** (`create-soak-fix`, 3 Dec 11:21–11:27 UTC, after the restart; outside load 0.56–0.87 during the runs):

| Run | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| TS main (fixed), MiB | 86.1 | 87.5 | 87.3 | 86.9 | 87.5 | 87.6 | 87.9 | 87.4 | 87.4 | 87.5 |
| TS main (fixed), p99 ms | 202 | 131 | 134 | 132 | 132 | 133 | 132 | 133 | 132 | 229 |
| TS main (fixed), req/s | 453 | 706 | 696 | 707 | 699 | 701 | 704 | 696 | 694 | 585 |

Memory is flat at 86–88 MiB (`memory.peak` 88.9 MiB). The first run is low, as the first 1-CPU create run was for
TS parity (443, then 638–642 req/s) and Java (639, then 788–790) in the final sets, and for both TS builds in the first
soak; the last run is also low (585, p99 229 ms), at the end of the soak. Runs 2–9 are 694–707 req/s with p99 131–134 ms.

Before the fix TS main's create was 9.8–13.2% faster than parity (`cpu1-rerun`, `cpu2-ts-rerun`); after it, 3.8–4.2%
(`cpu{1,2}-ts-fix`). The fix and the restart came between those sets, so this session does not separate the two
effects on create.

## Why the final tables use only the post-restart session

After the restart the same images measured differently, so pre- and post-restart figures are not mixed in any table.
Median req/s of the same image, last clean set before the restart against the final set:

| Scenario | CPU | Java, 180 s | TS parity |
|---|---|---|---|
| health | 1 | 6,336 → 5,358 (−15.4%) | 7,988 → 7,516 (−5.9%) |
| | 2 | 12,930 → 10,869 (−15.9%) | 7,954 → 7,319 (−8.0%) |
| event-types | 1 | 1,928 → 1,709 (−11.4%) | 1,840 → 1,522 (−17.3%) |
| | 2 | 3,244 → 3,108 (−4.2%) | 1,887 → 1,741 (−7.7%) |
| get-subscription | 1 | 1,822 → 1,498 (−17.8%) | 1,285 → 1,245 (−3.1%) |
| | 2 | 2,956 → 3,046 (+3.0%) | 1,362 → 1,193 (−12.4%) |
| create | 1 | 973 → 788 (−19.0%) | 674 → 638 (−5.3%) |
| | 2 | 1,548 → 1,453 (−6.1%) | 706 → 660 (−6.5%) |

Before: Java from `cpu{1,2}-java-warmup180` (2 Dec), TS parity from `cpu1-rerun` and `cpu2-ts-rerun` (3 Dec). Java's
start-up went from 21.4–21.6 s to 24.8 s at 1 CPU and from 12.0–12.1 s to 13.6 s at 2 CPUs. The morning re-runs also
had less outside load (0.12–0.22 cores during the runs) than the final sets (0.24–1.70), all under the gate's limit;
these figures do not separate the kernel from the outside load. The final sets have all three images in one window on
one kernel, so they are comparable with each other.

## Superseded: before the restart (2 Dec 17:40 – 3 Dec 05:58 UTC)

Kept as the record of what was measured; **not used in the final tables**. TS main here is `review-dec02`, before
the fix, so its create memory and p99 include the stub leak.

### Invalidated and re-run

The first attempts at 1 CPU (17:40–18:39 UTC on 2 December) ran during outside CPU load on the host (one process at
about a full core; outside load about 2–4.3 cores against the 2.0 limit):

| Set | Gate result (first attempt) |
|---|---|
| `cpu1`, Java | start-up, health and create **skipped** (busy for 300 s); event-types r1–r3 and get-subscription r1–r3 all **LOADED** (2.15–3.52) |
| `cpu1`, TS parity | start-up and health **skipped**; event-types, get-subscription, create clean (0.24–0.48) |
| `cpu1`, TS main | clean (≤ 0.39) |
| `cpu2`, Java get-subscription | r1 **LOADED** (2.03); r2, r3 ok (1.36, 1.49) |
| `cpu2`, everything else | clean (0.14–1.72) |
| `cpu{1,2}-java-warmup180`, `doc-memory` | clean (1.06–1.31) |

- **1 CPU:** `cpu1-rerun` (3 Dec 04:12–04:45 UTC): all three images in one window.
- **2 CPUs:** `cpu2` first attempt, with Java get-subscription (30 s warm-up) from `cpu2-rerun` (`ONLY=get-subscription`,
  3 Dec 04:46 UTC); both TS builds again together in `cpu2-ts-rerun` (3 Dec 05:25–05:45 UTC).
- **Re-runs clean:** outside load 0.02–0.04 before each scenario and 0.12–0.22 during every measured run; nothing
  skipped.

### 1 CPU before the restart (`cpu1-rerun`; Java 180 s from `cpu1-java-warmup180`)

| Scenario | Java (180 s warm-up) | TS parity | TS main (`review-dec02`) | Main vs parity |
|---|---|---|---|---|
| `GET /actuator/health` | 6,336 (6,266–6,380; 1.8%), p50 5.65, p99 55.5 ms, 371 MiB | 7,988 (7,920–8,167; 3.1%), p50 5.83, p99 7.3 ms, 63 MiB | 8,204 (8,162–8,418; 3.1%), p50 5.64, p99 7.0 ms, 69 MiB | +2.7% |
| `GET /event-types` | 1,928 (1,881–1,963; 4.3%), p50 11.79, p99 182 ms, 467 MiB | 1,840 (1,820–1,841; 1.1%), p50 24.03, p99 71.7 ms, 73 MiB | 2,183 (2,156–2,198; 1.9%), p50 20.77, p99 73.1 ms, 81 MiB | +18.6% |
| `GET /client-subscriptions/{id}` | 1,822 (1,796–1,823; 1.5%), p50 12.74, p99 187 ms, 509 MiB | 1,285 (1,279–1,292; 1.0%), p50 34.72, p99 84.5 ms, 73 MiB | 1,802 (1,790–1,804; 0.8%), p50 25.15, p99 79.3 ms, 78 MiB | +40.2% |
| `POST /client-subscriptions` | 973 (969–973; 0.4%), p50 48.19, p99 133 ms, 540 MiB | 674 (664–674; 1.5%), p50 66.61, p99 122 ms, 74 MiB | 763 (759–768; 1.2%), p50 59.31, p99 143 ms, 130 MiB | +13.2% |

Java with the 30 s warm-up (`cpu1-rerun`, unstable, for reference): health 3,941 (2,411–5,841; 87%), event-types
997 (785–1,247; 46%), get-subscription 1,510 (1,060–1,720; 44%), create 544 (473–636; 30%), each rising run on run;
p99 66 / 318 / 210 / 248 ms.

### 2 CPUs before the restart (`cpu2`, Java get-subscription 30 s from `cpu2-rerun`; Java 180 s from `cpu2-java-warmup180`)

| Scenario | Java (180 s warm-up) | TS parity | TS main (`review-dec02`) | Main vs parity |
|---|---|---|---|---|
| `GET /actuator/health` | 12,930 (12,848–12,938; 0.7%), p50 3.00, p99 26.2 ms, 368 MiB | 7,630 (7,506–7,833; 4.3%), p50 6.01, p99 11.3 ms, 64 MiB | 8,275 (8,135–8,392; 3.1%), p50 5.37, p99 12.4 ms, 70 MiB | +8.5% |
| `GET /event-types` | 3,244 (3,211–3,409; 6.1%), p50 7.43, p99 101 ms, 567 MiB | 1,746 (1,641–1,782; 8.1%), p50 25.96, p99 50.6 ms, 76 MiB | 2,150 (2,134–2,206; 3.3%), p50 21.16, p99 43.0 ms, 84 MiB | +23.1% |
| `GET /client-subscriptions/{id}` | 2,956 (2,939–2,964; 0.8%), p50 9.33, p99 94.4 ms, 581 MiB | 1,244 (1,240–1,266; 2.1%), p50 36.26, p99 65.1 ms, 75 MiB | 1,780 (1,776–1,790; 0.8%), p50 25.86, p99 48.3 ms, 82 MiB | +43.1% |
| `POST /client-subscriptions` | 1,548 (1,502–1,550; 3.1%), p50 29.34, p99 86.1 ms, 610 MiB | 564 (471–575; 18.4%), p50 82.37, p99 124 ms, 75 MiB | 788 (786–795; 1.1%), p50 58.76, p99 93.5 ms, 136 MiB | +39.7% |

Java with the 30 s warm-up (unstable, for reference): health 11,983 (9,486–12,233; 23%), event-types 2,712
(1,611–3,036; 53%), get-subscription 2,104 (1,115–3,055; 92%; re-run), create 1,449 (915–1,461; 38%).

The `cpu2` set ran with outside load of mostly 1.0–1.7 cores; TS parity there was 2–18% below its 30 November figures,
with wide spreads on create (18.4%) and event-types (8.1%). `cpu2-ts-rerun` (both TS builds together, outside load
0.12–0.14) gave:

| Scenario | TS parity | TS main (`review-dec02`) | Main vs parity |
|---|---|---|---|
| health | 7,954 (7,788–8,064), p50 5.69, p99 11.9 ms | 8,041 (7,434–8,050), p50 5.71, p99 12.3 ms | +1.1% |
| event-types | 1,887 (1,856–1,896), p50 24.06, p99 47.7 ms | 2,171 (2,160–2,175), p50 20.84, p99 45.5 ms | +15.1% |
| get-subscription | 1,362 (1,362–1,378), p50 33.77, p99 58.1 ms | 1,768 (1,763–1,790), p50 25.59, p99 53.8 ms | +29.8% |
| create | 706 (697–716), p50 66.09, p99 93.0 ms | 775 (773–776), p50 59.21, p99 99.5 ms | +9.8% |

### Start-up, memory and sizing before the restart

| | CPU | Java | TS parity | TS main (`review-dec02`) |
|---|---|---|---|---|
| Start-up (median of 5) | 1 | 21.6 s (20.9–22.2) | 1,647 ms (1,498–1,764) | 1,783 ms (1,773–1,961) |
| | 2 | 12.1 s (11.9–12.7) | 1,542 ms (1,381–1,564) | 1,676 ms (1,523–1,797) |
| Memory at rest (median of 5) | 1 | 310 MiB | 53.2 MiB | 60.3 MiB |
| | 2 | 302 MiB | 53.3 MiB | 60.9 MiB |
| `memory.peak` under HTTP load (30 s warm-up set) | 1 | 474 MiB | 75.9 MiB | 132 MiB |
| | 2 | 513 MiB | 79.7 MiB | 136 MiB |

Java with the 180 s warm-up: start-up 21.4 s (21.0–21.5) / 12.0 s (11.4–12.1), rest 301 / 301 MiB, `memory.peak`
542 MiB (1 CPU) and 610 MiB (2 CPUs). Sizing from these figures (same rule): Java 768 / 1,320 Mi, TS parity 104 /
752 Mi, TS main 176 / 312 Mi (steady 136.1 MiB, still rising with the stub leak).

## Files

- Final: `cpu1-ts-fix/`, `cpu2-ts-fix/` (TS parity and fixed TS main), `cpu1-java-warmup180-fix/`,
  `cpu2-java-warmup180-fix/` (Java, 180 s), `create-soak-fix/` (fixed TS main, 10 × 30 s create). Scripts as run:
  `rerun-fix.sh`, `rerun-java.sh`; console output `rerun-fix-console.log`, `rerun-java-console.log`.
- `doc-memory/`: `docmem.csv` (36 rows: 3 images × 2 modes × 2 concurrencies × 3 repetitions), samples,
  `precheck.log`. Used in the final sizing.
- `create-soak/`: both TS builds before the fix, 10 × 30 s create; `rerun-ts.sh`, `rerun-ts-console.log`.
- Superseded: `cpu1/` (first attempt at 1 CPU, invalidated; `skipped.txt` lists its skips), `cpu2/`, `cpu1-rerun/`,
  `cpu2-rerun/`, `cpu2-ts-rerun/`, `cpu{1,2}-java-warmup180/`. Scripts `run.sh` (the session; the medium phase is the
  `medium` block), `rerun.sh`; console output `console.log`, `rerun-console.log`.
- Each set has `startup.csv` (if it ran start-ups), `load.csv` (one row per repetition), wrk JSON, memory samples,
  `precheck.log`, `containers.log`.
- `summarise.py`: medians, ranges, p50/p99, memory and LOADED counts from `load.csv`/`startup.csv` and
  `precheck.log`; `--drop-loaded` leaves out LOADED runs; `--docmem` for `docmem.csv`. The final tables are
  `summarise.py cpu1-ts-fix cpu1-java-warmup180-fix`, `summarise.py --drop-loaded cpu2-ts-fix cpu2-java-warmup180-fix`,
  `summarise.py create-soak-fix` and `summarise.py --docmem doc-memory`. `session-start.txt`.
