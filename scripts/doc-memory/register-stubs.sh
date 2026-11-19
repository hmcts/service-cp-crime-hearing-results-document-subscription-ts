#!/usr/bin/env bash
# Points Material's content URL for the doc-memory test documents at bench-blob (WireMock admin API, not persisted):
# material d0c00000-0000-4000-8000-000000{01,02}{0001,0010,0025} -> http://bench-blob:8080/blob/{declared,chunked}-{1,10,25}m.pdf
set -euo pipefail
for size in 1 10 25; do
  for pair in declared:01 chunked:02; do
    mode=${pair%%:*} code=${pair#*:} pad=$(printf %04d $size)
    curl -sf -X POST localhost:8081/__admin/mappings -d "{\"id\":\"b1000000-0000-4000-8000-000000$code$pad\",\"priority\":1,
      \"request\":{\"method\":\"GET\",\"url\":\"/material-query-api/query/api/rest/material/material/d0c00000-0000-4000-8000-000000$code$pad/content\"},
      \"response\":{\"status\":200,\"headers\":{\"Content-Type\":\"text/uri-list\"},\"body\":\"http://bench-blob:8080/blob/$mode-${size}m.pdf\"}}" >/dev/null
  done
done
echo registered
