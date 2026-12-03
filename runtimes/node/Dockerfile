FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c

ENV NODE_ENV=production \
    NODE_PATH=/opt/gaia-runtime/node_modules \
    HOME=/home/gaia-runtime

RUN groupadd --gid 10001 gaia-runtime \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin gaia-runtime \
    && mkdir -p /opt/gaia-runtime \
    && mkdir -p /runtime/input /runtime/internal /runtime/output \
    && ln -s /runtime/output /mnt/data \
    && chown -R 10001:10001 /runtime \
    && chmod -R a+rX /opt/gaia-runtime

USER 10001:10001
WORKDIR /runtime
