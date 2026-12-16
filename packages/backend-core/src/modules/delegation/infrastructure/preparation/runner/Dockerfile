FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ENV COREPACK_HOME=/opt/resolver COREPACK_ENABLE_PROJECT_SPEC=0 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack install -g yarn@4.12.0 pnpm@10.32.1 \
 && corepack yarn --version && corepack pnpm --version && npm --version
ENV COREPACK_ENABLE_NETWORK=0 HOME=/tmp/home CI=1
COPY resolve.mjs /opt/resolve.mjs
USER node
WORKDIR /tmp
ENTRYPOINT ["node", "/opt/resolve.mjs"]
