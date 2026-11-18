#!/usr/bin/env bash
# Generates a throwaway CA and a server certificate for the local Artemis broker, plus a Java
# trust store (the Java service trusts it via -Djavax.net.ssl.trustStore, the Node service via
# NODE_EXTRA_CA_CERTS). Local use only; nothing here is a real credential.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p certs
cd certs
if [ ! -f broker.p12 ]; then
openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj '/CN=hrds-local-ca' -keyout ca.key -out ca.pem 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=hrds-artemis' -keyout broker.key -out broker.csr 2>/dev/null
printf 'subjectAltName=DNS:hrds-artemis,DNS:localhost\n' > san.ext
openssl x509 -req -in broker.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 365 -extfile san.ext -out broker.pem 2>/dev/null
openssl pkcs12 -export -in broker.pem -inkey broker.key -certfile ca.pem -passout pass:changeit -out broker.p12
# As the calling user, so that on Linux the trust store is not owned by root.
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/certs" -w /certs eclipse-temurin:25-jre \
  keytool -importcert -noprompt -alias hrds-local-ca -file ca.pem -keystore truststore.p12 -storetype PKCS12 -storepass changeit >/dev/null
chmod 644 ./*
rm -f broker.csr san.ext ca.srl
fi

# HTTPS for WireMock, which stands in for subscriber callback endpoints (callbackUrl must be https).
if [ ! -f wiremock.p12 ]; then
  openssl req -newkey rsa:2048 -nodes -subj '/CN=wiremock' -keyout wiremock.key -out wiremock.csr 2>/dev/null
  printf 'subjectAltName=DNS:wiremock,DNS:hrds-wiremock,DNS:localhost\n' > san.ext
  openssl x509 -req -in wiremock.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 365 -extfile san.ext -out wiremock.pem 2>/dev/null
  openssl pkcs12 -export -in wiremock.pem -inkey wiremock.key -certfile ca.pem -passout pass:changeit -out wiremock.p12
  chmod 644 ./*
  rm -f wiremock.csr san.ext ca.srl
fi
echo "certificates in $(pwd)"
