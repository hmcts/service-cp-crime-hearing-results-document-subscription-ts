#!/usr/bin/env bash
# Runs the Java service image on the stack network: own database (appdb_java), Material and
# callbacks on WireMock, audit to the TLS Artemis (trusting the local CA), Service Bus emulator.
# Usage: stack/run-java.sh [image] [extra docker args...]
set -euo pipefail
cd "$(dirname "$0")"
IMAGE=${1:-hrds-java:original}
shift || true
SB='Endpoint=sb://hrds-servicebus;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;'
SB_ADMIN='Endpoint=sb://hrds-servicebus:5300;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=SAS_KEY_VALUE;UseDevelopmentEmulator=true;'
docker rm -f hrds-java >/dev/null 2>&1 || true
docker run -d --name hrds-java --network hrds -p 4551:4550 \
  -v "$PWD/certs:/certs:ro" \
  -e JAVA_TOOL_OPTIONS='-Djavax.net.ssl.trustStore=/certs/truststore.p12 -Djavax.net.ssl.trustStorePassword=changeit' \
  -e DATASOURCE_URL=jdbc:postgresql://hrds-db:5432/appdb_java \
  -e ENVIRONMENT_NAME=DEVELOPER -e AUTH_MODE=OFF -e AZURE_VAULT_ENABLED=false \
  -e MATERIAL_CLIENT_URL=http://wiremock:8080 \
  -e ARTEMIS_HOST_PRIMARY=hrds-artemis -e ARTEMIS_HOST_SECONDARY=hrds-artemis \
  -e "AZURE_SERVICE_BUS_URI=$SB" -e "AZURE_SERVICE_BUS_ADMIN_URI=$SB_ADMIN" \
  "$@" "$IMAGE" >/dev/null
for _ in $(seq 1 180); do curl -sf localhost:4551/actuator/health >/dev/null && exit 0; sleep 1; done
echo "hrds-java did not become healthy" >&2
exit 1
