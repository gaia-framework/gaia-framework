# @gaia-framework/workspace-executor

The per-Run execution agent inside a GAIA Workspace sandbox. Backend-core owns Run
authorization, persistence, workspace provisioning, command routing and cleanup.
This app connects back to that backend, dispatches actions through
[`action-executor-core`](../../packages/action-executor-core/README.md), and returns
correlated results. It does not select models or act as an independent AI agent.

```text
GAIA backend / Workspaces services
  -> create a sandbox and issue a scoped Run token
  -> /runner WebSocket -> workspace-executor -> actions inside /workspace
  <- results over WebSocket; explicit artifact bytes over HTTP
```

Workspaces retain an environment for multiple actions during one Run, including the
current working directory. They differ from the one-shot `execute_runtime` tool and
from the Local Agent, which acts on a user's actual machine.

A Workspace Run is bound to its creating AI Run (`parentRunId`). Repeated tool calls
in that AI Run can reuse it. A separate chat message normally creates a new AI Run;
passing the old workspace ID there is rejected unless the backend explicitly attaches
a retained durable workspace to the new Run. Finish unused workspaces
with `workspace_run_finish`; completing the AI response alone does not finish them.

## Actions and results

Registered action names are `write_file`, `read_file`, `delete_file`, `move_file`, `list_files`, `tree`,
`get_current_working_directory`, `get_operating_system`, `exec`, `cd`, `git_clone`,
`git_config`, `git_commit`, `git_fetch`, `git_push`, and `publish_artifacts`. GUI actions include
click, double-click, drag, move, scroll, keypress, type, wait, display info and screenshots.
GUI actions require the GUI image and an available display backend.

The backend-facing workspace tools map to these runner actions. Commands have an
`id`, `action` and optional `payload`. Action replies carry the same ID and action,
`success`, optional `payload`/`error`, and the authenticated runner's `runId`.
For example, after `cd`, wait for its reply before sending a relative file operation.

File actions enforce the configured root, and shell execution uses bounded time/output
and a sanitized environment. These checks do not make arbitrary shell commands a
security sandbox: the executor sandbox is the isolation boundary. Do not mount
personal directories, host credentials or a Docker socket into a Workspace.

Git actions obtain credentials and authoritative commit identity from backend
callbacks for the active Run. Do not supply tokens in repository URLs or commands.
Git config is restricted to supported non-identity settings. Approval and ownership
decisions belong to the backend rather than the runner.

## Runtime configuration

The backend supplies these environment variables when starting a sandbox:

| Variable | Meaning |
| --- | --- |
| `RUN_ID` | Required Workspace Run identifier. |
| `RUN_TOKEN` | Required scoped token for the runner socket and callbacks. |
| `BACKEND_WS_URL` | Required reachable runner WebSocket URL, ending in `/runner`. |
| `BACKEND_HTTP_URL` | Required complete backend API root, including its base path. |
| `WORKSPACE_DIR` | Working root; defaults to `/workspace`. |
| `RUN_GENERATION` | Durable executor generation; omit for legacy operation. |
| `RUN_REFRESH_TOKEN` | Revocable renewal credential for that workspace generation. |
| `RUN_TOKEN_EXPIRES_AT` | Access-token expiry as an ISO timestamp. |
| `WORKSPACE_STATE_DIR` | Separate persistent control directory, normally `/workspace-state`. |
| `VNC_PASSWORD` | Backend-generated password for the GUI image's VNC server. |

This app has no standalone HTTP health endpoint or listening API port. It starts on
demand for a Workspace Run; starting it without valid Run configuration exits with
an error. The socket uses `Authorization: Bearer <RUN_TOKEN>`. Connection failures
retry with bounded exponential backoff and jitter. Durable runners renew access
credentials before expiry and reconnect with the refreshed token. They advertise
protocol version 2, their generation and supported capabilities during the socket
handshake. Revoked renewal credentials stop reconnection and cancel active shell
commands. Backend lifecycle management owns executor replacement and termination.

Durable commands are claimed in the control directory before execution. Repeating a
command ID with identical arguments returns its recorded result; different arguments
are rejected. A claim interrupted before result persistence is `outcome_unknown` and
is never executed again automatically. This journal is for crash recovery, not a
security boundary against programs running inside the same workspace container.

For long commands, `exec` accepts `{ "command": "...", "async": true }` in durable
mode and acknowledges its command ID after the claim is persisted. Use `exec_status`,
`exec_output` or `exec_cancel` with `{ "commandId": "..." }`. Status and output
responses contain the recorded action response after completion and bounded partial
output while running. Partial output is in memory until completion; after an executor
crash, an unfinished command remains uncertain. Asynchronous commands have no local wall-clock timer;
the backend controls their lifetime and cancellation. Synchronous execution keeps its
existing time and output limits. Output remains bounded for both modes.

Enable and configure workspace execution in the **backend**, not in this app's
environment. The config section is `workspace-executor`, with `enabled`, `provider`,
`image`, `guiImage`, `jwtSecret`, and callback URLs. Docker is the standalone adapter;
distributed deployments use an enrolled machine or Kubernetes pool. Container callbacks cannot use the host's `localhost`;
use a reachable service address or `host.docker.internal` for local Docker Desktop.

## Artifacts

Write deliberate deliverables beneath `/workspace/artifacts` and call
`publish_artifacts` with relative `artifacts/...` paths. The runner streams each
regular file with its path, length, MIME and SHA-256 to the Run-scoped HTTP endpoint.
Backend-core validates the bytes, quotas and ownership and registers durable Media.
Legacy sandbox files disappear when its container is removed. Durable workspaces mount
working files and the command journal independently of the executor. Stopping compute
retains those volumes; deleting retained files requires an explicit backend operation.
Replacing an executor preserves files, its selected working directory and recorded results,
not running processes.

