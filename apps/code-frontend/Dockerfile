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

FROM nginx:alpine
RUN mkdir -p /run/nginx /etc/nginx/templates && \
    sed -i -e '/^user /d' -e 's@^pid .*@pid /run/nginx/nginx.pid;@' /etc/nginx/nginx.conf && \
    chown nginx:nginx /run/nginx /var/cache/nginx /etc/nginx/conf.d /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/code-frontend/build /usr/share/nginx/html
COPY --chmod=644 apps/code-frontend/code.conf.template /etc/nginx/templates/default.conf.template
ENV CODE_API_ORIGIN=http://backend:3001
USER nginx
RUN test -r /usr/share/nginx/html/index.html && \
    test -r /etc/nginx/templates/default.conf.template && \
    grep -q registerProcessor /usr/share/nginx/html/assets/CodeMicrophone-*.js
EXPOSE 8080
