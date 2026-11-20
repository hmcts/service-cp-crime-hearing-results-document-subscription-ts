#!/usr/bin/env bash
# Starts a built image against Postgres and the TLS Artemis, then checks real requests: health, the
# event types (a database read, audited), and a subscription created and read back. Service Bus
# processors are not started (AZURE_SERVICE_BUS_AUTO_START_PROCESSORS=false), so no emulator is
# needed. Used by CI; locally it runs against the stack (stack/up.sh).
#
#   scripts/smoke-image.sh [image]
#
# Settings (defaults suit both CI and the local stack): PG_URL (JDBC), ARTEMIS_HOST, SMOKE_PORT.
set -euo pipefail
IMAGE=${1:-hrds-ts:latest}
PG_URL=${PG_URL:-jdbc:postgresql://localhost:5433/postgres}
ARTEMIS_HOST=${ARTEMIS_HOST:-localhost}
PORT=${SMOKE_PORT:-4570}
NAME=hrds-smoke
CERTS=$(cd "$(dirname "$0")/../stack/certs" && pwd)
BASE=http://localhost:$PORT

fail() {
  echo "smoke: $*" >&2
  docker logs "$NAME" 2>&1 | tail -50 >&2
  exit 1
}
HEADERS=$(mktemp)
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -f "$HEADERS"' EXIT

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --network host -v "$CERTS:/certs:ro" \
  -e NODE_EXTRA_CA_CERTS=/certs/ca.pem -e SERVER_PORT="$PORT" \
  -e DATASOURCE_URL="$PG_URL" -e ENVIRONMENT_NAME=DEVELOPER -e AUTH_MODE=OFF -e AZURE_VAULT_ENABLED=false \
  -e ARTEMIS_HOST_PRIMARY="$ARTEMIS_HOST" -e ARTEMIS_HOST_SECONDARY="$ARTEMIS_HOST" \
  -e AZURE_SERVICE_BUS_AUTO_START_PROCESSORS=false \
  "$IMAGE" >/dev/null

for _ in $(seq 1 60); do
  curl -sf "$BASE/actuator/health" >/dev/null && break
  [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || fail "container exited"
  sleep 1
done
curl -sf "$BASE/actuator/health" | jq -e '.status == "UP"' >/dev/null || fail "not healthy"

# AUTH_MODE=OFF reads the client id from an unsigned token.
b64() { printf '%s' "$1" | base64 | tr '+/' '-_' | tr -d '=\n'; }
CLIENT=$(cat /proc/sys/kernel/random/uuid)
AUTH="Authorization: Bearer $(b64 '{"alg":"RS256","typ":"JWT"}').$(b64 "{\"azp\":\"$CLIENT\"}").c2ln"
CORRELATION=$(cat /proc/sys/kernel/random/uuid)

events=$(curl -sf -H "$AUTH" -H "X-Correlation-Id: $CORRELATION" -D "$HEADERS" "$BASE/event-types") ||
  fail "GET /event-types failed"
echo "$events" | jq -e '.events | length == 41' >/dev/null || fail "expected 41 event types: $events"
grep -qi "^x-correlation-id: $CORRELATION" "$HEADERS" || fail "correlation id not echoed"

created=$(curl -sf -X POST -H "$AUTH" -H 'Content-Type: application/json' "$BASE/client-subscriptions" \
  -d '{"notificationEndpoint":{"callbackUrl":"https://smoke.example.org/cb"},"eventTypes":["WEE_Remand"]}') ||
  fail "POST /client-subscriptions failed"
id=$(echo "$created" | jq -er '.clientSubscriptionId') || fail "no subscription id: $created"
echo "$created" | jq -e '.hmac.keyId | startswith("kid-v1-")' >/dev/null || fail "no HMAC key: $created"
curl -sf -H "$AUTH" "$BASE/client-subscriptions/$id" | jq -e --arg id "$id" '.clientSubscriptionId == $id' >/dev/null ||
  fail "GET /client-subscriptions/$id failed"

# Every request above was audited; a failure to reach Artemis is logged as "Audit failed" (the
# parity port) or as the audit.send_failed event.
if docker logs "$NAME" 2>&1 | grep -qE 'Audit failed|"event":"audit.send_failed"'; then fail "audit messages were not sent"; fi
echo "smoke: $IMAGE healthy; event types, create and read back OK, audited"
