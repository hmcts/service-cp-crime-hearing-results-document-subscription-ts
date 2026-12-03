#!/usr/bin/env bash
# (1) Both TS builds together at 2 CPUs, for a like-for-like parity vs main set on a quiet host.
# (2) create soak, 10 x 30 s, both TS builds at 1 CPU: does TS main's memory level off under create?
set -uo pipefail
cd .
R=bench-results/2026-12-02-final
P="WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5"
IM="ts:hrds-ts:latest ts-main:hrds-ts:review-dec02"
while pgrep -f "20261202-final/rerun-ts.sh" >/dev/null; do sleep 30; done
step() { echo "== $(date -u +%FT%TZ) $*"; }
step "stack up"; stack/up.sh
for _ in $(seq 1 120); do docker logs hrds-servicebus 2>&1 | grep -qi "Emulator Service is Successfully Up" && break; sleep 5; done
stack/run-ts.sh; docker rm -fv hrds-ts hrds-java >/dev/null 2>&1
docker update --cpuset-cpus 1,7 hrds-db hrds-artemis hrds-wiremock >/dev/null
docker update --cpuset-cpus 0,6 hrds-servicebus >/dev/null
step "cpu2 ts pair"; env $P CPUS=2 APP_CPUSET=4,5 IMPLS="$IM" OUT=$R/cpu2-ts-rerun scripts/benchmark.sh
step "create soak"; env WRK_CPUSET=2,3,8,9 LOAD_RUNS=10 RUNS=1 ONLY=create CPUS=1 APP_CPUSET=4 IMPLS="$IM" OUT=$R/create-soak scripts/benchmark.sh
step "stack down"; stack/down.sh
step "medium ts rerun done"
