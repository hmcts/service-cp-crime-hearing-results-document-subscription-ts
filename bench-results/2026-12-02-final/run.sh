#!/usr/bin/env bash
# Final COE02 benchmark session, 2–3 Dec 2026: Java | TS parity | TS main (all code reviews applied), all three services,
# A failed step is logged and the session continues. Phases: small, medium, large (argument picks one; default all).
set -uo pipefail
MOJ=${MOJ:?set MOJ to the folder that holds the repos}
SMALL=$MOJ/case-urn-mapper-java-vs-ts
MED=$MOJ/service-cp-crime-hearing-results-document-subscription-ts
LARGE=$MOJ/amc-CaseMan-ts/apps/api-ts
P="WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5"
step() { echo "== $(date -u +%FT%TZ) $*"; }
run() { step "$1"; shift; "$@" || echo "!! $(date -u +%FT%TZ) FAILED (exit $?): $*"; }
want() { [ "${1:-all}" = all ] || [ "$1" = "$2" ]; }
PHASE=${1:-all}
step "session start; commits: small $(git -C $SMALL rev-parse --short HEAD), medium $(git -C $MED rev-parse --short HEAD), large $(git -C $LARGE rev-parse --short HEAD)"

# ---------------------------------------------------------------- small: case-urn-mapper
if want "$PHASE" small; then
  cd $SMALL
  R=bench-results/20261202-final; mkdir -p $R; date -u +%FT%TZ > $R/session-start.txt
  IM="java:urnmapper-java:latest ts:urnmapper-ts:main ts-main:urnmapper-ts:review-dec02"
  SP="$P STUB_CPUSET=1,7 LOADCHECK=1"
  run "small cpu1" env $SP CPUS=1 APP_CPUSET=4   IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
  run "small cpu2" env $SP CPUS=2 APP_CPUSET=4,5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
  run "small cpu1 java warmup180" env $SP CPUS=1 APP_CPUSET=4   WARMUP=180 IMPLS=java:urnmapper-java:latest OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
  run "small cpu2 java warmup180" env $SP CPUS=2 APP_CPUSET=4,5 WARMUP=180 IMPLS=java:urnmapper-java:latest OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
  docker rm -f $(docker ps -aq --filter network=urnmapper-bench) >/dev/null 2>&1
fi

