# Run a local VM as a Computer

A self-managed Computer is a dedicated Linux VM with its own Docker engine and retained DATA disk. GAIA's APIs and workers can stay on another machine. The guest connects out to GAIA. Firefox runs on a private display inside the workspace, and the owner opens it from chat. You can set this up over SSH without opening a graphical VM console.

| Host | Guest and workspace images | Verification |
| --- | --- | --- |
| Apple Silicon Mac | Ubuntu Server arm64 in Lima with Apple's Virtualization framework, `linux/arm64` images | A physical Mac ran the GUI workspace through a remote GAIA installation. Takeover, handback and file retention passed. |
| Windows x64 with Hyper-V | Ubuntu Server amd64 in a Generation 2 VM, `linux/amd64` images | A Hyper-V guest passed GUI takeover, handback and retained-file checks. |
| Intel Mac | An x86_64 Linux guest uses the same `linux/amd64` build steps | Physical Intel Mac and cross-architecture emulation have no desktop qualification in this release. |

For a Linux host with KVM, create an Ubuntu Server 24.04 VM in Virtual Machine Manager using the host's native architecture. Allocate CPU and memory for the OS and workspace, attach a separate virtual DATA disk, and [mount the DATA disk inside Ubuntu](#prepare-retained-storage-inside-ubuntu), then build the guest images and enroll the Computer below. The physical desktop qualification covered the first two hosts in the table. [Ubuntu Virtual Machine Manager](https://documentation.ubuntu.com/server/how-to/virtualisation/virtual-machine-manager/)

For a private Azure VM, use the [Azure Computers guide](./azure/personal-computers.md). For a pod with its own persistent volume, use the [Kubernetes workspace guide](./kubernetes-workspaces.md). An Apple app testing a Computer already hosted elsewhere can sign in to the same GAIA server and [open its desktop](../using-gaia/personal-computer.md) without installing Lima.

## Create the VM on an Apple Silicon Mac

Install Lima with its VZ driver and support for the additional disk's `mountPoint` setting. Use fresh VM and disk names. This example allocates 6 vCPUs, 9 GiB of memory, a 50 GiB OS disk and a separate 20 GiB DATA disk. Adjust these for your workspace reservation, image builds and retained files. [Lima VZ](https://lima-vm.io/docs/config/vmtype/vz/) · [Lima disks](https://lima-vm.io/docs/config/disk/)

