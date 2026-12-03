# Optional Compose machine agent

This is a separate, opt-in package for the execution Linux machine. It does not join
GAIA's default Compose installation. GAIA's API and Run worker remain outside the
execution VM; existing local Docker needs no additional service.

On an enrolled Ubuntu 24.04 GUI Computer, the Compose agent passed preflight with
its pinned image and retained ext4 filesystem. A signed-in GAIA chat started a
workspace, ran a command and finished with its files retained. The result on the
VM matched the marker from chat. After drain, the Compose agent exited normally
and the systemd agent reconnected with the same enrollment. Both backends
reported the Computer ready.

A separate component check exercised management renewal, key rotation, restart
and the shared host lock. On a separately enrolled Ubuntu 24.04 Compose Computer,
a GAIA chat Run created a file before the signed v0.1.63 to v0.1.69 update. After
the updated agent reconnected, a second chat Run returned the original file, and
revocation prevented reconnect. Rollback, backup and restore, long-running executor
credential renewal and native shared capacity still need live qualification.

## Host prerequisites

- A qualified Linux machine with rootful Docker and the Docker Compose v2 plugin.
- The operator-selected ext4 filesystem already mounted at its exact configured path
  and UUID, with sufficient reserve. The agent never mounts or formats it.
- Root-only operator configuration and enrollment input, as described in the parent
  [service runbook](../README.md). No token or private key belongs in Compose variables.
- The shared root-owned mode-0700 `/run/gaia-workspace-machine-agent` directory. It
  gives native and container packages the same cooperative installation lock.
- The host’s root-owned `/var/lib/gaia-machine-installations` directory, mounted
  read-only for protected installation discovery. On a standalone host with no
  registered installations, initialize the missing directory with mode 0700.
  Preserve any existing catalog and its records.
- Read-only `/run/udev/data` from this machine. libmount uses it to read the actual
  filesystem UUID inside the container. A marker file is not a substitute. Missing
  udev metadata or a mismatched filesystem fails closed; use the native service on
  an otherwise qualified host that cannot provide this container configuration.

The data mount has the **same absolute path** on the host and inside the agent:
Docker child-workspace mounts are resolved by the host daemon. Every bind uses
`create_host_path: false` so a missing disk/configuration cannot become an empty
directory on the OS disk. An actual missing-bind check verifies that refusal.

## Build and inspect

Build from the repository root, then select the resulting immutable image identity:

```sh
docker build -f apps/workspace-machine-agent/docker/Dockerfile -t gaia-machine-agent:local .
export GAIA_MACHINE_AGENT_IMAGE="$(docker image inspect gaia-machine-agent:local --format '{{.Id}}')"
export GAIA_MACHINE_DATA_MOUNT=/srv/gaia-data
export GAIA_MACHINE_CONFIG_DIRECTORY=/etc/gaia/workspace-machine-agent
docker compose -f apps/workspace-machine-agent/deploy/compose/compose.yaml config
```

Run these management commands as an authorized operator with access to Docker and
the root-only files. The data/configuration paths must match the operator JSON. Run
`agent --check` with `docker compose run --no-deps` and a fresh, explicitly named
preflight container. Inspect its result, then remove only that successful container;
one-off containers are not removed by ordinary `compose down`. Retain failed
qualification containers and evidence under their original attempt identities.

`--check` verifies images, architecture, capacity and disk identity without enrollment
or machine-identity creation. It also refuses a competing agent's shared host lock.
A running container is not proof of Computer readiness; the control plane requires
fresh authenticated connection/storage/capacity observations.

## Privilege and lifecycle

Install this **trusted management agent** on a dedicated execution VM. Both the native
service and the Compose agent run as root. At startup the agent reads root-only operator
configuration and machine credentials. During workspace creation and cleanup it manages
ownership and permissions on the retained disk, including files owned by the workspace
user (UID 1000). It uses the VM's rootful Docker socket to start and stop workspace
containers. Access to that socket grants control over this VM even to a process with a
non-root UID. Keep unrelated services and data on a separate host.

The workspace user receives its workspace files. The Docker socket, machine credentials
and command journal stay with the agent. Keep those mounts out of workspace containers.

The image root is read-only, with no host PID/network namespace and no privileged
mode. After dropping capabilities, the agent receives only `CHOWN`, `FOWNER` and
`DAC_OVERRIDE` for ownership, permissions and traversal of UID-1000 workspace state.
Live probes show each missing capability refuses its corresponding operation; all
three permit the required file lifecycle. These constraints do not make a Docker
socket into an unprivileged interface.

