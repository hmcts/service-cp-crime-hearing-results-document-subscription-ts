#!/usr/bin/env python3
"""Load check before a benchmark scenario: is anything outside the benchmark using the CPU?

Samples every process's CPU time (/proc/<pid>/stat) over WINDOW seconds. Processes in a Docker container are the
benchmark's (service, wrk, database, stack), except containers named in OUTSIDE_CONTAINERS, which count as outside.
Docker's own daemons (dockerd, containerd, containerd-shim, docker-proxy) relay the containers' logs and ports, so
they count as the benchmark's too. Everything else (the desktop, editors, browsers) is outside. Appends to LOG: the time, `uptime`, the outside load
(CPU cores used by outside processes over the window, comparable with a load average) and the top 5 outside
processes by CPU.

The outside load is also measured as the CPU time of the desktop session's cgroup (user.slice) over the window, which
counts processes that start and exit inside the window (the per-process sample misses them: on 2026-11-20 short bursts of
outside load ran at up to 9 cores without showing). The larger of the two is the figure used.

If the outside load is above LIMIT (default 2), it checks again every 30 s for up to WAIT seconds (default 300).
Exit 0: clear. Exit 1: still loaded after WAIT; the caller skips the scenario and comes back to it.

With --during, it takes one sample over the whole window (run it in the background alongside a measured run) and
logs the outside load during the run as `ok` or `LOADED`, without waiting; LOADED means the run is not to be
published and is repeated.

  loadcheck.py LOG LABEL [--limit 2] [--wait 300] [--window 10] [--outside-containers unrelated-db] [--during]
"""
import argparse, os, re, subprocess, sys, time

HZ = os.sysconf('SC_CLK_TCK')
DOCKER = ('dockerd', 'containerd', 'containerd-shim', 'containerd-shim-runc-v2', 'docker-proxy')


def container_ids(names):
    ids = set()
    for name in names:
        r = subprocess.run(['docker', 'inspect', '-f', '{{.Id}}', name], text=True, capture_output=True)
        if r.returncode == 0:
            ids.add(r.stdout.strip())
    return ids


def snapshot():
    out = {}
    for pid in os.listdir('/proc'):
        if not pid.isdigit():
            continue
        try:
            with open(f'/proc/{pid}/stat') as f:
                stat = f.read()
            with open(f'/proc/{pid}/cgroup') as f:
                cgroup = f.read()
        except OSError:
            continue
        comm = stat[stat.index('(') + 1:stat.rindex(')')]
        fields = stat[stat.rindex(')') + 2:].split()
        out[pid] = (comm, int(fields[11]) + int(fields[12]), cgroup)
    return out


USER_SLICE = '/sys/fs/cgroup/user.slice/cpu.stat'


def slice_usec():
    try:
        with open(USER_SLICE) as f:
            for line in f:
                if line.startswith('usage_usec'):
                    return int(line.split()[1])
    except OSError:
        pass
    return None


def sample(window, outside_ids):
    a = snapshot()
    s0 = slice_usec()
    time.sleep(window)
    s1 = slice_usec()
    b = snapshot()
    rows = []
    for pid, (comm, ticks, cgroup) in b.items():
        if pid not in a or a[pid][0] != comm:
            continue
        m = re.search(r'docker-([0-9a-f]{64})\.scope', cgroup)
        if m and m.group(1) not in outside_ids:
            continue  # the benchmark's own containers
        if comm.startswith(DOCKER):
            continue  # Docker relaying the benchmark containers' logs and ports
        used = (ticks - a[pid][1]) / HZ / window
        if used > 0:
            rows.append((used, pid, comm))
    rows.sort(reverse=True)
    per_process = sum(r[0] for r in rows)
    user_slice = (s1 - s0) / 1e6 / window if s0 is not None and s1 is not None else 0.0
    return max(per_process, user_slice), rows[:5], per_process, user_slice


def main():
    p = argparse.ArgumentParser()
    p.add_argument('log'); p.add_argument('label')
    p.add_argument('--limit', type=float, default=2.0); p.add_argument('--wait', type=int, default=300)
    p.add_argument('--window', type=int, default=10)
    p.add_argument('--outside-containers', default='unrelated-db')
    p.add_argument('--during', action='store_true')
    a = p.parse_args()
    outside_ids = container_ids([n for n in a.outside_containers.split(',') if n])
    if a.during:
        load, top, procs, uslice = sample(a.window, outside_ids)
        with open(a.log, 'a') as f:
            f.write(f'   during {a.label}: outside load {load:.2f} over {a.window} s ({"ok" if load <= a.limit else "LOADED"}; '
                    f'processes {procs:.2f}, user.slice {uslice:.2f}); '
                    + ', '.join(f'{comm}[{pid}] {used * 100:.0f}%' for used, pid, comm in top) + '\n')
        return 0
    started = time.time()
    while True:
        load, top, procs, uslice = sample(a.window, outside_ids)
        uptime = subprocess.run(['uptime'], text=True, capture_output=True).stdout.strip()
        ok = load <= a.limit
        waited = int(time.time() - started)
        verdict = 'clear' if ok else ('busy, waiting' if waited < a.wait else 'busy, SKIPPED')
        with open(a.log, 'a') as f:
            f.write(f'== {time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())} {a.label}: outside load {load:.2f} '
                    f'({verdict}; processes {procs:.2f}, user.slice {uslice:.2f}); {uptime}\n')
            f.write('   top outside: (process list omitted)
        if ok:
            return 0
        if waited >= a.wait:
            return 1
        time.sleep(30)


if __name__ == '__main__':
    sys.exit(main())
