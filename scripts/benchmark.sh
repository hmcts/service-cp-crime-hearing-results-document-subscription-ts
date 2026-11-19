#!/usr/bin/env bash
# Compares service images on startup time, memory, HTTP throughput and queue drain time. Each image
# runs alone with the same CPU and memory limits, against the shared local stack (stack/up.sh):
# Postgres, the Service Bus emulator, WireMock for Material and callbacks, and Artemis for audit.
#
#   scripts/benchmark.sh                                  # all images, defaults below
#   CPUS=2 RUNS=3 IMPLS="java:hrds-java:original ts:hrds-ts:latest" scripts/benchmark.sh
#   CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 scripts/benchmark.sh   # pinned, 3 measured runs
#
# APP_CPUSET and WRK_CPUSET pin the service and wrk to cores (--cpuset-cpus) as well as --cpus.
# LOAD_RUNS repeats each measured run after the one warm-up. ONLY="scenario ..." runs just those load
# scenarios and no startup runs, appending to an existing OUT (to re-run a skipped or spread scenario).
# Before the startups and each scenario, scripts/loadcheck.py records `uptime` and the top 5 processes outside the
# benchmark in precheck.log, and waits up to 5 minutes for their load to fall to 2 or below; if it does not, the
# scenario is skipped and listed in skipped.txt. Each measured run's outside load is logged there too.
# Memory is read from the container's cgroup (v2): memory.current sampled every 200 ms, and memory.peak;
# mem_mib is memory.current less inactive_file, which is what `docker stats` reports.
#
# Needs bench-wrk (docker build -t bench-wrk scripts/wrk). Only one service may use the emulator's
# queues at a time, so stop hrds-java and hrds-ts first.
#
# Queue load (QUEUE_LOAD=true: POST /notifications under wrk, and a queue drain test) is off by default.
# The Service Bus emulator manages only 30-55 sends a second and stalls for about 31 s at a time, so
# against it those scenarios measure the emulator; run them against a real Service Bus namespace.
set -euo pipefail

CPUS=${CPUS:-1}
MEM=${MEM:-1g}
RUNS=${RUNS:-5}
WARMUP=${WARMUP:-30}
DURATION=${DURATION:-30}
CONNECTIONS=${CONNECTIONS:-50}
DRAIN_EVENTS=${DRAIN_EVENTS:-200}
QUEUE_LOAD=${QUEUE_LOAD:-false}
LOAD_RUNS=${LOAD_RUNS:-1}
ONLY=${ONLY:-}
APP_CPUSET=${APP_CPUSET:-}
WRK_CPUSET=${WRK_CPUSET:-}
IMPLS=(${IMPLS:-java:hrds-java:original java-fixed:hrds-java:fixed ts:hrds-ts:latest})
OUT=${OUT:-bench-results/$(date +%Y%m%d-%H%M%S)-cpu${CPUS}}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
NET=hrds
PORT=4560
OWNER=aaaaaaaa-0000-4000-8000-000000000001
SB='Endpoint=sb://hrds-servicebus;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;'
SB_ADMIN='Endpoint=sb://hrds-servicebus:5300;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;'

mkdir -p "$OUT"
now_ms() { perl -MTime::HiRes=time -e 'printf "%.0f\n", time*1000'; }
cgroup() { echo "/sys/fs/cgroup/system.slice/docker-$(docker inspect -f '{{.Id}}' "$1").scope"; }
# MiB as docker stats reports it: memory.current less inactive_file.
cg_mem() { awk -v c="$(cat "$1/memory.current")" '$1=="inactive_file"{printf "%.1f\n", (c-$2)/1048576}' "$1/memory.stat"; }
cg_mib() { awk '{printf "%.1f\n", $1/1048576}' "$1/$2"; }
mem_mib() { cg_mem "$(cgroup "$1")"; }
psql() { docker exec hrds-db psql -U postgres -qtA "$@"; }
token() { # azp -> unsigned JWT; AUTH_MODE=OFF reads azp without checking the signature
  local h p
  h=$(printf '{"alg":"RS256","typ":"JWT"}' | base64 | tr '+/' '-_' | tr -d '=\n')
  p=$(printf '{"azp":"%s","roles":["app.read","app.write"]}' "$1" | base64 | tr '+/' '-_' | tr -d '=\n')
  echo "$h.$p.c2ln"
}

cleanup() { # records how the container ended (an OOM kill shows here), then removes it
  docker inspect bench-app --format "{{.Name}} {{.Config.Image}} status={{.State.Status}} oom={{.State.OOMKilled}} exit={{.State.ExitCode}}" \
    >>"$OUT/containers.log" 2>/dev/null || true
  docker rm -f bench-app >/dev/null 2>&1 || true
}
trap cleanup EXIT

