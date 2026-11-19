#!/usr/bin/env python3
"""Document-download memory test (companion review F03) for the medium service.

For each case, a fresh service container (pinned, --cpus/--memory as given) is started, warmed with
three unthrottled downloads of the case's document, left idle for 10 s, then N clients download the
document at once, each throttled to RATE (curl --limit-rate) from a pinned client container. The
container's cgroup memory.current is sampled every 50 ms; memory.peak and memory.stat are read at the
end. Material's content URL points at bench-blob, which serves the PDF with a Content-Length
("declared") or chunked. Before each case, scripts/loadcheck.py records `uptime` and the top processes outside the
benchmark in OUTDIR/precheck.log and waits up to 5 minutes for their load to fall to 2 or below; if it does not,
the case is skipped and listed in OUTDIR/skipped.txt.

  docmem.py OUTDIR IMPL IMAGE [--cpus 2 --cpuset 4,5 --mem 2g --sizes 1,10,25 --conc 10,25
                               --modes declared,chunked --reps 3 --rate 2M]
"""
import argparse, base64, csv, json, os, subprocess, sys, threading, time, urllib.request

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OWNER = 'aaaaaaaa-0000-4000-8000-0000000000d0'
SB = 'Endpoint=sb://hrds-servicebus;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;'
SB_ADMIN = 'Endpoint=sb://hrds-servicebus:5300;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;'
PORT = 4561
MODE_CODE = {'declared': '01', 'chunked': '02'}
SIZES_BYTES = {1: 1042957, 10: 10434549, 25: 26092762}


def sh(*args, check=True, capture=True):
    r = subprocess.run(args, check=check, text=True, capture_output=capture)
    return r.stdout.strip() if capture else None


def b64url(s):
    return base64.urlsafe_b64encode(s.encode()).decode().rstrip('=')


TOKEN = b64url('{"alg":"RS256","typ":"JWT"}') + '.' + b64url(
    '{"azp":"%s","roles":["app.read","app.write"]}' % OWNER) + '.c2ln'


def psql(db, sql):
    return sh('docker', 'exec', 'hrds-db', 'psql', '-U', 'postgres', '-qtA', '-d', db, '-c', sql)


def start(a, image, db):
    runtime = ['-e', 'NODE_EXTRA_CA_CERTS=/certs/ca.pem']
    if a.impl.startswith('java'):
        runtime = ['-e', 'JAVA_TOOL_OPTIONS=-Djavax.net.ssl.trustStore=/certs/truststore.p12 '
                   '-Djavax.net.ssl.trustStorePassword=changeit']
    sh('docker', 'rm', '-f', 'doc-app', check=False)
    t0 = time.time()
    sh('docker', 'run', '-d', '--name', 'doc-app', '--network', 'hrds', '-p', f'{PORT}:4550',
       '--cpus', a.cpus, '--cpuset-cpus', a.cpuset, '--memory', a.mem,
       '-v', f'{REPO}/stack/certs:/certs:ro', *runtime,
       '-e', f'DATASOURCE_URL=jdbc:postgresql://hrds-db:5432/{db}',
       '-e', 'ENVIRONMENT_NAME=DEVELOPER', '-e', 'AUTH_MODE=OFF', '-e', 'AZURE_VAULT_ENABLED=false',
       '-e', 'MATERIAL_CLIENT_URL=http://wiremock:8080',
       '-e', 'ARTEMIS_HOST_PRIMARY=hrds-artemis', '-e', 'ARTEMIS_HOST_SECONDARY=hrds-artemis',
       '-e', f'AZURE_SERVICE_BUS_URI={SB}', '-e', f'AZURE_SERVICE_BUS_ADMIN_URI={SB_ADMIN}', image)
    while True:
        try:
            urllib.request.urlopen(f'http://localhost:{PORT}/actuator/health', timeout=2).read()
            break
        except Exception:
            if sh('docker', 'inspect', '-f', '{{.State.Running}}', 'doc-app') != 'true':
                raise SystemExit('doc-app stopped:\n' + sh('docker', 'logs', '--tail', '40', 'doc-app'))
            time.sleep(0.05)
    cid = sh('docker', 'inspect', '-f', '{{.Id}}', 'doc-app')
    return time.time() - t0, f'/sys/fs/cgroup/system.slice/docker-{cid}.scope'


