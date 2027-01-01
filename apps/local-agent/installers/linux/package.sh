#!/bin/sh
# Build on the same libc and CPU as the target. Arguments: SEA, version, output directory.
set -eu
umask 022
test "$#" = 3 && test -x "$1" && test -d "$3" || exit 64
version=$2
case "$version" in
  *[!0-9.]*) exit 64 ;;
  *) printf '%s\n' "$version" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || exit 64 ;;
esac
name=gaia-local-agent
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
root=$tmp/payload
mkdir -p "$root/usr/bin"
install -m 755 "$1" "$root/usr/bin/$name"
"$root/usr/bin/$name" --capabilities-json | grep -q '"requireCodeOnly":true' || exit 65
if ! command -v apk >/dev/null; then
  install -Dm644 "$(dirname "$0")/systemd/gaia-code-agent.service" "$root/usr/lib/systemd/user/gaia-code-agent.service"
fi
if command -v dpkg-deb >/dev/null; then
  arch=$(dpkg --print-architecture)
  file="$3/${name}_${version}_$arch.deb"
  test ! -e "$file" && test ! -L "$file" || exit 65
  mkdir "$root/DEBIAN"
  cat > "$root/DEBIAN/control" <<EOF
Package: $name
Version: $version
Architecture: $arch
Maintainer: GAIA Framework <contact@gaiaframework.com>
Homepage: https://github.com/gaia-framework/gaia-framework
Depends: git, libc6, libstdc++6, libgcc-s1
Description: GAIA Local Agent for authorized local worktrees
EOF
  dpkg-deb --root-owner-group -Zgzip -z1 --build "$root" "$file"
elif command -v rpmbuild >/dev/null; then
  arch=$(rpm --eval '%{_arch}')
  file="$3/$name-$version-1.$arch.rpm"
  test ! -e "$file" && test ! -L "$file" || exit 65
  # Preserve the embedded Node SEA sections and verify the exact bytes at installation.
  cat > "$tmp/agent.spec" <<'EOF'
%global debug_package %{nil}
%global __os_install_post %{nil}
Name: gaia-local-agent
Version: %{agentversion}
Release: 1
Summary: GAIA Local Agent for authorized local worktrees
License: MIT
Requires: git-core

%description
Standalone GAIA Local Agent with an optional per-user service for Code.

%install
mkdir -p "%{buildroot}"
cp -a "%{_topdir}/payload/usr" "%{buildroot}/"

%files
/usr/bin/gaia-local-agent
/usr/lib/systemd/user/gaia-code-agent.service
EOF
  rpmbuild -bb --define "_binary_payload w2.gzdio" --define "_topdir $tmp" --define "agentversion $version" "$tmp/agent.spec"
  cp "$tmp/RPMS/$arch/$(basename "$file")" "$file"
elif command -v apk >/dev/null; then
  arch=$(apk --print-arch)
  file="$3/$name-$version-r0.$arch.apk"
  test ! -e "$file" && test ! -L "$file" || exit 65
  apk mkpkg -F "$root" -I "name:$name" -I "version:$version-r0" -I "arch:$arch" \
    -I 'depends:git musl libstdc++ libgcc' -I 'description:GAIA Local Agent for authorized worktrees' -o "$file"
else
  echo "Expected dpkg-deb, rpmbuild or apk-tools 3" >&2
  exit 69
fi
sha256sum "$file"
