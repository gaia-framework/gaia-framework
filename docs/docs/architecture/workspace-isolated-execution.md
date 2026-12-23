# Protected workspace execution boundary

Local Docker and the opt-in Machine provider separate the trusted supervisor from the container that runs commands. Select placement and capability independently in [Computer management](./computers-management.md).

## Responsibilities

```mermaid
flowchart LR
  GAIA[GAIA control plane] <-->|Authenticated runner protocol| SUP[Trusted supervisor]
  SUP --> JOURNAL[(Private command receipts)]
  SUP <-->|Workspace-specific Unix socket| WORK[Untrusted workload]
  WORK --> FILES[(Workspace files)]
  WORK --> HOME[(Workspace-owned home)]
  SUP -->|Read-only file mount| FILES
  SUP -->|Private verified snapshot| UPLOAD[Authenticated artifact upload]
```

The trusted supervisor reuses `CommandJournal`, `WorkspaceCommandDispatcher` and
`RunnerConnection`. It owns Run credentials, renewal and command claims. It does
not execute shell commands. The Machine provider's private connection file requires the process's
ownership, private POSIX permissions, a regular file and authenticated callback URLs.
An explicit Linux durability adapter commits journal directory entries and their parent
after claims and atomic result replacement. Failed claim barriers prevent execution;
failed result barriers cannot authorize duplicate effects. Process and filesystem checks alone do not establish power-loss resilience.

The workload uses existing action-executor primitives for file, shell and optional
GUI actions. Its launcher supplies only workspace identity, generation and declared
features. Management, Run and cloud credentials are refused in its environment.
Neither the protected journal nor a Docker socket is mounted into the workload.
The workload has a separate PID namespace. Machine workloads additionally drop capabilities and use a read-only container root. The Computer's VM remains the intended boundary between unrelated
hosted public users; these container controls alone do not qualify public isolation.

## Local Docker

The backend starts two containers from the same inspected executor image for each active workspace.
It creates and removes them together. No separate service or second image is required.

- The workload runs commands with normal local networking and writes to `/workspace`.
- The supervisor mounts those files read-only. It owns the backend connection, renewal credentials and command journal. It authenticates managed Git operations for the current command and exchanges Git data with the workload. A shell command still uses its own Git configuration.
- For desktop sessions, the workload hosts the X display. The supervisor connects over the shared display socket and serves VNC with the password for this generation.
- Replacing either container retires the pair. A new generation gets fresh communication volumes. Durable files and the private journal survive.

Allow capacity for both containers. The action socket carries JSON frames up to 16 MiB and limits shell output to 1 MiB per stream. Publish larger outputs as artifacts. Local Docker uses the configured `workspace-executor.artifacts.maxTotalBytes` budget (250 MiB by default) for each batch of snapshots, and the backend enforces its per-file and total quotas. Managed Git bundles have a 512 MiB limit each. Fetch and push allow up to 500,000 objects and 2 GiB expanded. The remote can advertise up to 256 branches. Local Docker can keep up to 4,096 remote-tracking refs per remote in an existing checkout, including branches that have since been deleted upstream. See [upgrading existing workspaces](../core-concepts/durable-workspaces.md#upgrade-local-docker) before changing an existing installation.

## Protected capacity admission prerequisite

The installed agent reads only the fixed `machine-capacity/policy.json` namespace
under its protected state root. It does not create that namespace while checking
legacy admission. Genuine absence preserves the existing lifecycle; malformed,
empty, foreign, linked or uncertain state refuses ensure before journal replay and
allocation. Capacity becomes unavailable while observation, stop and delete remain
available for reconciliation. The optional file read is bounded to 1 MiB and binds
the same open file, final path identity and link count.

Capacity records bind reservations and retirement receipts to exact workspace generations. Inspect the original authorized reservations before replacing a writer or releasing a held allocation. [Native capacity admission](./workspace-machine-authority.md#initial-native-capacity-admission).

## Retained workload home

Machine workloads receive a declared, workspace-owned home at `/workspace-home`.
`HOME` and the XDG config, cache and data directories point inside that mount.
It is separate from workspace files and protected supervisor state. Only the
workload receives this writable mount; the supervisor receives neither the mount
nor its environment settings. Home contents are untrusted workspace data, not a
place for machine-management or Run credentials.

The agent derives the home path from the existing guarded workspace storage root.
It checks the same owner binding and a canonical private UID-1000 directory before
mounting it. Shared permissions or a symlink refuse preparation before replacing
supervisor connection authority. Generation replacement retains the same home;
owner deletion removes it with the workspace. Existing file, journal, socket and
logical storage identities remain unchanged. The original local Docker provider
does not select this layout or require any new service.

Real native full-Run checks write original home bytes through a protected command,
read them after API/worker restart and later attachment to replacement compute,
then independently capture the bytes and actual workload/supervisor mount layouts
before owner deletion. These checks do not qualify browser profiles, GUI delivery,
backup/restore or installed upgrades. Machine GUI remains disabled and workload
networking remains off.

## Action transport and uncertainty

`WorkloadActionClient` projects only the approved action request, relative working
directory and explicit execution policy. It never serializes the supervisor's
environment. Frames bind workspace identity and generation, reject unknown fields,
bound memory and validate response identity. There is no automatic action retry.

The existing dispatcher owns asynchronous execution, cancellation, status and output
receipts. Cancellation received before workload dispatch prevents action effects.
Cancellation after dispatch waits for the workload's terminal response. A lost socket
or mismatched response throws and leaves the protected claim uncertain. Recovery
must refuse replay of that original command rather than invent a successful result.
Socket cleanup or generation replacement requires confirmation that the old writers
have stopped.

Workload output is untrusted. The supervisor verifies artifact file descriptors remain
inside the workspace's artifact directory and snapshots them into private storage.
The existing uploader reads that private snapshot. A symlink or non-regular source
must not expose supervisor credentials, even if the workload changes paths during
publication. Snapshot storage has a bounded aggregate budget and is removed after
publication; original workspace data remains under the workspace lifecycle.

## Private graphical component

The optional private GUI image (`apps/workspace-executor/docker/isolated-gui/`)
adds a workload-owned Xvfb session without a VNC server or display network port.
X11 requires a fresh private cookie on a separate workload-only tmpfs at
`/run/gaia-display`. Ownership, mode 0700, canonical path and actual tmpfs identity
are checked before creating a session. Missing/shared/OS-disk fallback directories
refuse startup. Headless workloads do not require this mount.
Display readiness is authenticated and bounded;
display failure drains the action endpoint and fails the workload without replay.
Stopping during startup cannot publish an action socket after shutdown.

To enable interactive display, select a GUI-capable profile and compatible pinned supervisor and workload images. [Private GUI configuration](./workspace-private-gui-adapter.md).

## Private browser component

The optional image also includes Firefox ESR, separately enabled with
`GAIA_WORKLOAD_BROWSER=true` only alongside explicit GUI mode. Its fixed profile
belongs to the private retained home. The supervisor receives neither that home nor
browser state. An image-owned startup policy preserves site storage without
automatically reopening previous pages. Browser content acknowledges readiness
through a one-use loopback document inside the workload; that listener closes before
action readiness. No debug service, display server or management endpoint is exposed.

Shutdown drains actions, requests application quit through the owned window to flush
site databases, and checks browser process-group exit before stopping Xvfb. Forced
termination fails normal shutdown. Unexpected browser loss drains the workload
without restarting the browser or resetting its profile.
