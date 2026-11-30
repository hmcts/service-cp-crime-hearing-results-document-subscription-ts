#!/usr/bin/env bash
# Starts only the Service Bus emulator and the SQL Edge it needs (as in stack/up.sh), on the hrds
# network. Unless WAIT=0, waits until the emulator answers. CI's pull-request Service Bus smoke job
# uses it; stack/up.sh starts the same two containers with WAIT=0.
set -euo pipefail
cd "$(dirname "$0")"
NET=hrds
docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null

docker rm -fv hrds-sqledge hrds-servicebus >/dev/null 2>&1 || true
docker run -d --name hrds-sqledge --network "$NET" --platform linux/amd64 --network-alias sqledge \
  -e ACCEPT_EULA=Y -e 'MSSQL_SA_PASSWORD=Str0ngPassword!' \
  mcr.microsoft.com/azure-sql-edge:latest >/dev/null
echo "started hrds-sqledge"
docker run -d --name hrds-servicebus --network "$NET" -p 5672:5672 -p 5300:5300 \
  -v "$PWD/service-bus-config.json:/ServiceBus_Emulator/ConfigFiles/Config.json:ro" \
  -e SQL_SERVER=sqledge -e 'MSSQL_SA_PASSWORD=Str0ngPassword!' -e ACCEPT_EULA=Y -e SQL_WAIT_INTERVAL=60 \
  mcr.microsoft.com/azure-messaging/servicebus-emulator:latest >/dev/null
echo "started hrds-servicebus"

[ "${WAIT:-1}" = 0 ] && exit 0
for _ in $(seq 1 150); do
  docker logs hrds-servicebus 2>&1 | grep -q "Emulator Service is Successfully Up" && echo "Service Bus emulator up" && exit 0
  sleep 2
done
docker logs hrds-servicebus 2>&1 | tail -50 >&2
echo "hrds-servicebus did not start" >&2
exit 1
