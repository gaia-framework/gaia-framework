# Only manifest bytes cross this stage boundary. Source-only changes may rerun
# this cheap collection, but do not invalidate dependency installation layers.
FROM node:24.23.0-bookworm-slim AS workspace-manifests
WORKDIR /source
RUN --mount=type=bind,source=.,target=/source \
    mkdir /manifests && \
    find packages apps -mindepth 2 -maxdepth 2 -name package.json -exec cp --parents {} /manifests \; && \
    find examples -name package.json -exec cp --parents {} /manifests \;

FROM node:24.23.0-alpine AS builder
WORKDIR /app

ENV YARN_NODE_LINKER=node-modules

COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases

COPY --from=workspace-manifests /manifests/ ./

RUN node .yarn/releases/yarn-4.12.0.cjs workspaces focus @gaia-framework/code-frontend

COPY packages/code-preview-client/src packages/code-preview-client/src
COPY packages/core-sdk/rollup.config.mjs packages/core-sdk/tsconfig*.json packages/core-sdk/
COPY packages/core-sdk/src packages/core-sdk/src
COPY apps/code-frontend/index.html apps/code-frontend/tsconfig.json apps/code-frontend/vite.config.ts apps/code-frontend/
COPY apps/code-frontend/src apps/code-frontend/src
ARG VITE_GAIA_ASSISTANT_ORIGIN
ARG VITE_GAIA_CODE_CHROME_EXTENSION_ID
RUN node .yarn/releases/yarn-4.12.0.cjs workspace @gaia-framework/core-sdk build && \
    node .yarn/releases/yarn-4.12.0.cjs workspace @gaia-framework/code-frontend build

# Source checkouts with umask 077 must still produce a readable public site.
RUN find apps/code-frontend/build -type d -exec chmod 0755 {} + && \
    find apps/code-frontend/build -type f -exec chmod 0644 {} +

FROM nginx:alpine
RUN apk upgrade --no-cache && mkdir -p /usr/share/licenses/gaia
COPY --chmod=0444 LICENSE /usr/share/licenses/gaia/LICENSE
COPY --from=builder /app/apps/code-frontend/build /usr/share/nginx/html
COPY --chmod=0444 apps/code-frontend/code.conf.template /etc/nginx/code.conf.template
COPY apps/code-frontend/docker/start.sh /start.sh

# Only the cache volume must be writable, even on the first start.
RUN sed -i 's/\r$//' /start.sh && chmod 0555 /start.sh && \
    sed -i '/^user /d; s|^pid .*;|pid /var/cache/nginx/nginx.pid;|' /etc/nginx/nginx.conf && \
    ln -sf /var/cache/nginx/gaia-code-site.conf /etc/nginx/conf.d/default.conf && \
    chown 101:101 /var/cache/nginx

ENV CODE_API_ORIGIN=http://backend:3001
USER 101:101
RUN test -x /start.sh && sh -n /start.sh && \
    test -r /usr/share/licenses/gaia/LICENSE && \
    test -r /usr/share/nginx/html/index.html && \
    test -r /etc/nginx/code.conf.template && \
    grep -q registerProcessor /usr/share/nginx/html/assets/CodeMicrophone-*.js
EXPOSE 8080
CMD ["/start.sh"]