start_app() { # name image db [extra env...] -> prints ms from `docker run` to first healthy response
  local name=$1 image=$2 db=$3 t0
  shift 3
  local runtime=(-e NODE_EXTRA_CA_CERTS=/certs/ca.pem)
  [[ $name == java* ]] && runtime=(-e 'JAVA_TOOL_OPTIONS=-Djavax.net.ssl.trustStore=/certs/truststore.p12 -Djavax.net.ssl.trustStorePassword=changeit')
  t0=$(now_ms)
  local pin=()
  [ -n "$APP_CPUSET" ] && pin=(--cpuset-cpus "$APP_CPUSET")
  docker run -d --name bench-app --network "$NET" -p "$PORT:4550" --cpus "$CPUS" "${pin[@]}" --memory "$MEM" \
    -v "$ROOT/stack/certs:/certs:ro" "${runtime[@]}" \
    -e "DATASOURCE_URL=jdbc:postgresql://hrds-db:5432/$db" \
    -e ENVIRONMENT_NAME=DEVELOPER -e AUTH_MODE=OFF -e AZURE_VAULT_ENABLED=false -e MATERIAL_CLIENT_URL=http://wiremock:8080 \
    -e ARTEMIS_HOST_PRIMARY=hrds-artemis -e ARTEMIS_HOST_SECONDARY=hrds-artemis \
    -e "AZURE_SERVICE_BUS_URI=$SB" -e "AZURE_SERVICE_BUS_ADMIN_URI=$SB_ADMIN" "$@" "$image" >/dev/null
  until curl -sf -o /dev/null "http://localhost:$PORT/actuator/health"; do perl -e 'select(undef,undef,undef,0.02)'; done
  echo $(($(now_ms) - t0))
}

load() { # name label path [lua]
  local name=$1 label=$2 path=$3 script=${4:-} sampler peak cg rep tag during
  if [ -n "$ONLY" ] && [[ " $ONLY " != *" $label "* ]]; then return; fi
  if ! "$ROOT/scripts/loadcheck.py" "$OUT/precheck.log" "$name $label"; then
    echo "$name $label" >>"$OUT/skipped.txt"
    return
  fi
  local wpin=()
  [ -n "$WRK_CPUSET" ] && wpin=(--cpuset-cpus "$WRK_CPUSET")
  local wrk=(docker run --rm --network "$NET" --cpus 3 "${wpin[@]}" -v "$ROOT/scripts/wrk:/scripts:ro" bench-wrk -t3 -c "$CONNECTIONS"
    -H "Authorization: Bearer $(token $OWNER)")
  local extra=()
  [ -n "$script" ] && extra=(-s "/scripts/$script")
  # What else was running: the load average and the containers up, before each scenario.
  { echo "== $(date -u +%FT%TZ) $name $label: $(uptime)"; docker ps --format '{{.Names}}' | tr '\n' ' '; echo; } >>"$OUT/precheck.log"
  "${wrk[@]}" -d "${WARMUP}s" "${extra[@]}" "http://bench-app:4550$path" >/dev/null
  # summary.lua's done() is appended through a wrapper so it combines with the request scripts.
  if [ -n "$script" ]; then
    cat "$ROOT/scripts/wrk/$script" "$ROOT/scripts/wrk/summary.lua" >"$ROOT/scripts/wrk/.run.lua"
  else
    cp "$ROOT/scripts/wrk/summary.lua" "$ROOT/scripts/wrk/.run.lua"
  fi
  cg=$(cgroup bench-app)
  for rep in $(seq 1 "$LOAD_RUNS"); do
    tag=$label
    [ "$LOAD_RUNS" -gt 1 ] && tag=$label-r$rep
    # Samples: memory.current less inactive_file (as docker stats), and memory.current, in MiB.
    (while true; do echo "$(cg_mem "$cg") $(cg_mib "$cg" memory.current)"; sleep 0.2; done) >"$OUT/$name-$tag-mem.txt" &
    sampler=$!
    "$ROOT/scripts/loadcheck.py" "$OUT/precheck.log" "$name $tag" --during --window "$((DURATION - 2))" &
    during=$!
    "${wrk[@]}" -d "${DURATION}s" -s /scripts/.run.lua "http://bench-app:4550$path" | tail -1 >"$OUT/$name-$tag.json"
    kill "$sampler"
    wait "$sampler" 2>/dev/null || true
    wait "$during" || true
    peak=$(sort -n "$OUT/$name-$tag-mem.txt" | tail -1 | cut -d' ' -f1)
    node -e '
      const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const rps = (r.requests / (r.duration_us / 1e6)).toFixed(0);
      console.log([process.argv[2], process.argv[3], rps, r.p50_ms, r.p90_ms, r.p99_ms,
        r.non2xx, r.socket_errors, process.argv[4], process.argv[5], process.argv[6]].join(","));
    ' "$OUT/$name-$tag.json" "$name" "$label" "$peak" "$(sort -n -k2 "$OUT/$name-$tag-mem.txt" | tail -1 | cut -d' ' -f2)" \
      "$(cg_mib "$cg" memory.peak)" | tee -a "$OUT/load.csv"
  done
}

