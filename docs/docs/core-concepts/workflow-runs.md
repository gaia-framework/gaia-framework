# GAIA Workspace Execution System

:::note Replicated routing
When GAIA has multiple API pods, the workspace runner socket remains local to its accepting pod.
Workspace tools use the distributed invocation router, which resolves the current owner generation
through Redis and keeps durable Run state in PostgreSQL. See
[Multi-Instance Backend](../deployment/multi-instance.md).

Distributed native Runs also place speculative streaming events in a shared Redis replay buffer
before publishing them. This preserves reconnect continuity when the worker and SSE client are on
different pods. Standalone Runs retain the in-memory replay adapter.
:::

## Overview

GAIA supports two distinct ways to automate and interact with environments:

1. **Workspace Executor**  
   - Backend Workspaces services manage GAIA-controlled sandboxes (e.g., containers, cloud jobs), with optional durable working files.
   - The `apps/workspace-executor` agent runs inside each sandbox and executes its commands.
   - Executes code, file operations, and automation tasks in isolated environments.
   - Each execution is tracked as a **Workspace Run**.

2. **Local Agent**  
   - A separate tool users install and run on their own machines or VMs.
   - Enables automation and AI-powered actions directly on the user’s device.
   - Sessions are managed independently from workspace runs.

---

## Key Concepts

### Workspace Run

- **Definition:**  
  A Workspace Run identifies a managed sandbox environment and its working files.
- **Lifecycle:**  
  - Created and tracked by backend Workspaces services.
  - Executes code, file operations, and automation tasks.
  - Compute and file cleanup follow the selected ephemeral or durable lifecycle.
  - Lifecycle changes use conditional database transitions. Terminal states are immutable, and
    terminal output is persisted atomically with the winning terminal status. Durable workspaces
    use `retained` between controlling Runs and `deleted` after explicit file deletion.
  - Runner authentication is rejected for terminal or expired Runs. Only the request that wins
    terminalization stops the workspace; duplicate completion is idempotent.
- **Isolation:**  
  Workspace Runs do **not** inherit the user's personal files, machine credentials, or ambient
  environment. For an explicit Git action, an active Run can receive one temporary credential for
  the user's primary linked GitHub integration. That credential is scoped by the linked OAuth
  account or GitHub App installation, exists only inside the isolated Run, and is not persisted in
  Run output or logs.

### Workspace Executor

Workspace tools bind each sandbox to its controlling AI Run. Multiple actions within that
Run reuse its files and working directory. Ephemeral workspaces cannot be reused by another
Run merely by passing their workspace ID; finish unused sandboxes with `workspace_run_finish`.
Opt-in [durable workspaces](durable-workspaces.md) stop compute when their controlling Run
ends, retain files until explicitly deleted, and support authorized attachment to a later
Run in the same conversation.

- **Role:**  
  Backend Workspaces services create, authorize, route and clean up Workspace Runs.
  The separate Workspace Executor app is the per-Run execution agent inside the sandbox.
- **Environment:**  
  - Runs in containers or cloud jobs.
  - Uses images like `gaia-workspace-executor:latest` for code execution.
  - Communicates with the GAIA backend via secure WebSocket connections.
- **Capabilities:**  
  - File operations (read, write, delete, move, list, tree, working-directory selection)
  - Shell command execution
  - Git operations (clone, config, commit, push)
  - GUI automation (mouse, keyboard, screenshots) in GUI-enabled sandboxes

