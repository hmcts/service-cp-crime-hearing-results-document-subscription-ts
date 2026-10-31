#!/usr/bin/env bash
# Starts the shared local stack used by both the Java service and the TypeScript port:
# Postgres, the Service Bus emulator (and the SQL Edge it needs), Artemis for audit, and WireMock
# for Material and subscriber callbacks. Plain `docker run`, so it works without the Compose plugin.
# Postgres is published on 5433 to stay clear of any local Postgres.
set -euo pipefail
cd "$(dirname "$0")"
./certs.sh

NET=hrds
docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null

run() {
  local name=$1
  shift
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" --network "$NET" "$@" >/dev/null
  echo "started $name"
}

run hrds-db -p 5433:5432 \
  -e POSTGRES_DB=appdb -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  postgres:18-alpine

run hrds-sqledge --platform linux/amd64 --network-alias sqledge \
  -e ACCEPT_EULA=Y -e 'MSSQL_SA_PASSWORD=Str0ngPassword!' \
  mcr.microsoft.com/azure-sql-edge:latest

run hrds-servicebus -p 5672:5672 -p 5300:5300 \
  -v "$PWD/service-bus-config.json:/ServiceBus_Emulator/ConfigFiles/Config.json:ro" \
  -e SQL_SERVER=sqledge -e 'MSSQL_SA_PASSWORD=Str0ngPassword!' -e ACCEPT_EULA=Y -e SQL_WAIT_INTERVAL=60 \
  mcr.microsoft.com/azure-messaging/servicebus-emulator:latest

# Material stubs and the subscriber callback, from the Java repo's apiTest mappings. HTTPS on 8443
# (certificate from the local CA) because callbackUrl must be https. The request journal records
# the callbacks for scripts/queue-flow-check.ts.
run hrds-wiremock -p 8081:8080 -p 8443:8443 --network-alias wiremock \
  -v "$PWD/wiremock:/home/wiremock:ro" -v "$PWD/certs/wiremock.p12:/certs/wiremock.p12:ro" \
  wiremock/wiremock:3.6.0 --global-response-templating --https-port 8443 \
  --https-keystore /certs/wiremock.p12 --keystore-type PKCS12 --keystore-password changeit --key-manager-password changeit

# The audit library connects with sslEnabled=true, so the broker listens with TLS on 61616.
run hrds-artemis -p 61616:61616 --network-alias artemis -e ANONYMOUS_LOGIN=true \
  -v "$PWD/artemis/broker.xml:/var/lib/artemis-instance/etc-override/broker.xml:ro" \
  -v "$PWD/certs/broker.p12:/var/lib/artemis-instance/etc-override/broker.p12:ro" \
  apache/activemq-artemis:latest-alpine

# One database per service, so both can run side by side for the parity checks.
# Over TCP: the entrypoint's temporary initdb server listens on the socket only, and restarts.
until docker exec hrds-db pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 1; done
for db in appdb_java appdb_ts; do
  docker exec hrds-db psql -U postgres -tc "select 1 from pg_database where datname = '$db'" | grep -q 1 ||
    docker exec hrds-db psql -U postgres -qc "create database $db"
done
echo "databases appdb_java, appdb_ts ready"
