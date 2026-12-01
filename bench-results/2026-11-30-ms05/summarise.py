#!/usr/bin/env python3
"""Summarises benchmark.sh output directories: median and range of req/s, median p99, memory, start-up.

  summarise.py DIR [DIR ...]      # rows from later DIRs replace earlier rows for the same impl (re-runs)
"""
import csv, statistics, sys
from collections import defaultdict, OrderedDict


def med(xs):
    return statistics.median(xs) if xs else float('nan')


load = OrderedDict()   # impl -> scenario -> rows
start = OrderedDict()  # impl -> rows
for d in sys.argv[1:]:
    seen = set()
    try:
        rows = list(csv.DictReader(open(f'{d}/load.csv')))
    except FileNotFoundError:
        rows = []
    for r in rows:
        key = (r['impl'], r['scenario'])
        if key not in seen:
            load.setdefault(r['impl'], OrderedDict())[r['scenario']] = []
            seen.add(key)
        load[r['impl']][r['scenario']].append(r)
    try:
        srows = list(csv.DictReader(open(f'{d}/startup.csv')))
    except FileNotFoundError:
        srows = []
    impls = {r['impl'] for r in srows}
    for i in impls:
        start[i] = [r for r in srows if r['impl'] == i]

print('impl,scenario,n,rps_median,rps_min,rps_max,spread_pct,p99_median_ms,peak_mib_max,cgroup_peak_mib_max,non2xx,socket_errors,stub_cores')
for impl, scs in load.items():
    for sc, rows in scs.items():
        rps = [float(r['req_per_sec']) for r in rows]
        m = med(rps)
        print(','.join(str(x) for x in [
            impl, sc, len(rps), round(m), round(min(rps)), round(max(rps)), round((max(rps) - min(rps)) / m * 100, 1),
            round(med([float(r['p99_ms']) for r in rows]), 1),
            max(float(r['peak_mib']) for r in rows),
            max(float(r['cgroup_peak_mib'] or 0) for r in rows),
            sum(int(r['non2xx']) for r in rows), sum(int(r['socket_errors']) for r in rows),
            round(med([float(r.get('stub_cores') or 0) for r in rows]), 2)]))
print()
print('impl,starts,startup_ms_median,startup_ms_min,startup_ms_max,idle_mib_median')
for impl, rows in start.items():
    ms = [float(r['startup_ms']) for r in rows]
    print(f"{impl},{len(ms)},{round(med(ms))},{round(min(ms))},{round(max(ms))},{round(med([float(r['idle_mib']) for r in rows]), 1)}")
