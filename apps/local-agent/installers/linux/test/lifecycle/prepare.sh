#!/bin/bash
# BuildKit supplies an ephemeral writable mount of the Debian guest stage.
set -eu
[[ $PWD == /work && -f /guest/etc/debian_version ]] || exit 64
cd /guest
mountpoint -q dev && exit 1
arch=$1
case "$arch" in
  amd64) tty=ttyS0 ;;
  arm64) tty=ttyAMA0 ;;
  *) exit 64 ;;
esac
kernels=(boot/vmlinuz-*-cloud-"$arch")
[[ ${#kernels[@]} == 1 && -f ${kernels[0]} ]] || exit 64

# Order the login after a successful install, without executing any of the
# supplied package's maintainer scripts in the outer container.
cat > etc/systemd/system/qa-install.service <<'END'
[Service]
Type=oneshot
ExecStart=/usr/bin/dpkg -i /test.deb
RemainAfterExit=yes
END

mkdir -p "etc/systemd/system/serial-getty@$tty.service.d" home/testuser/.config/systemd/user/default.target.wants home/testuser/.config/gaia-code
cat > "etc/systemd/system/serial-getty@$tty.service.d"/qa.conf <<'END'
[Unit]
Requires=qa-install.service
After=qa-install.service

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

echo "$arch" > /work/guest-arch
cp "${kernels[0]}" /work/kernel
cp boot/initrd.img-*-cloud-"$arch" /work/initrd
truncate -s 2600M /work/disk
mkfs.ext4 -q -d /guest /work/disk
chown 1000:1000 /work /work/disk /work/kernel /work/initrd
