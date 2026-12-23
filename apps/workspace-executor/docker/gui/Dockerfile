# syntax=docker/dockerfile:1
# Only manifest bytes cross this stage boundary. Source-only changes may rerun
# this cheap collection, but do not invalidate dependency installation layers.
FROM node:24.23.0-bookworm-slim AS workspace-manifests
WORKDIR /source
RUN --mount=type=bind,source=.,target=/source \
    mkdir /manifests && \
    find packages apps -mindepth 2 -maxdepth 2 -name package.json -exec cp --parents {} /manifests \; && \
    find examples -name package.json -exec cp --parents {} /manifests \;

FROM mcr.microsoft.com/playwright:v1.64.1-jammy

USER root
ARG DEBIAN_FRONTEND=noninteractive

ENV LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    NO_AT_BRIDGE=1 \
    DISPLAY=:99 \
    GAIA_DISPLAY_BACKEND=x11

# OpenAI-style desktop stack: Xvfb (X server) + x11vnc (VNC server) + XFCE.
# Keep your existing dependencies (go/build tools/python/git/etc).
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      xfce4 \
      xfce4-goodies \
      xfce4-terminal \
      exo-utils \
      x11vnc \
      xvfb \
      imagemagick \
      xdotool \
      x11-apps \
      x11-utils \
      x11-xserver-utils \
      dbus \
      dbus-x11 \
      sudo \
      supervisor \
      gnupg \
      dirmngr \
      libpci3 \
      ca-certificates \
      curl \
      git \
      wget \
      zip \
      unzip \
      python3 \
      python3-pip \
      python3-venv \
      golang \
      make \
      gcc \
      g++; \
    \
    # Remove locker/power components that interfere with unattended VNC desktops
    apt-get remove -y light-locker xfce4-screensaver xfce4-power-manager || true; \
    apt-get autoremove -y || true; \
    \
    # Firefox ESR as a real DEB (not Snap): Mozilla's signed APT repository.
    # Source: https://support.mozilla.org/kb/install-firefox-linux
    install -d -m 0755 /etc/apt/keyrings; \
    wget -q https://packages.mozilla.org/apt/repo-signing-key.gpg \
      -O /etc/apt/keyrings/packages.mozilla.org.asc; \
    mozilla_key_fingerprint="$(gpg --show-keys --with-colons /etc/apt/keyrings/packages.mozilla.org.asc \
      | awk -F: '$1 == "fpr" { print $10; exit }')"; \
    test "$mozilla_key_fingerprint" = '35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3'; \
    printf '%s\n' \
      'deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.asc] https://packages.mozilla.org/apt mozilla main' \
      > /etc/apt/sources.list.d/mozilla.list; \
    printf '%s\n' \
      'Package: *' \
      'Pin: origin packages.mozilla.org' \
      'Pin-Priority: 1000' \
      > /etc/apt/preferences.d/mozilla; \
    apt-get update; \
    apt-get install -y --no-install-recommends firefox-esr; \
    update-alternatives --install /usr/bin/x-www-browser x-www-browser /usr/bin/firefox-esr 200; \
    update-alternatives --set x-www-browser /usr/bin/firefox-esr; \
    \
    # Pre-create common runtime dirs (supervisor also ensures these, but doing it here is harmless)
    mkdir -p /run/dbus /tmp/.ICE-unix /tmp/.X11-unix; \
    chmod 755 /run/dbus || true; \
    chmod 1777 /tmp/.ICE-unix /tmp/.X11-unix; \
    \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

# Create a non-root desktop user (browsers + desktop apps behave better non-root).
RUN set -eux; \
    useradd -ms /bin/bash myuser; \
    # restrict to specifics instead of ALL later, keeping for now for testing since its ephemeral
    echo "myuser ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/99-myuser; \
    chmod 0440 /etc/sudoers.d/99-myuser

