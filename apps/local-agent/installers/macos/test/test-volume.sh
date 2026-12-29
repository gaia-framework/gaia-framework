#!/bin/bash
# Exercise cleanup decisions without a disk image or administrator access.
set -euo pipefail
source "$(dirname "$0")/volume.sh"

point="/tmp/test volume"
attempts=0
waits=0
scenario=absent

mount() {
    echo "/dev/fixture on $point sibling (apfs, local)"
    case "$scenario" in
        unknown) return 1 ;;
        absent) return 0 ;;
        delayed) if (( waits >= 2 )); then return 0; fi ;;
        transient) if (( attempts >= 2 )); then return 0; fi ;;
        stale|busy) : ;;
        *) echo "Unexpected test scenario: $scenario" >&2; exit 1 ;;
    esac
    echo "/dev/fixture on $point (apfs, local)"
}

diskutil() {
    local action="$1" volume="$2"
    [[ "$action" == eject && "$volume" == "$point" && $# == 2 ]] || exit 1
    attempts=$((attempts + 1))
    [[ "$scenario" == delayed || "$scenario" == stale ]] || [[ "$scenario" == transient && $attempts == 2 ]]
}

sleep() {
    local delay="$1"
    waits=$((waits + 1))
    [[ "$delay" == "$waits" ]] || exit 1
}

# The system Bash on macOS ignores errexit on a bare [[ ... ]] condition.
detach_test_volume "$point"
[[ $attempts == 0 ]] || exit 1

scenario=unknown
if detach_test_volume "$point"; then exit 1; fi
[[ $attempts == 0 ]] || exit 1

scenario=transient
detach_test_volume "$point"
[[ $attempts == 2 ]] || exit 1

# Poll for a delayed detach without ejecting the same volume twice.
scenario=delayed
attempts=0
waits=0
detach_test_volume "$point"
[[ $attempts == 1 && $waits == 2 ]] || exit 1

# Even a successful eject must not permit removal while the mount is visible.
scenario=stale
attempts=0
waits=0
if detach_test_volume "$point" 2>/dev/null; then exit 1; fi
[[ $attempts == 1 ]] || exit 1

scenario=busy
attempts=0
waits=0
if detach_test_volume "$point" 2>/dev/null; then exit 1; fi
[[ $attempts == 5 ]] || exit 1
echo "PASS temporary volume cleanup guards"
