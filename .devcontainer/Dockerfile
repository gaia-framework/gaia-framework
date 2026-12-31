FROM denoland/deno:bin-2.9.10 AS deno

FROM mcr.microsoft.com/devcontainers/base:ubuntu-24.04

ARG YTDLP_VERSION=2026.8.19

# Native dependency builds, media tools and Puppeteer's downloaded Chrome.
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    build-essential \
    ca-certificates \
    curl \
    ffmpeg \
    fonts-liberation \
    git \
    libasound2t64 \
    libatk-bridge2.0-0t64 \
    libatk1.0-0t64 \
    libcairo2 \
    libcups2t64 \
    libdrm2 \
    libgbm1 \
    libnss3 \
    libpango-1.0-0 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    openssh-client \
    python3 \
    python3-venv \
    vim \
    xauth \
    xvfb \
    && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir "yt-dlp[default]==${YTDLP_VERSION}" "SecretStorage==3.5.0" \
    && ln -s /opt/yt-dlp/bin/yt-dlp /usr/local/bin/yt-dlp

COPY --from=deno /deno /usr/local/bin/deno

WORKDIR /app

EXPOSE 3000 3001 3002

CMD ["sh"]
