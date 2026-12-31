#!/bin/sh
set -eu
umask 077

# Parse only origins, never arbitrary upstream URLs. The result is inserted
# into NGINX directives and, for the Assistant, a public JSON response.
validated_origin() {
  setting=$1
  LC_ALL=C awk -v name="$setting" '
    function valid_ipv6(address, groups, n, i, used) {
      if (address ~ /:::|::.*::|^:[^:]|[^:]:$/) return 0
      n = split(address, groups, ":")
      for (i = 1; i <= n; i++) {
        if (length(groups[i]) > 4) return 0
        if (length(groups[i])) used++
      }
      return index(address, "::") ? used < 8 : used == 8
    }

    function valid_host(host, labels, n, i) {
      if (host ~ /^\[[a-f0-9:]+\]$/) return valid_ipv6(substr(host, 2, length(host) - 2))
      sub(/\.$/, "", host)
      if (length(host) > 253) return 0
      n = split(host, labels, ".")
      if (host ~ /^[0-9.]+$/ && n != 4) return 0
      for (i = 1; i <= n; i++) {
        if (length(labels[i]) > 63 || labels[i] !~ /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/) return 0
        if (host ~ /^[0-9.]+$/ && (labels[i] + 0 > 255 || labels[i] ~ /^0[0-9]/)) return 0
      }
      return n > 0
    }

    BEGIN {
      value = tolower(ENVIRON[name])
      assistant = name == "CODE_ASSISTANT_ORIGIN"
      if (assistant && value == "") exit 0
      if (value !~ /^https?:\/\//) exit 1
      sub(/\/$/, "", value)
      host = value
      sub(/^https?:\/\//, "", host)
      if (match(host, /:[0-9]+$/)) {
        port = substr(host, RSTART + 1)
        if (length(port) > 5 || port + 0 < 1 || port + 0 > 65535) exit 1
        host = substr(host, 1, RSTART - 1)
        sub(/:[0-9]+$/, ":" (port + 0), value)
      }
      if (!valid_host(host)) exit 1
      if (assistant && value ~ /^http:/ && host != "localhost" && host != "127.0.0.1" && host != "[::1]") exit 1
      if (value ~ /^https:/) sub(/:443$/, "", value)
      else sub(/:80$/, "", value)
      print value
    }
  ' || {
    echo "Invalid $setting. Supply an HTTP(S) origin without credentials, path or query. Assistant HTTP requires loopback." >&2
    return 1
  }
}

CODE_API_ORIGIN=$(validated_origin CODE_API_ORIGIN)
CODE_ASSISTANT_ORIGIN=$(validated_origin CODE_ASSISTANT_ORIGIN)
export CODE_API_ORIGIN CODE_ASSISTANT_ORIGIN

# Substitute only the two validated settings. NGINX variables stay intact.
envsubst '${CODE_API_ORIGIN} ${CODE_ASSISTANT_ORIGIN}' \
  < /etc/nginx/code.conf.template > /var/cache/nginx/gaia-code-site.conf

exec nginx -g "daemon off;"