No ports are published. The agent connects outbound with verified WSS. Fatal
configuration/authentication failures require operator action, so automatic restart
is disabled. Native systemd remains the preferred boot-managed package. Drain
Computers and verify quiescence before planned compute stop or image replacement;
stopping the agent alone does not stop workspace commands. Preserve identity and
receipts across failed attempts.

## Publisher-authenticated image update

Use the explicit Compose update command on an independently idle Linux execution
host. It authenticates the previous and target release descriptors under the
existing publisher policy and matches each signed `imageId` to the exact Docker
image in use. This operation supports the raw Compose agent entrypoint. Use the
native installer for the verified systemd service and for configurations with a
native capacity policy reference.

Use an operator release authenticated by the incumbent trusted release verifier.
The operator needs root-owned Node 24, `/usr/bin/docker` and the Compose v2 plugin.
The target must be newer than the previous release. The Docker store must report
the exact signed image ID in both the loaded image's `.Id` and the created
container's `.Image`. In a containerd image store that ID may be the OCI index ID.
The operator refuses tags and other image IDs, including a classic-store
configuration ID that differs from the signed ID.

1. Drain the Computer through the normal authenticated owner operations. Settle
   workspace commands and stop the old Compose agent gracefully. Verify that its
   original process has exited and the workloads are quiescent. Keep the old
   image, configuration, identity and retained data.
2. Transfer the verified previous and target `release-distribution.json`,
   `release-distribution.sig` and `release-manifest.json` in separate root-owned
   mode-0700 directories with mode-0600 files. Keep publisher authority, policy
   and generation floor at their existing independent fixed locations. Transfer
   and load the target with a Docker image archive. The native release archive
   carries application files for the native installer.
3. Stage the shipped `compose.yaml` as a protected host file. The accepted raw
   SHA-256 values are `34aff7bf81a0cacb2adfcf5e8a893d84a66c2a156b31a1d54e2869f3e5383366`
   with LF and `4067258c996e9c4b2880053c88fe9a072aec75063845f41e674d6e5612fd77a5`
   with CRLF. Preserve the exact bytes during the operation. Confirm the plugin
   supports `config --format json`, `config --hash agent`,
   `up --no-start --no-deps --no-build --pull never --force-recreate agent` and
   `start agent`. The operator uses the local socket, an empty per-operation
   Docker configuration and `--env-file /dev/null`.
4. Create one root-owned mode-0600 `MachineComposeUpdateRequest` JSON file. Set
   `version` to 1 and provide a fresh `operationId`, `project`, `composeFile`,
   `configurationDirectory`, raw `configurationSha256`, `filesystemUuid`,
   `machineId`, `daemonId`, `oldContainerId`, `oldImageId`, `oldStartedAt`,
   `oldFinishedAt`, `oldRestartCount`, the `previous` and `target` publisher
   `{directory, intent}` pairs, and an `expiresAt` within 120 seconds of
   invocation. Use the actual stopped container and existing configuration. The
   publisher intent is the existing version, source revision and ref,
   architecture, Node major, protocol version and state schema version tuple.
   Remove any spent enrollment input through the normal enrollment procedure and
   settle any pending key rotation before starting the update.
5. Invoke the trusted operator once.

   ```sh
   /opt/gaia/node/bin/node TRUSTED_RELEASE/apps/workspace-machine-agent/dist/release/install-release.js --compose-update /root/REQUEST.json
   ```

The operator keeps exclusive maintenance custody, checks the current publisher
policy, and retains the stopped container's inspection facts and complete logs
before Compose can recreate it. Logs above 64 MiB fail before the operation can
create the pending marker. The pending marker blocks startup while Compose creates
the target. Once that exact container starts, the operator publishes its actual
hostname file binding. The target verifies that binding and waits before taking
the agent lock, authenticating or connecting. The operator rechecks the target,
disk, configuration and publisher policy before retiring the pending marker.

The response `machine-compose-image-selected` reports `backendReadiness` as
`NOT_OBSERVED`. Verify normal authenticated readiness separately, then confirm
retained files through a normal Run. If the command fails or loses its response,
preserve the original attempt's history and pending marker. A selected and retired
prefix can survive a lost response. Inspect that prefix before drawing any
conclusion about selection or readiness. The operation has no automatic retry,
rollback, restart or cleanup.
