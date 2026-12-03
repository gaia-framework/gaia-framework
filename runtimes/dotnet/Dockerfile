FROM mcr.microsoft.com/dotnet/sdk:10.0.402-noble@sha256:0d99ebf1ccad15037b5c98c9fe8979d6b8dbac23812feae2277a0b277b5c5ffa

ENV HOME=/home/gaia-runtime \
    DOTNET_CLI_HOME=/tmp/dotnet \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    NUGET_PACKAGES=/tmp/nuget \
    XDG_RUNTIME_DIR=/tmp/gaia-dotnet-runtime

COPY --chmod=755 entrypoint.sh /usr/local/bin/gaia-dotnet-entrypoint

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip vim \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/bin/python3 /usr/bin/python \
    && groupadd --gid 10001 gaia-runtime \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin gaia-runtime \
    && mkdir -p /runtime/input /runtime/internal /runtime/output \
    && ln -s /runtime/output /mnt/data \
    && chown -R 10001:10001 /runtime

COPY LICENSE /usr/share/licenses/gaia/LICENSE

USER 10001:10001
WORKDIR /runtime
ENTRYPOINT ["/usr/local/bin/gaia-dotnet-entrypoint"]
