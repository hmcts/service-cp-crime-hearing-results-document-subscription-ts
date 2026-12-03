#!/usr/bin/env python3
"""Summarises benchmark.sh and docmem.py output directories.

  summarise.py DIR [DIR ...]      # rows from later DIRs replace earlier rows for the same impl+scenario (re-runs);
                                  # start-up rows from a later DIR replace an impl's earlier ones
  summarise.py --docmem DIR       # doc-memory/docmem.csv: median (min-max) per impl, mode, concurrency
  summarise.py --drop-loaded DIR  # as the first form, leaving out every run the load gate marked LOADED
                                  # (loaded_runs then counts the runs left out)

Load: median and range of req/s, spread = (max-min)/median, median p50 and p99, highest memory, non-2xx, socket
errors, and how many of the runs the load gate marked LOADED in that DIR's precheck.log. As in the 2026-11-30 version,
plus p50, the LOADED count and the doc-memory summary.
"""
import csv, re, statistics, sys
from collections import OrderedDict


def med(xs):
    return statistics.median(xs) if xs else float('nan')


def loaded_runs(d):
    try:
        text = open(f'{d}/precheck.log').read()
    except FileNotFoundError:
        return set()
    return set(re.findall(r'during (\S+ \S+?)-r(\d+): outside load [0-9.]+ over \d+ s \(LOADED', text))


def docmem(d):
    rows = list(csv.DictReader(open(f'{d}/docmem.csv')))
    groups = OrderedDict()
    for r in rows:
        groups.setdefault((r['impl'], r['mode'], r['size_mib'], r['conc']), []).append(r)
    cols = ['idle_mib', 'delta_current_mib', 'delta_peak_mib', 'peak_mib', 'after_mib', 'median_s']
    print('impl,mode,size_mib,conc,n,' + ','.join(f'{c}_median,{c}_min,{c}_max' for c in cols) + ',ok,failed,codes,oom_kill')
    for (impl, mode, size, conc), rs in groups.items():
        out = [impl, mode, size, conc, len(rs)]
        for c in cols:
            xs = [float(r[c]) for r in rs]
            out += [round(med(xs), 2), min(xs), max(xs)]
        out += [sum(int(r['ok']) for r in rs), sum(int(r['failed']) for r in rs),
                '/'.join(sorted({r['codes'] for r in rs})), sum(int(r['oom_kill']) for r in rs)]
        print(','.join(str(x) for x in out))


if sys.argv[1:2] == ['--docmem']:
    docmem(sys.argv[2])
    sys.exit()
drop_loaded = sys.argv[1:2] == ['--drop-loaded']
dirs = sys.argv[2:] if drop_loaded else sys.argv[1:]

load = OrderedDict()   # impl -> scenario -> (dir, rows)
start = OrderedDict()  # impl -> rows
for d in dirs:
    seen = set()
    try:
        rows = list(csv.DictReader(open(f'{d}/load.csv')))
    except FileNotFoundError:
        rows = []
    for r in rows:
        key = (r['impl'], r['scenario'])
        if key not in seen:
            load.setdefault(r['impl'], OrderedDict())[r['scenario']] = (d, [])
            seen.add(key)
        load[r['impl']][r['scenario']][1].append(r)
    try:
        srows = list(csv.DictReader(open(f'{d}/startup.csv')))
    except FileNotFoundError:
        srows = []
    impls = {r['impl'] for r in srows}
    for i in impls:
        start[i] = [r for r in srows if r['impl'] == i]

print('impl,scenario,source,n,rps_median,rps_min,rps_max,spread_pct,p50_median_ms,p99_median_ms,p99_min_ms,p99_max_ms,'
      'peak_mib_max,cgroup_peak_mib_max,non2xx,socket_errors,loaded_runs')
for impl, scs in load.items():
    for sc, (d, rows) in scs.items():
        flagged = loaded_runs(d)
        n_loaded = sum(1 for n in range(1, len(rows) + 1) if (f'{impl} {sc}', str(n)) in flagged)
        if drop_loaded:
            rows = [r for n, r in enumerate(rows, 1) if (f'{impl} {sc}', str(n)) not in flagged]
        rps = [float(r['req_per_sec']) for r in rows]
        p99 = [float(r['p99_ms']) for r in rows]
        m = med(rps)
        print(','.join(str(x) for x in [
            impl, sc, d.rstrip('/').split('/')[-1], len(rps), round(m), round(min(rps)), round(max(rps)),
            round((max(rps) - min(rps)) / m * 100, 1),
            round(med([float(r['p50_ms']) for r in rows]), 2), round(med(p99), 1), min(p99), max(p99),
            max(float(r['peak_mib']) for r in rows),
            max(float(r['cgroup_peak_mib'] or 0) for r in rows),
            sum(int(r['non2xx']) for r in rows), sum(int(r['socket_errors']) for r in rows),
            n_loaded]))
print()
print('impl,starts,startup_ms_median,startup_ms_min,startup_ms_max,idle_mib_median,idle_mib_min,idle_mib_max')
for impl, rows in start.items():
    ms = [float(r['startup_ms']) for r in rows]
    idle = [float(r['idle_mib']) for r in rows]
    print(f"{impl},{len(ms)},{round(med(ms))},{round(min(ms))},{round(max(ms))},{round(med(idle), 1)},{min(idle)},{max(idle)}")
