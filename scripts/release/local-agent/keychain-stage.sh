#!/usr/bin/env bash
# The release operator and the protected workflow exchange PKGs through a
# run-specific, unpublished GitHub draft. Signing credentials stay on the Mac.
set -euo pipefail
umask 077
[[ $# -ge 4 ]] || exit 64
mode=$1
tag=$2
sha=$3
run=$4
repo=gaia-framework/gaia-framework
[[ "$tag" =~ ^v(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}$ &&
   "$sha" =~ ^[0-9a-f]{40}$ && "$run" =~ ^[1-9][0-9]*$ ]] || exit 64
stage="local-agent-signing-$run"
version=${tag#v}
api="repos/$repo"
root=$(cd "$(dirname "$0")" && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

check_run() {
  local actual
  actual=$(gh api "$api/actions/runs/$run" --jq \
    'select(.event=="workflow_dispatch" and .status=="in_progress" and .path==".github/workflows/local-agent-installers.yml") | .head_sha')
  [[ "$actual" == "$sha" ]]
  [[ "$(gh api "$api/commits/refs/tags/$tag" --jq .sha)" == "$sha" ]]
  [[ "$(gh release view "$tag" --repo "$repo" --json tagName,isDraft,isPrerelease \
    --jq 'select(.isDraft==false and .isPrerelease==false) | .tagName')" == "$tag" ]]
}

# A draft is never a published tag. Check the exact ID and SHA again before use.
find_draft() {
  gh api "$api/releases?per_page=100" --jq \
    ".[] | select(.draft==true and .name==\"$stage\" and .target_commitish==\"$sha\") | .id"
}

get_asset() {
  local draft=$1 file=$2
  gh api "$api/releases/$draft" --jq \
    "select(.draft==true and .name==\"$stage\" and .target_commitish==\"$sha\") | .assets[] | select(.name==\"$file\" and .state==\"uploaded\") | .id"
}

sign_packages() {
  local draft arch file original signed
  check_run
  [[ "$(gh api "$api/actions/runs/$run/approvals" --jq \
    '[.[] | select(.state=="approved" and any(.environments[]; .name=="macos-signing"))] | length')" -gt 0 ]]
  [[ "$(gh api "$api/actions/runs/$run/jobs" --jq \
    '[.jobs[] | select((.name | startswith("sign-macos (")) and .status=="in_progress")] | length')" -gt 0 ]]
  [[ "$(git rev-parse HEAD)" == "$sha" ]]
  git diff --exit-code "$sha" -- scripts/release/local-agent apps/local-agent/installers/macos
  git merge-base --is-ancestor "$sha" origin/main
  draft=$(find_draft)
  if [[ -z "$draft" ]]; then
    draft=$(gh api "$api/releases" -f tag_name="$stage" -f name="$stage" -f target_commitish="$sha" \
      -F draft=true --jq 'select(.draft==true) | .id')
  fi
  [[ "$draft" =~ ^[0-9]+$ && "$(find_draft)" == "$draft" ]]
  for arch in arm64 x64; do
    file="gaia-local-agent-$tag-macos-$arch.pkg"
    if [[ -n "$(get_asset "$draft" "$file")" ]]; then continue; fi
    gh run download "$run" --repo "$repo" --name "macos-package-$arch" --dir "$work/$arch"
    original="$work/$arch/$file"
    signed="$work/$file"
    [[ -s "$original" && -f "$original" && ! -L "$original" ]]
    if [[ -n "${GAIA_KEYCHAIN_BRIDGE:-}" ]]; then
      # Optional trusted local transport for a separate release workstation.
      [[ "$GAIA_KEYCHAIN_BRIDGE" == /* && -x "$GAIA_KEYCHAIN_BRIDGE" ]]
      "$GAIA_KEYCHAIN_BRIDGE" "$version" "$arch" "$original" "$signed"
    else
      bash "$root/keychain.sh" sign "$version" "$arch" "$original" "$signed"
    fi
    [[ -s "$signed" && -f "$signed" && ! -L "$signed" ]]
    check_run
    [[ "$(find_draft)" == "$draft" ]]
    gh api --method POST "https://uploads.github.com/$api/releases/$draft/assets?name=$file" \
      -H 'Content-Type: application/octet-stream' --input "$signed" --jq '[.name,.digest] | @tsv'
  done
}

receive_package() {
  local arch=$1 draft asset file
  [[ "$arch" == arm64 || "$arch" == x64 ]] || exit 64
  file="gaia-local-agent-$tag-macos-$arch.pkg"
  mkdir incoming
  while (( SECONDS < 2400 )); do
    draft=$(find_draft)
    if [[ "$draft" =~ ^[0-9]+$ ]]; then
      asset=$(get_asset "$draft" "$file")
      if [[ "$asset" =~ ^[0-9]+$ ]]; then
        gh api "$api/releases/assets/$asset" -H 'Accept: application/octet-stream' > "$work/$file"
        mv "$work/$file" "incoming/$file"
        return
      fi
    fi
    sleep 30
  done
  echo "Timed out waiting for $file from the release Mac." >&2
  exit 1
}

case "$mode" in
  sign) sign_packages ;;
  receive) receive_package "$5" ;;
  cleanup)
    # Remove only this workflow's unpublished staging draft, never the stable release.
    draft=$(find_draft)
    if [[ -n "$draft" ]]; then
      [[ "$draft" =~ ^[0-9]+$ ]]
      [[ "$(gh api "$api/releases/$draft" --jq \
        "select(.draft==true and .name==\"$stage\" and .target_commitish==\"$sha\" and .tag_name==\"$stage\" and (.assets|length)==2) | .id")" == "$draft" ]]
      for arch in arm64 x64; do
        [[ "$(get_asset "$draft" "gaia-local-agent-$tag-macos-$arch.pkg")" =~ ^[0-9]+$ ]]
      done
      gh api -X DELETE "$api/releases/$draft"
    fi
    ;;
  *) exit 64 ;;
esac
