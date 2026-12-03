#!/bin/sh
set -eu

listeners=/var/cache/nginx/gaia-docs-listeners.conf
if ! grep -Fq "include $listeners;" /etc/nginx/conf.d/default.conf 2>/dev/null; then
  exit 0
fi

port=${NGINX_HTTP_PORT:-80}
case "$port" in
  *[!0-9]*) echo "NGINX_HTTP_PORT must be a numeric port" >&2; exit 1 ;;
  *) : ;;
esac

{
  printf 'listen %s;\n' "$port"
  if [ -f /proc/net/if_inet6 ]; then
    printf 'listen [::]:%s;\n' "$port"
  fi
} > "$listeners"
