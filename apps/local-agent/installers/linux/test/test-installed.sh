#!/bin/sh
# Fresh offline test container only. Nothing on the host is writable.
set -eu
test -f /.dockerenv && test "${GAIA_INSTALL_TEST:-}" = isolated || exit 64
test ! -e /usr/bin/gaia-local-agent && test ! -L /usr/bin/gaia-local-agent || exit 65
cd /tmp

echo '{"main":"agent.cjs","output":"agent.blob","disableExperimentalSEAWarning":true,"useSnapshot":false,"useCodeCache":false}' > sea.json
for version in 0.1.0 0.1.1; do
  # Distinct payloads let us detect a rollback that only changes the receipt.
  cp /qa/agent.cjs agent.cjs
  printf '\n// QA package %s\n' "$version" >> agent.cjs
  node --experimental-sea-config sea.json
  cp "$(command -v node)" agent
  node -e 'require("/qa/postject.cjs").inject("agent","NODE_SEA_BLOB",require("node:fs").readFileSync("agent.blob"),{sentinelFuse:"NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"})'
  sha256sum agent | cut -d" " -f1 > "$version.digest"
  sh /qa/package.sh ./agent "$version" .
done
test "$(cat 0.1.0.digest)" != "$(cat 0.1.1.digest)"
if command -v rpm >/dev/null; then
  # The disposable image requires signed packages. Create a guest-only test key.
  export GNUPGHOME=/tmp/test-key
  mkdir -m 700 "$GNUPGHOME"
  key='Local QA <qa@example.invalid>'
  gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key "$key" rsa2048 sign 1d
  fingerprint=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr" {print $10;exit}')
  gpg --armor --export "$fingerprint" > /tmp/test-key.asc
  rpm --import /tmp/test-key.asc
  rpmsign --define "_openpgp_sign_id $fingerprint" --addsign ./gaia-local-agent-*.rpm
  rpm -K ./gaia-local-agent-*.rpm
fi
mkdir -m 700 /tmp/state /tmp/work
git init -q -b develop /tmp/repo
git -C /tmp/repo -c user.name=QA -c user.email=qa@example.invalid commit -qm Initial --allow-empty
install_agent() (
  target_version=$1
  if command -v dpkg >/dev/null; then
    dpkg -i ./gaia-local-agent_"$target_version"_*.deb
    test "$(dpkg-query -W -f='${Version}' gaia-local-agent)" = "$target_version"
  elif command -v rpm >/dev/null; then
    rpm -U --oldpackage ./gaia-local-agent-"$target_version"-1.*.rpm
    test "$(rpm -q --qf '%{VERSION}' gaia-local-agent)" = "$target_version"
  else
    apk --no-network --allow-untrusted add ./gaia-local-agent-"$target_version"-r0.*.apk
    apk list --installed gaia-local-agent | grep -Fq "gaia-local-agent-$target_version-r0 "
  fi
  if ! command -v apk >/dev/null; then
    unit=/usr/lib/systemd/user/gaia-code-agent.service
    test "$(sha256sum /qa/systemd/gaia-code-agent.service | cut -d' ' -f1)" = "$(sha256sum "$unit" | cut -d' ' -f1)"
    if command -v systemd-analyze >/dev/null; then
      systemd-analyze --man=no verify "$unit"
    fi
  fi
  echo "$(cat "$target_version.digest")  /usr/bin/gaia-local-agent" | sha256sum -c -
  test "$(stat -c '%u:%g:%a' /usr/bin/gaia-local-agent)" = 0:0:755
  /usr/bin/gaia-local-agent --capabilities-json | node -e 'const c=JSON.parse(require("fs").readFileSync(0));if(!c.signedCodeWorkspace||!c.requireCodeOnly)process.exit(1)'
  if gaia-local-agent --require-code-only >/dev/null 2>&1; then exit 1;fi
)
install_agent 0.1.0
gaia-local-agent --code-config /tmp/state/code.json --code-grant demo --repository /tmp/repo --branch develop --worktrees /tmp/work
test "$(stat -c %a state/code.json)" = 600
sha256sum state/code.json > expected
install_agent 0.1.1
sha256sum -c expected
install_agent 0.1.0
sha256sum -c expected
gaia-local-agent --code-config /tmp/state/code.json --code-revoke demo
node -e 'if(Object.keys(require("./state/code.json").grants).length)process.exit(1)'
sha256sum state/code.json > expected
if command -v dpkg >/dev/null; then dpkg --purge gaia-local-agent; elif command -v rpm >/dev/null; then rpm -e gaia-local-agent; else apk --no-network del gaia-local-agent; fi
test ! -e /usr/bin/gaia-local-agent
test ! -e /usr/lib/systemd/user/gaia-code-agent.service
sha256sum -c expected
echo "PASS install, upgrade, downgrade, grant, revoke and uninstall"
