#!/bin/bash
# Runs only on a fresh GitHub-hosted macOS VM. Never target a developer's Mac.
set -euo pipefail
[[ "$(uname -s)" == Darwin && "$EUID" != 0 && "${GITHUB_ACTIONS:-}" == true &&
   "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${RUNNER_OS:-}" == macOS ]] || exit 64
root="$(cd "$(dirname "$0")/.." && pwd)"
app='/Applications/GAIA Local Agent.app'
receipt=org.gaiaframework.LocalAgent.pkg
[[ ! -e "$app" && ! -L "$app" ]] || exit 65
if pkgutil --pkg-info "$receipt" >/dev/null 2>&1; then exit 65; fi
work="$(mktemp -d "$RUNNER_TEMP/agent-install.XXXXXXXX")"
sea="$root/../../dist/sea/gaia-local-agent"
for version in 1.0.0 1.0.1; do
    bash "$root/package.sh" "$sea" "$version" "$work/$version.pkg"
done
bash "$root/test/test-payloads.sh" "$work/1.0.0.pkg" "$work/1.0.1.pkg"

verify() {
    local version="$1" caps
    [[ -d "$app" && ! -L "$app" ]] || { echo "Expected app missing from /Applications"; return 1; }
    codesign --verify --deep --strict "$app" || return 1
    [[ "$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")" == "$version" ]] || return 1
    [[ "$(pkgutil --pkg-info-plist "$receipt" | plutil -extract pkg-version raw -)" == "$version" ]] || return 1
    caps="$("$app/Contents/Helpers/gaia-local-agent" --capabilities-json)" || return 1
    for k in signedCodeWorkspace requireCodeOnly; do
        [[ "$(plutil -extract "$k" raw - <<< "$caps")" == true ]] || return 1
    done
}
install_version() {
    local version="$1"
    sudo -n /usr/sbin/installer -pkg "$work/$version.pkg" -target /
    verify "$version"
    echo "PASS installed app and receipt $version"
}
remove_version() {
    local version="$1" backup="$2"
    verify "$version"
    sudo -n mv "$app" "$work/$backup.app"
    sudo -n pkgutil --forget "$receipt"
    [[ ! -e "$app" && ! -L "$app" ]] || exit 1
    if pkgutil --pkg-info "$receipt" >/dev/null 2>&1; then exit 1; fi
}
check_signing_layout() {
    local launcher="$app/Contents/MacOS/LocalAgent" helper="$app/Contents/Helpers/gaia-local-agent" executable
    source "$root/assemble.sh"
    for executable in "$launcher" "$helper"; do
        cp -X "$executable" "$work/resigned"
        codesign -f -s - --pagesize 16384 --options runtime "$work/resigned"
        codesign --verify --strict "$work/resigned"
        compare_agent_executables "$executable" "$work/resigned" "$work"
    done
    # A different executable must fail the byte comparison, not a signing step.
    local status=0
    compare_agent_executables "$launcher" "$helper" "$work" || status=$?
    [[ "$status" == 1 ]]
    echo 'PASS signing page changes accepted and different executable rejected'
}
install_version 1.0.0
check_signing_layout
install_version 1.0.1
# Simulate failed post-install health verification and restore the last known package.
if verify 1.0.0; then exit 1; fi
remove_version 1.0.1 rejected
# The previous bundle stays on disk during recovery to catch relocation errors.
install_version 1.0.0
[[ "$(plutil -extract CFBundleVersion raw "$work/rejected.app/Contents/Info.plist")" == 1.0.1 ]]
remove_version 1.0.0 recovered
echo 'PASS installed versions, receipt checks, recovery by reinstall and removal'
