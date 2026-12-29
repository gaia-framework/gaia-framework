# GAIA Local Agent Linux packages

The test installs into disposable Linux containers. It never runs an installer
on the developer host. From the Framework root, use local Node 24 images
with Git and the appropriate package tools. For example, run
`node apps/local-agent/installers/linux/test/qualify-linux.ts --install node:24.23.0-bookworm`.
Omit `--install` for an unprivileged CLI check. Pass multiple image names
to test them sequentially. The launcher looks for Docker Desktop or a
system-wide Docker CLI installation instead of searching the current directory
or the shell's command path.

| Family | Guest tools | Tested locally on x86-64 |
| --- | --- | --- |
| DEB | dpkg-deb, git, Node 24 | Debian 12, Debian 13 and Ubuntu 24.04 |
| RPM | rpm-build, rpm-sign, gnupg2, git-core, systemd, Node 24 | Fedora 45 |
| APK | apk-tools 3, git, Node 24 for musl | Alpine with apk-tools 3 |

Build a guest with the required tools before the rehearsal. The test pins
the selected local image by digest and disables networking. Two distinct
executable payloads exercise the package manager. It checks package versions,
binary hashes, executable permissions, grant creation, upgrade, downgrade,
revocation and retained user configuration after uninstall. RPM uses a
throwaway guest-only key and verifies both signatures before installation.
The Alpine guest allows the unsigned local fixtures only for this test.

To package a prepared Node single executable on the target CPU and libc,
run `sh apps/local-agent/installers/linux/package.sh PATH_TO_BINARY 1.0.0 OUTPUT_DIRECTORY`
with an existing output directory. Packages are local candidates. Release
signing and package feeds remain separate. The Debian 12 package cycle
also passed using a native ARM64 Linux container on Apple silicon.

### Native ARM64 guest validation

On Apple silicon, use a disposable ARM64 Debian guest with Apple Virtualization,
mounts disabled and no container runtime. Check `uname -m` for `aarch64` and
`systemd-detect-virt` for `apple`. Install Git and the ARM64 DEB inside the guest.
Use a fresh unprivileged test account with lingering disabled. Configure the
synthetic loopback device and empty grants as in [the guest fixture](test/lifecycle/prepare.sh). Sign in
through PAM over guest-local SSH. Enable the unit, record its MainPID and close
the last login. Wait for systemd-logind to stop the user manager, then verify
the process is gone. Log back in and check that the unit starts under a new
PID. Disable it, remove the DEB and confirm that the private grants remain.
This exercises native ARM instructions and Linux service management in a VM.
Bare-metal Linux boot and hardware integration need a separate host.

### Login, logout and second login

Use Docker BuildKit to prepare the disposable QEMU guest under `lifecycle`.
The container runs as UID 1000. Supply the absolute path to a matching Debian
package that this user can read. The guest installs it with `dpkg` before the
first login. The default architecture is amd64. The guest boots a real kernel,
uses PAM and systemd-logind, verifies a new agent process after a second
login and checks that disabling the user unit stops the process. The dummy
device points to an unused guest loopback port. This tests service lifecycle,
not device enrollment. Never run the guest bootstrap on your host.

```sh
# Set arch=arm64 for an ARM64 Debian package, or use amd64 for x86-64.
arch=amd64
docker build --build-arg GUEST_ARCH="$arch" -t gaia-code-login:qa apps/local-agent/installers/linux/test/lifecycle
docker run --rm --network none --mount "type=bind,source=$DEB,target=/qa/test.deb,readonly" gaia-code-login:qa
```

## Optional user service

DEB and RPM install a systemd user unit without starting or enabling it.
Configure the [agent grant](../../../../docs/docs/using-gaia/gaia-code/server.md)
with a private `~/.config/gaia-code/grants.json` and restrict the directory
to the current user. Put the backend URL, enrolled device settings and
allowed roots into a private `~/.config/gaia-code/agent.env` file (mode
0600). Use `BACKEND_API_URL`, `LOCAL_AGENT_DEVICE_KEY`, `LOCAL_AGENT_DEVICE_ID`
and `LOCAL_AGENT_ALLOWED_ROOTS`. Separate approved roots with semicolons.
Keep this file out of repositories and logs. Run `systemctl --user daemon-reload`
and `systemctl --user enable --now gaia-code-agent.service` when ready.
Inspect `systemctl --user status gaia-code-agent.service` after upgrades.
Let active tasks complete before restarting. Before uninstalling, use
`systemctl --user disable --now gaia-code-agent.service` and revoke the
device in GAIA if it is being retired. Package removal preserves private
configuration. Alpine installs only the executable.
