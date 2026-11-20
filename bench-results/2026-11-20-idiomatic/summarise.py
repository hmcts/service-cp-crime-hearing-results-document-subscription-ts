#!/usr/bin/env python3
"""Medians, ranges and spread ((max - min) / median) of the throughput and start-up results.

  summarise.py DIR [DIR ...]      e.g. summarise.py cpu1 cpu2 ../2026-11-19-linux/cpu1
"""
import csv, statistics, sys
from collections import defaultdict

for d in sys.argv[1:]:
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
