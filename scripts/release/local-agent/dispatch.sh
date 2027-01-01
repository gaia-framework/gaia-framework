#!/usr/bin/env bash
# A tag created by GITHUB_TOKEN won't start a push workflow. Dispatch once
# and follow that specific child run, even if another release is in flight.
set -euo pipefail
[[ "$GH_REPO" == gaia-framework/gaia-framework ]]
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && "$REVISION" =~ ^[a-f0-9]{40}$ ]]
[[ "$(gh api "repos/$GH_REPO/commits/refs/tags/$TAG" --jq .sha)" == "$REVISION" ]]
id=$(gh api --method POST -H 'X-GitHub-Api-Version: 2026-03-10' \
  "repos/$GH_REPO/actions/workflows/local-agent-installers.yml/dispatches" \
  -f ref="$TAG" -f 'inputs[publish]=true' -f "inputs[revision]=$REVISION" --jq .workflow_run_id)
[[ "$id" =~ ^[0-9]+$ ]]
echo "Local Agent installers: https://github.com/$GH_REPO/actions/runs/$id" | tee -a "$GITHUB_STEP_SUMMARY"
failures=0
while true; do
  if ! run=$(gh api "repos/$GH_REPO/actions/runs/$id" --jq '[.head_sha, .event, .status, .conclusion] | @tsv'); then
    failures=$((failures + 1))
    (( failures < 5 )) || exit 1
  else
    failures=0
    IFS=$'\t' read -r sha event status conclusion <<<"$run"
    [[ "$sha" == "$REVISION" && "$event" == workflow_dispatch && -n "$status" ]]
    if [[ "$status" == completed ]]; then
      [[ "$conclusion" == success ]] || { echo "Installer workflow ended with $conclusion" >&2; exit 1; }
      break
    fi
  fi
  sleep 30
done
