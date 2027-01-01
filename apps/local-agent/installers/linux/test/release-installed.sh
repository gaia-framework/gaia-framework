#!/bin/sh
# Called only in the offline disposable Docker build stages.
set -eu
test -r /build/sea-config.json && test ! -e /usr/bin/gaia-local-agent || exit 64
cd /tmp
format=$1
version=$2
if [ "$format" != rpm ]; then
  cp /build/local-agent.bundle.cjs .
  node --experimental-sea-config /build/sea-config.json
  cp "$(command -v node)" agent
  node -e 'require("/build/postject.cjs").inject("agent","NODE_SEA_BLOB",require("node:fs").readFileSync("gaia-local-agent.blob"),{sentinelFuse:"NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"})'
fi
mkdir /out
sh /build/package.sh ./agent "$version" /out
case "$format" in
  deb)
    dpkg -i /out/*.deb
    test "$(dpkg-query -W -f='${Version}' gaia-local-agent)" = "$version"
    ;;
  rpm)
    rpm --define '_pkgverify_level digest' -i /out/*.rpm
    test "$(rpm -q --qf '%{VERSION}-%{RELEASE}' gaia-local-agent)" = "$version-1"
    ;;
  apk)
    apk --no-network --allow-untrusted add /out/*.apk
    apk list --installed gaia-local-agent | grep -Fq "gaia-local-agent-$version-r0 "
    ;;
  *) exit 64 ;;
esac
name=/usr/bin/gaia-local-agent
cmp ./agent "$name"
test "$(stat -c '%u:%g:%a' "$name")" = 0:0:755
if [ "$format" != apk ]; then
  cmp /build/systemd/gaia-code-agent.service /usr/lib/systemd/user/gaia-code-agent.service
fi
"$name" --capabilities-json > capabilities.json
grep -q '"signedCodeWorkspace":true' capabilities.json
grep -q '"requireCodeOnly":true' capabilities.json
if "$name" --require-code-only >/dev/null 2>&1; then exit 1; fi
echo "Verified $format $version on $(uname -m)"
