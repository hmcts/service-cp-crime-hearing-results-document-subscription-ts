#!/usr/bin/env bash
# The 2026-11-30 MS05 session, as run, from the repo root. Before it: stack/up.sh; wait for the emulator; stack/run-ts.sh
# once and `docker rm -fv hrds-ts` (a fresh emulator has no queues until a service creates them, and the harness purges
# them first); docker update --cpuset-cpus 1,7 hrds-db hrds-artemis hrds-wiremock; --cpuset-cpus 0,6 hrds-servicebus.
# hrds-sqledge is left unpinned: re-pinning it while running crashed SQL Server twice (README).
set -uo pipefail
R=bench-results/2026-11-30-ms05
IM="java-fixed:hrds-java:fixed ts:hrds-ts:latest ts-ms05:hrds-ts:ms05"
JF="java-fixed:hrds-java:fixed"
P="WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5"
step() { echo "== $(date -u +%FT%TZ) $*"; }
if [ "${1:-all}" = all ] || [ "$1" = http ]; then
  step cpu1;  env $P CPUS=1 APP_CPUSET=4   IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
  step cpu2;  env $P CPUS=2 APP_CPUSET=4,5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
  step cpu1-java-warmup180; env $P CPUS=1 APP_CPUSET=4   WARMUP=180 IMPLS="$JF" OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
  step cpu2-java-warmup180; env $P CPUS=2 APP_CPUSET=4,5 WARMUP=180 IMPLS="$JF" OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
fi
if [ "${1:-all}" = all ] || [ "$1" = docmem ]; then
  step doc-memory
  docker rm -f bench-blob >/dev/null 2>&1
  docker run -d --name bench-blob --network hrds --cpuset-cpus 1,7 -v ${PDFS:?set PDFS to a folder of test PDFs}:/pdf:ro \
    -v "$PWD/scripts/doc-memory/blob-server.mjs:/srv.mjs:ro" --entrypoint node hrds-ts:latest /srv.mjs >/dev/null
  sleep 2
  scripts/doc-memory/register-stubs.sh
  for e in java-fixed:hrds-java:fixed ts:hrds-ts:latest ts-ms05:hrds-ts:ms05; do
    step "doc-memory ${e%%:*}"
    scripts/doc-memory/docmem.py $R/doc-memory ${e%%:*} ${e#*:} --cpus 2 --cpuset 4,5 --client-cpuset 2,3,8,9 \
      --mem 2g --modes declared,chunked --sizes 10 --conc 10,25 --reps 3 --rate 2M
  done
  docker rm -f bench-blob >/dev/null
fi
step done
