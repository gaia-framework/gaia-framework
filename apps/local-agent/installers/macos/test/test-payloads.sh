#!/bin/bash
# Exercise real package payloads on a disposable APFS image. No global receipts,
# launch agents, trust store, user preferences or installed applications touched.
set -euo pipefail
umask 077
[[ $# == 2 && $EUID != 0 && "$(uname -s)" == Darwin ]] || exit 64
work="$(mktemp -d "${TMPDIR:-/tmp}/gaia-lifecycle.XXXXXXXX")"
work="$(cd "$work" && pwd -P)"
mount="$work/volume"
mkdir "$mount"
cleanup() {
    if mount | grep -Fq " on $mount ("; then
        diskutil eject "$mount" || return 1
    fi
    # The mount must be empty and detachable before removing scratch data.
    if [[ -d "$mount" ]]; then rmdir "$mount" || return 1; fi
    rm -rf -- "$work"
}
trap cleanup EXIT
hdiutil create -quiet -size 1g -type SPARSE -fs APFS -volname "GAIA-Disposable" "$work/test.sparseimage"
hdiutil attach -quiet -nobrowse -mountpoint "$mount" "$work/test.sparseimage"
diskutil info -plist "$mount" | plutil -extract MountPoint raw - | grep -Fxq "$mount"
mkdir "$mount/Applications" "$mount/state"
app="$mount/Applications/GAIA Local Agent.app"
sibling="$mount/Applications/GAIA Code.fixture"
state="$mount/state/retained"
uuidgen > "$state"
cp "$state" "$sibling"
original="$(shasum -a 256 "$state" | cut -d' ' -f1)"
verify() {
    local bundle="$1" version="$2" plist="$1/Contents/Info.plist"
    codesign --verify --deep --strict "$bundle" || return 1
    [[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == org.gaiaframework.LocalAgent ]] || return 1
    [[ "$(plutil -extract CFBundleVersion raw "$plist")" == "$version" ]] || return 1
    local caps
    caps="$("$bundle/Contents/Helpers/gaia-local-agent" --capabilities-json)" || return 1
    for k in signedCodeWorkspace requireCodeOnly; do
        [[ "$(plutil -extract "$k" raw - <<< "$caps")" == true ]] || return 1
    done
}
for i in 1 2; do
    pkgutil --expand-full "${!i}" "$work/$i"
    path="$work/$i/Payload/GAIA Local Agent.app"
    version="$(plutil -extract CFBundleVersion raw "$path/Contents/Info.plist")"
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 65
    [[ "$(xmllint --xpath 'string(/pkg-info/@version)' "$work/$i/PackageInfo")" == "$version" ]] || exit 65
    [[ "$(xmllint --xpath 'string(/pkg-info/@identifier)' "$work/$i/PackageInfo")" == org.gaiaframework.LocalAgent.pkg ]] || exit 65
    verify "$path" "$version" || exit 1
    if [[ $i == 1 ]]; then
        base="$version"
    else
        candidate="$version"
        [[ "$base" != "$candidate" && "$(printf '%s\n' "$base" "$candidate" | sort -V | tail -1)" == "$candidate" ]] || { echo "Expected increasing versions" >&2; exit 65; }
        mv "$app" "$mount/old"
    fi
    ditto "$path" "$app"
    verify "$app" "$version" || exit 1
    echo "PASS APFS payload $version with embedded runtime"
done
# Inject a bad post-upgrade health check and restore the original payload.
if verify "$app" "$base"; then echo 'Stale version accepted' >&2; exit 1; fi
mv "$app" "$mount/quarantine"
mv "$mount/old" "$app"
verify "$app" "$base" || exit 1
echo 'PASS rollback rehearsal after a mismatched version'
mv "$app" "$mount/removed"
[[ ! -e "$app" && "$(shasum -a 256 "$state" | cut -d' ' -f1)" == "$original" ]] || exit 1
cmp "$state" "$sibling"
echo 'PASS removal retained sibling and user state fixtures'
