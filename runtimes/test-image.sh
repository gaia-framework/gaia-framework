#!/usr/bin/env bash
set -euo pipefail

runtime=$1
image=$2
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
isolated=(--rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges)

if [[ "$runtime" == python || "$runtime" == jupyter || "$runtime" == jupyter-notebook-pdf ]]; then
  docker run --rm --network none "$image" python -m pip check
fi

case "$runtime" in
  node)
    docker run "${isolated[@]}" "$image" node -e 'if(process.getuid()!==10001 || 17*23!==391) process.exit(1)'
    ;;
  ubuntu)
    docker run "${isolated[@]}" "$image" bash -c 'test "$(id -u)" = 10001 && test "$(jq -n "17*23")" = 391'
    ;;
  python|dotnet)
    docker run "${isolated[@]}" --memory 1024m --cpus 1 --pids-limit 256 \
      --tmpfs /tmp:rw,nosuid,nodev,noexec,size=512m --env HOME=/tmp/home \
      --env MPLCONFIGDIR=/tmp/matplotlib \
      --mount "type=bind,source=$root/$runtime/tests,target=/tests,readonly" \
      "$image" python /tests/test_runtime.py
    ;;
  jupyter|jupyter-notebook-pdf)
    pattern='test_*runtime.py'
    if [[ "$runtime" == jupyter-notebook-pdf ]]; then pattern='test_kernel_runtime.py'; fi
    docker run "${isolated[@]}" --memory 1536m --cpus 1 --pids-limit 128 \
      --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m --env HOME=/tmp/home \
      --mount "type=bind,source=$root/jupyter/tests,target=/tests,readonly" \
      "$image" python -m unittest discover -s /tests -p "$pattern" -v
    ;;
  *)
    echo "Unsupported runtime $runtime" >&2
    exit 1
    ;;
esac

if [[ $# -eq 3 ]]; then
  case "$runtime" in
    node) engine=$(docker run "${isolated[@]}" --entrypoint node "$image" --version) ;;
    python|jupyter|jupyter-notebook-pdf) engine=$(docker run "${isolated[@]}" --entrypoint python "$image" --version) ;;
    ubuntu) engine=$(docker run "${isolated[@]}" --entrypoint bash "$image" -c 'source /etc/os-release; echo "$PRETTY_NAME"') ;;
    dotnet) engine=$(docker run "${isolated[@]}" --entrypoint dotnet "$image" --version) ;;
    *)
      echo "Unsupported runtime $runtime" >&2
      exit 1
      ;;
  esac
  base=$(awk 'toupper($1) == "FROM" { print $2; exit }' "$root/${runtime%-notebook-pdf}/Dockerfile")
  architecture=$(docker image inspect "$image" --format '{{.Architecture}}')
  [[ "$architecture" == "${IMAGE_ARCH:-$architecture}" ]]
  jq -n --arg architecture "$architecture" --arg runtime "$runtime" --arg ref "$image" --arg engine "$engine" --arg base "$base" \
    '{architecture: $architecture, runtime: $runtime, reference: $ref, engine: $engine, base: $base}' > "$3"
fi