The agent makes an outbound `/runner` WebSocket connection and scoped HTTP callbacks;
it has no persistent HTTP health server. `cd` changes the working directory for
subsequent actions in that Workspace Run. See the
[Workspace Executor README](https://github.com/gaia-framework/gaia-framework/tree/main/apps/workspace-executor)
for registered actions, runtime variables, image builds and deterministic integration checks.

### Local Agent

- **Role:**  
  The Local Agent is a user-installed tool for automating actions on personal devices (PCs, VMs).
- **Environment:**  
  - Runs on the user’s own machine.
  - Connects to GAIA via a secure session.
  - Only acts within the permissions and context of the local user.
- **Capabilities:**  
  - File operations
  - Shell command execution
  - Mouse and keyboard automation
  - Screenshots and system info

---

## How It Works

### Workspace Executor Flow

1. **Start a Workspace Run:**  
   - The backend creates a new ephemeral sandbox (container/job).
   - The Workspace Executor launches inside this sandbox.
   - The run is tracked in the GAIA system.

2. **Execute Actions:**  
   - The Workspace Executor receives commands via WebSocket.
   - Executes code, file, and automation tasks in the sandbox.
   - For Git clone or push, the executor presents its signed Run token to GAIA. The token subject,
     rather than the compatible `runId` request field, selects the persisted active Workspace Run.
   - Returns results to the backend.

   Intentional deliverables are written beneath `/workspace/artifacts` and published with
   `workspace_artifacts_publish`. The model uses relative paths such as
   `artifacts/completed-project.zip`; `/mnt/data` remains specific to the Python runtime.

3. **Finish and Cleanup:**  
   - Published artifacts are registered as durable Media before resources are removed.
   - The final Assistant Message receives canonical `{ type: "file", mediaId }` attachments.
   - Unpublished workspace files are destroyed with the sandbox.

## Publishing Artifacts

Workspace storage is private working state. GAIA never archives the complete workspace and never
lets the model choose a bucket, object key, or signed URL. The model explicitly publishes only the
user-facing deliverables it created:

```json
{
  "runId": "<workspace-run-id>",
  "artifacts": [
    { "path": "artifacts/project.zip", "displayName": "Completed project" }
  ]
}
```

Every path must remain beneath `artifacts/`. Directories, symbolic links, special files, duplicate
paths, traversal, and realpath escapes are rejected. Supported deliverables are ZIP, PDF, UTF-8
text, Markdown, JSON, CSV, DOCX, XLSX, PPTX, and the safe image, audio, and video formats described
in [Object Storage](./storage.md). Executables, active web content, malformed archives, encrypted
ZIP entries, decompression bombs, and macro-enabled Office files are rejected.

The executor streams each file to GAIA over its scoped Run authority. GAIA stages and hashes the
stream, validates the bytes, and registers it through the durable Media upload-intent lifecycle.
Only metadata and `mediaId` return to the model. Publication is idempotent by Workspace Run,
normalized path, and content hash. A failed publication leaves the Workspace active so the model
can correct or retry it; `workspace_run_finish` never guesses which files are deliverables.

By default, one Workspace Run may publish 20 files, 100 MB per file, and 250 MB total. Published
artifacts appear in the Media Library and remain available after sandbox deletion, backend restart,
or Run recovery. Their temporary download URLs can expire and be renewed by `mediaId` without
changing the Message or Workspace output.

### Local Agent Flow

1. **Install and Start Local Agent:**  
   - User installs the Local Agent tool on their device.
   - Starts a session and connects to GAIA.

2. **Execute Actions:**  
   - The Local Agent receives commands via WebSocket.
   - Executes tasks using the user’s own permissions and environment.
   - Returns results to the backend.

3. **Session Management:**  
   - Sessions are managed independently from workspace runs.
   - The user can disconnect or end the session at any time.

---

## Terminology Reference

| Term                | Meaning                                                                 |
|---------------------|-------------------------------------------------------------------------|
| **Workspace Run**   | A unit of work in a managed, ephemeral sandbox (container/job)          |
| **Workspaces services** | Backend lifecycle, authorization, routing and persistence for workspace runs |
| **Workspace Executor** | The execution agent running inside each managed sandbox                |
| **Local Agent**     | A user-installed tool for automating actions on personal devices        |
| **Sandbox**         | An isolated environment managed by GAIA (not a user’s device)           |

---

## Frequently Asked Questions

**Q: Is the Workspace Executor an AI agent?**  
**A:** No. The Workspace Executor is an infrastructure service for executing code and automation in sandboxes. AI agents (assistants, bots) are logical entities that use the executor to perform actions.

**Q: Can the Workspace Executor access my personal files or credentials?**  
**A:** It cannot access your personal machine or ambient credentials. An explicit Git clone or
push can receive a temporary credential for the primary GitHub integration linked to the Run
owner. The credential is used only by argument-safe Git execution inside that isolated Run.

**Q: What’s the difference between a Workspace Run and a Local Agent session?**  
**A:** Workspace Runs are managed by GAIA in sandboxes; Local Agent sessions run on your own device and use your permissions.

---

## Configuration Example

```yaml
workspace-executor:
  enabled: true
  provider: docker
  image: gaia-workspace-executor:latest
  guiImage: gaia-workspace-executor-gui:latest
  jwtSecret: "your-secret"
  callbackHttpUrl: http://host.docker.internal:3001/api/v1
  callbackWebSocketUrl: ws://host.docker.internal:3001/runner
  artifacts:
    maxFiles: 20
    maxFileBytes: 104857600
    maxTotalBytes: 262144000
    uploadTimeoutMs: 120000
    stagingRetentionMs: 86400000
```

`enabled: false` rejects workspace execution before any runtime side effect. Standalone installations can use local Docker. Distributed deployments require a durable
enrolled-machine default or a Kubernetes pool default. `jwtSecret` is required whenever workspace execution is enabled and must be
provided through secret-backed configuration rather than committed YAML.
`callbackHttpUrl` is the complete internal API root, including the deployed API base path. Artifact
publication requires configured object storage; text-only workspace actions do not.

---

## Best Practices

- Use **Workspace Executor** for ephemeral, secure, backend-managed automation.
- Use **Local Agent** for persistent, user-controlled automation on your own device.
- Keep sensitive files and manually supplied credentials outside Workspace Runs. Connect GitHub
  through GAIA instead of embedding credentials in repository URLs or action arguments.
- Put only intentional user deliverables beneath `artifacts/`; repositories, `.git`, caches,
  credentials, intermediate output, and temporary files must stay elsewhere in `/workspace`.

## Git Credential Boundary

Workspace Git operations accept only canonicalizable HTTPS repositories on `github.com`. GAIA
rejects SSH URLs, lookalike hosts, subdomains, embedded user information, custom ports, query
strings, fragments, encoded separators, and paths other than `<owner>/<repository>`. Accepted URLs
are normalized internally to `https://github.com/<owner>/<repository>.git`.

Credential selection preserves the user's primary GitHub integration:

- A primary GitHub App installation resolves its private, bound GitHub App user credential. GAIA
  verifies that the requested repository is visible through the selected installation and the
  initiating GitHub user, and requires effective write permission for push operations.
- A primary linked GitHub OAuth account uses its existing access token and expiry. OAuth scopes are
  the authority boundary; GAIA does not claim to narrow them dynamically.

GAIA validates the repository before loading or minting a credential. The Workspace Executor then
passes the repository, branch, and Git configuration values to Git as literal argument-array
entries rather than interpolating a shell command. Credential values and provider response bodies
are redacted from action errors and logs.

## Workspace Commit Identity And Provenance

For an agent-authored commit, stage the intended paths and call `workspace_git_commit`:

```json
{
  "runId": "<workspace-run-id>",
  "repoUrl": "https://github.com/owner/repository.git",
  "cwd": "repo",
  "message": "Implement the requested change"
}
```

The tool resolves the configured GitHub App bot account and the initiating GitHub user from GitHub,
then records the App bot as author and committer. It appends the human's authoritative noreply
identity as `Co-authored-by`, the owning native Run as `GAIA-Run-Id`, and, when the Workspace has a
Conversation, its frontend link as `GAIA-Run-URL`.

The Run ID is always required. Commit messages cannot supply their own identity or GAIA trailers.
`workspace_git_config` accepts only `core.autocrlf`, `core.eol`, `pull.rebase`, `merge.ff`, and
`init.defaultBranch`; it cannot configure users, credentials, hooks, aliases, signing, SSH commands,
or URL rewriting.

Before push, GAIA reloads the human's current write authority, compares the requested repository
with the Workspace remote, and validates up to 100 outgoing commits. A mismatched author,
committer, co-author, Run ID, or Run URL returns `workspace_git_commit_policy_violation` before a
push token is requested. GAIA does not rewrite history automatically.

App-shaped author metadata provides accurate GitHub account attribution, human co-authorship, and
durable GAIA provenance. It is not a claim that the commit is cryptographically signed or marked
**Verified** by GitHub. Verified App publication is a separate future signing/API workflow.

GitHub uses the configured GitHub App badge for the bot author and may display the initiating
human's avatar alongside it because of the `Co-authored-by` trailer. The visual presence of both
identities is expected and does not mean that GAIA pushed with installation-wide authority.

Direct file writes through `upload_file_to_repo` use the same App author, human co-author, and Run
provenance rules. Unlike a Workspace commit, the GitHub Contents API creates the commit directly,
but repository authority still comes from the initiating human's selected GitHub credential.

Workspace Runs always act as their persisted human Run owner, including user-created schedules,
approval continuations, and recovery after restart. They never fall back to an installation token
when the user's GitHub authorization is missing, expired, or revoked. Installation authority is
reserved for explicit service-owned workflows such as Code Review and webhook processing.