reset_state() { # db: no subscriptions, empty queues, empty WireMock journal
  # TRUNCATE, not DELETE: after the create scenario each table holds ~150k rows, and the DELETE ran for over 12 min.
  psql -d "$1" -c 'truncate client_hmac, client_events, client, document_mapping restart identity cascade' \
    -c 'vacuum analyze client_hmac, client_events, client, document_mapping' 2>/dev/null || true
  (cd "$ROOT" && npx tsx scripts/sb-purge.ts >/dev/null)
  curl -sf -X DELETE localhost:8081/__admin/requests >/dev/null
}

subscribe_owner() { # -> subscription id of the benchmark's single subscriber
  curl -sf -X POST "http://localhost:$PORT/client-subscriptions" -H 'Content-Type: application/json' \
    -H "Authorization: Bearer $(token $OWNER)" \
    -d '{"notificationEndpoint":{"callbackUrl":"https://wiremock:8443/callback/bench"},"eventTypes":["PRISON_COURT_REGISTER_GENERATED"]}' |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).clientSubscriptionId))'
}

curl -sf -X POST localhost:8081/__admin/mappings -d '{"request":{"method":"POST","urlPathPattern":"/callback/.*"},"response":{"status":200,"jsonBody":{"status":"accepted"}}}' >/dev/null
[ -f "$OUT/startup.csv" ] || echo "impl,run,startup_ms,idle_mib,idle_current_mib,peak_mib" >"$OUT/startup.csv"
# peak_mib: highest sample as docker stats; peak_current_mib: highest memory.current sample;
# cgroup_peak_mib: the container's memory.peak so far (start-up and every earlier scenario included).
[ -f "$OUT/load.csv" ] || echo "impl,scenario,req_per_sec,p50_ms,p90_ms,p99_ms,non2xx,socket_errors,peak_mib,peak_current_mib,cgroup_peak_mib" >"$OUT/load.csv"
[ -f "$OUT/drain.csv" ] || echo "impl,events,drain_ms,events_per_sec,callbacks" >"$OUT/drain.csv"

for entry in "${IMPLS[@]}"; do
  name=${entry%%:*}
  image=${entry#*:}
  db="bench_${name//-/_}"
  psql -c "drop database if exists $db" -c "create database $db"
  reset_state postgres

  # The first start runs the migrations; the measured starts find the schema in place.
  start_app "$name" "$image" "$db" >/dev/null
  cleanup
  if [ -z "$ONLY" ] && ! "$ROOT/scripts/loadcheck.py" "$OUT/precheck.log" "$name startup"; then
    echo "$name startup" >>"$OUT/skipped.txt"
  fi
  for run in $(seq 1 "$RUNS"); do
    { [ -n "$ONLY" ] || grep -qx "$name startup" "$OUT/skipped.txt" 2>/dev/null; } && break
    ms=$(start_app "$name" "$image" "$db")
    sleep 5
    cg=$(cgroup bench-app)
    echo "$name,$run,$ms,$(cg_mem "$cg"),$(cg_mib "$cg" memory.current),$(cg_mib "$cg" memory.peak)" | tee -a "$OUT/startup.csv"
    cleanup
  done

  start_app "$name" "$image" "$db" >/dev/null
  reset_state "$db"
  sub=$(subscribe_owner)
  load "$name" health /actuator/health
  load "$name" event-types /event-types
  load "$name" get-subscription "/client-subscriptions/$sub"

  if [ "$QUEUE_LOAD" = true ]; then
    # Queue drain: post events as fast as the API takes them, then time until every callback lands.
    (cd "$ROOT" && SERVICE_URL="http://localhost:$PORT" EVENTS=$DRAIN_EVENTS npx tsx scripts/drain-check.ts) |
      sed "s/^/$name,/" | tee -a "$OUT/drain.csv"

    # POST /notifications with the processors running, so the API competes with the queue work as in
    # production. The backlog it leaves is purged before the next scenario.
    load "$name" notify /notifications notify.lua
    cleanup
    reset_state "$db"
    start_app "$name" "$image" "$db" >/dev/null
  fi

  # Each create adds a subscriber, so this runs last.
  load "$name" create /client-subscriptions create.lua
  cleanup
  reset_state "$db"
done

rm -f "$ROOT/scripts/wrk/.run.lua"
echo "Results in $OUT"
