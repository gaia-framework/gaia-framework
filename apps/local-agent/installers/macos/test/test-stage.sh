#!/usr/bin/env bash
# Exercise the Keychain handoff without Apple credentials or a GitHub token.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../../../.." && pwd -P)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
entry="$root/scripts/release/local-agent/keychain-stage.sh"
cd "$work"
mkdir bin
export PATH="$work/bin:$PATH" LOG="$work/log"
export SHA=1234567890123456789012345678901234567890
export GAIA_KEYCHAIN_BRIDGE="$work/bin/bridge"
cat >bin/gh <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$LOG"
case "$*" in
  *"actions/runs/456/approvals"*) echo "$APPROVED" ;;
  *"actions/runs/456/jobs"*) echo 2 ;;
  *"actions/runs/456 "*) echo "$SHA" ;;
  *"commits/refs/tags/"*) echo "$SHA" ;;
  "release view "*) echo v1.2.3 ;;
  *"releases?per_page"*) echo 31 ;;
  *"releases/assets/51"*) echo signed ;;
  *"releases/31 "*".assets|length"*) echo "$COMPLETE" ;;
  *"releases/31 "*".assets[]"*) echo "$ASSET" ;;
  "api -X DELETE "*/releases/31) exit 0 ;;
  "run download "*)
    mkdir "$9"
    echo unsigned > "$9/gaia-local-agent-v1.2.3-macos-${7#macos-package-}.pkg" ;;
  "api --method POST https://uploads.github.com/"*) exit 0 ;;
  *) echo 'Unexpected GitHub request' >&2; exit 77 ;;
esac
MOCK
cat >bin/git <<'MOCK'
#!/usr/bin/env bash
[[ "$1" != rev-parse ]] || echo "$SHA"
MOCK
cat >bin/bridge <<'MOCK'
#!/usr/bin/env bash
[[ "$(cat "$3")" == unsigned ]] || exit 1
echo signed > "$4"
MOCK
chmod +x bin/*
export ASSET='' APPROVED=0 COMPLETE=''
stage() {
  local mode=$1
  bash "$entry" "$mode" v1.2.3 "$SHA" 456 arm64
}
if stage sign; then exit 1; fi
if grep -Eq 'uploads.github.com|run download|DELETE' "$LOG"; then exit 1; fi
export APPROVED=1
stage sign
[[ "$(grep -c 'uploads.github.com' "$LOG")" == 2 ]]
export ASSET=51
stage receive
[[ "$(cat incoming/gaia-local-agent-v1.2.3-macos-arm64.pkg)" == signed ]]
if stage cleanup; then exit 1; fi
if grep -q DELETE "$LOG"; then exit 1; fi
export COMPLETE=31
stage cleanup
[[ "$(grep -c 'DELETE .*releases/31$' "$LOG")" == 1 ]]
echo 'Approved Keychain handoff, receipt and draft cleanup passed.'
