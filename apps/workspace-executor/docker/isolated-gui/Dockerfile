FROM golang:1.26.11@sha256:6e59e17a20f13c102e49d82dffab66d41cffe6c266b225d82794328aea859ab5 AS desktop-publisher
WORKDIR /src
COPY apps/workspace-executor/desktop-publisher/go.mod apps/workspace-executor/desktop-publisher/go.sum ./
RUN go mod download
COPY apps/workspace-executor/desktop-publisher/*.go ./
RUN go test -mod=readonly ./... && CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /gaia-desktop-publisher .
COPY apps/workspace-executor/docker/isolated-gui/check-ca-trust.go /tmp/check-ca-trust.go
RUN CGO_ENABLED=0 go build -trimpath -o /check-ca-trust /tmp/check-ca-trust.go

FROM scratch AS npm-distribution
ADD --checksum=sha256:ee5fc68e724c4bdba38db9d96d9c661d4e736e4be7001ae44d2fbbaa52159514 https://registry.npmjs.org/npm/-/npm-11.21.3.tgz /npm.tgz

FROM node:24.22.3-trixie AS builder
WORKDIR /app
ENV YARN_NODE_LINKER=node-modules
COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases
RUN printf '#!/bin/sh\nexec node /app/.yarn/releases/yarn-4.12.0.cjs "$@"\n' > /usr/local/bin/yarn && \
    chmod 0755 /usr/local/bin/yarn
COPY packages packages
RUN find packages ! -name package.json -mindepth 2 -maxdepth 2 -exec rm -rf {} +
COPY apps apps
RUN find apps ! -name package.json -mindepth 2 -maxdepth 2 -exec rm -rf {} +
COPY examples examples
RUN find examples -type f ! -name package.json -delete && find examples -mindepth 2 -type d -empty -delete
COPY packages/action-executor-core/src ./packages/action-executor-core/src
COPY packages/action-executor-core/tsconfig.json ./packages/action-executor-core/tsconfig.json
COPY apps/workspace-executor/src ./apps/workspace-executor/src
COPY apps/workspace-executor/tsconfig.json ./apps/workspace-executor/tsconfig.json
RUN YARN_ENABLE_IMMUTABLE_INSTALLS=true yarn workspaces focus @gaia-framework/workspace-executor && \
    yarn workspace @gaia-framework/action-executor-core build && \
    yarn workspace @gaia-framework/workspace-executor build && \
    YARN_ENABLE_IMMUTABLE_INSTALLS=true yarn workspaces focus @gaia-framework/workspace-executor --production

FROM node:24.22.3-trixie-slim AS isolated-runtime
RUN --mount=from=npm-distribution,source=/npm.tgz,target=/tmp/npm.tgz \
    rm -rf /usr/local/lib/node_modules/npm && mkdir /usr/local/lib/node_modules/npm && \
    tar -xzf /tmp/npm.tgz -C /usr/local/lib/node_modules/npm --strip-components=1 && \
    test "$(npm --version)" = 11.21.3
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN printf '%s\n' \
    'Types: deb' 'URIs: https://deb.debian.org/debian' 'Suites: trixie trixie-updates' \
    'Components: main' 'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' '' \
    'Types: deb' 'URIs: https://security.debian.org/debian-security' 'Suites: trixie-security' \
    'Components: main' 'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
    > /etc/apt/sources.list.d/debian.sources
WORKDIR /app
COPY LICENSE ./LICENSE
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/action-executor-core/package.json ./packages/action-executor-core/package.json
COPY --from=builder /app/packages/action-executor-core/dist ./packages/action-executor-core/dist
COPY --from=builder /app/apps/workspace-executor/package.json ./apps/workspace-executor/package.json
COPY --from=builder /app/apps/workspace-executor/dist ./apps/workspace-executor/dist

FROM isolated-runtime AS pooled-headless
RUN apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt \
      -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update && \
    apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt -o Acquire::Retries=3 upgrade -y && \
    apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt \
      -o Acquire::Retries=3 install -y --no-install-recommends \
      ca-certificates git && \
    rm -rf /var/lib/apt/lists/* && chmod -R go-w /app && \
    mkdir -p /workspace /workspace-home /run/gaia-action && \
    chown node:node /workspace /workspace-home /run/gaia-action && \
    chmod 0700 /workspace-home
USER node
WORKDIR /workspace
CMD ["node", "/app/apps/workspace-executor/dist/isolated/workload/main.js"]

FROM builder AS gui-tools
COPY --from=isolated-runtime /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list.d/debian.sources
COPY apps/workspace-executor/docker/isolated-gui/desktop-video.c /tmp/gaia-desktop-video.c
RUN apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update && \
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends libvpx-dev libxfixes-dev libyuv-dev && \
    cc -std=c11 -O2 -Wall -Wextra -Werror -o /tmp/gaia-video /tmp/gaia-desktop-video.c -lX11 -lXfixes -lyuv -lvpx
COPY apps/workspace-executor/docker/isolated-gui/namespace-probe.c /tmp/gaia-gui-namespace-probe.c
RUN cc -std=c11 -O2 -Wall -Wextra -Werror -o /tmp/gaia-gui-namespace-probe /tmp/gaia-gui-namespace-probe.c

# Build only with the operator's verified native-ABI policy directory as the sandbox-policies context.
FROM pooled-headless AS pooled-kata
ARG SUPERVISOR_POLICY_SHA256
ARG WORKLOAD_POLICY_SHA256
USER root
RUN install -d -m 0755 /usr/local/share/gaia-sandbox
USER node
COPY --from=sandbox-policies --chmod=0444 supervisor.bpf /usr/local/share/gaia-sandbox/supervisor.bpf
COPY --from=sandbox-policies --chmod=0444 workload.bpf /usr/local/share/gaia-sandbox/workload.bpf
COPY --chmod=0555 apps/workspace-executor/docker/isolated-gui/sandbox-launch.sh /usr/local/libexec/gaia-sandbox
RUN /usr/local/libexec/gaia-sandbox supervisor \
      "$SUPERVISOR_POLICY_SHA256" "$WORKLOAD_POLICY_SHA256" 64 /usr/bin/true && \
    /usr/local/libexec/gaia-sandbox workload "$SUPERVISOR_POLICY_SHA256" "$WORKLOAD_POLICY_SHA256" 64 /usr/bin/true

FROM isolated-runtime AS runtime
LABEL org.gaia.gui-delivery.version="1"
COPY --from=desktop-publisher --chmod=0555 /gaia-desktop-publisher /usr/local/libexec/gaia-desktop-publisher
COPY --from=gui-tools --chmod=0555 /tmp/gaia-video /usr/local/libexec/gaia-video
COPY --from=gui-tools --chmod=0555 /tmp/gaia-gui-namespace-probe /usr/local/libexec/gaia-gui-namespace-probe
RUN apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt \
      -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update && \
    apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt -o Acquire::Retries=3 upgrade -y && \
    apt-get -o Acquire::https::CaInfo=/etc/ssl/certs/ca-certificates.crt \
      -o Acquire::Retries=3 install -y --no-install-recommends \
      ca-certificates firefox-esr fonts-dejavu-core git imagemagick libvpx9 libxfixes3 libyuv0 \
      x11-utils x11-xserver-utils xauth xdotool xterm xvfb && \
    rm -rf /var/lib/apt/lists/* && \
    ln -s /run/gaia-ca.pem /etc/ssl/certs/gaia-supervisor-operator.pem
# The machine agent mounts the operator's public CA only for the supervisor.
# Exercise that same read-only mount using a public test certificate. Its
# signing key was discarded when the fixture was created.
RUN --mount=from=desktop-publisher,source=/check-ca-trust,target=/tmp/check-ca-trust \
    --mount=source=apps/workspace-executor/docker/isolated-gui/fixtures/public-test-root.crt,target=/tmp/test-root.crt \
    /tmp/check-ca-trust /tmp/test-root.crt untrusted && \
    /tmp/check-ca-trust /etc/ssl/certs/ca-certificates.crt trusted
RUN --mount=from=desktop-publisher,source=/check-ca-trust,target=/tmp/check-ca-trust \
    --mount=source=apps/workspace-executor/docker/isolated-gui/fixtures/public-test-root.crt,target=/run/gaia-ca.pem \
    /tmp/check-ca-trust /run/gaia-ca.pem trusted
COPY apps/workspace-executor/src/isolated/workload/browser/startup.html ./apps/workspace-executor/browser-startup.html
COPY --chmod=0444 apps/workspace-executor/docker/isolated-gui/firefox-policies.json /usr/lib/firefox-esr/distribution/policies.json
RUN chmod -R go-w /app && mkdir -p /workspace /workspace-home /run/gaia-action /run/gaia-display /run/gaia-egress && \
    chown node:node /workspace /workspace-home /run/gaia-action /run/gaia-display /run/gaia-egress && \
    chmod 0700 /workspace-home /run/gaia-display /run/gaia-egress
LABEL org.gaia.desktop.max-fps="60" org.gaia.desktop.interactive-drag="1" org.gaia.desktop.ordered-pointer="1" org.gaia.desktop.hover-gesture="1"
USER node
RUN node --input-type=module -e "import { assertPackagedGuiProxy } from './apps/workspace-executor/dist/isolated/workload/GuiEgressRelay.js'; await assertPackagedGuiProxy()"
WORKDIR /workspace
CMD ["node", "/app/apps/workspace-executor/dist/isolated/workload/main.js"]
