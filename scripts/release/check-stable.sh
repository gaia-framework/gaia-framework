#!/usr/bin/env bash
set -euo pipefail
[[ "$RELEASE_BRANCH" =~ ^(release|hotfix)/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
notes=$(node scripts/release/notes.ts)
if [[ -e .changeset/pre.json || "$notes" != empty ]]; then
  echo 'Finalize package versions on the release branch before merging.' >&2
  exit 1
fi
# PR checks build a synthetic merge. Stable publication builds the actual merge.
head=${RELEASE_HEAD_SHA:-HEAD}
base=${RELEASE_BASE_SHA:-${PR_BASE_SHA:-origin/main}}
finalized=$(bash scripts/release/preparation-commit.sh "$RELEASE_BRANCH" "$base" "$head" stable)
if [[ -z "$finalized" ]]; then
  # A platform-only release may have no preparation commit. It still needs to
  # prove it contains no uncovered public package changes before tagging main.
  node scripts/release/plan.ts --release "$base" "$head"
  if [[ "$(git rev-parse "$head")" != "$(git rev-parse HEAD)" ]]; then
    node scripts/release/plan.ts --release "$base" HEAD
  fi
fi
node scripts/release/check-stable.ts "$finalized" "$head" "$base"
