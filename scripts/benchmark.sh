#!/usr/bin/env bash
# Compares service images on startup time, memory, HTTP throughput and queue drain time. Each image
# runs alone with the same CPU and memory limits, against the shared local stack (stack/up.sh):
# Postgres, the Service Bus emulator, WireMock for Material and callbacks, and Artemis for audit.
#
#   scripts/benchmark.sh                                  # all images, defaults below
#   CPUS=2 RUNS=3 IMPLS="java:hrds-java:original ts:hrds-ts:latest" scripts/benchmark.sh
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
mem_mib() { docker stats --no-stream --format '{{.MemUsage}}' "$1" | awk '{v=$1; u=v; gsub(/[0-9.]/,"",u); gsub(/[^0-9.]/,"",v); if (u=="GiB") v*=1024; if (u=="KiB") v/=1024; printf "%.1f\n", v}'; }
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
  docker run -d --name bench-app --network "$NET" -p "$PORT:4550" --cpus "$CPUS" --memory "$MEM" \
    -v "$ROOT/stack/certs:/certs:ro" "${runtime[@]}" \
    -e "DATASOURCE_URL=jdbc:postgresql://hrds-db:5432/$db" \
    -e ENVIRONMENT_NAME=DEVELOPER -e AUTH_MODE=OFF -e AZURE_VAULT_ENABLED=false -e MATERIAL_CLIENT_URL=http://wiremock:8080 \
    -e ARTEMIS_HOST_PRIMARY=hrds-artemis -e ARTEMIS_HOST_SECONDARY=hrds-artemis \
    -e "AZURE_SERVICE_BUS_URI=$SB" -e "AZURE_SERVICE_BUS_ADMIN_URI=$SB_ADMIN" "$@" "$image" >/dev/null
  until curl -sf -o /dev/null "http://localhost:$PORT/actuator/health"; do perl -e 'select(undef,undef,undef,0.02)'; done
  echo $(($(now_ms) - t0))
}

load() { # name label path [lua]
  local name=$1 label=$2 path=$3 script=${4:-} sampler peak
  local wrk=(docker run --rm --network "$NET" --cpus 3 -v "$ROOT/scripts/wrk:/scripts:ro" bench-wrk -t3 -c "$CONNECTIONS"
    -H "Authorization: Bearer $(token $OWNER)")
  local extra=()
  [ -n "$script" ] && extra=(-s "/scripts/$script")
  "${wrk[@]}" -d "${WARMUP}s" "${extra[@]}" "http://bench-app:4550$path" >/dev/null
  (while true; do mem_mib bench-app; done) >"$OUT/$name-$label-mem.txt" &
  sampler=$!
  # summary.lua's done() is appended through a wrapper so it combines with the request scripts.
  if [ -n "$script" ]; then
    cat "$ROOT/scripts/wrk/$script" "$ROOT/scripts/wrk/summary.lua" >"$ROOT/scripts/wrk/.run.lua"
  else
    cp "$ROOT/scripts/wrk/summary.lua" "$ROOT/scripts/wrk/.run.lua"
  fi
  "${wrk[@]}" -d "${DURATION}s" -s /scripts/.run.lua "http://bench-app:4550$path" | tail -1 >"$OUT/$name-$label.json"
  kill "$sampler"
  wait "$sampler" 2>/dev/null || true
  peak=$(sort -n "$OUT/$name-$label-mem.txt" | tail -1)
  node -e '
    const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const rps = (r.requests / (r.duration_us / 1e6)).toFixed(0);
    console.log([process.argv[2], process.argv[3], rps, r.p50_ms, r.p90_ms, r.p99_ms,
      r.non2xx, r.socket_errors, process.argv[4]].join(","));
  ' "$OUT/$name-$label.json" "$name" "$label" "$peak" | tee -a "$OUT/load.csv"
}

reset_state() { # db: no subscriptions, empty queues, empty WireMock journal
  psql -d "$1" -c 'delete from client_hmac; delete from client_events; delete from client; delete from document_mapping' 2>/dev/null || true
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
echo "impl,run,startup_ms,idle_mib" >"$OUT/startup.csv"
echo "impl,scenario,req_per_sec,p50_ms,p90_ms,p99_ms,non2xx,socket_errors,peak_mib" >"$OUT/load.csv"
echo "impl,events,drain_ms,events_per_sec,callbacks" >"$OUT/drain.csv"

for entry in "${IMPLS[@]}"; do
  name=${entry%%:*}
  image=${entry#*:}
  db="bench_${name//-/_}"
  psql -c "drop database if exists $db" -c "create database $db"
  reset_state postgres

  # The first start runs the migrations; the measured starts find the schema in place.
  start_app "$name" "$image" "$db" >/dev/null
  cleanup
  for run in $(seq 1 "$RUNS"); do
    ms=$(start_app "$name" "$image" "$db")
    sleep 5
    echo "$name,$run,$ms,$(mem_mib bench-app)" | tee -a "$OUT/startup.csv"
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
