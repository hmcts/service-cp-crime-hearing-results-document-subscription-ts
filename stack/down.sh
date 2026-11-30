#!/usr/bin/env bash
docker rm -fv hrds-db hrds-sqledge hrds-servicebus hrds-wiremock hrds-artemis >/dev/null 2>&1 || true
docker network rm hrds >/dev/null 2>&1 || true
