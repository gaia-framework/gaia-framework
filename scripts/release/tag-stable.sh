#!/usr/bin/env bash
set -euo pipefail
tag=$1
revision=$2
[[ "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
[[ "$revision" == "$(git rev-parse --verify HEAD)" ]]

# A non-forced push claims an unused tag atomically. A retry can reuse an
# annotated or lightweight tag only when its remote target is the same merge.
ref="refs/tags/$tag"
if ! git push --no-follow-tags origin "$revision:$ref"; then
  git fetch --no-tags origin "$ref"
  if [[ "$(git rev-parse 'FETCH_HEAD^{commit}')" != "$revision" ]]; then
    echo "Remote tag $tag already belongs to another commit." >&2
    exit 1
  fi
fi
