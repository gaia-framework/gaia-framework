ARG BASE=gaia-dap:qa
FROM mcr.microsoft.com/playwright@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f AS browser
FROM ${BASE} AS script
USER root
RUN npm install --ignore-scripts --prefix /opt/web --no-audit --no-fund \
    esbuild@0.25.12 react@19.2.3 react-dom@19.2.3 source-map-js@1.2.1 typescript@5.9.3
RUN --mount=type=bind,source=transpile.ts,target=/src/transpile.ts \
    --mount=type=bind,source=paths.ts,target=/src/paths.ts \
    /opt/web/node_modules/.bin/esbuild /src/transpile.ts \
    --bundle --packages=external --platform=node --target=node24 --format=cjs --outfile=/opt/web/transpile.cjs
USER node
FROM script AS web
USER root
COPY --from=browser /ms-playwright /ms-playwright
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        fonts-liberation libasound2 libatk-bridge2.0-0 libcairo2 libcups2 \
        libdrm2 libgbm1 libnss3 libpango-1.0-0 libxcomposite1 libxdamage1 \
        libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /ms-playwright/chromium-*/chrome-linux64/chrome /opt/chrome \
    && /opt/chrome --version \
    && npm install --ignore-scripts --prefix /opt/web --no-audit --no-fund vite@8.4.6 esbuild@0.27.4
RUN --mount=type=bind,target=/src /opt/web/node_modules/.bin/esbuild /src/browser.ts \
    --bundle --packages=external --platform=node --target=node24 --format=cjs --outfile=/opt/web/browser.cjs
USER node
