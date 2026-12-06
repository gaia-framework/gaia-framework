#!/usr/bin/env bash
set -euo pipefail
beta_token=${BETA_PUBLICATION_TOKEN:-}
unset BETA_PUBLICATION_TOKEN
branch=$GITHUB_REF_NAME
[[ "$branch" =~ ^(release|hotfix)/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
[[ "$MODE" == stable || "$MODE" == rc ]]
subject="Prepare package $MODE for $branch"
target="refs/heads/$branch"
git fetch origin "$target"
tip=$(git rev-parse FETCH_HEAD)
channel=rc
if [[ "$MODE" == stable ]]; then channel=latest; fi

if [[ "$tip" != "$GITHUB_SHA" ]]; then
  # Recover an interrupted artifact upload if our atomic push already succeeded.
  # A later push may already have advanced the branch. Only reuse the original
  # event's direct preparation child, and never update the branch on a replay.
  prepared=$(git rev-list --first-parent --reverse --ancestry-path "$GITHUB_SHA..$tip" | sed -n '1p')
  if [[ -n "$prepared" && "$(git show -s --format=%P "$prepared")" == "$GITHUB_SHA" &&
        "$(git show -s --format=%s "$prepared")" == "$subject" &&
        "$(git show -s --format=%ae "$prepared")" == '41898282+github-actions[bot]@users.noreply.github.com' ]]; then
    git checkout --detach "$prepared"
    YARN_ENABLE_SCRIPTS=false yarn install --immutable --mode=skip-build
    node scripts/release/packages.ts "$GITHUB_SHA" "$channel"
    echo "revision=$prepared" >> "$GITHUB_OUTPUT"
    if [[ "$MODE" == rc && "$tip" == "$prepared" ]]; then
      echo "container_revision=$prepared" >> "$GITHUB_OUTPUT"
    fi
  else
    echo 'A newer revision owns this branch.' >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 0
fi

# Each preparation consumes notes. Check only changes since the last preparation
# on this release line, or since branching from main for the first candidate.
checkpoint=$(bash scripts/release/preparation-commit.sh "$branch" origin/main HEAD any)
plan_mode=--release
if [[ "$MODE" == stable ]]; then plan_mode=--finalize; fi
node scripts/release/plan.ts "$plan_mode" "${checkpoint:-origin/main}"

finalized=false
if [[ -n "$checkpoint" && "$(git show -s --format=%s "$checkpoint")" == "Prepare package stable for $branch" ]]; then
  finalized=true
fi
if [[ "$MODE" == stable && "$finalized" == false && "${REQUIRE_PUBLISHED_BETA:-false}" == true ]]; then
  GH_TOKEN="$beta_token" node scripts/release/check-published-beta.ts
fi

notes=$(node scripts/release/notes.ts)
if [[ "$notes" == empty && ! -f .changeset/pre.json ]]; then
  echo 'No pending packages.' >> "$GITHUB_STEP_SUMMARY"
  if [[ "$MODE" == rc && "$finalized" == false ]]; then
    echo "container_revision=$GITHUB_SHA" >> "$GITHUB_OUTPUT"
  fi
  exit 0
fi
if [[ "$finalized" == true ]]; then
  echo 'This release branch has already been finalized.' >&2
  exit 1
fi
if [[ "$MODE" == stable ]]; then
  if [[ -f .changeset/pre.json ]]; then yarn changeset pre exit; fi
elif [[ ! -f .changeset/pre.json ]]; then
  yarn changeset pre enter rc
fi
yarn changeset version
YARN_ENABLE_SCRIPTS=false yarn install --mode=update-lockfile
git add -- .changeset packages yarn.lock
# Changesets can update a private consumer's dependency range without versioning the consumer.
git add -u -- ':(glob)**/package.json'
if git diff --cached --quiet; then
  if [[ "$MODE" == rc ]]; then echo "container_revision=$GITHUB_SHA" >> "$GITHUB_OUTPUT"; fi
  exit 0
fi

git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git commit -m "$subject"
YARN_ENABLE_SCRIPTS=false yarn install --immutable --mode=skip-build
node scripts/release/packages.ts "$GITHUB_SHA" "$channel"
refs=("HEAD:$target")
if [[ "$MODE" == rc ]]; then
  while IFS= read -r tag; do
    git tag "$tag" HEAD
    refs+=("refs/tags/$tag")
  done < <(node -e "for (const p of require('./artifacts/npm/manifest.json').packages) console.log(p.name+'@'+p.version)")
fi
git push --atomic --force-with-lease="$target:$GITHUB_SHA" origin "${refs[@]}"
echo "revision=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"
if [[ "$MODE" == rc ]]; then echo "container_revision=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"; fi
cat artifacts/npm/manifest.json >> "$GITHUB_STEP_SUMMARY"