Artifact publication requires backend object storage. A successful transport reply
is not evidence of blob persistence by itself; the backend owns staging, validation
and durable publication. Do not publish repositories, `.git`, caches or credentials.

## Build and validate

From the monorepo root with Node 24 and repository Yarn:

```sh
yarn install
yarn workspace @gaia-framework/action-executor-core build
yarn workspace @gaia-framework/workspace-executor test
```

The test command compiles the app and runs action, Git-policy and artifact tests,
plus a real child-runner integration test using disposable WebSocket/HTTP fixtures.
It checks correlated replies, working-directory persistence, root rejection, file and
shell actions, move/delete operations, malformed-message recovery, and artifact
bytes/hash/authorization. Fixture callbacks do not prove
real GitHub, Azure, or GUI acceptance.

For real HTTP-created AI Runs, backend-provisioned Docker workspaces and stored
artifact downloads, run the opt-in
[backend Workspace acceptance journey](../../packages/backend-core/test/acceptance/workspaces/README.md).

To run the same integration journeys in a headless Docker image on Docker Desktop,
set `WORKSPACE_EXECUTOR_TEST_IMAGE` to the image tag before running the test command.
The test binds only its own disposable workspace and uses authenticated temporary
callback servers reachable through `host.docker.internal`. It removes its own test
containers afterwards. Other Docker hosts must provide that callback hostname.

The opt-in `runnerFaults.test.ts` suite kills an executor with `SIGKILL` while an
asynchronous shell command is active, then verifies that its retained claim remains
uncertain and cannot replay. It also drops real WebSocket connections around
cancellation: a committed cancellation with an unread response survives reconnect
and executor replacement, while a cancellation after completion cannot overwrite
the completed result. Independent volume reads verify receipts and exactly one
fixture effect. Each case removes only its labelled test container and volumes.

With an existing locally built headless image, run just these cases from the root:

```sh
WORKSPACE_EXECUTOR_TEST_IMAGE=gaia-workspace-executor:local node --import tsx --test apps/workspace-executor/src/integration/runnerFaults.test.ts
```

Without that environment variable these Docker cases are explicitly skipped. They
exercise the executor protocol with local fixture authority; they do not qualify a
full Run cancellation, Redis outage, Azure model connection loss, or host shutdown.

Build images from the **repository root**, since both Dockerfiles consume workspace
manifests, Yarn's lockfile and the shared action package:

```sh
docker build -f apps/workspace-executor/docker/Dockerfile -t gaia-workspace-executor:local .
docker build -f apps/workspace-executor/docker/gui/Dockerfile -t gaia-workspace-executor-gui:local .
```

The headless executor runs as `node`. The GUI image runs Supervisor, Xvfb/XFCE,
VNC and the agent; see [GUI image notes](docker/gui/README.md). Image builds can require
substantial disk space. The backend launches these images with Run configuration;
they are not general-purpose app servers to start permanently on port 3001.

See [Workspace execution](../../docs/docs/core-concepts/workflow-runs.md),
[configuration](../../docs/docs/getting-started/configuration.md#workspace-executor-and-artifact-publication),
and [multi-instance routing](../../docs/docs/deployment/multi-instance.md).

The separate [private graphical workload component](docker/isolated-gui/README.md)
uses the protected action transport without VNC or a display network listener.
It does not replace these existing images or enable machine GUI profiles. Its
local Docker/Ubuntu component checks and remaining qualification limits are
documented separately from the legacy desktop's behavior.

### Pooled headless image

The Kubernetes workspace profile uses the protected supervisor and workload in
separate containers. Build the headless target from the repository root for the
Linux architecture of your execution nodes. For example, this builds a local
arm64 image for testing.

```sh
docker buildx build --platform linux/arm64 --target pooled-headless --load \
  -f apps/workspace-executor/docker/isolated-gui/Dockerfile -t gaia-pooled-headless:test .
```

Use `linux/amd64` for x86-64 nodes. Publish and sign the qualified image by
digest before configuring `supervisorImage` and `workloadImage`. Both roles can
use the same digest. GAIA starts distinct entry points and grants the supervisor
exclusive access to runner credentials and the command journal. Verify the
architecture-specific workload seccomp profile, storage limits and kubelet PID
limit on each execution node. An emulated image check covers Linux binaries.
Physical Mac and node-failure qualification require their own runs.

`maxShellOutputBytes` in a Kubernetes profile limits retained and streamed shell
output separately for stdout and stderr on each command. The default is
1,048,576 bytes per stream. An operator can lower the limit to a positive byte
count. A successful command can return truncated output and sets the applicable
`stdoutTruncated` or `stderrTruncated` flag.

`git_fetch` acquires authenticated advertised branch objects in a private Git context and imports them without credentials. It updates one remote-tracking ref (the requested remote branch or authenticated remote default) with an expected-old check. It leaves local branches, HEAD, staged/worktree files and FETCH_HEAD unchanged. It does not merge, reset, prune, fetch tags/submodules, or make tracking refs an authority for push. Self-contained SHA-1 repositories only; malformed/ambiguous advertisements and metadata aliases refuse.

Both the legacy executor and the isolated native supervisor handle managed fetch. The native supervisor obtains read and delivery grants bound to the current Run and workspace generation, then sends the selected branch bundle to the workload for import. Managed fetch accepts only an observed default files ref backend/location: no declaration or one exact `extensions.refStorage=files`. Ambiguous/URI/reftable storage refuses before read credentials or local writes. Effective included/worktree configuration and ordinary resolved ref/log paths are rechecked before import and ref CAS.
