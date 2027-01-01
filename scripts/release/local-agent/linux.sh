#!/usr/bin/env bash
# Export verified Linux packages for the runner's native architecture.
set -euo pipefail
[[ $# == 2 && "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ && -n "$2" ]] || exit 64
version=$1
case "${DOCKER_DEFAULT_PLATFORM:-$(uname -m)}" in
  x86_64|linux/amd64) arch=amd64; machine=x86_64 ;;
  aarch64|arm64|linux/arm64|linux/arm64/v8) arch=arm64; machine=aarch64 ;;
  *) echo 'Expected a Linux x64 or ARM64 target.' >&2; exit 64 ;;
esac

mkdir -p -- "$2"
shopt -s nullglob dotglob
existing=("$2"/*)
[[ ! -L "$2" && -r "$2" && -x "$2" && ${#existing[@]} == 0 ]] || { echo 'Use an empty output directory.' >&2; exit 65; }
out=$(cd -- "$2" && pwd -P)
cd "$(dirname "$0")/../../../apps/local-agent"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

# The host build supplies its bundled JS and cache-free SEA settings. Create
# the executable inside each libc environment. Never send the checkout to Docker.
node scripts/build-sea.ts --output-dir "$tmp/host"
mkdir -p "$tmp/context/systemd"
cp "$tmp/host/local-agent.bundle.cjs" "$tmp/host/sea-config.json" "$tmp/context/"
cp "$(node -p 'require.resolve("postject")')" "$tmp/context/postject.cjs"
cp installers/linux/{Dockerfile,package.sh,test/release-installed.sh} "$tmp/context/"
cp installers/linux/systemd/gaia-code-agent.service "$tmp/context/systemd/"

cd "$tmp/context"
docker buildx build --platform "linux/$arch" --build-arg "VERSION=$version" \
  --output type=local,dest=../packages .
files=("gaia-local-agent_${version}_$arch.deb" "gaia-local-agent-$version-1.$machine.rpm" "gaia-local-agent-$version-r0.$machine.apk")
cd ../packages
for file in "${files[@]}"; do
  [[ -s "$file" && -f "$file" && ! -L "$file" ]]
done
cp -- "${files[@]}" "$out/"
