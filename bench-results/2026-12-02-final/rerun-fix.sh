#!/usr/bin/env bash
# TS main with the stub secret-store bound (fix-create-leak 0fe010b, image hrds-ts:fix-create-leak):
# create soak, then full 1- and 2-CPU sets of TS parity and fixed TS main together.
set -uo pipefail
cd .
R=bench-results/2026-12-02-final
P="WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5"
IM="ts:hrds-ts:latest ts-main:hrds-ts:fix-create-leak"
step() { echo "== $(date -u +%FT%TZ) $*"; }
step "queues"; stack/run-ts.sh; docker rm -fv hrds-ts hrds-java >/dev/null 2>&1
docker update --cpuset-cpus 1,7 hrds-db hrds-artemis hrds-wiremock >/dev/null
docker update --cpuset-cpus 0,6 hrds-servicebus >/dev/null
step "create soak (fixed main)"; env WRK_CPUSET=2,3,8,9 LOAD_RUNS=10 RUNS=1 ONLY=create CPUS=1 APP_CPUSET=4 IMPLS="ts-main:hrds-ts:fix-create-leak" OUT=$R/create-soak-fix scripts/benchmark.sh
step "cpu1 ts pair (fixed main)"; env $P CPUS=1 APP_CPUSET=4 IMPLS="$IM" OUT=$R/cpu1-ts-fix scripts/benchmark.sh
step "cpu2 ts pair (fixed main)"; env $P CPUS=2 APP_CPUSET=4,5 IMPLS="$IM" OUT=$R/cpu2-ts-fix scripts/benchmark.sh
step "stack down"; stack/down.sh
step "fix rerun done"
