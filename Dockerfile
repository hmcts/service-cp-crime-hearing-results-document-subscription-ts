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