def read_int(path):
    with open(path) as f:
        return int(f.read())


def stat(cg):
    out = {}
    with open(cg + '/memory.stat') as f:
        for line in f:
            k, v = line.split()
            out[k] = int(v)
    return out


def mib(b):
    return round(b / 1048576, 1)


def subscribe(db):
    """One subscription for OWNER to WEE_Remand, and one document per (mode, size)."""
    psql(db, 'truncate client_hmac, client_events, client, document_mapping restart identity cascade')
    psql(db, 'vacuum analyze client_hmac, client_events, client, document_mapping')
    req = urllib.request.Request(
        f'http://localhost:{PORT}/client-subscriptions', method='POST',
        data=json.dumps({'notificationEndpoint': {'callbackUrl': 'https://wiremock:8443/callback/bench'},
                         'eventTypes': ['WEE_Remand']}).encode(),
        headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOKEN})
    sub = json.loads(urllib.request.urlopen(req).read())['clientSubscriptionId']
    for mode, code in MODE_CODE.items():
        for size in SIZES_BYTES:
            psql(db, "insert into document_mapping (document_id, material_id, event_type_id, created_at) "
                     f"select 'd0c00000-0000-4000-8000-0000{code}d0{size:04d}', "
                     f"'d0c00000-0000-4000-8000-000000{code}{size:04d}', id, now() "
                     "from event_type where event_name = 'WEE_Remand'")
    return sub


def doc_url(sub, mode, size):
    return (f'http://doc-app:4550/client-subscriptions/{sub}/documents/'
            f'd0c00000-0000-4000-8000-0000{MODE_CODE[mode]}d0{size:04d}')


def download(a, url, n, rate):
    """n concurrent downloads from one pinned client container; returns per-download lines."""
    limit = f'--limit-rate {rate}' if rate else ''
    cmd = (f'seq {n} | xargs -P {n} -I{{}} curl -s -o /dev/null {limit} '
           f'-w "%{{http_code}} %{{size_download}} %{{time_total}}\\n" '
           f'-H "Authorization: Bearer {TOKEN}" {url}')
    out = sh('docker', 'run', '--rm', '--network', 'hrds', '--cpuset-cpus', a.client_cpuset,
             '--entrypoint', 'sh', 'bench-curl', '-c', cmd, check=False)
    return [line.split() for line in out.splitlines() if len(line.split()) == 3]


