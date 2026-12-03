FROM node:24.22.3-bookworm AS builder
WORKDIR /app
ENV YARN_NODE_LINKER=node-modules
COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases
RUN printf '#!/bin/sh\nexec node /app/.yarn/releases/yarn-4.12.0.cjs "$@"\n' > /usr/local/bin/yarn && \
    chmod 0755 /usr/local/bin/yarn

# Retain the monorepo workspace manifest graph for the immutable focused install.
COPY packages packages
RUN find packages ! -name package.json -mindepth 2 -maxdepth 2 -exec rm -rf {} +
COPY apps apps
RUN find apps ! -name package.json -mindepth 2 -maxdepth 2 -exec rm -rf {} +
COPY examples examples
RUN find examples -type f ! -name package.json -delete && find examples -mindepth 2 -type d -empty -delete
COPY packages/workspace-machine-protocol/src ./packages/workspace-machine-protocol/src
COPY packages/workspace-machine-protocol/tsconfig.json ./packages/workspace-machine-protocol/tsconfig.json
COPY apps/workspace-machine-agent/src ./apps/workspace-machine-agent/src
COPY apps/workspace-machine-agent/tsconfig.json ./apps/workspace-machine-agent/tsconfig.json
COPY apps/workspace-machine-agent/scripts/build.ts ./apps/workspace-machine-agent/scripts/build.ts
RUN YARN_ENABLE_IMMUTABLE_INSTALLS=true yarn workspaces focus @gaia-framework/workspace-machine-agent && \
    yarn workspace @gaia-framework/workspace-machine-protocol build && \
    yarn workspace @gaia-framework/workspace-machine-agent build && \
    YARN_ENABLE_IMMUTABLE_INSTALLS=true yarn workspaces focus @gaia-framework/workspace-machine-agent --production

FROM node:24.22.3-bookworm-slim AS runtime
# Bootstrap HTTPS using the trusted official builder image's public CA bundle.
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# The trusted agent runs prebuilt code with Node. Package installation happens in the builder.
RUN printf '%s\n' \
    'Types: deb' 'URIs: https://deb.debian.org/debian' 'Suites: bookworm bookworm-updates' \
    'Components: main' 'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' '' \
    'Types: deb' 'URIs: https://security.debian.org/debian-security' 'Suites: bookworm-security' \
    'Components: main' 'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
    > /etc/apt/sources.list.d/debian.sources && \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update && \
    apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any upgrade -y && \
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends ca-certificates util-linux && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx && \
    rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules/npm
WORKDIR /opt/gaia
COPY LICENSE ./LICENSE
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/workspace-machine-protocol/package.json ./packages/workspace-machine-protocol/package.json
COPY --from=builder /app/packages/workspace-machine-protocol/dist ./packages/workspace-machine-protocol/dist
COPY --from=builder /app/apps/workspace-machine-agent/package.json ./apps/workspace-machine-agent/package.json
COPY --from=builder /app/apps/workspace-machine-agent/dist ./apps/workspace-machine-agent/dist
COPY apps/workspace-machine-agent/deploy/maintenance-contract.json ./apps/workspace-machine-agent/deploy/maintenance-contract.json
COPY apps/workspace-machine-agent/deploy/compose/compose.yaml ./apps/workspace-machine-agent/deploy/compose/compose.yaml
COPY apps/workspace-machine-agent/deploy/systemd/gaia-workspace-machine-agent-verified@.service ./apps/workspace-machine-agent/deploy/systemd/gaia-workspace-machine-agent-verified@.service
COPY apps/workspace-machine-agent/deploy/systemd/gaiaworkloads.slice ./apps/workspace-machine-agent/deploy/systemd/gaiaworkloads.slice
RUN mkdir -p /etc/gaia/workspace-machine-agent /run/gaia-workspace-machine-agent && \
    chmod 0700 /etc/gaia/workspace-machine-agent /run/gaia-workspace-machine-agent && \
    chmod -R go-w /opt/gaia
# This trusted host manager requires root for retained ownership and the Docker socket.
# Untrusted workload images run separately without this authority or socket.
USER root
ENTRYPOINT ["node", "/opt/gaia/apps/workspace-machine-agent/dist/index.js"]
