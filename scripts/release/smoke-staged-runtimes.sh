#!/usr/bin/env bash
set -euo pipefail

references=$1
backend=$(jq -er '.backend' "$references")
node_runtime=$(jq -er '."node-runtime"' "$references")
jupyter_runtime=$(jq -er '."jupyter-runtime"' "$references")
ubuntu_runtime=$(jq -er '."ubuntu-runtime"' "$references")

for image in "$backend" "$node_runtime" "$jupyter_runtime" "$ubuntu_runtime"; do
  if ! docker image inspect "$image" >/dev/null 2>&1; then docker pull "$image"; fi
done

payload=$(mktemp -d "${TMPDIR:-${TMP:-/tmp}}/gaia-runtime-smoke.XXXXXXXX")
trap 'rm -rf -- "$payload"' EXIT
cp -L "$(command -v docker)" "$payload/docker"
mkdir "$payload/logs"

acceptance=packages/backend-core/test/acceptance
fixtures=(
  runtimes/RuntimeDocker.acceptance.ts
  approvals/support/acceptanceAuthEnvironment.ts
  support/dockerAcceptanceEnvironment.ts
)
for fixture in "${fixtures[@]}"; do
  mkdir -p "$payload/acceptance/$(dirname "$fixture")"
  cp "$acceptance/$fixture" "$payload/acceptance/$fixture"
done

# Match the host scratch path so the executor's child containers can mount it.
docker run --rm --network none --user "$(id -u):$(id -g)" \
  --group-add "$(stat -c '%g' /var/run/docker.sock)" \
  --mount type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock \
  --mount "type=bind,source=$payload,target=$payload" \
  --mount "type=bind,source=$payload/logs,target=/app/apps/backend/logs" \
  --mount "type=bind,source=$payload/docker,target=/usr/local/bin/docker,readonly" \
  --mount "type=bind,source=$payload/acceptance,target=/app/$acceptance,readonly" \
  --env "TMP=$payload" --env GAIA_RUN_RUNTIME_DOCKER_ACCEPTANCE=true \
  --env "GAIA_TEST_NODE_IMAGE=$node_runtime" --env "GAIA_TEST_JUPYTER_IMAGE=$jupyter_runtime" \
  --env "GAIA_TEST_UBUNTU_IMAGE=$ubuntu_runtime" \
  --entrypoint node "$backend" "/app/$acceptance/runtimes/RuntimeDocker.acceptance.ts"
