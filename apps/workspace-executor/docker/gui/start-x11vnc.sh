#!/bin/sh
set -eu

# Runtime VNC password initialization.
# - If $VNC_PASSWORD is set (recommended), it is used.
# - Otherwise a random password is generated and printed to logs.

DISPLAY="${DISPLAY:-:99}"
VNC_PORT="${VNC_PORT:-5900}"
VNC_PASS_FILE="/home/myuser/.vncpass"

pw="${VNC_PASSWORD:-}"
if [ -z "$pw" ]; then
  pw="$(python3 -c "import secrets,string; a=string.ascii_letters+string.digits; print(''.join(secrets.choice(a) for _ in range(16)))")"
  echo "[x11vnc] VNC_PASSWORD not set; generated password: $pw" >&2
fi

case "$pw" in
  *"'"*|*"\n"*|*"\r"*)
    echo "[x11vnc] VNC_PASSWORD contains unsupported characters (quotes/newlines)." >&2
    exit 2
    ;;
esac

# Ensure home exists and permissions are sane.
mkdir -p /home/myuser
chown -R myuser:myuser /home/myuser

# Wait for Xvfb to come up (prevents race on container start)
i=0
while ! xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; do
  i=$((i+1))
  if [ "$i" -gt 200 ]; then
    echo "[x11vnc] Timed out waiting for X server on $DISPLAY" >&2
    exit 3
  fi
  sleep 0.05
done

# Write the password file as the desktop user.
umask 077
sudo -u myuser x11vnc -storepasswd "$pw" "$VNC_PASS_FILE"
chown myuser:myuser "$VNC_PASS_FILE"
chmod 600 "$VNC_PASS_FILE"

# Feature-detect optional flags (different x11vnc builds differ)
help="$({ /usr/bin/x11vnc -help 2>&1 || true; } | tr -d '\r')"
has() { echo "$help" | grep -q -- "$1"; }

extra=""
has " -noipv6" && extra="$extra -noipv6"

exec /usr/bin/x11vnc \
  $extra \
  -display "$DISPLAY" \
  -listen 0.0.0.0 \
  -forever \
  -shared \
  -noxdamage \
  -rfbauth "$VNC_PASS_FILE" \
  -rfbport "$VNC_PORT" \
  -o /dev/stdout