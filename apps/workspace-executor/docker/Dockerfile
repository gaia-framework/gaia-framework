# syntax=docker/dockerfile:1
# Only manifest bytes cross this stage boundary. Source-only changes may rerun
# this cheap collection, but do not invalidate dependency installation layers.
FROM node:24.23.0-bookworm-slim AS workspace-manifests
WORKDIR /source
RUN --mount=type=bind,source=.,target=/source \
    mkdir /manifests && \
    find packages apps -mindepth 2 -maxdepth 2 -name package.json -exec cp --parents {} /manifests \; && \
    find examples -name package.json -exec cp --parents {} /manifests \;

FROM node:24.23.0-bookworm AS runtime-base

ENV GAIA_DISPLAY_BACKEND=headless

# Bookworm uses deb822 sources; keep package downloads on HTTPS and fail if
# any index cannot be refreshed instead of installing from incomplete indexes.
RUN sed -i \
	-e 's|http://deb.debian.org/debian-security|https://security.debian.org/debian-security|g' \
	-e 's|http://deb.debian.org/debian|https://deb.debian.org/debian|g' \
	/etc/apt/sources.list.d/debian.sources && \
	apt-get -o Acquire::Retries=3 -o APT::Update::Error-Mode=any update && \
	apt-get -o Acquire::Retries=3 install -y --no-install-recommends \
		python3 \
		python3-pip \
		python3-venv \
		golang \
		git \
		make \
		gcc \
		g++ \
		curl \
		wget \
		zip \
		unzip \
		ca-certificates \
		gnupg \
		apt-transport-https \
		software-properties-common \
	&& rm -rf /var/lib/apt/lists/*

# Pin Microsoft's installer independently of the SDK version.
RUN curl --fail --silent --show-error --retry 3 --proto '=https' --max-redirs 0 \
		https://raw.githubusercontent.com/dotnet/install-scripts/5147e32300a8e908f5d737c8cff63a76b4b63531/src/dotnet-install.sh \
		-o dotnet-install.sh && \
	echo '082f7685e156738a1b2e2ed8381a621870d4ce8e8c59278034556f05c186eb2e  dotnet-install.sh' | sha256sum --check - && \
	bash dotnet-install.sh --version 9.0.311 --install-dir /usr/share/dotnet && \
	ln -s /usr/share/dotnet/dotnet /usr/bin/dotnet && \
	rm dotnet-install.sh

# Install nvm and Node.js 20, 22, 24 (24 as default).
# The unprivileged executor must be able to traverse the Node installation.
ENV NVM_DIR=/opt/nvm \
    NODE_VERSION=24.23.0
# nvm v0.40.4. Verify the archive before sourcing any of its scripts.
ADD --checksum=sha256:f215c2f08c30bcc7fc64b3eaec7136a3ac90994a91524f1f74517186025419d1 \
    https://codeload.github.com/nvm-sh/nvm/tar.gz/62387b8f92aa012d48202747fd75c40850e5e261 /tmp/nvm.tar.gz
RUN mkdir -p "$NVM_DIR" && \
	tar -xzf /tmp/nvm.tar.gz -C "$NVM_DIR" --strip-components=1 && \
	. $NVM_DIR/nvm.sh && \
	nvm install 20 && \
	nvm install 22 && \
	nvm install "$NODE_VERSION" && \
	nvm alias default "$NODE_VERSION"

ENV PATH=$NVM_DIR/versions/node/v$NODE_VERSION/bin:$PATH

WORKDIR /app
RUN printf 'nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.12.0.cjs\n' > .yarnrc.yml

FROM runtime-base AS builder

COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases
RUN printf '#!/bin/sh\nexec node /app/.yarn/releases/yarn-4.12.0.cjs "$@"\n' > /usr/local/bin/yarn && chmod 0755 /usr/local/bin/yarn

COPY --from=workspace-manifests /manifests/ ./

COPY apps/workspace-executor/package.json ./apps/workspace-executor/
COPY apps/workspace-executor/tsconfig.json ./apps/workspace-executor/
COPY apps/workspace-executor/src ./apps/workspace-executor/src

COPY packages/action-executor-core/package.json ./packages/action-executor-core/
COPY packages/action-executor-core/tsconfig.json ./packages/action-executor-core/
COPY packages/action-executor-core/src ./packages/action-executor-core/src


RUN YARN_ENABLE_IMMUTABLE_INSTALLS=true yarn workspaces focus @gaia-framework/workspace-executor && \
	yarn workspace @gaia-framework/action-executor-core build && \
	yarn workspace @gaia-framework/workspace-executor build

FROM runtime-base AS runner

COPY LICENSE /app/LICENSE
COPY package.json yarn.lock ./
COPY .yarn/releases ./.yarn/releases
COPY --from=builder /usr/local/bin/yarn /usr/local/bin/yarn
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/workspace-executor/package.json ./apps/workspace-executor/package.json
COPY --from=builder /app/apps/workspace-executor/dist ./apps/workspace-executor/dist
COPY --from=builder /app/packages/action-executor-core/package.json ./packages/action-executor-core/package.json
COPY --from=builder /app/packages/action-executor-core/dist ./packages/action-executor-core/dist

RUN mkdir -p /workspace/artifacts /workspace-state /run/gaia-action /run/gaia-git && chown -R node:node /workspace /workspace-state /run/gaia-action /run/gaia-git
LABEL org.gaia.workspace.local-isolation="1"
LABEL org.gaia.desktop.max-fps="60" org.gaia.desktop.interactive-drag="1" org.gaia.desktop.ordered-pointer="1" org.gaia.desktop.hover-gesture="1"
USER node
RUN test -x "$NVM_DIR/versions/node/v$NODE_VERSION/bin/node" && node --check /app/apps/workspace-executor/dist/index.js
WORKDIR /workspace

EXPOSE 3000 3001

CMD ["node", "/app/apps/workspace-executor/dist/index.js"]

FROM runner AS final
