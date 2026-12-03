#!/bin/sh
set -eu

can_render_in_place() {
  # A read-only bind mount can still advertise writable permission bits.
  ( : >> "$1" ) 2>/dev/null
}

is_read_only_config() {
  [ -f "$1" ] && [ -r "$1" ] || return 1
  # Use the deepest mount: file permissions alone cannot distinguish a
  # read-only override from a root-owned generated file on a writable mount.
  awk -v file="$(readlink -f "$1")" '
    ($5 == "/" || index(file "/", $5 "/") == 1) && length($5) >= depth {
      depth = length($5)
      preserve = ($6 ~ /(^|,)ro(,|$)/)
    }
    END { exit !preserve }
  ' /proc/self/mountinfo
}

render_browser_config() {
  browser_config=$static_root/env-config.js
  browser_template=$static_root/env-config.template.js
  if [ ! -e "$browser_template" ]; then
    # A pre-rendered site with no template owns its browser settings.
    if [ -f "$browser_config" ] && [ -r "$browser_config" ]; then return 0; fi
    browser_template=/usr/local/share/gaia-env-config.template.js
  fi
  if ! can_render_in_place "$browser_config"; then
    if is_read_only_config "$browser_config"; then return 0; fi
    if [ -r "$browser_config" ] && [ -r "$browser_template" ] &&
       envsubst < "$browser_template" | cmp -s - "$browser_config"; then
      return 0
    fi
    # A file mount may cover the packaged symlink target in the cache itself.
    GAIA_BROWSER_CONFIG_ROOT=/var/cache/nginx/generated-browser
    mkdir -p "$GAIA_BROWSER_CONFIG_ROOT"
  fi
  envsubst < "$browser_template" > "$GAIA_BROWSER_CONFIG_ROOT/env-config.js"
}

static_root=/usr/share/nginx/html
export GAIA_BROWSER_CONFIG_ROOT=$static_root
render_browser_config

site_template=/etc/nginx/conf.d/frontend.conf.template
if [ ! -e "$site_template" ]; then
  # A deployment mounting the whole conf.d directory supplies its own sites.
  for site in /etc/nginx/conf.d/*.conf; do
    if [ -f "$site" ] && [ -r "$site" ]; then
      exit 0
    fi
  done
fi
site=/etc/nginx/conf.d/default.conf
site_variables="$1 \${GAIA_BROWSER_CONFIG_ROOT}"
site_writable=true
if ! can_render_in_place "$site"; then
  if is_read_only_config "$site"; then exit 0; fi
  site_writable=false
fi

# Generated site templates declare where to serve relocated browser settings.
# Older templates read only the static directory, where the file may be stale or missing.
if [ "$GAIA_BROWSER_CONFIG_ROOT" != "$static_root" ] &&
   ! grep -Eq '^[^#]*[$][{]?GAIA_BROWSER_CONFIG_ROOT([^[:alnum:]_]|$)' "$site_template"; then
  echo "Cannot serve refreshed env-config.js. Use GAIA_BROWSER_CONFIG_ROOT in $site_template or allow UID 101 to render $browser_config in place." >&2
  exit 1
fi

if [ "$site_writable" = false ]; then
  # An upgraded, root-owned conf.d can still serve an identical rendered site.
  if envsubst "$site_variables" < "$site_template" | cmp -s - "$site"; then exit 0; fi
  echo "Cannot update $site. Make the generated file writable by UID 101 or mount a complete NGINX site." >&2
  exit 1
fi
envsubst "$site_variables" < "$site_template" > "$site"
