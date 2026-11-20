#!/usr/bin/env bash
# The 2026-11-20 runs: the idiomatic variant and the parity port (control), with the scripts, pinning
# and settings of bench-results/2026-11-19-linux. Pins the stack as that
# run did (hrds-db, hrds-artemis, hrds-wiremock on 1,7; hrds-servicebus, hrds-sqledge on 0,6) and puts
# it back afterwards, and records the kernel's power-management log lines before and
# after each phase.
#
#   bench-results/2026-11-20-idiomatic/run.sh throughput|repeat|java|docmem|docmem-repeat
set -euo pipefail
cd "$(dirname "$0")/../.."
R=bench-results/2026-11-20-idiomatic
PHASE=${1:?throughput, repeat, java, docmem or docmem-repeat}

systemd-inhibit --what=sleep:idle --who=idiomatic-bench --why="idiomatic benchmarks" sleep 6h &
INHIBIT=$!
ORIGINAL=$(for c in hrds-db hrds-artemis hrds-wiremock hrds-servicebus hrds-sqledge; do
  echo "$c $(docker inspect -f '{{.HostConfig.CpusetCpus}}' "$c")"
done)
restore() {
  echo "$ORIGINAL" | while read -r c cpus; do docker update --cpuset-cpus "${cpus:-0-11}" "$c" >/dev/null; done
  kill "$INHIBIT" 2>/dev/null || true
}
trap restore EXIT
for c in hrds-db hrds-artemis hrds-wiremock; do docker update --cpuset-cpus 1,7 "$c" >/dev/null; done
for c in hrds-servicebus hrds-sqledge; do docker update --cpuset-cpus 0,6 "$c" >/dev/null; done

suspend_check() {
  echo "== $(date -u +%FT%TZ) $1: suspend_stats/success=$(cat /sys/power/suspend_stats/success)" \
    "uptime: $(uptime)" >>"$R/suspend.log"
  journalctl -k -b --no-pager -q --since "-${2:-1}min" 2>/dev/null | grep -Ei 'suspend|PM: |resume' >>"$R/suspend.log" || true
}

IM="ts-idiomatic:hrds-ts:idiomatic ts-parity:hrds-ts:latest"
case $PHASE in
  throughput)
    suspend_check start
    CPUS=1 APP_CPUSET=4 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu1 scripts/benchmark.sh
    suspend_check cpu1 60
    CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 IMPLS="$IM" OUT=$R/cpu2 scripts/benchmark.sh
    suspend_check cpu2 60
    ;;
  repeat)
    # Scenarios whose 3 repetitions spread by more than 10%, with the parity port alongside.
    CPUS=1 APP_CPUSET=4 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 ONLY=create IMPLS="$IM" OUT=$R/cpu1-create-repeat \
      scripts/benchmark.sh
    suspend_check repeat 30
    ;;
  java)
    # The parity control ran 3-7% faster than on 2026-11-19, so Java is measured again in this session,
    # as on 2026-11-19: hrds-java:fixed with a 180 s warm-up.
    J=java-fixed:hrds-java:fixed
    CPUS=1 APP_CPUSET=4 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 WARMUP=180 IMPLS=$J OUT=$R/cpu1-java-warmup180 scripts/benchmark.sh
    suspend_check java-cpu1 60
    CPUS=2 APP_CPUSET=4,5 WRK_CPUSET=2,3,8,9 LOAD_RUNS=3 RUNS=5 WARMUP=180 IMPLS=$J OUT=$R/cpu2-java-warmup180 scripts/benchmark.sh
    suspend_check java-cpu2 60
    ;;
  docmem | docmem-repeat)
    # bench-blob serves the PDFs (scripts/doc-memory/mkpdf.py, padded to docmem.py's byte sizes).
    PDFS=${PDFS:?set PDFS to a folder of test PDFs}
    docker rm -f bench-blob >/dev/null 2>&1 || true
    docker run -d --name bench-blob --network hrds --cpuset-cpus 1,7 -v "$PDFS:/pdf:ro" \
      -v "$PWD/scripts/doc-memory/blob-server.mjs:/srv.mjs:ro" --entrypoint node hrds-ts:latest /srv.mjs >/dev/null
    scripts/doc-memory/register-stubs.sh
    suspend_check docmem-start
    common=(--cpus 2 --cpuset 4,5 --client-cpuset 2,3,8,9 --mem 2g --reps 3 --rate 2M)
    if [ "$PHASE" = docmem ]; then
      scripts/doc-memory/docmem.py $R/doc-memory ts-idiomatic hrds-ts:idiomatic "${common[@]}" \
        --modes declared,chunked --sizes 10 --conc 10,25
      scripts/doc-memory/docmem.py $R/doc-memory ts-idiomatic hrds-ts:idiomatic "${common[@]}" \
        --modes declared,chunked --sizes 1,25 --conc 10
    else
      # The cases the load check skipped (doc-memory/skipped.txt), appended to the same docmem.csv.
      scripts/doc-memory/docmem.py $R/doc-memory ts-idiomatic hrds-ts:idiomatic "${common[@]}" \
        --modes chunked --sizes 25 --conc 10
      scripts/doc-memory/docmem.py $R/doc-memory ts-idiomatic hrds-ts:idiomatic --cpus 2 --cpuset 4,5 \
        --client-cpuset 2,3,8,9 --mem 2g --reps 1 --rate 2M --modes declared --sizes 10 --conc 10
    fi
    suspend_check docmem 120
    docker rm -f bench-blob >/dev/null
    ;;
esac