On a Mac with Homebrew, install Lima with `brew install lima` and check `limactl --version`. Save the following as `gaia-desktop.yaml`. The guest has no shared Mac home directory. Use the format setting only for a **new, empty** DATA disk. On an Intel Mac using a supported VZ installation, change both `arch` values to `x86_64` and the Ubuntu filename to `ubuntu-24.04-server-cloudimg-amd64.img`. [Lima installation](https://lima-vm.io/docs/installation/)

```yaml
vmType: vz
arch: aarch64
images:
  - location: https://cloud-images.ubuntu.com/releases/24.04/release/ubuntu-24.04-server-cloudimg-arm64.img
    arch: aarch64
cpus: 6
memory: 9GiB
disk: 50GiB
mounts: []
additionalDisks:
  - name: gaia-desktop-data
    format: true
    fsType: ext4
    mountPoint: /srv/gaia-data
```

Run on the Mac. Check the names in the first two commands before creating either resource. The last command opens a shell inside Ubuntu.

```sh
limactl list
limactl disk list
limactl validate gaia-desktop.yaml
limactl disk create gaia-desktop-data --size 20GiB --format raw
limactl start --name gaia-desktop --tty=false gaia-desktop.yaml
limactl shell --workdir /tmp gaia-desktop
```

## Create the VM on a Windows x64 host

These steps use Hyper-V Manager. If you run a custom QEMU launcher with `-accel whpx` or `accel=whpx`, [check the guest before enrollment](#check-a-custom-qemu-whpx-guest) instead of changing Windows security settings.

For a new Windows Computer, prefer **native Generation 2 Hyper-V**. On a CET-capable host, a disposable Ubuntu 24.04 guest with Secure Boot on and processor compatibility mode off ran a protected thread without the CPU state warning seen under QEMU. Check [the actual guest and process](#verify-shadow-stacks-after-a-change) on your hardware. An offline test can verify local process protection and service startup. A networked workspace still needs a desktop and storage check.

1. On a Windows edition with Hyper-V enabled, open Hyper-V Manager and choose **New → Virtual Machine**. Select **Generation 2**, allocate 9 GiB of memory and create a 50 GiB OS VHDX. Before starting, open **Settings → Processor** and set the virtual processor count (6 in this example). Select a virtual switch that gives the guest outbound access to GAIA and the image sources. [Install Hyper-V](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/get-started/install-hyper-v)
2. Attach the Ubuntu Server 24.04 LTS **amd64** ISO. For Secure Boot, select the **Microsoft UEFI Certificate Authority** template. Install Ubuntu on the OS disk. [Create a Hyper-V virtual machine](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/get-started/create-a-virtual-machine-in-hyper-v)
3. Shut down the new guest, attach a separate new DATA VHDX on its SCSI controller, and start Ubuntu. Use `lsblk -o NAME,SIZE,TYPE,FSTYPE,UUID,MOUNTPOINTS` to identify the added disk. Partition and format **only that blank disk** as ext4. Mount it at `/srv/gaia-data` by filesystem UUID in `/etc/fstab`, then verify the mount after a reboot. If attaching an existing DATA disk, use its existing UUID and preserve its contents.

## Prepare retained storage inside Ubuntu

The Ubuntu installer can also prepare a new VM's storage in one pass. Attach both **blank** virtual disks before installation, select **Custom storage layout**, place the OS on the boot disk and assign an ext4 filesystem on the second disk to `/srv/gaia-data`. On an existing guest, keep any retained filesystem intact. After reboot, compare the following output with the DATA disk you attached. A directory on the OS filesystem cannot serve as the retained mount.

With the Lima configuration above, Lima creates the ext4 filesystem on the new disk and mounts it for you. Run the same checks inside that VM.

```sh
lsblk -o NAME,SIZE,FSTYPE,UUID,MOUNTPOINTS
findmnt --mountpoint /srv/gaia-data --output TARGET,SOURCE,FSTYPE,UUID
```

## Build the two Linux images inside the guest

Use the same GAIA release or exact Git commit as the backend. Clone or copy that checkout into the guest. Run the following in a root shell from the checkout root on Ubuntu. Install rootful Docker, Buildx and Compose v2 from your Ubuntu package source. These commands build one native platform at a time. Run them in each target guest when offering both architectures.

The first check skips guests outside the known QEMU WHPX configuration. If it stops the build, [review the guest's CPU state](#check-a-custom-qemu-whpx-guest) before continuing.

```bash
set -eu
bash scripts/workspaces/vm/qualification/check-whpx-guest.sh --if-applicable

apt-get update
apt-get install -y docker.io docker-buildx docker-compose-v2 jq
systemctl enable --now docker

case "$(uname -m)" in
  aarch64|arm64) platform=linux/arm64 ;;
  x86_64) platform=linux/amd64 ;;
  *) echo "Unsupported guest architecture" >&2; exit 1 ;;
esac

test "$(findmnt -n -M /srv/gaia-data -o FSTYPE)" = ext4
data_uuid=$(findmnt -n -M /srv/gaia-data -o UUID)
test -n "$data_uuid"

docker buildx build --platform "$platform" --load --tag gaia-machine-agent:local \
  --file apps/workspace-machine-agent/docker/Dockerfile .
docker buildx build --platform "$platform" --load --target runtime --tag gaia-workspace-gui:local \
  --file apps/workspace-executor/docker/isolated-gui/Dockerfile .

docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' gaia-machine-agent:local gaia-workspace-gui:local
export GAIA_MACHINE_AGENT_IMAGE="$(docker image inspect --format '{{.Id}}' gaia-machine-agent:local)"
gui_image=$(docker image inspect --format '{{.Id}}' gaia-workspace-gui:local)
```

Both inspection lines should show the guest's platform. The first image runs the trusted machine agent. The second supplies the supervisor and workload for this GUI profile. Keep their immutable IDs. A separate architecture build has its own IDs.

## Configure the backend

Use an existing GAIA installation with its database, Run worker, tool-capable model and reachable ingress. For a distributed deployment, configure PostgreSQL, Redis routing and the maintenance worker first. In a Framework checkout, put development overrides in `apps/backend/config.local.yaml`. For containers, use the configuration directory loaded by the deployment. Apply matching settings to each API and worker. [Configuration loading order](../getting-started/configuration.md) · [Multi-instance deployment](./multi-instance.md)

This excerpt sets up the first desktop profile on an existing installation. Replace the public hostname, supply separate secrets for the runner and machine authority, and set `GAIA_GUI_IMAGE_ID` to the GUI image ID printed **inside the guest**. The authority key is 32 random bytes encoded as standard Base64. Keep the same keys across roles and restarts. When adding a profile to an installation that already has a default, keep that default and add the new entry under `profiles`.

```yaml
workspace-executor:
  enabled: true
  provider: docker
  jwtSecret: ${WORKSPACE_EXECUTOR_JWT_SECRET}
  callbackHttpUrl: https://gaia.example.org/api/v1
  callbackWebSocketUrl: wss://gaia.example.org/runner
  durable:
    enabled: true
workspace-machines:
  enabled: true
  authorityKey: ${WORKSPACE_MACHINE_AUTHORITY_KEY}
  audience: wss://gaia.example.org/workspace-machines/connect
workspace-execution:
  defaultProfile: local-desktop
  profiles:
    local-desktop:
      enabled: true
      provider: docker
      machine:
        architecture: linux/arm64
        supervisorImage: ${GAIA_GUI_IMAGE_ID}
        workloadImage: ${GAIA_GUI_IMAGE_ID}
        cpuMillis: 2000
        memoryBytes: 4294967296
        guiProfile: gui-v1
        guiActivityVersion: 1
```

For an AMD64 guest set `architecture: linux/amd64` and use its native image ID. When offering both, give each profile its own name and image pin. The example reserves 2 vCPUs and 4 GiB per workspace. The guest configuration below advertises 4 vCPUs and 6 GiB total, so one workspace of that size fits. For optional WebRTC delivery, include the intended profile ID in your [LiveKit desktop configuration](./azure/personal-computers.md#enable-livekit-on-selected-computers).

## Enroll and start the Computer

1. Start or reload the backend roles with the new configuration. As the owner, open **Computers → Add Computer** and check that the new execution profile appears.
2. Configure the management WSS audience and the executor HTTPS API and WSS runner callbacks with addresses reachable from the guest and its containers. Use your deployment's trusted TLS certificates. For a private CA, configure the agent's `caPem` and the backend's `workspace-machines.callbackCaPem`. [VM ingress configuration](./kubernetes.md#use-a-vm-as-a-computer)
3. In the same guest root shell, create the configuration below for a **fresh** installation. Replace the example management endpoint with the configured WSS audience. This example admits up to 4 vCPUs and 6 GiB of workspace reservations and starts with an empty workload destination list.

```bash
export GAIA_MACHINE_DATA_MOUNT=/srv/gaia-data
export GAIA_MACHINE_CONFIG_DIRECTORY=/etc/gaia/workspace-machine-agent
install -d -m 0700 "$GAIA_MACHINE_CONFIG_DIRECTORY" /run/gaia-workspace-machine-agent /var/lib/gaia-machine-installations
umask 077
test ! -e "$GAIA_MACHINE_CONFIG_DIRECTORY/config.json"
jq --arg endpoint 'wss://gaia.example.org/workspace-machines/connect' \
   --arg uuid "$data_uuid" --arg arch "$platform" --arg gui "$gui_image" \
   '.endpoint = $endpoint | .disk.filesystemUuid = $uuid |
    .images = {architecture: $arch, allowed: {supervisor: [$gui], workload: [$gui]}} |
    .capacity = {cpuMillis: 4000, memoryBytes: 6442450944} |
    .guiDelivery = {version: 1, architecture: $arch, supervisorImage: $gui, workloadImage: $gui, destinations: []}' \
   apps/workspace-machine-agent/deploy/config.example.json > "$GAIA_MACHINE_CONFIG_DIRECTORY/config.json"

compose_file=apps/workspace-machine-agent/deploy/compose/compose.yaml
docker compose -f "$compose_file" run --no-deps --rm --pull never agent --check
```

4. Once preflight passes, have the owner create the Computer using that profile and copy the **Computer ID** from **Details and workspaces**. As a GAIA administrator, use your authenticated API client to send `POST /api/v1/workspace-machines/enrollments` with the JSON body `{"userId":"<owner user ID>","computerId":"<Computer ID>"}`. A successful response includes `enrollmentToken` and `expiresAt`. Deliver the token to the guest as the root-owned mode-0600 file `/etc/gaia/workspace-machine-agent/enrollment-token` before it expires. Keep it out of shell arguments, environment variables and logs.
5. Run `docker compose -f "$compose_file" up -d --no-deps --pull never agent` in the same shell. Confirm that GAIA shows the authorized connection, then start the Computer and wait for **Ready**. The Compose runbook covers restart, drain and shared host-lock requirements, including the runtime directory under `/run` that must exist after a guest reboot. [Compose agent runbook](https://github.com/gaia-framework/gaia-framework/blob/HEAD/apps/workspace-machine-agent/deploy/compose/README.md)

### If the Computer or desktop is unavailable

| What you see | What to check |
| --- | --- |
| Execution profile missing from **Add Computer** | Confirm the serving API loaded the intended override and that the named machine profile is enabled. |
| Agent preflight fails | Run `findmnt -M /srv/gaia-data -o TARGET,FSTYPE,UUID` and inspect both image IDs in the guest's Docker engine. Compare them with `config.json`. |
| Agent keeps reconnecting | Check the agent logs, DNS, route, certificate chain and WebSocket upgrade for the exact management audience. Verify that gateway and agent were built from the same release. Preserve the existing enrollment and DATA disk while diagnosing the connection. |
| Computer connects but the desktop is unavailable | Verify the workspace is running with a GUI profile, the supervisor can reach the configured runner callback, and the viewer is signed in as the owner. For missing WebRTC frames, check the [media diagnostics](./azure/personal-computers.md#diagnose-a-webrtc-viewer-with-no-frames). |

### Check a custom QEMU WHPX guest

Use this check **only** for an x86-64 Linux guest started with [QEMU's Windows Hypervisor Platform accelerator](https://www.qemu.org/docs/master/system/whpx.html). The standard Hyper-V Manager setup above needs no change. The check reads the current boot inside the guest, outside Docker. It makes no configuration changes.

The build instructions check for the observed combination of x86-64, QEMU firmware vendor and Microsoft hypervisor. To check before enrollment or after changing QEMU, the virtual CPU or the kernel, run this from the framework checkout in the guest with access to the kernel journal.

```bash
bash scripts/workspaces/vm/qualification/check-whpx-guest.sh
```

If the build skipped the check because your guest uses custom vendor identifiers, first confirm on the host that QEMU is running with WHPX. Then append `--confirmed-whpx` to the command above to check the x86-64 guest's kernel directly.

| Exit code | Next step |
| --- | --- |
| 0 | No matching conflict was found. Shadow stacks may still be unavailable. Verify the protection separately if you require it. |
| 1 | Pause enrollment. Linux reported inconsistent CPU state or a boot warning. Check the virtual CPU configuration and retest on a disposable guest. |
| 2 | The guest is outside the check's scope or evidence is incomplete. Confirm the launcher and kernel journal access. |

On Ubuntu 24.04 with kernel `6.8.0-147-generic` and QEMU 11.1.0, Linux advertised `user_shstk` without the corresponding user CET register state. A firmware metadata refresh triggered a PID 1 crash even with Docker stopped. A failed refresh on its own is insufficient evidence. Check the guest's serial log or the previous boot's kernel journal for `systemd[1]` faults with error `44` or `46` and `Attempted to kill init! exitcode=0x0000008b`. A panic can prevent the last messages from reaching the journal.

Prefer a virtual CPU and kernel combination that supports the protection without boot warnings. If you reproduce this failure and accept the tradeoff, test the Linux parameter [`nousershstk`](https://docs.kernel.org/arch/x86/shstk.html) **only on the affected guest**. It disables userspace shadow stacks throughout that guest. For direct kernel boot, append the parameter to the existing `-append` string, preserving the disk, root and console settings. Keep the firmware refresh timer enabled.

#### Verify shadow stacks after a change

[QEMU 11.2 changed how WHPX reports CET](https://github.com/qemu/qemu/commit/632b0c71d358b64139af06676a2d279a6ad0cbdd). On the same Ubuntu guest kernel, the `qemu64` model booted without the workaround but offered no shadow stacks. The `host` model allowed a test process to enable them, yet Linux warned about `misordered xstate`. A successful refresh alone cannot establish that the protection works correctly.

In a controlled comparison, passing through the WHPX XSAVE component flags (ECX from CPUID leaf `0xD`, subleaf `0xB` for user CET state) let Linux identify the supervisor-managed state correctly. The original and modified builds both ran the refresh service, but only the modified build passed the boot check. This was an experimental source build. Use a supported hypervisor and verify its behavior before deployment.

On a disposable guest, run an application that opts into shadow stacks. Use the application thread's numeric ID in place of `1234`. Read the journal with sufficient permissions.

```bash
tid=1234
grep -m1 -ow user_shstk /proc/cpuinfo
grep '^x86_Thread_features:' "/proc/$tid/status"
journalctl -k -b --no-pager --output=cat --grep='^x86/fpu:'
systemctl list-timers fwupd-refresh.timer --no-pager
journalctl -b -u fwupd-refresh.service --no-pager
```

Look for `user_shstk`, an active `shstk` entry on that thread and a boot log with user CET state (bit 11 of the enabled xstate mask) and no `misordered xstate` warning. An empty thread line says only that this thread has no active features. Missing boot records leave the result inconclusive. Exercise desktop input through a scheduled refresh and check the kernel log again. [Linux per-process status](https://docs.kernel.org/arch/x86/shstk.html#proc-status)

For an enrolled Computer, [drain and restart the same guest](#restart-the-same-guest) with both disks and its original identity. Rerun the check, confirm the timer runs without new kernel faults, then [verify desktop input and handback](#verify-the-owners-desktop-and-files). After a kernel or hypervisor update, test a disposable guest without the parameter before removing it from the enrolled guest.

Moving from QEMU to Hyper-V requires a separate migration. Before converting any disk, shut down the source and back up both disks and their backing files. Keep the original guest available for rollback. Verify firmware boot compatibility, the DATA filesystem UUID, the machine identity and network isolation on the destination. Never start two guests with the same enrolled identity. A freshly enrolled Computer has separate storage and will not inherit the old workspaces automatically.

## Start the Windows guest automatically

If this Computer should come up after every Windows restart, open **Hyper-V Manager → Settings** for the enrolled VM. In **Automatic Start Action**, select **Always start this virtual machine automatically** and set a startup delay, for example 30 seconds. In **Automatic Stop Action**, select **Shut down the guest operating system**. Confirm that guest shutdown integration works before relying on it. To start only when the guest was running before shutdown, choose the conditional start option. [Hyper-V startup options](https://learn.microsoft.com/en-us/powershell/module/hyper-v/set-vm)

Starting a VM and starting the GAIA services are separate steps.

1. In Ubuntu, use the same DATA mount, image and identity checks as [a manual restart](#restart-the-same-guest). Only start the existing Compose service after those checks pass. Do not run enrollment on boot.
2. If the API or a private relay depends on a signed-in Windows user, arrange for those services to start at sign-in. Wait for Docker Desktop if required. Reuse healthy processes and stop on an unexpected port owner or missing configuration.
3. Test the guest starting before the API. Confirm that the same agent reconnects when the API returns, that an owner stop stays in effect and that retained files still match. Run a desktop task and check input and handback.

## Restart the same guest

Compose uses `restart: "no"` for the agent. Drain the Computer and settle active work before shutting down its VM. On the Mac, stop or start the existing VM with `limactl stop gaia-desktop` or `limactl start gaia-desktop`. On Windows, shut down Ubuntu and use **Start** on the same Hyper-V VM. Keep both disks attached.

After guest boot, open a root shell at the same release checkout. Use the **original** values recorded at installation. The following checks the exact mounted UUID and pinned agent image before starting the existing Compose service. The agent reconnects with its retained machine identity.

```bash
set -eu
export GAIA_MACHINE_CONFIG_DIRECTORY=/etc/gaia/workspace-machine-agent
export GAIA_MACHINE_DATA_MOUNT=/srv/gaia-data
export GAIA_MACHINE_AGENT_IMAGE='sha256:REPLACE_WITH_ORIGINAL_AGENT_IMAGE_ID'
expected=$(jq -er '.disk.filesystemUuid' "$GAIA_MACHINE_CONFIG_DIRECTORY/config.json")
test "$(findmnt -n -M "$GAIA_MACHINE_DATA_MOUNT" -o UUID)" = "$expected"
docker image inspect "$GAIA_MACHINE_AGENT_IMAGE" >/dev/null
install -d -m 0700 /run/gaia-workspace-machine-agent
compose_file=apps/workspace-machine-agent/deploy/compose/compose.yaml
docker compose -f "$compose_file" up -d --no-deps --pull never agent
docker compose -f "$compose_file" logs --tail 20 agent
```

## Verify the owner's desktop and files

In the web client, enable the workspace GUI functions you intend to use under **Settings → Tools**. The model needs `workspace_gui_run_start` for an explicit GUI launch. Leave the GUI workspace running while the owner opens **Computers → Details and workspaces → Open desktop**.

For a repeatable test, have the Run use `workspace_write_file` with the exact path `review.html` in a fresh workspace. Open `file:///workspace/review.html` in Firefox. The relative path `workspace/review.html` creates a nested directory. After the page loads, have the Run call `workspace_gui_wait` with `until="run_control"` and `ms=210000`. Take control and hand it back during that interval. Check that the wait returned `run_control` before finishing the workspace. A timeout alone does not verify a handback.

Select this Computer in a chat and start a GUI workspace. Open **Desktop**, take control, click and type in Firefox, and return control to the Run. If your deployment offers both HTTPS and LiveKit, repeat on each transport. Have the Run write a known file under `/workspace` and report its SHA-256. Finish with files retained, reopen the same workspace from the conversation and compare the hash. To stop the self-managed VM, drain active workspaces first and preserve both virtual disks. [Use your personal Computer](../using-gaia/personal-computer.md)
