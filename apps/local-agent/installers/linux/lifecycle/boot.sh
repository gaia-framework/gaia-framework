#!/bin/bash
# Only the Debian disposable QEMU guest contains an auto-login user.
set -eu
test -f /.dockerenv && test -f /qa/test.deb || exit 64
cd /guest
arch=$(dpkg-deb -f /qa/test.deb Architecture)
case "$arch" in
  amd64) emulator=(qemu-system-x86_64); tty=ttyS0 ;;
  arm64) emulator=(qemu-system-aarch64 -machine virt -cpu cortex-a72); tty=ttyAMA0 ;;
  *) exit 64 ;;
esac
test -f boot/vmlinuz-*-cloud-"$arch" || exit 64
mountpoint -q dev && exit 1
cp /qa/test.deb /guest/test.deb
chroot . dpkg -i /test.deb
chroot . useradd -m -s /bin/bash testuser
mkdir -p "etc/systemd/system/serial-getty@$tty.service.d" home/testuser/.config/systemd/user/default.target.wants home/testuser/.config/gaia-code
cat > "etc/systemd/system/serial-getty@$tty.service.d"/qa.conf <<'END'
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin testuser --noclear %I 115200 linux
RestartSec=20
END
ln -s /usr/lib/systemd/user/gaia-code-agent.service home/testuser/.config/systemd/user/default.target.wants/
echo 'LOCAL_AGENT_DEVICE_KEY=local-synthetic' > home/testuser/.config/gaia-code/agent.env
echo 'BACKEND_API_URL=http://127.0.0.1:39999/api/v1' >> home/testuser/.config/gaia-code/agent.env
echo '{"version":1,"grants":{}}' > home/testuser/.config/gaia-code/grants.json
# A system service ends only this guest after the second login. No sudo in the session.
cat >etc/systemd/system/qa-finished.path <<'END'
[Path]
PathExists=/home/testuser/passed
Unit=poweroff.target

[Install]
WantedBy=multi-user.target
END
ln -s ../qa-finished.path etc/systemd/system/multi-user.target.wants/
cat >home/testuser/.bash_profile <<'END'
set -ex
sleep 4
export SYSTEMD_PAGER=cat
loginctl list-sessions
systemctl --user --no-pager status gaia-code-agent || :
pid=$(systemctl --user show gaia-code-agent -p MainPID --value)
test "$pid" -gt 1
if [ -f ~/prev ]; then
  if kill -0 "$(cat ~/prev)" 2>/dev/null; then exit 1; fi
  test "$(cat ~/prev)" != "$pid"
  systemctl --user disable --now gaia-code-agent
  test "$(systemctl --user show gaia-code-agent -p MainPID --value)" = 0
  echo "PASS second login and disable"
  touch ~/passed
  sleep 20
else
  echo "$pid" > ~/prev
  echo 'first login passed'
  exit
fi
END
chmod 600 home/testuser/.config/gaia-code/*
chown -R 1000:1000 home/testuser
cd /
truncate -s 2600M /disk
mkfs.ext4 -q -d /guest /disk
timeout 420 "${emulator[@]}" -accel tcg -smp 2 -m 1100 \
  -kernel /guest/boot/vmlinuz-* -initrd /guest/boot/initrd.img-* \
  -drive file=/disk,format=raw,if=virtio \
  -append "root=/dev/vda rw console=$tty quiet systemd.show_status=false" \
  -nographic -no-reboot -nic none > /serial.log 2>&1 || { tail -50 /serial.log; exit 1; }

grep -q '^first login passed' /serial.log
grep -q '^PASS second login and disable' /serial.log
echo "PASS Debian $arch systemd user service started, logged out, restarted on login and disabled."
