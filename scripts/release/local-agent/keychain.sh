#!/bin/bash
# sign|verify VERSION arm64|x64 TESTED.pkg RELEASE.pkg, or rehearse VERSION ARCH TESTED.pkg
# The caller binds the tested package to the trusted build's SHA-256.
set +x
set -euo pipefail
umask 077
export LC_ALL=C
unset GAIA_SIGNING_KEYCHAIN
[[ "$(uname -s)" == Darwin && $# -ge 4 ]] || exit 64
mode="$1"
version="$2"
tested="$4"
[[ "$version" =~ ^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$ ]] || exit 64
case "$3" in
    arm64) cpu=arm64 ;;
    x64) cpu=x86_64 ;;
    *) exit 64 ;;
esac
[[ -f "$tested" && ! -L "$tested" && "$tested" != -* && "$tested" == *.pkg ]] || exit 64
case "$mode" in
    rehearse) [[ $# == 4 ]] || exit 64 ;;
    sign|verify)
        [[ $# == 5 && "$5" == *.pkg && "$5" != -* && ! -L "$5" ]] || exit 64
        : "${GAIA_TEAM_ID:?Missing team}" "${GAIA_INSTALLER_IDENTITY:?Missing installer identity}"
        [[ "$GAIA_TEAM_ID" =~ ^[A-Z0-9]{10}$ &&
            "$GAIA_INSTALLER_IDENTITY" == "Developer ID Installer: "*" ($GAIA_TEAM_ID)" ]] || exit 64
        GAIA_APP_IDENTITY="Developer ID Application: ${GAIA_INSTALLER_IDENTITY#Developer ID Installer: }"
        if [[ "$mode" == sign ]]; then
            : "${GAIA_NOTARY_PROFILE:?Missing Keychain profile}"
            [[ ! -e "$5" ]] || exit 64
        else
            [[ -f "$5" ]] || exit 64
        fi ;;
    *) exit 64 ;;
esac

installer="$(cd "$(dirname "$0")/../../../apps/local-agent/installers/macos" && pwd -P)"
work="$(mktemp -d "${TMPDIR:-/tmp}/gaia-agent-sign.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' INT TERM
bundle='GAIA Local Agent.app'
launcher='MacOS/LocalAgent'
helper='Helpers/gaia-local-agent'
service='Library/LaunchAgents/org.gaiaframework.LocalAgent.plist'

verify_installer() {
    local package="$1"
    pkgutil --check-signature "$package" > "$work/installer.txt"
    sed -E 's/^[[:space:]]+//' "$work/installer.txt" | grep -Fx "1. $GAIA_INSTALLER_IDENTITY" >/dev/null
    xcrun stapler validate "$package"
    spctl --assess --type install "$package"
}

verify_signature() {
    local target="$1" kind="$2"
    codesign --verify --strict "$target"
    codesign -dvvv "$target" 2> "$work/signature"
    grep -Eq '^CodeDirectory .*flags=.*runtime' "$work/signature"
    if [[ "$kind" == adhoc ]]; then
        grep -Fxq 'Signature=adhoc' "$work/signature"
    else
        codesign --verify -R="anchor apple generic and certificate leaf[subject.OU] = \"$GAIA_TEAM_ID\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" "$target"
        grep -Fxq "TeamIdentifier=$GAIA_TEAM_ID" "$work/signature"
        grep -Fxq "Authority=$GAIA_APP_IDENTITY" "$work/signature"
        grep -q '^Timestamp=' "$work/signature"
    fi
}

inspect() {
    local pkg="$1" path="$2" kind="$3"
    local app="$path/Payload/$bundle" info="$path/PackageInfo"
    local contents="$app/Contents" plist="$app/Contents/Info.plist"
    # Require one script-free component package. No extra payload, links,
    # secondary packages, optional update keys or executable resources.
    (umask 022; pkgutil --expand-full "$pkg" "$path")
    (cd "$path" && find . -print | sort) > "$work/tree"
    {
        printf '%s\n' . ./Bom ./PackageInfo ./Payload "./Payload/$bundle"
        printf './Payload/%s/Contents\n' "$bundle"
        for item in Info.plist Helpers "$helper" MacOS "$launcher" Library Library/LaunchAgents "$service" \
            _CodeSignature _CodeSignature/CodeResources; do
            printf './Payload/%s/Contents/%s\n' "$bundle" "$item"
        done
    } | sort | cmp "$work/tree" -
    [[ -z "$(find "$path" ! -type d ! -type f -print)" &&
        -x "$contents/$launcher" && -x "$contents/$helper" ]] || exit 65
    [[ "$(xmllint --nonet --xpath 'string(/pkg-info/@identifier)' "$info")" == org.gaiaframework.LocalAgent.pkg &&
        "$(xmllint --nonet --xpath 'string(/pkg-info/@version)' "$info")" == "$version" &&
        "$(xmllint --nonet --xpath 'string(/pkg-info/@install-location)' "$info")" == /Applications &&
        "$(xmllint --nonet --xpath 'count(//scripts | //relocate/bundle)' "$info")" == 0 ]] || exit 65
    [[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == org.gaiaframework.LocalAgent &&
        "$(plutil -extract CFBundleVersion raw "$plist")" == "$version" &&
        "$(plutil -extract CFBundleShortVersionString raw "$plist")" == "$version" &&
        "$(plutil -extract CFBundleExecutable raw "$plist")" == LocalAgent ]] || exit 65
    cmp "$installer/resources/org.gaiaframework.LocalAgent.plist" "$contents/$service"
    [[ "$(lipo -archs "$contents/$launcher")" == "$cpu" && "$(lipo -archs "$contents/$helper")" == "$cpu" ]] || exit 65
    codesign --verify --deep --strict "$app"
    verify_signature "$app" "$kind"
    verify_signature "$contents/$helper" "$kind"
    codesign -d --entitlements - --xml "$app" > "$work/menu.plist"
    [[ ! -s "$work/menu.plist" ]] || exit 65
    codesign -d --entitlements - --xml "$contents/$helper" > "$work/helper.plist"
    plutil -convert xml1 -o "$work/entitlements" "$installer/resources/Runtime.entitlements"
    plutil -convert xml1 -o - "$work/helper.plist" | cmp "$work/entitlements" -
}

compare_apps() {
    local base="$work/base/Payload/$bundle/Contents" signed="$work/signed/Payload/$bundle/Contents"
    cmp "$base/Info.plist" "$signed/Info.plist"
    # Compare modes and ownership too. Sizes and checksums change when signed.
    lsbom -p fmUG "$work/base/Bom" > "$work/base.bom"
    lsbom -p fmUG "$work/signed/Bom" | cmp "$work/base.bom" -
    # Strip the Mach-O signatures on disposable copies only. CodeResources
    # was already validated by codesign and changes with nested signatures.
    for binary in "$launcher" "$helper"; do
        cp -X "$base/$binary" "$work/before"
        cp -X "$signed/$binary" "$work/after"
        codesign --remove-signature "$work/before"
        codesign --remove-signature "$work/after"
        cmp "$work/before" "$work/after"
    done
}

cp -X "$tested" "$work/tested.pkg"
inspect "$work/tested.pkg" "$work/base" adhoc
if [[ "$mode" == verify ]]; then
    cp -X "$5" "$work/Agent.pkg"
else
    source "$installer/assemble.sh"
    (umask 022; cp -RX "$work/base/Payload" "$work/payload")
    signing=''
    if [[ "$mode" == sign ]]; then signing=--release; fi
    assemble_agent_package "$work" "$version" "$signing"
fi
if [[ "$mode" == rehearse ]]; then
    inspect "$work/Agent.pkg" "$work/signed" adhoc
else
    verify_installer "$work/Agent.pkg"
    inspect "$work/Agent.pkg" "$work/signed" release
fi
compare_apps
if [[ "$mode" == sign ]]; then
    cp -n "$work/Agent.pkg" "$5"
    cmp "$work/Agent.pkg" "$5"
fi
echo "Verified the $3 Local Agent $version app and helper against the tested package."
