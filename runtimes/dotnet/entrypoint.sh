#!/bin/sh
set -eu

# .NET's named mutexes need a private writable runtime directory even when the
# account's persisted home is on a read-only filesystem.
install -d -m 700 "$XDG_RUNTIME_DIR"

exec "$@"
