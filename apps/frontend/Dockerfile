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

ARG GENERATE_SOURCEMAP

ENV GENERATE_SOURCEMAP=$GENERATE_SOURCEMAP \
    YARN_NODE_LINKER=node-modules

COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases

COPY --from=workspace-manifests /manifests/ ./

RUN node .yarn/releases/yarn-4.12.0.cjs workspaces focus @gaia-framework/frontend

COPY packages/auth-ui packages/auth-ui
COPY packages/code-preview-client/src packages/code-preview-client/src
COPY packages/core-sdk/package.json packages/core-sdk/rollup.config.mjs packages/core-sdk/tsconfig.json packages/core-sdk/tsconfig.types.json packages/core-sdk/
COPY packages/core-sdk/src packages/core-sdk/src
COPY packages/browser-sdk/package.json packages/browser-sdk/rollup.config.mjs packages/browser-sdk/tsconfig.json packages/browser-sdk/tsconfig.types.json packages/browser-sdk/
COPY packages/browser-sdk/src packages/browser-sdk/src
COPY apps/frontend apps/frontend

RUN node .yarn/releases/yarn-4.12.0.cjs workspace @gaia-framework/core-sdk build && \
    node .yarn/releases/yarn-4.12.0.cjs workspace @gaia-framework/browser-sdk build && \
    node .yarn/releases/yarn-4.12.0.cjs workspace @gaia-framework/frontend build

# Vite copies files from public/ with the checkout's modes, including under umask 077.
RUN find apps/frontend/build -type d -exec chmod 0755 {} + && \
    find apps/frontend/build -type f -exec chmod 0644 {} +

# Serve frontend with NGINX
FROM nginx:alpine
RUN apk upgrade --no-cache

# Create the directory separately so it keeps traversal permission.
RUN mkdir -p /usr/share/licenses/gaia
COPY --chmod=0444 LICENSE /usr/share/licenses/gaia/LICENSE

WORKDIR /usr/share/nginx/html

COPY --from=builder /app/apps/frontend/build ./

# The packaged site is generated on the writable NGINX cache volume.
RUN ln -sf /var/cache/nginx/gaia-web-site.conf /etc/nginx/conf.d/default.conf
COPY --chmod=0444 apps/frontend/docker/nginx/frontend.conf.template /etc/nginx/conf.d/frontend.conf.template

# Keep the packaged template available when a deployment mounts its own web root.
COPY --chmod=0444 apps/frontend/public/env-config.template.js /usr/local/share/gaia-env-config.template.js

COPY --chmod=0555 docker/render-web-config.sh /usr/local/bin/render-web-config
COPY apps/frontend/docker/start.sh /start.sh

# Static build assets remain root-owned; only generated configuration is writable.
RUN sed -i 's/\r$//' /start.sh && chmod 0555 /start.sh && \
    sed -i '/^user /d; s|^pid .*;|pid /var/cache/nginx/nginx.pid;|' /etc/nginx/nginx.conf && \
    chown -R nginx:nginx /etc/nginx/conf.d /var/cache/nginx && \
    ln -sf /var/cache/nginx/env-config.js /usr/share/nginx/html/env-config.js

USER 101:101
RUN test -x /start.sh && sh -n /start.sh && \
    test -r /usr/share/licenses/gaia/LICENSE && \
    test -r /etc/nginx/conf.d/frontend.conf.template && \
    test -r /usr/local/share/gaia-env-config.template.js && \
    test -r env-config.template.js && test -r index.html && test -r manifest.json
ENV NGINX_HTTP_PORT=80

# Expose NGINX (80)
EXPOSE 80

CMD ["/start.sh"]