# -------------------------------------------------------------------
# XFCE default app wiring (THIS avoids “Failed to execute default Web Browser”)
# XFCE Preferred Apps uses helper IDs that map to files in /usr/share/xfce4/helpers.
# We create a helper for firefox-esr and then set WebBrowser=firefox-esr.
# -------------------------------------------------------------------
RUN set -eux; \
    mkdir -p /usr/share/xfce4/helpers; \
    printf '%s\n' \
      '[Desktop Entry]' \
      'Version=1.0' \
      'Type=X-XFCE-Helper' \
      'Name=Firefox ESR' \
      'Icon=firefox' \
      'X-XFCE-Category=WebBrowser' \
      'X-XFCE-Commands=/usr/bin/firefox-esr;' \
      'X-XFCE-CommandsWithParameter=/usr/bin/firefox-esr "%s";' \
      > /usr/share/xfce4/helpers/firefox-esr.desktop; \
    \
    # System default for new users (optional, but nice)
    mkdir -p /etc/xdg/xfce4; \
    printf '%s\n' \
      'WebBrowser=firefox-esr' \
      'TerminalEmulator=xfce4-terminal' \
      'FileManager=thunar' \
      > /etc/xdg/xfce4/helpers.rc; \
    \
    # Seed myuser's preferred apps (overrides /etc/xdg defaults)
    mkdir -p /home/myuser/.config/xfce4; \
    printf '%s\n' \
      'WebBrowser=firefox-esr' \
      'TerminalEmulator=xfce4-terminal' \
      'FileManager=thunar' \
      > /home/myuser/.config/xfce4/helpers.rc; \
    chown -R myuser:myuser /home/myuser/.config

# Install VS Code desktop app (keep your behavior, but make it arch-aware)
RUN set -eux; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) code_os="linux-deb-x64" ;; \
      arm64) code_os="linux-deb-arm64" ;; \
      *) echo "Unsupported arch for VS Code: $arch" >&2; exit 1 ;; \
    esac; \
    wget --tries=5 --waitretry=5 -O /tmp/code.deb "https://update.code.visualstudio.com/latest/${code_os}/stable"; \
    apt-get update; \
    apt-get install -y /tmp/code.deb; \
    rm -f /tmp/code.deb; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*; \
    \
    # Place VS Code icon on desktop for myuser
    mkdir -p /home/myuser/Desktop; \
    cp /usr/share/applications/com.microsoft.VSCode.desktop /home/myuser/Desktop/code.desktop; \
    chown -R myuser:myuser /home/myuser/Desktop; \
    chmod 0755 /home/myuser/Desktop/code.desktop || true

# Install nvm and Node.js 24, set as default for all users
# nvm v0.40.4. Verify the archive before sourcing any of its scripts.
ADD --checksum=sha256:f215c2f08c30bcc7fc64b3eaec7136a3ac90994a91524f1f74517186025419d1 \
    https://codeload.github.com/nvm-sh/nvm/tar.gz/62387b8f92aa012d48202747fd75c40850e5e261 /tmp/nvm.tar.gz
RUN bash -c ' \
  set -eux; \
  export NVM_DIR="/opt/nvm"; \
  mkdir -p "$NVM_DIR"; \
  tar -xzf /tmp/nvm.tar.gz -C "$NVM_DIR" --strip-components=1; \
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"; \
  nvm install 24; \
  nvm alias default 24; \
  nvm use 24; \
  ln -sf $NVM_DIR/versions/node/v24.*/bin/node /usr/local/bin/node; \
  ln -sf $NVM_DIR/versions/node/v24.*/bin/npm /usr/local/bin/npm; \
  ln -sf $NVM_DIR/versions/node/v24.*/bin/npx /usr/local/bin/npx; \
'
# Only the trusted supervisor launches VNC.
COPY apps/workspace-executor/docker/gui/start-x11vnc.sh /usr/local/bin/start-x11vnc.sh
RUN chmod 0755 /usr/local/bin/start-x11vnc.sh

# Supervisor config
COPY apps/workspace-executor/docker/gui/supervisord.conf /etc/supervisor/conf.d/supervisord.conf

# --- App build ---
WORKDIR /app
RUN printf 'nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.12.0.cjs\n' > .yarnrc.yml

COPY LICENSE /app/LICENSE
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


RUN set -eu; \
    YARN_ENABLE_IMMUTABLE_INSTALLS=true yarn workspaces focus @gaia-framework/workspace-executor; \
    yarn workspace @gaia-framework/action-executor-core build; \
    yarn workspace @gaia-framework/workspace-executor build; \
    rm -rf examples; \
    mkdir -p /workspace/artifacts /workspace-state /run/gaia-action /run/gaia-git; \
    chown -R myuser:myuser /workspace /workspace-state; \
    chmod 0750 /workspace /workspace/artifacts

LABEL org.gaia.workspace.local-isolation="1" org.gaia.workspace.gui="1"
RUN test -x /usr/bin/kill && runuser -u myuser -- /usr/local/bin/node --check /app/apps/workspace-executor/dist/index.js

# GAIA maps VNC explicitly on the configured Docker host address.
EXPOSE 3000 3001

CMD ["/usr/bin/supervisord", "-n", "-c", "/etc/supervisor/conf.d/supervisord.conf"]
