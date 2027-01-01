#!/bin/bash
# Compare only validated inputs. Different macOS releases reserve different
# signature padding. Give both disposable copies the same local layout before
# stripping signatures, then compare every byte. Reserve status 1 for cmp.
compare_agent_executables() {
    local original="$1" candidate="$2" scratch="$3" copy
    cp -X "$original" "$scratch/before" || return 2
    cp -X "$candidate" "$scratch/after" || return 2
    for copy in "$scratch/before" "$scratch/after"; do
        codesign -f -s - --pagesize 4096 --options runtime "$copy" || return 2
        codesign --remove-signature "$copy" || return 2
    done
    cmp "$scratch/before" "$scratch/after"
}

# Both paths sign the helper before sealing the enclosing app.
assemble_agent_package() (
    set -euo pipefail
    umask 022
    local tmp="$1" version="$2" mode="$3" resources
    [[ -z "$mode" || "$mode" == --release ]] || exit 64
    resources="$(cd "$(dirname "${BASH_SOURCE[0]}")/resources" && pwd -P)"
    local app="$tmp/payload/GAIA Local Agent.app"
    local contents="$app/Contents"
    sign=(-s -)
    pkg=()
    if [[ "$mode" == --release ]]; then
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
    # Different signing page sizes can leave different __LINKEDIT sizes
    # after signature removal. Keep the build and release Macs in sync.
    sign+=(--pagesize 4096)
    codesign -f "${sign[@]}" --options runtime --entitlements "$resources/Runtime.entitlements" "$contents/Helpers/gaia-local-agent"
    codesign -f "${sign[@]}" --options runtime "$app"
    codesign --verify --deep --strict "$app"
    # Staging first prevents a failed notarization from leaving a release at the requested path.
    # A quarantined copy with the same bundle ID must never become the upgrade destination.
    pkgbuild --analyze --root "$tmp/payload" "$tmp/components.plist"
    plutil -replace 0.BundleIsRelocatable -bool false "$tmp/components.plist"
    pkgbuild --root "$tmp/payload" --component-plist "$tmp/components.plist" --identifier org.gaiaframework.LocalAgent.pkg \
        --version "$version" --install-location /Applications --ownership recommended \
        ${pkg[@]+"${pkg[@]}"} "$tmp/Agent.pkg"
    if [[ "$mode" == --release ]]; then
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
)
