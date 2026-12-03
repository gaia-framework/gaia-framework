#!/usr/bin/env bash
set -euo pipefail
# Return the latest preparation on this branch's first-parent history. Match an
# exact subject so release/1.2.3 cannot inherit a release/1.2.30 checkpoint.
branch=$1 base=$2 head=$3 mode=$4
stable="Prepare package stable for $branch"
rc="Prepare package rc for $branch"
git log --first-parent --format='%H%x09%ae%x09%s' --fixed-strings --grep="$stable" --grep="$rc" "$base..$head" |
  awk -F '\t' -v stable="$stable" -v rc="$rc" -v mode="$mode" '
    !found && $2 == "41898282+github-actions[bot]@users.noreply.github.com" &&
      ($3 == stable || (mode == "any" && $3 == rc)) { print $1; found=1 }
  '
