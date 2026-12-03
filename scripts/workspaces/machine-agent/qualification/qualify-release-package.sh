#!/bin/sh
set -eu

# Refuse before any payload write outside the explicit, isolated qualification scope.
: "${GAIA_RELEASE_SOURCE_REVISION:?A qualification source revision is required}"
: "${GAIA_RELEASE_IMAGE:?A pinned qualification image is required}"
test "${GAIA_RUN_MACHINE_RELEASE_ACCEPTANCE:-}" = true
node --input-type=module -e '
import { readFile, lstat } from "node:fs/promises";
const mounts = new Set((await readFile("/proc/self/mountinfo", "utf8")).trim().split("\n").map(line => line.split(" ")[4]));
for (const root of ["/opt/gaia/workspace-machine-agent", "/etc/gaia/workspace-machine-agent"]) {
  if (!mounts.has(root)) throw Error("Qualification requires isolated release and configuration mounts");
}
for (const path of ["/etc/gaia/workspace-machine-agent/config.json", "/etc/gaia/workspace-machine-agent/release.json", "/etc/gaia/workspace-machine-agent/maintenance-pending.json", "/opt/gaia/workspace-machine-agent/launcher", "/opt/gaia/workspace-machine-agent/bootstrap-current.json", "/opt/gaia/workspace-machine-agent/bootstrap-pending.json"]) {
  try { await lstat(path); throw Error("Qualification requires an unused operator namespace"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}
'
incoming=/opt/gaia/workspace-machine-agent/incoming
tools=/opt/gaia/apps/workspace-machine-agent/dist/release
release_id="$(node -p "require('node:crypto').randomUUID()")"
root="$incoming/$release_id"
case "$(node -p 'process.arch')" in
  x64) architecture=linux/amd64 ;;
  arm64) architecture=linux/arm64 ;;
  *) exit 78 ;;
esac
mkdir -m 0700 "$root"
# Materialize independent files; native dependency build outputs can be hard-linked.
# Retain internal dependency symlinks and never copy incoming into itself.
cp -a --no-preserve=links /opt/gaia/apps /opt/gaia/packages /opt/gaia/node_modules /opt/gaia/LICENSE "$root/"
created="$(node "$tools/create-release-manifest.js" "$release_id" "$GAIA_RELEASE_SOURCE_REVISION" "$GAIA_RELEASE_IMAGE" "$architecture")"
printf '%s\n' "$created"
checksum="$(node -p 'JSON.parse(process.argv[1]).sha256' "$created")"
# The verifier is from the trusted read-only image, not from the candidate tree.
node "$tools/verify-release.js" "$release_id" "$checksum"
set +e
refused="$(node "$tools/verify-release.js" "$release_id" QUALIFICATION_PRIVATE_SENTINEL 2>&1)"
status=$?
set -e
test "$status" -eq 78
test "$refused" = '{"kind":"machine-release-verification-failed"}'
printf '%s\n' "$refused"
# Promotion is a separate explicit operator boundary, using the trusted image CLI.
# It never imports the candidate, changes selection or starts an agent.
node "$tools/install-release.js" "$release_id" "$checksum"
test ! -e "$root"
test -d "/opt/gaia/workspace-machine-agent/releases/$release_id"
test ! -e /etc/gaia/workspace-machine-agent/release.json
node "$tools/install-bootstrap.js" "$release_id" "$checksum"
test -f /opt/gaia/workspace-machine-agent/launcher/apps/workspace-machine-agent/dist/release/run-selected-release.js
test ! -e /etc/gaia/workspace-machine-agent/release.json
node --input-type=module -e '
import { assertMaintenanceCompatible } from "/opt/gaia/apps/workspace-machine-agent/dist/maintenance/MachineMaintenanceCompatibility.js";
import { verifyInstalledMachineAgentRelease, verifyInstalledMachineAgentBootstrap } from "/opt/gaia/apps/workspace-machine-agent/dist/release/verifyMachineAgentRelease.js";
assertMaintenanceCompatible(await verifyInstalledMachineAgentRelease(process.argv[1], process.argv[2]));
assertMaintenanceCompatible(await verifyInstalledMachineAgentBootstrap(process.argv[2]));
' "$release_id" "$checksum"
