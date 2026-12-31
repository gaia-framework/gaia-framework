# syntax=docker/dockerfile:1
ARG BASE_IMAGE=ghcr.io/gaia-framework/base:1.0.0
ARG NODE_IMAGE=node:24.23.0-bookworm-slim

# Only manifest bytes cross this stage boundary. Source-only changes may rerun
# this cheap collection, but do not invalidate dependency installation layers.
FROM node:24.24.0-bookworm-slim AS workspace-manifests
WORKDIR /source
RUN --mount=type=bind,source=.,target=/source \
    mkdir /manifests && \
    find packages apps -mindepth 2 -maxdepth 2 -name package.json -exec cp --parents {} /manifests \; && \
    find examples -name package.json -exec cp --parents {} /manifests \;

FROM ${NODE_IMAGE} AS workspace
WORKDIR /app

ARG NODE_BUILD_HEAP_MIB=6144
# The test suite needs more heap; browser binaries come from the runtime base.
ENV NODE_OPTIONS=--max-old-space-size=${NODE_BUILD_HEAP_MIB} \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 PUPPETEER_SKIP_DOWNLOAD=true
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg g++ make python3 \
    && rm -rf /var/lib/apt/lists/* && ffmpeg -version

ENV YARN_NODE_LINKER=node-modules
COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases
# cp --parents preserves the checkout's directory modes. Both runtimes need to
# traverse the workspace tree and read each manifest without root privileges.
COPY --from=workspace-manifests --chmod=u=rwX,go=rX /manifests/ ./
COPY packages/backend-core/bin ./packages/backend-core/bin

FROM workspace AS builder
RUN node .yarn/releases/yarn-4.12.0.cjs install --immutable

COPY packages/mcp-runtime packages/mcp-runtime
COPY packages/action-executor-core packages/action-executor-core
COPY packages/connected-device-protocol packages/connected-device-protocol
COPY packages/workspace-machine-protocol packages/workspace-machine-protocol
COPY packages/backend-core packages/backend-core
COPY packages/voice-media-runtime packages/voice-media-runtime
COPY apps/backend apps/backend

# CI's required build job runs the complete unit/integration/coverage suites.
# Validate the assembled production images below instead of replaying that suite
# against the builder's development dependencies.
RUN node .yarn/releases/yarn-4.12.0.cjs workspace @gaia-framework/backend build \
    && find packages/action-executor-core/dist \
            packages/connected-device-protocol/dist \
            packages/workspace-machine-protocol/dist \
            -type f -name '*.test.*' -delete

# CI can provide this layout as a named context from the tested Linux build.
FROM scratch AS backend-build-output
COPY --from=builder /app/packages/action-executor-core/dist /packages/action-executor-core/dist
COPY --from=builder /app/packages/connected-device-protocol/dist /packages/connected-device-protocol/dist
COPY --from=builder /app/packages/workspace-machine-protocol/dist /packages/workspace-machine-protocol/dist
COPY --from=builder /app/packages/backend-core/build /packages/backend-core/build
COPY --from=builder /app/packages/voice-media-runtime/dist /packages/voice-media-runtime/dist
COPY --from=builder /app/apps/backend/build /apps/backend/build

FROM workspace AS prod-deps
ENV NODE_ENV=production
RUN node .yarn/releases/yarn-4.12.0.cjs workspaces focus --production @gaia-framework/backend

# Both runtimes receive the same Debian-built application and production dependencies.
FROM scratch AS application
COPY --chmod=444 LICENSE /app/LICENSE
# Yarn may also place production dependencies in individual workspaces.
COPY --from=prod-deps /app/node_modules /app/node_modules
COPY --chmod=444 package.json yarn.lock /app/
COPY --chmod=u=rwX,go=rX .yarn/releases /app/.yarn/releases
COPY --from=prod-deps /app/packages/action-executor-core /app/packages/action-executor-core
COPY --from=prod-deps /app/packages/connected-device-protocol /app/packages/connected-device-protocol
COPY --from=backend-build-output --chmod=u=rwX,go=rX /packages/action-executor-core/dist /app/packages/action-executor-core/dist
COPY --from=backend-build-output --chmod=u=rwX,go=rX /packages/connected-device-protocol/dist /app/packages/connected-device-protocol/dist
COPY --from=prod-deps /app/packages/mcp-runtime /app/packages/mcp-runtime
COPY --chmod=444 packages/mcp-runtime/*.js /app/packages/mcp-runtime/
COPY --from=prod-deps /app/packages/workspace-machine-protocol /app/packages/workspace-machine-protocol
COPY --from=backend-build-output --chmod=u=rwX,go=rX /packages/workspace-machine-protocol/dist /app/packages/workspace-machine-protocol/dist
COPY --from=prod-deps /app/packages/backend-core /app/packages/backend-core
COPY --from=backend-build-output --chmod=u=rwX,go=rX /packages/backend-core/build /app/packages/backend-core/build
COPY --chmod=755 packages/backend-core/bin /app/packages/backend-core/bin
COPY --chmod=755 packages/backend-core/bin/gaia-workflow-canary.mjs /app/workflows/canary.mjs
COPY --chmod=u=rwX,go=rX packages/backend-core/resources /app/packages/backend-core/resources
COPY --from=prod-deps /app/packages/voice-media-runtime /app/packages/voice-media-runtime
COPY --from=backend-build-output --chmod=u=rwX,go=rX /packages/voice-media-runtime/dist /app/packages/voice-media-runtime/dist
COPY --chmod=444 packages/voice-media-runtime/NOTICE.md /app/packages/voice-media-runtime/NOTICE.md
COPY --from=prod-deps /app/apps/backend /app/apps/backend
COPY --from=backend-build-output --chmod=u=rwX,go=rX /apps/backend/build /app/apps/backend/build
COPY --chmod=444 apps/backend/config.yaml apps/backend/config.production.yaml /app/apps/backend/

# Keep the check readable under a restrictive checkout without shipping it.
FROM scratch AS runtime-check
COPY --chmod=444 apps/backend/scripts/check-runtime-image.mjs /check-runtime-image.mjs

FROM ${NODE_IMAGE} AS voice-media
ENV NODE_ENV=production \
    GAIA_VOICE_MEDIA_HOST=0.0.0.0 GAIA_VOICE_MEDIA_PORT=9010 DATABASE_MIGRATIONS_MODE=validate
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libasound2 libgcc-s1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=application /app /app
WORKDIR /app
RUN node --input-type=module -e "await import('@gaia-framework/workspace-machine-protocol')"
RUN printf 'nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.12.0.cjs\ninstallStatePath: /tmp/gaia-yarn/install-state.gz\n' > .yarnrc.yml \
    && mkdir -p /var/lib/gaia-voice /app/apps/backend/logs /app/apps/backend/data /app/apps/backend/tmp \
    && chown node:node /var/lib/gaia-voice /app/apps/backend/logs /app/apps/backend/data /app/apps/backend/tmp
USER node
WORKDIR /app/apps/backend
ARG BUILDARCH
ARG TARGETARCH
RUN --network=none --mount=type=bind,from=runtime-check,source=/check-runtime-image.mjs,target=/app/check-runtime-image.mjs \
    limit=60s; if [ "$BUILDARCH" != "$TARGETARCH" ]; then limit=300s; fi; \
    timeout "$limit" node --expose-gc /app/check-runtime-image.mjs voice-media
EXPOSE 9010
HEALTHCHECK --interval=10s --timeout=3s --start-period=40s CMD node -e "fetch('http://127.0.0.1:9010/health/live').then(r=>{process.exitCode=r.ok?0:1}).catch(()=>{process.exitCode=1})"
CMD ["node", "--expose-gc", "build/workers/voice-media.js"]

FROM ${BASE_IMAGE} AS final
ENV NODE_ENV=production
WORKDIR /app
RUN groupadd --gid 10001 gaia && useradd --uid 10001 --gid 10001 --create-home gaia
COPY --from=application /app /app
RUN ln -s /app/packages/backend-core/bin/gaia-backend.js /usr/local/bin/gaia-backend \
    && printf '%s\n' 'nodeLinker: node-modules' 'yarnPath: .yarn/releases/yarn-4.12.0.cjs' \
        'installStatePath: /tmp/gaia-yarn/install-state.gz' > .yarnrc.yml \
    && mkdir -p /app/tmp /app/data /app/logs /app/apps/backend/logs \
        /app/apps/backend/data /app/apps/backend/tmp /var/lib/gaia-voice \
    && install -d -m 0700 -o gaia -g gaia /app/apps/backend/.gaia-staging /app/apps/backend/.gaia-staging/workspace-artifacts \
    && chown gaia:gaia /app/tmp /app/data /app/logs /app/apps/backend/logs \
        /app/apps/backend/data /app/apps/backend/tmp /var/lib/gaia-voice
RUN node --input-type=module -e "await import('@gaia-framework/connected-device-protocol'); await import('@gaia-framework/workspace-machine-protocol')"
USER 10001:10001
WORKDIR /app/apps/backend
ARG BUILDARCH
ARG TARGETARCH
RUN --network=none --mount=type=bind,from=runtime-check,source=/check-runtime-image.mjs,target=/app/check-runtime-image.mjs \
    limit=60s; if [ "$BUILDARCH" != "$TARGETARCH" ]; then limit=300s; fi; \
    gaia-backend --help && timeout "$limit" node --expose-gc /app/check-runtime-image.mjs backend
EXPOSE 3001
CMD ["node", "--expose-gc", "build/start.js"]
