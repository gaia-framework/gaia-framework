#!/bin/bash
# Build a rehearsal package or sign the verified SEA in a protected release job.
set +x
set -euo pipefail
umask 077
# Keep credential material out of all subprocess environments.
export -n GAIA_MACOS_CERTIFICATES GAIA_MACOS_PASSWORD GAIA_NOTARY_KEY GAIA_NOTARY_KEY_ID GAIA_NOTARY_ISSUER
[[ $# == 2 || ( $# == 3 && "$3" == --release ) ]] || exit 64
version="$1"
[[ "$version" =~ ^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$ ]] || exit 64
[[ "$(uname -s)" == Darwin ]] || exit 64
cpu="$(uname -m)"
case "$cpu" in
    arm64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) exit 64 ;;
esac

# These installers are distributed on GitHub Releases, without an update feed.
unset GAIA_UPDATE_URL GAIA_UPDATE_KEY GAIA_UPDATE_CHANNEL GAIA_SIGNING_KEYCHAIN
if [[ $# == 3 ]]; then
    [[ "${GITHUB_REPOSITORY:-}" == gaia-framework/gaia-framework &&
        "${GITHUB_REF:-}" == "refs/tags/v$version" &&
        "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${RUNNER_OS:-}" == macOS &&
        -d "${RUNNER_TEMP:-}" ]] || exit 64
    : "${GAIA_TEAM_ID:?Missing team}" "${GAIA_INSTALLER_IDENTITY:?Missing installer identity}"
    : "${GAIA_MACOS_CERTIFICATES:?Missing certificate bundle}" "${GAIA_MACOS_PASSWORD:?Missing PKCS12 password}"
    : "${GAIA_NOTARY_KEY:?Missing notarization key}" "${GAIA_NOTARY_KEY_ID:?Missing key ID}" "${GAIA_NOTARY_ISSUER:?Missing issuer}"
    [[ "$GAIA_TEAM_ID" =~ ^[A-Z0-9]{10}$ &&
        "$GAIA_INSTALLER_IDENTITY" == "Developer ID Installer: "*" ($GAIA_TEAM_ID)" ]] || exit 64
fi

agent="$(cd "$(dirname "$0")/../../../apps/local-agent" && pwd -P)"
sea="$agent/dist/sea/gaia-local-agent"
[[ -f "$sea" && -x "$sea" && ! -L "$sea" && ! -L "$2" ]] || exit 64
if [[ $# == 3 ]]; then
    [[ "${GAIA_EXPECTED_SEA_SHA256:-}" =~ ^[0-9a-f]{64}$ &&
        "$(shasum -a 256 "$sea" | cut -d' ' -f1)" == "$GAIA_EXPECTED_SEA_SHA256" ]] || {
        echo 'The executable does not match the tested macOS build.' >&2
        exit 65
    }
    lipo "$sea" -verify_arch "$cpu"
fi
mkdir -p "$2"
out="$(cd "$2" && pwd -P)/gaia-local-agent-v$version-macos-$arch.pkg"
[[ ! -e "$out" && ! -L "$out" ]] || exit 65
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/gaia-agent-package.XXXXXXXX")"
keychain="$work/signing.keychain-db"
cleanup() {
    if [[ -f "$keychain" ]]; then
        security delete-keychain "$keychain" >/dev/null 2>&1 || echo 'Could not unregister temporary signing keychain' >&2
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

prepare_signing() {
    local password
    printf %s "$GAIA_MACOS_CERTIFICATES" | base64 -D > "$work/identities.p12"
    printf %s "$GAIA_NOTARY_KEY" | base64 -D > "$work/notary.p8"
    unset GAIA_MACOS_CERTIFICATES GAIA_NOTARY_KEY
    password="$(openssl rand -hex 32)"
    security create-keychain -p "$password" "$keychain"
    security set-keychain-settings -lut 3600 "$keychain"
    security unlock-keychain -p "$password" "$keychain"
    security import "$work/identities.p12" -f pkcs12 -P "$GAIA_MACOS_PASSWORD" -k "$keychain" \
        -T /usr/bin/codesign -T /usr/bin/pkgbuild
    unset GAIA_MACOS_PASSWORD
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
    export GAIA_SIGNING_KEYCHAIN="$keychain" GAIA_NOTARY_PROFILE=gaia-agent-release
    export GAIA_APP_IDENTITY="Developer ID Application: ${GAIA_INSTALLER_IDENTITY#Developer ID Installer: }"
    xcrun notarytool store-credentials "$GAIA_NOTARY_PROFILE" --keychain "$keychain" \
        --key "$work/notary.p8" --key-id "$GAIA_NOTARY_KEY_ID" --issuer "$GAIA_NOTARY_ISSUER"
    unset GAIA_NOTARY_KEY_ID GAIA_NOTARY_ISSUER
    rm -f "$work/identities.p12" "$work/notary.p8"
}

verify_identity() {
    local target="$1"
    codesign -dvvv "$target" 2> "$work/signature"
    grep -Fxq "TeamIdentifier=$GAIA_TEAM_ID" "$work/signature"
    grep -Fxq "Authority=$GAIA_APP_IDENTITY" "$work/signature"
    grep -q '^Timestamp=' "$work/signature"
    grep -Eq '^CodeDirectory .*flags=.*runtime' "$work/signature"
}

pkg="$work/agent.pkg"
if [[ $# == 3 ]]; then
    prepare_signing
    bash "$agent/installers/macos/package.sh" "$sea" "$version" "$pkg" --release
    pkgutil --check-signature "$pkg" > "$work/installer.txt"
    sed -E 's/^[[:space:]]+//' "$work/installer.txt" | grep -Fx "1. $GAIA_INSTALLER_IDENTITY" >/dev/null
else
    bash "$agent/installers/macos/package.sh" "$sea" "$version" "$pkg"
fi

# Validate what Installer would deploy, without installing on the runner.
pkgutil --expand-full "$pkg" "$work/expanded"
info="$work/expanded/PackageInfo"
app="$work/expanded/Payload/GAIA Local Agent.app"
plist="$app/Contents/Info.plist"
helper="$app/Contents/Helpers/gaia-local-agent"
[[ "$(xmllint --xpath 'string(/pkg-info/@identifier)' "$info")" == org.gaiaframework.LocalAgent.pkg &&
    "$(xmllint --xpath 'string(/pkg-info/@version)' "$info")" == "$version" &&
    "$(xmllint --xpath 'string(/pkg-info/@install-location)' "$info")" == /Applications &&
    "$(plutil -extract CFBundleIdentifier raw "$plist")" == org.gaiaframework.LocalAgent &&
    "$(plutil -extract CFBundleVersion raw "$plist")" == "$version" ]] || exit 65
codesign --verify --deep --strict "$app"
codesign --verify --strict "$helper"
lipo "$app/Contents/MacOS/LocalAgent" -verify_arch "$cpu"
lipo "$helper" -verify_arch "$cpu"
if [[ $# == 3 ]]; then
    verify_identity "$app"
    verify_identity "$helper"
else
    # Never execute a downloaded helper in the privileged signing job.
    caps="$("$helper" --capabilities-json)"
    for key in signedCodeWorkspace requireCodeOnly; do
        [[ "$(plutil -extract "$key" raw - <<< "$caps")" == true ]] || exit 65
    done
fi
cp -n "$pkg" "$out"
cmp "$pkg" "$out"
shasum -a 256 "$out"
