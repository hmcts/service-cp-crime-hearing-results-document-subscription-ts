# BASE_IMAGE can point at the HMCTS ACR node base image, as the Java build does for hmcts/apm-services.
ARG BASE_IMAGE=node:22-alpine

FROM ${BASE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM ${BASE_IMAGE}
# The service runs with node alone. The package managers that come with the base image are unused
# at runtime and carry their own advisories (the image scan in CI), so they are removed. The OS
# packages are upgraded so that Alpine's security fixes published after the base image was built
# (busybox and OpenSSL on 2 Dec 2026) are in the image; the scan fails on any fixable one.
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
ENV NODE_ENV=production
# The Java base image has the HMCTS internal CA in its trust store. Mount the CA bundle and set
# NODE_EXTRA_CA_CERTS (e.g. /etc/ssl/certs/hmcts-ca.pem) for TLS to Artemis and internal services.
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY db/migration ./db/migration
COPY package.json ./
USER node
EXPOSE 4550
CMD ["node", "dist/server.js"]
