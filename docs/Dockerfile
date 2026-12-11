FROM node:24.23.0-alpine AS builder

WORKDIR /app

COPY package*.json yarn.lock ./
COPY .yarnrc.yml ./
COPY .yarn ./.yarn

RUN corepack enable && yarn install --immutable --mode=skip-build

COPY . .

# CI supplies the generated reference from this same revision.
RUN test -s generated/api-reference/openapi.json && yarn build:site

# Serve the site using NGINX
FROM nginx:alpine

COPY LICENSE /usr/share/licenses/gaia/LICENSE
COPY nginx.conf /etc/nginx/conf.d/redirects.conf
COPY --from=builder /app/build /usr/share/nginx/html

# Only the packaged site includes these listeners. Deployment-provided sites
# own their configuration, including their port and address families.
COPY --chmod=0555 docker/10-docs-listeners.sh /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh
RUN sed -i -E \
    -e 's|^([[:space:]]*)listen[[:space:]]+80;|\1include /var/cache/nginx/gaia-docs-listeners.conf;|' \
    -e '/^[[:space:]]*listen[[:space:]]+\[::\]:80;/d' /etc/nginx/conf.d/default.conf && \
    grep -Fq 'include /var/cache/nginx/gaia-docs-listeners.conf;' /etc/nginx/conf.d/default.conf && \
    sed -i '/^user /d; s|^pid .*;|pid /var/cache/nginx/nginx.pid;|' /etc/nginx/nginx.conf && \
    chown -R nginx:nginx /etc/nginx/conf.d /var/cache/nginx

USER 101:101
ENV NGINX_HTTP_PORT=80

EXPOSE 80

# Start using the default command of the nginx base image
CMD ["nginx", "-g", "daemon off;"]
