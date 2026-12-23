# Durable workspaces

Durable workspaces retain working files when compute stops. A later Run in the same
conversation can attach that workspace and continue from those files. This behavior is
opt-in; existing ephemeral workspace calls retain their existing contract.

## Enable retained workspace storage

Enable workspace execution and configure a candidate executor image that supports protocol 2.
Then enable durable workspaces in the backend:

```yaml
workspace-executor:
  enabled: true
  provider: docker
  durable:
    enabled: true
    accessTokenSeconds: 3600
    reconciliationIntervalMs: 30000
    startupTimeoutMs: 600000
```

Keep the existing JWT signing secret and callback URLs configured as described in
[Workspace Execution](workflow-runs.md). The HTTP callback includes the API base path;
the WebSocket callback ends in `/runner`. These addresses must be reachable from the executor.
New task Runs use checkpointed execution automatically. Workspace retention remains a
separate opt-in capability; enable it with the configuration above and attach retained
workspace IDs to later Runs. This does not change model sampling settings or grant
additional tools or permissions.

The backend stores the resolved Docker image ID with the workspace. Replacements use that image identity. An image missing the required
command journal, asynchronous execution or credential-renewal capabilities cannot register
as a durable executor.

## Upgrade Local Docker

The built-in profile is now **Local Docker** (`local-docker`). GAIA recognizes the previous `legacy-docker` identity. Keep your existing Computer and workspace IDs. See [Computer management](../architecture/computers-management.md) if you already configured a custom profile with that name.

1. Finish temporary workspaces with `workspace_run_finish` and retain durable workspaces before upgrading. Old executor connections cannot transfer to the new backend. Back up the database and both workspace volumes together. Avoid mixing old and new backends on the same Docker host.
2. Install matching headless and desktop executor images alongside the backend. Set `WORKSPACE_EXECUTOR_IMAGE` and `WORKSPACE_EXECUTOR_GUI_IMAGE` if you use custom tags. The backend checks image support before starting a pair. It will refuse an older image.
3. Attach a retained workspace to a new Run. On first attachment, GAIA checks that the old writer has stopped and reads the original volumes in a network-disabled helper. It keeps the working volume, including uncommitted changes and Git history. It restores a valid working directory, creates a private journal and pins the matching new image. If the saved directory is missing or its path contains a backslash or control character, the session starts at `/workspace` and keeps the files intact. Later attachments reuse that binding.
4. Check the working directory, files and Git status. For a desktop workspace, open a new viewer connection. Each generation receives a new password.

Old command IDs are reserved to avoid repeating their effects. If you retry an old command ID, its outcome is unknown. Inspect the files before issuing a new command. The old journal remains archived until you explicitly delete the workspace. If preparation fails, correct the image or storage issue and retry attachment. For rollback, restore the database and volumes from the same pre-upgrade backup with the previous backend and executor images.

## Files and compute have separate lifetimes

