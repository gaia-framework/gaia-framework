#!/bin/sh

set -e

export NGINX_HTTP_PORT="${NGINX_HTTP_PORT:-80}"

if [ "${ENABLE_SSH:-false}" = "true" ]; then
  echo "SSH is not installed in this web image; use docker exec for diagnostics." >&2
fi

if [ -z "$SERVER_NAME" ] || [ -z "$API_URL" ]; then
  echo "Error: SERVER_NAME and API_URL environment variables must be set."
  exit 1
fi

# Keep the existing API proxy behavior while deriving an origin-only value for
# exact root-level documents. A trailing slash on proxy_pass replaces the
# request URI, which would turn association-document requests into `/`.
API_ORIGIN="${API_URL%/}"
if [ -z "$API_ORIGIN" ]; then
  echo "Error: API_URL must resolve to a non-empty API origin."
  exit 1
fi
export API_ORIGIN

/usr/local/bin/render-web-config '${SERVER_NAME} ${API_URL} ${API_ORIGIN} ${NGINX_HTTP_PORT}'

# Let NGINX receive the base image's graceful SIGQUIT directly as PID 1.
exec nginx -g "daemon off;"
