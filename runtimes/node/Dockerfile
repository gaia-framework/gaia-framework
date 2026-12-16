FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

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
