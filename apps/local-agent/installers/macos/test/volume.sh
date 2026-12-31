#!/bin/bash

# The installer or macOS can briefly retain the image after a payload check.
# Only eject the exact scratch mount, and confirm it disappeared before cleanup.
detach_test_volume() {
    local point="$1" mounts delay ejected=false
    for delay in 1 2 3 4 5; do
        mounts="$(mount)" || return 1
        [[ "$mounts" == *" on $point ("* ]] || return 0
        if [[ "$ejected" == false ]] && diskutil eject "$point"; then
            ejected=true
        fi
        sleep "$delay" || return 1
    done

    mounts="$(mount)" || return 1
    if [[ "$mounts" == *" on $point ("* ]]; then
        echo "Test volume is still mounted at $point. Keeping the scratch directory." >&2
        return 1
    fi
}
