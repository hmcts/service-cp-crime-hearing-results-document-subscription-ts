#!/usr/bin/env python3
"""Medians, ranges and spread ((max - min) / median) of the throughput and start-up results.

  summarise.py DIR [DIR ...]      e.g. summarise.py cpu1 cpu2 ../2026-11-19-linux/cpu1
  summarise.py --docmem FILE ...  e.g. summarise.py --docmem doc-memory/docmem.csv
"""
import csv, statistics, sys
from collections import defaultdict

def main(dirs):
  for d in dirs:
    print(f'== {d}')
    start = defaultdict(list)
    with open(f'{d}/startup.csv') as f:
        for r in csv.DictReader(f):
            start[r['impl']].append(r)
    for impl, rows in start.items():
        ms = [int(r['startup_ms']) for r in rows]
        idle = [float(r['idle_mib']) for r in rows]
        peak = [float(r['peak_mib']) for r in rows]
        print(f'{impl:14} startup median {statistics.median(ms)/1000:.2f} s ({min(ms)/1000:.2f}-{max(ms)/1000:.2f}), '
              f'idle {statistics.median(idle):.1f} MiB ({min(idle):.1f}-{max(idle):.1f}), memory.peak at start {statistics.median(peak):.1f}')
    load = defaultdict(list)
    with open(f'{d}/load.csv') as f:
        for r in csv.DictReader(f):
            load[(r['impl'], r['scenario'])].append(r)
    for (impl, sc), rows in load.items():
        rps = [int(r['req_per_sec']) for r in rows]
        p99 = [float(r['p99_ms']) for r in rows]
        med = statistics.median(rps)
        spread = (max(rps) - min(rps)) / med * 100
        errs = sum(int(r['non2xx']) + int(r['socket_errors']) for r in rows)
        cgpeak = max(float(r['cgroup_peak_mib']) for r in rows)
        print(f'{impl:14} {sc:17} {med:7.0f} req/s ({min(rps)}-{max(rps)}) spread {spread:4.1f}%  '
              f'p99 {statistics.median(p99):6.1f} ms  errors {errs}  memory.peak {cgpeak:.1f} MiB  runs {len(rows)}')


def docmem(path):
    """Median (range) of the increase over idle per doc-memory case: summarise.py --docmem FILE ..."""
    cases = defaultdict(list)
    with open(path) as f:
        for r in csv.DictReader(f):
            cases[(r['impl'], r['mode'], r['size_mib'], r['conc'])].append(r)
    for (impl, mode, size, conc), rows in sorted(cases.items()):
        cur = [float(r['delta_current_mib']) for r in rows]
        peak = [float(r['delta_peak_mib']) for r in rows]
        idle = [float(r['idle_mib']) for r in rows]
        ok = sum(int(r['ok']) for r in rows)
        bad = sum(int(r['failed']) + int(r['oom_kill']) for r in rows)
        print(f'{impl:14} {mode:8} {size:>2} MiB x{conc:>2}: current +{statistics.median(cur):.1f} ({min(cur):.1f}-{max(cur):.1f}), '
              f'peak +{statistics.median(peak):.1f} ({min(peak):.1f}-{max(peak):.1f}), idle {min(idle):.0f}-{max(idle):.0f}, '
              f'ok {ok} failed/oom {bad}, reps {len(rows)}')


if __name__ == '__main__':
    if sys.argv[1:2] == ['--docmem']:
        for p in sys.argv[2:]:
            docmem(p)
    else:
        main(sys.argv[1:])
