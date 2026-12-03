#!/bin/sh
set -eu

fail() {
    printf '%s\n' "GAIA sandbox refused to start: $1" >&2
    exit 78
}

[ "$#" -ge 5 ] || fail "missing policy or command"
role=$1
supervisor_digest=$2
workload_digest=$3
limit=$4
shift 4

[ "$(/usr/bin/uname -m)" = x86_64 ] || fail "unsupported Linux architecture"
[ "$(/usr/bin/id -u)" = 1000 ] || fail "unexpected workspace user"
case "$role" in
    supervisor|workload) ;;
    *) fail "unknown container role" ;;
esac
case "$limit" in
    ''|*[!0-9]*) fail "invalid process limit" ;;
    *) ;; # All decimal digits. The range is checked below.
esac
[ "${#limit}" -le 3 ] && [ "$limit" -ge 64 ] && [ "$limit" -le 512 ] || fail "process limit out of range"

directory=/usr/local/share/gaia-sandbox
verify() {
    policy_digest=$1
    policy_role=$2
    case "$policy_digest" in
        ''|*[!0-9a-f]*) fail "invalid policy digest" ;;
        *) ;; # All hexadecimal digits. The length and file digest must match.
    esac
    [ "${#policy_digest}" -eq 64 ] || fail "invalid policy digest length"
    printf '%s  %s\n' "$policy_digest" "$directory/$policy_role.bpf" | /usr/bin/sha256sum --status --strict -c - || fail "$policy_role policy digest mismatch"
}

# Both files live in the approved read-only image. Validate the entire pair before prepare reads a credential.
[ "$supervisor_digest" != "$workload_digest" ] || fail "role policies must be distinct"
verify "$supervisor_digest" supervisor
verify "$workload_digest" workload

# All workspace processes run as the same unprivileged UID in this pod's private guest kernel.
exec /usr/bin/setpriv --no-new-privs --seccomp-filter "$directory/$role.bpf" -- \
    /usr/bin/prlimit --nproc="$limit:$limit" -- "$@"
