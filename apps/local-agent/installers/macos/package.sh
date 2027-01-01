#!/bin/bash
# Usage: bash package.sh path/to/gaia-local-agent VERSION output.pkg [--release]
set -euo pipefail
umask 022
[[ $# -eq 3 || ( $# -eq 4 && "$4" == --release ) ]] || exit 64
sea="$1"
version="$2"
destination="$3"
[[ -x "$sea" && ! -e "$destination" && ! -L "$destination" && "$destination" == *.pkg ]] || exit 64
[[ "$version" =~ ^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$ ]] || exit 64
arch="$(uname -m)"
lipo "$sea" -verify_arch "$arch"
root="$(cd "$(dirname "$0")" && pwd)"
sourceDir="$root/../../tray/macos"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/gaia-local-agent.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
app="$tmp/payload/GAIA Local Agent.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Helpers" "$contents/Library/LaunchAgents"
cp "$root/resources/org.gaiaframework.LocalAgent.plist" "$contents/Library/LaunchAgents/"
# Stage only the executable bytes. Per-machine file attributes on the build
# input can produce AppleDouble sidecars that aren't part of the signed app.
cp -X "$sea" "$contents/Helpers/gaia-local-agent"
chmod 755 "$contents/Helpers/gaia-local-agent"
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.gaiaframework.LocalAgent</string>
<key>CFBundleName</key><string>GAIA Local Agent</string>
<key>CFBundleExecutable</key><string>LocalAgent</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>$version</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
if [[ -n "${GAIA_UPDATE_URL:-}${GAIA_UPDATE_KEY:-}${GAIA_UPDATE_CHANNEL:-}" ]]; then
    [[ "${GAIA_UPDATE_URL:-}" == https://* && -f "${GAIA_UPDATE_KEY:-}" ]] || exit 64
    [[ "${GAIA_UPDATE_CHANNEL:-}" == stable || "${GAIA_UPDATE_CHANNEL:-}" == preview ]] || exit 64
    mkdir -p "$contents/Resources"
    cp "$GAIA_UPDATE_KEY" "$contents/Resources/UpdateKey.der"
    xcrun swift - "$contents/Resources/UpdateKey.der" "$GAIA_UPDATE_URL" <<'SWIFT'
import Foundation
import CryptoKit
let der = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let key = try P256.Signing.PublicKey(derRepresentation: der)
guard key.derRepresentation == der,
      let root = URL(string: CommandLine.arguments[2]), root.scheme == "https", root.host?.isEmpty == false,
      root.user == nil, root.password == nil, root.query == nil, root.fragment == nil else { exit(64) }
SWIFT
    plutil -insert GAIAUpdateURL -string "$GAIA_UPDATE_URL" "$contents/Info.plist"
    plutil -insert GAIAUpdateChannel -string "$GAIA_UPDATE_CHANNEL" "$contents/Info.plist"
fi
plutil -lint "$contents/Info.plist" "$contents/Library/LaunchAgents/org.gaiaframework.LocalAgent.plist"
xcrun swiftc -O -swift-version 6 -target "$arch-apple-macos14.0" \
    "$sourceDir/IPC/AgentIPC.swift" "$sourceDir/Connection/CodeGrant.swift" "$sourceDir/Connection/FolderGrant.swift" \
    "$sourceDir/Connection/Reconnect.swift" \
    "$sourceDir/Updates/AgentUpdate.swift" "$sourceDir/Updates/UpdatePolicy.swift" "$sourceDir/MenuHost.swift" \
    -o "$contents/MacOS/LocalAgent"
sign=(-s -)
pkg=()
if [[ $# -eq 4 ]]; then
    : "${GAIA_APP_IDENTITY:?Developer ID Application required}" "${GAIA_INSTALLER_IDENTITY:?Developer ID Installer required}"
    : "${GAIA_NOTARY_PROFILE:?Keychain profile required}"
    [[ "$GAIA_APP_IDENTITY" == "Developer ID Application:"* && "$GAIA_INSTALLER_IDENTITY" == "Developer ID Installer:"* ]] || exit 64
    sign=(--timestamp -s "$GAIA_APP_IDENTITY")
    pkg=(--sign "$GAIA_INSTALLER_IDENTITY" --timestamp)
    notary=(--keychain-profile "$GAIA_NOTARY_PROFILE")
    if [[ -n "${GAIA_SIGNING_KEYCHAIN:-}" ]]; then
        sign+=(--keychain "$GAIA_SIGNING_KEYCHAIN")
        pkg+=(--keychain "$GAIA_SIGNING_KEYCHAIN")
        notary+=(--keychain "$GAIA_SIGNING_KEYCHAIN")
    fi
fi
codesign -f "${sign[@]}" --options runtime --entitlements "$root/resources/Runtime.entitlements" "$contents/Helpers/gaia-local-agent"
codesign -f "${sign[@]}" --options runtime "$app"
codesign --verify --deep --strict "$app"
# Staging first prevents a failed notarization from leaving a release at the requested path.
# A quarantined copy with the same bundle ID must never become the upgrade destination.
pkgbuild --analyze --root "$tmp/payload" "$tmp/components.plist"
plutil -replace 0.BundleIsRelocatable -bool false "$tmp/components.plist"
pkgbuild --root "$tmp/payload" --component-plist "$tmp/components.plist" --identifier org.gaiaframework.LocalAgent.pkg \
    --version "$version" --install-location /Applications --ownership recommended \
    ${pkg[@]+"${pkg[@]}"} "$tmp/Agent.pkg"
if [[ $# -eq 4 ]]; then
    xcrun notarytool submit "$tmp/Agent.pkg" "${notary[@]}" \
        --wait --output-format plist > "$tmp/notary.plist"
    if [[ "$(plutil -extract status raw -o - "$tmp/notary.plist")" != Accepted ]]; then
        echo 'Apple did not accept the Local Agent installer for notarization.' >&2
        exit 1
    fi
    xcrun stapler staple "$tmp/Agent.pkg"
    xcrun stapler validate "$tmp/Agent.pkg"
    spctl --assess --type install "$tmp/Agent.pkg"
fi
cp -n "$tmp/Agent.pkg" "$destination"
cmp "$tmp/Agent.pkg" "$destination"
shasum -a 256 "$destination"