def main():
    p = argparse.ArgumentParser()
    p.add_argument('out'); p.add_argument('impl'); p.add_argument('image')
    p.add_argument('--cpus', default='2'); p.add_argument('--cpuset', default='4,5')
    p.add_argument('--client-cpuset', default='2,3,8,9'); p.add_argument('--mem', default='2g')
    p.add_argument('--sizes', default='1,10,25'); p.add_argument('--conc', default='10,25')
    p.add_argument('--modes', default='declared,chunked'); p.add_argument('--reps', type=int, default=3)
    p.add_argument('--rate', default='2M'); p.add_argument('--tag', default='')
    a = p.parse_args()
    os.makedirs(a.out, exist_ok=True)
    db = 'bench_doc_' + a.impl.replace('-', '_')
    sh('docker', 'exec', 'hrds-db', 'psql', '-U', 'postgres', '-qtA', '-c', f'drop database if exists {db}',
       '-c', f'create database {db}')
    _, _ = start(a, a.image, db)  # migrations
    sub = subscribe(db)
    sh('docker', 'rm', '-f', 'doc-app')
    path = os.path.join(a.out, 'docmem.csv')
    new = not os.path.exists(path)
    f = open(path, 'a', newline='')
    w = csv.writer(f)
    if new:
        w.writerow(['impl', 'mem_limit', 'cpus', 'mode', 'size_mib', 'conc', 'rep', 'startup_s', 'idle_mib',
                    'idle_anon_mib', 'max_current_mib', 'peak_mib', 'startup_peak_mib', 'delta_current_mib',
                    'delta_peak_mib', 'after_mib', 'anon_at_end_mib', 'ok', 'failed', 'codes', 'median_s',
                    'max_s', 'oom_kill'])
    for mode in a.modes.split(','):
        for size in [int(s) for s in a.sizes.split(',')]:
            for n in [int(c) for c in a.conc.split(',')]:
                for rep in range(1, a.reps + 1):
                    label = f'{a.impl}{a.tag} {mode} {size}m c{n} r{rep}'
                    if subprocess.run([os.path.join(REPO, 'scripts', 'loadcheck.py'),
                                       os.path.join(a.out, 'precheck.log'), label]).returncode != 0:
                        with open(os.path.join(a.out, 'skipped.txt'), 'a') as sk:
                            sk.write(label + '\n')
                        continue
                    up = os.popen('uptime').read().strip()
                    startup, cg = start(a, a.image, db)
                    url = doc_url(sub, mode, size)
                    for _ in range(3):
                        download(a, url, 1, '')
                    time.sleep(10)
                    startup_peak = read_int(cg + '/memory.peak')
                    idle = read_int(cg + '/memory.current')
                    idle_anon = stat(cg)['anon']
                    samples = []
                    stop = threading.Event()

                    def sampler():
                        while not stop.is_set():
                            try:
                                samples.append(read_int(cg + '/memory.current'))
                            except OSError:
                                return
                            time.sleep(0.05)
                    t = threading.Thread(target=sampler); t.start()
                    res = download(a, url, n, a.rate)
                    stop.set(); t.join()
                    try:
                        peak = read_int(cg + '/memory.peak')
                        end_anon = stat(cg)['anon']
                        time.sleep(10)
                        after = read_int(cg + '/memory.current')
                        events = open(cg + '/memory.events').read().split()
                        oom = dict(zip(events[::2], events[1::2])).get('oom_kill', '0')
                    except OSError:  # the container stopped, so its cgroup is gone
                        peak, end_anon, after = max(samples), 0, 0
                        oom = 'stopped:' + sh('docker', 'inspect', '-f', 'oom={{.State.OOMKilled}} exit={{.State.ExitCode}}', 'doc-app', check=False)
                    ok = sum(1 for c, s, _ in res if c == '200' and int(s) == SIZES_BYTES[size])
                    codes = ' '.join(sorted({c for c, _, _ in res}))
                    times = sorted(float(x) for _, _, x in res) or [0.0]
                    row = [a.impl + a.tag, a.mem, a.cpus, mode, size, n, rep, round(startup, 2), mib(idle),
                           mib(idle_anon), mib(max(samples)), mib(peak), mib(startup_peak),
                           mib(max(samples) - idle), mib(peak - idle), mib(after), mib(end_anon), ok, n - ok,
                           codes, times[len(times) // 2], times[-1], oom]
                    w.writerow(row); f.flush()
                    with open(os.path.join(a.out, f'{a.impl}{a.tag}-{mode}-{size}m-c{n}-r{rep}-mem.txt'), 'w') as m:
                        m.write(f'# {up}\n' + '\n'.join(str(mib(s)) for s in samples) + '\n')
                    if ok != n:
                        with open(os.path.join(a.out, f'{a.impl}{a.tag}-{mode}-{size}m-c{n}-r{rep}-logs.txt'), 'w') as m:
                            m.write(sh('docker', 'logs', '--tail', '200', 'doc-app', check=False))
                    print(','.join(map(str, row)), flush=True)
                    sh('docker', 'rm', '-f', 'doc-app')


if __name__ == '__main__':
    main()
