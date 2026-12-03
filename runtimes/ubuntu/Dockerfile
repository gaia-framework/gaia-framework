FROM ubuntu:24.04@sha256:534baea6a22c03a63003dbc8dbe78fe34bc0d7e595d9a9dc9834884ff530eb55

ENV DEBIAN_FRONTEND=noninteractive \
    HOME=/home/gaia-runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends bash ca-certificates coreutils jq zip \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 gaia-runtime \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin gaia-runtime \
    && mkdir -p /runtime/input /runtime/internal /runtime/output \
    && ln -s /runtime/output /mnt/data \
    && chown -R 10001:10001 /runtime

USER 10001:10001
WORKDIR /runtime
