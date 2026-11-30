#!/usr/bin/env bash
# Starts only Artemis (TLS on 61616, as in stack/up.sh) with the throwaway certificates, and waits
# until it accepts connections. CI uses it for the audit tests and the image check; locally,
# stack/up.sh starts it with the rest of the stack.
# ARTEMIS_IMAGE, ARTEMIS_NAME and ARTEMIS_PORT override the defaults.
set -euo pipefail
cd "$(dirname "$0")"
./certs.sh
IMAGE=${ARTEMIS_IMAGE:-apache/activemq-artemis:latest-alpine}
NAME=${ARTEMIS_NAME:-hrds-artemis}
PORT=${ARTEMIS_PORT:-61616}
docker rm -fv "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" -p "$PORT:61616" -e ANONYMOUS_LOGIN=true \
  -v "$PWD/artemis/broker.xml:/var/lib/artemis-instance/etc-override/broker.xml:ro" \
  -v "$PWD/certs/broker.p12:/var/lib/artemis-instance/etc-override/broker.p12:ro" \
  "$IMAGE" >/dev/null
# AMQ221007: the broker has started and its acceptors are open.
for _ in $(seq 1 120); do
  docker logs "$NAME" 2>&1 | grep -q AMQ221007 && echo "started $NAME on $PORT" && exit 0
  sleep 1
done
docker logs "$NAME" 2>&1 | tail -30 >&2
echo "$NAME did not start" >&2
exit 1
