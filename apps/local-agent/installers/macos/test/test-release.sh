#!/bin/bash
# Exercise release admission and interrupted signing without any Apple services.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../../../../.." && pwd -P)"
work="$(mktemp -d "${TMPDIR:-/tmp}/gaia-macos-guards.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
entry="$work/scripts/release/local-agent/macos.sh"
sea="$work/apps/local-agent/dist/sea/gaia-local-agent"
mkdir -p "$(dirname "$entry")" "$(dirname "$sea")" "$work/bin" "$work/tmp"
cp "$root/scripts/release/local-agent/macos.sh" "$entry"
printf '#!/bin/bash\nexit 99\n' > "$sea"
chmod +x "$sea"
if ! command -v shasum >/dev/null; then
    # Git Bash provides the GNU equivalent.
    printf '%s\n' '#!/bin/bash' 'exec sha256sum "$3"' > "$work/bin/shasum"
    chmod +x "$work/bin/shasum"
    export PATH="$work/bin:$PATH"
fi
digest="$(shasum -a 256 "$sea" | cut -d' ' -f1)"
cat > "$work/bin/mock" <<'MOCK'
#!/bin/bash
set -euo pipefail
case "${0##*/}" in
    uname)
        if [[ "$1" == -s ]]; then echo Darwin; else echo arm64; fi ;;
    lipo)
        [[ "$2" == -verify_arch && "$3" == arm64 ]] || exit 69 ;;
    base64)
        [[ "$1" == -D ]] || exit 69
        cat ;;
    security)
        [[ -z "${GAIA_MACOS_PASSWORD:-}${GAIA_MACOS_CERTIFICATES:-}${GAIA_NOTARY_KEY:-}" ]] || exit 69
        echo "$1" >> "$RUNNER_TEMP/security.log"
        case "$1" in
            create-keychain) touch "$4" ;;
            import) exit 77 ;;
            delete-keychain) [[ -f "$2" ]] || exit 69 ;;
        esac ;;
    *) exit 69 ;;
esac
MOCK
chmod +x "$work/bin/mock"
for tool in uname lipo base64 security xcrun; do
    cp "$work/bin/mock" "$work/bin/$tool"
done

reject() {
    local expected="$1" status=0
    shift
    env -i PATH="$work/bin:$PATH" RUNNER_TEMP="$work/tmp" RUNNER_OS=macOS RUNNER_ENVIRONMENT=github-hosted \
        GITHUB_REF=refs/tags/v1.2.3 GITHUB_REPOSITORY=gaia-framework/gaia-framework \
        GAIA_TEAM_ID=A123456789 GAIA_INSTALLER_IDENTITY='Developer ID Installer: Sample (A123456789)' \
        GAIA_MACOS_PASSWORD=fixture GAIA_MACOS_CERTIFICATES=fixture GAIA_NOTARY_KEY=fixture \
        GAIA_NOTARY_KEY_ID=fixture GAIA_NOTARY_ISSUER=fixture GAIA_EXPECTED_SEA_SHA256="$digest" \
        "$@" bash "$entry" 1.2.3 "$work/out" --release > "$work/log" 2>&1 || status=$?
    [[ "$status" == "$expected" && ! -e "$work/out/gaia-local-agent-v1.2.3-macos-arm64.pkg" ]] || exit 1
    if grep -q 'fixture' "$work/log"; then exit 1; fi
}
reject 64 GITHUB_REPOSITORY=example/fork
reject 64 GITHUB_REF=refs/heads/main
reject 64 GITHUB_REF=refs/tags/v1.2.4
reject 64 RUNNER_ENVIRONMENT=self-hosted
reject 64 GAIA_TEAM_ID=B123456789
reject 65 GAIA_EXPECTED_SEA_SHA256=
printf 'tampered\n' >> "$sea"
reject 65
[[ ! -e "$work/tmp/security.log" ]] || exit 1
printf '#!/bin/bash\nexit 99\n' > "$sea"
reject 77
[[ "$(tail -n 1 "$work/tmp/security.log")" == delete-keychain ]] || exit 1
[[ -z "$(find "$work/tmp" -type d -name 'gaia-agent-package.*' -print)" ]] || exit 1
echo "macOS signing guards and temporary keychain cleanup passed."

# Capture the real argument lists for both signing paths without Apple tools.
source "$root/apps/local-agent/installers/macos/assemble.sh"
GAIA_APP_IDENTITY='Developer ID Application: Sample (A123456789)'
GAIA_INSTALLER_IDENTITY='Developer ID Installer: Sample (A123456789)'
GAIA_NOTARY_PROFILE=fixture
codesign() {
    local previous='' signer='' page='' argument
    for argument in "$@"; do
        case "$previous" in
            -s) signer="$argument" ;;
            --pagesize) page="$argument" ;;
            *) : ;;
        esac
        previous="$argument"
    done
    if [[ -n "$signer" ]]; then
        printf '%s|%s|%s\n' "$signer" "$page" "$argument" >> "$work/signing.log"
    fi
}
pkgbuild() { :; }
plutil() {
    local action="$1"
    if [[ "$action" == -extract ]]; then echo Accepted; fi
}
xcrun() { :; }
spctl() { :; }
assemble_agent_package "$work" 1.2.3 ''
assemble_agent_package "$work" 1.2.3 --release
app="$work/payload/GAIA Local Agent.app"
for identity in - "$GAIA_APP_IDENTITY"; do
    printf '%s|4096|%s\n' "$identity" "$app/Contents/Helpers/gaia-local-agent" "$identity" "$app"
done | diff -u - "$work/signing.log"
echo "Both ad hoc and Developer ID signatures use 4096-byte pages on the helper and app."