# ---------------------------------------------------------------- medium: hearing-results document subscription
if want "$PHASE" medium; then
  cd $MED
  R=bench-results/2026-12-02-final; mkdir -p $R; date -u +%FT%TZ > $R/session-start.txt
  run "medium stack up" stack/up.sh
  step "medium: wait for the Service Bus emulator, create its queues (run-ts.sh once), pin the stack"
  for _ in $(seq 1 120); do docker logs hrds-servicebus 2>&1 | grep -qi "Emulator Service is Successfully Up" && break; sleep 5; done
  run "medium run-ts (queues)" stack/run-ts.sh; docker rm -fv hrds-ts >/dev/null 2>&1
  docker rm -f hrds-java >/dev/null 2>&1
  docker update --cpuset-cpus 1,7 hrds-db hrds-artemis hrds-wiremock >/dev/null
  docker update --cpuset-cpus 0,6 hrds-servicebus >/dev/null   # hrds-sqledge left unpinned (re-pinning crashes it)
  IM="java-fixed:hrds-java:fixed ts:hrds-ts:latest ts-main:hrds-ts:review-dec02"
  JF="java-fixed:hrds-java:fixed"
  run "medium cpu1" env $P CPUS=1 APP_CPUSET=4   IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
  run "medium cpu2" env $P CPUS=2 APP_CPUSET=4,5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
  run "medium cpu1 java warmup180" env $P CPUS=1 APP_CPUSET=4   WARMUP=180 IMPLS="$JF" OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
  run "medium cpu2 java warmup180" env $P CPUS=2 APP_CPUSET=4,5 WARMUP=180 IMPLS="$JF" OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
  step "medium doc-memory"
  docker rm -f bench-blob >/dev/null 2>&1
  docker run -d --name bench-blob --network hrds --cpuset-cpus 1,7 -v $MOJ/bench-pdfs:/pdf:ro \
    -v "$PWD/scripts/doc-memory/blob-server.mjs:/srv.mjs:ro" --entrypoint node hrds-ts:latest /srv.mjs >/dev/null
  sleep 2
  run "medium register stubs" scripts/doc-memory/register-stubs.sh
  for e in java-fixed:hrds-java:fixed ts:hrds-ts:latest ts-main:hrds-ts:review-dec02; do
    run "medium doc-memory ${e%%:*}" scripts/doc-memory/docmem.py $R/doc-memory ${e%%:*} ${e#*:} --cpus 2 --cpuset 4,5 \
      --client-cpuset 2,3,8,9 --mem 2g --modes declared,chunked --sizes 10 --conc 10,25 --reps 3 --rate 2M
  done
  docker rm -f bench-blob >/dev/null 2>&1
  run "medium stack down" stack/down.sh
fi

# ---------------------------------------------------------------- large: CaseMan API
if want "$PHASE" large; then
  cd $LARGE
  export RESULTS=bench-results/20261202-final/bench CR_TAG=review-dec02
  S=bench-results/20261130-ms05/bench
  mkdir -p $RESULTS; date -u +%FT%TZ > $RESULTS/session-start.txt
  docker rm -f caseman-wiremock >/dev/null 2>&1
  docker run -d --name caseman-wiremock --network caseman -p 8090:8080 \
    -v "$PWD/../../.wiremock/mappings:/home/wiremock/mappings:ro" -v "$PWD/../../.wiremock/__files:/home/wiremock/__files:ro" \
    wiremock/wiremock:3.7.0 --global-response-templating >/dev/null
  docker update --cpuset-cpus 1,7 caseman-oracle caseman-wiremock >/dev/null
  sleep 5
  sqlq() { docker exec -i caseman-oracle sqlplus -s CASEMAN/caseman123@FREEPDB1 | tr -d '[:space:]'; }
  drain() { # build any queued document bundles with a worker container, so worker-on runs start from an empty queue
    local q; q=$(printf "set feedback off heading off\nselect count(*) from collab_document_bundles where status = 'queued' or refresh_requested = 1;\n" | sqlq)
    [ "$q" = 0 ] && return 0
    step "large: draining $q queued bundle(s)"
    docker rm -f caseman-drain >/dev/null 2>&1
    docker run -d --name caseman-drain --network caseman --cpuset-cpus 4,5 \
      -e SPRING_DATASOURCE_URL=jdbc:oracle:thin:@caseman-oracle:1521/FREEPDB1 -e SPRING_DATASOURCE_USERNAME=CASEMAN \
      -e SPRING_DATASOURCE_PASSWORD=caseman123 -e CASEMAN_RUN_MODE=worker \
      $(for k in IDAM S2S PRD CRD FEES PAYMENT; do echo "-e ${k}_BASE_URL=http://caseman-wiremock:8080"; done) \
      sups-caseman-api:review-dec02 >/dev/null
    for _ in $(seq 1 120); do
      sleep 10
      q=$(printf "set feedback off heading off\nselect count(*) from collab_document_bundles where status = 'queued' or refresh_requested = 1;\n" | sqlq)
      [ "$q" = 0 ] && break
    done
    docker logs --tail 5 caseman-drain 2>&1 | sed 's/^/   drain: /'
    docker rm -f caseman-drain >/dev/null 2>&1
    step "large: queue now $q"
  }
  for c in 1 2; do
    for impl in java crf crf-worker cr cr-worker cr-api; do
      drain; run "large cpu$c $impl" $S/throughput.sh $c http-cpu$c $impl
    done
    drain; run "large cpu$c java warmup180" env WARMUP=180 $S/throughput.sh $c http-cpu$c-java-warmup180 java
  done
  drain; run "large cpu2 repeat cr (case, documents)" env ONLY="case documents" $S/throughput.sh 2 http-cpu2-repeat cr
  for impl in cr cr-split crf java; do drain; run "large pod-memory $impl" $S/pod-memory.sh $impl; done
  docker rm -f caseman-wiremock >/dev/null 2>&1
fi
step "session done"
