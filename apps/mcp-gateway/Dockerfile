# syntax=docker/dockerfile:1
FROM node:24.22.1-bookworm-slim AS deps
WORKDIR /app
ENV YARN_NODE_LINKER=node-modules
COPY package.json yarn.lock ./
COPY .yarn/releases .yarn/releases
WORKDIR /source
RUN --mount=type=bind,source=.,target=/source \
    find apps packages examples -name package.json \
      -not -path '*/node_modules/*' -exec cp --parents {} /app \;
WORKDIR /app
RUN node .yarn/releases/yarn-4.12.0.cjs workspaces focus --production @gaia-framework/mcp-gateway
COPY packages/mcp-runtime/*.js packages/mcp-runtime/
COPY apps/mcp-gateway/server.js apps/mcp-gateway/

FROM node:24.22.1-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/packages/mcp-runtime packages/mcp-runtime
COPY --from=deps /app/apps/mcp-gateway apps/mcp-gateway
USER node
EXPOSE 8443
CMD ["node", "apps/mcp-gateway/server.js"]
