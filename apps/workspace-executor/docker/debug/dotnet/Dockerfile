FROM node:24.23.0-bookworm-slim AS compiler
RUN npm install --prefix /opt/build --no-audit --no-fund --ignore-scripts esbuild@0.28.2
RUN --mount=type=bind,target=/src /opt/build/node_modules/.bin/esbuild /src/main.ts \
    --bundle --platform=node --target=node24 --format=cjs --outfile=/opt/compile.cjs

FROM mcr.microsoft.com/dotnet/sdk:10.0
COPY --from=compiler /usr/local/bin/node /usr/local/bin/node
ADD --checksum=sha256:080eb3b2d2152465f599d3b33d1ee6e747794e11cc0a3773ec689f5e5f2c5afa https://github.com/Samsung/netcoredbg/releases/download/3.2.0-1092/netcoredbg-linux-amd64.tar.gz /tmp/dbg.tar.gz
RUN tar -C /opt -xzf /tmp/dbg.tar.gz && rm /tmp/dbg.tar.gz && /opt/netcoredbg/netcoredbg --version
ENV DOTNET_CLI_HOME=/tmp DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
ENV NUGET_PACKAGES=/opt/packages
COPY Tests.csproj /opt/tests/
RUN dotnet restore /opt/tests/Tests.csproj -p:NuGetAudit=false && chmod -R a+rX /opt/packages
COPY --from=compiler /opt/compile.cjs /opt/compile.cjs
USER 1000:1000
