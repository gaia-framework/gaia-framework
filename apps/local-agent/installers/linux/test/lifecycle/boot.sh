#!/bin/bash
# Only the Debian disposable QEMU guest contains an auto-login user.
set -eu
test -f /.dockerenv && test -f /qa/test.deb || exit 64
test "$(id -u)" -ne 0 || exit 64
cd /work
arch=$(dpkg-deb -f /qa/test.deb Architecture)
case "$arch" in
  amd64) emulator=(qemu-system-x86_64); tty=ttyS0 ;;
  arm64) emulator=(qemu-system-aarch64 -machine virt -cpu cortex-a72); tty=ttyAMA0 ;;
  *) exit 64 ;;
esac
test "$arch" = "$(cat guest-arch)" || exit 64

# Install through dpkg inside the isolated VM. The unprivileged runner only
# writes a copy of the package to its own disposable disk, without a mount.
debugfs -w -R 'write /qa/test.deb /test.deb' disk
debugfs -R 'stat /test.deb' disk | grep -q "Size: $(stat -c %s /qa/test.deb)$"

timeout 420 "${emulator[@]}" -accel tcg -smp 2 -m 1100 \
  -kernel kernel -initrd initrd \
  -drive file=disk,format=raw,if=virtio \
  -append "root=/dev/vda rw noresume console=$tty quiet systemd.show_status=false" \
  -nographic -no-reboot -nic none > serial.log 2>&1 || { tail -50 serial.log; exit 1; }

grep -q '^first login passed' serial.log
grep -q '^PASS second login and disable' serial.log
echo "PASS Debian $arch systemd user service started, logged out, restarted on login and disabled."
