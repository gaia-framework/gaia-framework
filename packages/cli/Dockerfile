# Only manifest bytes cross this stage boundary. Source-only changes may rerun
# this cheap collection, but do not invalidate dependency installation layers.
FROM node:24.22.3-bookworm-slim AS workspace-manifests
WORKDIR /source
RUN --mount=type=bind,source=.,target=/source \
    mkdir /manifests && \
    find packages apps -mindepth 2 -maxdepth 2 -name package.json -exec cp --parents {} /manifests \; && \
    find examples -name package.json -exec cp --parents {} /manifests \;

FROM node:24.22.3-alpine AS workspace
WORKDIR /app
ENV YARN_NODE_LINKER=node-modules
COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases
COPY --from=workspace-manifests /manifests/ ./

FROM workspace AS builder
RUN node .yarn/releases/yarn-4.12.0.cjs workspaces focus @gaia-framework/cli @gaia-framework/browser-sdk

COPY packages/core-sdk packages/core-sdk
COPY packages/browser-sdk packages/browser-sdk
COPY packages/node-sdk packages/node-sdk
COPY packages/cli-core packages/cli-core
COPY packages/connected-device-protocol packages/connected-device-protocol
COPY packages/action-executor-core packages/action-executor-core
COPY packages/local-agent packages/local-agent
COPY packages/cli packages/cli

RUN node .yarn/releases/yarn-4.12.0.cjs build:cli

FROM workspace AS prod-deps
RUN node .yarn/releases/yarn-4.12.0.cjs workspaces focus --production @gaia-framework/cli

FROM node:24.22.3-alpine
WORKDIR /app
COPY LICENSE /app/LICENSE
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages ./packages
COPY --from=builder /app/packages/core-sdk/dist ./packages/core-sdk/dist
COPY --from=builder /app/packages/node-sdk/dist ./packages/node-sdk/dist
COPY --from=builder /app/packages/cli-core/build ./packages/cli-core/build
COPY --from=builder /app/packages/connected-device-protocol/dist ./packages/connected-device-protocol/dist
COPY --from=builder /app/packages/action-executor-core/dist ./packages/action-executor-core/dist
COPY --from=builder /app/packages/local-agent/dist ./packages/local-agent/dist
COPY --from=builder /app/packages/cli/build ./packages/cli/build

# Make the CLI available globally as "gaia"
RUN echo '#!/bin/sh' > /usr/local/bin/gaia \
  && echo 'exec node /app/packages/cli/build/cli.js "$@"' >> /usr/local/bin/gaia \
  && chmod +x /usr/local/bin/gaia

# Set default entrypoint (optional)
ENTRYPOINT ["gaia"]