Local Docker retains working files at `/workspace` and the supervisor's private command
journal at `/workspace-state` in separate named volumes. Stopping or replacing the
[container pair](../architecture/workspace-isolated-execution.md#local-docker) preserves both volumes. Files survive container replacement, not loss of the Docker host or its disks.
Back up retained volumes according to the installation's recovery requirements.
If the saved working directory was deleted or renamed, a replacement starts at the workspace
root. A saved path that escapes that root is rejected, including through a changed symbolic link.

When the controlling Run completes, fails or is cancelled, compute stops and the workspace
becomes `retained`. `workspace_run_finish` also stops compute and retains files. An approval
wait keeps its controlling Run active and does not expire the workspace merely for waiting.
An explicitly configured execution deadline still applies across replacement and attachment;
renewing credentials does not extend that deadline.

Retention has no automatic file-deletion deadline. Operators must monitor retained storage
and users must explicitly delete workspaces they no longer need. Published-artifact quotas
apply to artifact publication; they do not impose a working-volume disk quota.
Only explicitly published artifacts appear in the existing media and artifact APIs.
Published paths are immutable within a workspace. To publish changed bytes later,
choose a new path under `artifacts/`; reusing an existing path with different content
returns `workspace_artifact_conflict` and preserves the original artifact.
Publication includes only the paths listed in the tool's `artifacts` argument.
Other staged files remain untouched. To attach a later report, select its path
explicitly; earlier reports do not need to be deleted or republished.
A later Run automatically attaches only artifacts it explicitly publishes. Earlier
artifacts remain in the workspace catalog and can be selected for re-publication.
Older durable artifacts without a publishing-Run association remain stored but must
be explicitly published again before they appear in a later Run's answer.

Published artifacts use the installation's configured object storage: local filesystem,
Azurite for local Azure Blob development, or Azure Blob Storage in Azure. This choice is
independent of workspace working-file storage. Docker working files and command journals
stay in named Docker volumes even when artifacts are published to Azure Blob Storage.
Deleting a retained workspace removes those volumes and keeps its already published media
available under the normal media ownership and retention rules.

For Azure Blob artifacts, configure `objectStorage.provider: azure` and
`objectStorage.azure.mode: cloud` with the account credentials and an existing private
container. For local Azurite, use `objectStorage.azure.mode: azurite` and the configured
internal/public Blob endpoints. See [local object storage](storage.md#local-azurite)
for the storage setup.

## Inspect, attach and delete

Authenticated application requests use these routes under the configured API base path:

| Operation | Request |
| --- | --- |
| List owned durable workspaces | `GET /workspaces/runs` |
| Inspect a workspace | `GET /workspaces/runs/{workspaceId}` |
| Delete retained files and the command journal | `DELETE /workspaces/runs/{workspaceId}` |

List responses contain `workspaces` and, when another page exists, `nextCursor`.
The default page size is 50; use `?limit=100` for up to 100 records and pass the
returned cursor as `?limit=100&cursor=<nextCursor>` for the next page. Listing and
maintenance scan bounded pages rather than loading every retained workspace at once.

To reuse files, include `workspaceIds: ["<workspaceId>"]` when creating a new Run in the
original conversation. The backend checks owner and conversation, claims one controlling
Run, starts compute and issues fresh credentials. The new Run's tool permissions and
approvals apply. Passing a workspace ID directly to a tool does not bypass attachment.
Deletion rejects active workspaces. Stop their controlling Run or finish the workspace first.
An authorized deletion first marks the workspace `deleting`, preventing attachment while
storage removal is in progress. If cleanup is interrupted, reconciliation retries that
recorded deletion; it does not reopen the workspace for execution.

## Command recovery and long commands

Each durable tool call has a stable invocation identity. The executor records its request
hash before execution and saves its result independently. Reconnecting callers can retrieve
the recorded result without starting the action again. A different request with the same
identity is rejected.

For a long shell command, call `workspace_exec` with `async: true`. Its initial result includes
a `commandId`. Use `workspace_command_status`, `workspace_command_output` and
`workspace_command_cancel` with that ID. Status and output requests do not start another
process. Output is available after completion; these operations are not a live terminal stream.
The synchronous `workspace_exec` contract remains available.

A completed shell process can have a nonzero `exitCode`. Its stdout, stderr and
process result remain available to the model so it can investigate failing tests
or commands. That confirmed result is distinct from losing the executor before an
outcome can be established; transport loss can still require recovery.

An asynchronous start returns `commandId` and `status: running`. If that same invocation
is recovered after completion, it returns `commandId`, `status: completed` and the recorded
`response`; shell output is in `response.payload`. This completed shape is also used when
the executor immediately replays an already completed asynchronous invocation.

Container replacement preserves files and recorded results, but not running processes,
sockets or memory. If the executor disappears while an action is running, its result is
`outcome_unknown`. GAIA does not automatically repeat that action. A Run requiring recovery
must resolve uncertain outcomes before resuming. Cancellation is forwarded to active command
processes and their process trees.

## Credentials, reconnects and maintenance

Executors renew short-lived access tokens using a separate workspace-bound renewal credential.
The backend stores only its hash. Renewal requires that credential and the current generation;
an expired access token alone cannot renew access. Replacement and terminal cleanup revoke
the previous generation. HTTP callbacks and the WebSocket connection use the renewed token.
Git credentials remain short-lived and scoped to individual operations.

Invalid renewal credentials return HTTP 401. Temporary database or other renewal
infrastructure failures return HTTP 503 with `Retry-After: 5`; executors retry those
failures using their existing backoff instead of treating them as revoked credentials.

Commands also revalidate the existing socket's authority before dispatch. An unavailable
authority store is retried with bounded backoff inside the original command deadline;
rejected or superseded credentials are never accepted by that retry. Cancellation and
the current socket owner are checked again after asynchronous dependencies finish.
This retries authority reads, not an uncertain action's effects.

When a reply is lost, journal recovery uses read-only status probes within a 15-second
window, including independent bounds on a stalled transport. It imports only a matching
completed result. Missing, conflicting or interrupted journal claims do not authorize
action replay. If the outcome remains unresolved, the Run stays paused with
`workspace_command_recovery_required`, retained work and a fixed public explanation;
reconnecting alone does not grant permission to resume.

Executors reconnect with bounded backoff after backend outages. The maintenance host inspects
compute on the configured reconciliation cadence. A database lease permits one lifecycle owner
to replace a missing executor. A temporary socket disconnection alone does not trigger replacement.
Run the maintenance role in distributed installations; durable workspaces cannot reconcile
abandoned compute without it.

Telemetry reports credential renewals, executor replacements, reconciliation failures and
the number of retained workspaces. These metrics contain provider labels, not credentials,
commands or file contents. Retained-workspace count is not a disk-usage measurement.

Docker GUI workspaces rotate their VNC password when compute is replaced and refresh its cache
retention while renewing runner credentials. Stopping compute removes the cached password.
GUI access still requires workspace ownership.

New and replacement GUI containers publish VNC on a random port on the Docker host's
loopback interface (`127.0.0.1`). For a remote viewer, use an SSH tunnel to that host.
If you need direct access over a protected network, set `workspace-executor.vncBindAddress`
(`WORKSPACE_EXECUTOR_VNC_BIND_ADDRESS`) to the host's private IP. Existing containers
keep their original bindings until replaced.

## Workspace placement

Use Docker named volumes for standalone execution, a retained DATA disk on an enrolled
VM, or a persistent volume on a Kubernetes pool. Choose the execution profile when
configuring the Computer. See [Computer placement](../architecture/computers-management.md).

## Validation

Maintained integration tests exercise database leases, credential generations, owner checks,
attachment and terminal cleanup. Opt-in Docker acceptance exercises the actual executor,
credential renewal, abrupt container replacement and retained files. See the
[workspace acceptance instructions](https://github.com/gaia-framework/gaia-framework/tree/main/packages/backend-core/test/acceptance/workspaces).
These checks provide evidence for the tested scenarios; they do not establish that every
multi-day workload survives every infrastructure failure.

The maintained full Run Docker journey also selects filesystem, local Azurite or real
Azure Blob artifact storage. Its durable mode publishes an artifact through the actual
Run engine, checks downloaded and directly stored bytes, attaches the retained workspace
to a later Run, explicitly deletes its volumes and verifies the artifact is still readable.
Real Azure Blob acceptance uses a unique private container in an isolated account; it does
not change a production deployment or qualify Azure Files mounts.
