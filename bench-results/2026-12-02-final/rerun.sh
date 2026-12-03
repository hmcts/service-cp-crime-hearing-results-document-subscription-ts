#!/usr/bin/env bash
# Re-runs of the sets that the load gate flagged (LOADED) or skipped in run-all.sh, 2 Dec 2026 17:00–19:00 UTC
# (one browser tab at ~100% of a core). The first attempts are kept; these go to *-rerun directories.
# Starts after run-all.sh has finished. Large: added here once its own gate results are known.
set -uo pipefail
MOJ=${MOJ:?set MOJ to the folder that holds the repos}
SMALL=$MOJ/case-urn-mapper-java-vs-ts
MED=$MOJ/service-cp-crime-hearing-results-document-subscription-ts
P="WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5"
step() { echo "== $(date -u +%FT%TZ) $*"; }
run() { step "$1"; shift; "$@" || echo "!! $(date -u +%FT%TZ) FAILED (exit $?): $*"; }
while pgrep -f "bench-final-20261202/run-all.sh" >/dev/null; do sleep 60; done
step "rerun start"

cd $SMALL
R=bench-results/20261202-final
SP="$P STUB_CPUSET=1,7 LOADCHECK=1"
run "small cpu1 java warmup180 rerun" env $SP CPUS=1 APP_CPUSET=4   WARMUP=180 IMPLS=java:urnmapper-java:latest OUT=$R/cpu1-java-warmup180-rerun scripts/benchmark.sh
run "small cpu2 java warmup180 rerun" env $SP CPUS=2 APP_CPUSET=4,5 WARMUP=180 IMPLS=java:urnmapper-java:latest OUT=$R/cpu2-java-warmup180-rerun scripts/benchmark.sh
run "small cpu1 ts-main cached rerun" env $SP CPUS=1 APP_CPUSET=4 ONLY=cached IMPLS=ts-main:urnmapper-ts:review-dec02 OUT=$R/cpu1-rerun scripts/benchmark.sh
docker rm -f $(docker ps -aq --filter network=urnmapper-bench) >/dev/null 2>&1

cd $MED
R=bench-results/2026-12-02-final
run "medium stack up" stack/up.sh
for _ in $(seq 1 120); do docker logs hrds-servicebus 2>&1 | grep -qi "Emulator Service is Successfully Up" && break; sleep 5; done
run "medium run-ts (queues)" stack/run-ts.sh; docker rm -fv hrds-ts hrds-java >/dev/null 2>&1
docker update --cpuset-cpus 1,7 hrds-db hrds-artemis hrds-wiremock >/dev/null
docker update --cpuset-cpus 0,6 hrds-servicebus >/dev/null
run "medium cpu1 rerun (all three, for one comparable set)" env $P CPUS=1 APP_CPUSET=4 IMPLS="java-fixed:hrds-java:fixed ts:hrds-ts:latest ts-main:hrds-ts:review-dec02" OUT=$R/cpu1-rerun scripts/benchmark.sh
run "medium cpu2 rerun java-fixed get-subscription" env $P CPUS=2 APP_CPUSET=4,5 ONLY=get-subscription IMPLS="java-fixed:hrds-java:fixed" OUT=$R/cpu2-rerun scripts/benchmark.sh
run "medium stack down" stack/down.sh
step "rerun done"
