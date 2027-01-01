#!/usr/bin/env bash
# Only operate on a public, stable release attached to this exact main-line commit.
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == gaia-framework/gaia-framework && "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
[[ "$GITHUB_REF" == "refs/tags/$GITHUB_REF_NAME" && "$GITHUB_SHA" == "$1" ]]
bash scripts/release/check-container-ref.sh stable "$GITHUB_REF" "$1"
tag=$(gh release view "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --json tagName,isDraft,isPrerelease \
  --jq 'select(.isDraft == false and .isPrerelease == false) | .tagName')
[[ "$tag" == "$GITHUB_REF_NAME" ]]
