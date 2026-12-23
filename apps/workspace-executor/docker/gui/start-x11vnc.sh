#!/bin/sh
set -eu

# The supervisor starts this process as myuser with the display socket mounted read-only.
# Never expose a generated password in container logs or fall back to unauthenticated VNC.
: "${VNC_PASSWORD:?VNC password is required}"
umask 077
/usr/bin/x11vnc -storepasswd "$VNC_PASSWORD" "$HOME/.vncpass" >/dev/null
unset VNC_PASSWORD

# The X server lives in a separate IPC namespace. Use the shared display socket only.
exec /usr/bin/x11vnc \
  -display :99 -noshm -noremote -nolookup -noipv6 \
  -listen 0.0.0.0 -forever -shared -noxdamage \
  -rfbauth "$HOME/.vncpass" -rfbport 5900
