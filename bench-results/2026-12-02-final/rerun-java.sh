#!/usr/bin/env bash
# Java (180 s warm-up) in the same window and kernel as cpu*-ts-fix, so the medium table is one session.
set -uo pipefail
cd .
R=bench-results/2026-12-02-final
P="WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5"
step() { echo "== $(date -u +%FT%TZ) $*"; }
step "stack up"; stack/up.sh
for _ in $(seq 1 120); do docker logs hrds-servicebus 2>&1 | grep -qi "Emulator Service is Successfully Up" && break; sleep 5; done
stack/run-ts.sh; docker rm -fv hrds-ts hrds-java >/dev/null 2>&1
docker update --cpuset-cpus 1,7 hrds-db hrds-artemis hrds-wiremock >/dev/null
docker update --cpuset-cpus 0,6 hrds-servicebus >/dev/null
step "cpu1 java warmup180"; env $P CPUS=1 APP_CPUSET=4 WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" OUT=$R/cpu1-java-warmup180-fix scripts/benchmark.sh
step "cpu2 java warmup180"; env $P CPUS=2 APP_CPUSET=4,5 WARMUP=180 IMPLS="java-fixed:hrds-java:fixed" OUT=$R/cpu2-java-warmup180-fix scripts/benchmark.sh
step "stack down"; stack/down.sh
step "java rerun done"
