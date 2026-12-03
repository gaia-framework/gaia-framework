#!/usr/bin/env bash
set -euo pipefail

kind=$1
ref=$2
revision=$3
version='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
[[ "$revision" =~ ^[a-f0-9]{40}$ && "$(git rev-parse HEAD)" == "$revision" ]]

case "$kind" in
  beta)
    [[ "$ref" =~ ^refs/heads/(release|hotfix)/$version$ ]]
    [[ "$(git ls-remote --exit-code origin "$ref" | cut -f1)" == "$revision" ]]
    ;;
  stable)
    [[ "$ref" =~ ^refs/tags/v$version$ ]]
    git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
    git fetch --no-tags origin "$ref"
    [[ "$(git rev-parse 'FETCH_HEAD^{commit}')" == "$revision" ]]
    git merge-base --is-ancestor "$revision" origin/main
    ;;
  *)
    echo "Unexpected container release kind" >&2
    exit 1
    ;;
esac
