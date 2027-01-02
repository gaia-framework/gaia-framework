---
sidebar_position: 2
slug: /using-gaia/gaia-code-server
title: Server configuration
---

# Configure a GAIA Code server

Follow [the first task walkthrough](./overview.md) for client installation. This reference covers repository grants, access, execution and recovery. Use a combined host or distribute processes with one active Code owner. Keep the service private. For checkout and review controls, see [workspace operations](./workspace.md). For paired clients, see [speech and voice](./speech.md) and [Chrome access](./chrome.md).

## Enable chat and session links

Accounts with Code access to a repository can start an unbound chat. To allow a user to chat before their first repository is registered, add their exact GAIA user ID to `chatUsers`. Set `webOrigin` to the public HTTPS origin of your own Code workbench. These are optional top-level fields in the existing Code configuration.

```json
{
  "chatUsers": ["<GAIA user ID>"],
  "webOrigin": "https://code.example.org"
}
```

Keep the other required fields, including `targets` (an empty array is valid). Normal identity, pairing and model checks still apply. A chat grant alone cannot read files. The origin must have no credentials, path, query or fragment. It provides a web fallback for [session links](./overview.md#open-the-same-session-in-another-client). The browser pairing allowlist is configured separately.

Clients should check `GET /api/v1/code/capabilities` for `repositoryOptional`. Create a text session with `POST /api/v1/code/sessions` and `{ "requestId": "start-1", "prompt": "Plan a change", "chatOnly": true }`. While `chatOnly` is true, treat `suggestedTargetId` as a hint. After the user chooses an approved repository, send a new request ID, current version, prompt and `targetId` to `POST /api/v1/code/sessions/{id}/turns`. This is a one-time attachment. Ordinary follow-ups omit the target. Use new request IDs for new operations and reuse the original one only when retrying an unchanged request.

## Enable a managed checkout

For **Managed Docker**, choose [GitHub imports](#enable-github-imports) for self-service setup, a server checkout for a fixed list, or both. To provide a fixed checkout, clone the repository on the server, maintain its approved base branches and add a target with an absolute `source` and the permitted GAIA user IDs. Assign the same `repositoryGroup` to entries that should work together.

The Code host makes a private, single-branch Git clone from that source for the task. It runs commands and checks in temporary Docker containers. The separate Workspace Executor service is not required for this workflow. A Local Agent folder grant does not upload a PC folder to Docker. For repositories that should stay on the PC, [register them through the agent](#approve-a-folder-of-repositories).

1. Use a combined GAIA backend with normal human sign-in and a configured coding model. The host needs Git and Docker. Keep the backend under an independent OS account with access to only the approved source, private data directory and test destination. Protect that directory like the repository. It contains source, prompts, diffs, terminal command receipts and logs.
2. Put the following JSON outside the checkout, readable by the service and writable only by a trusted administrator. Replace every example path, the user ID, model and image digest. Preload a Linux image containing Node and sh. Interactive shells also need util-linux script and sleep. Pulls are disabled during a job.
3. Start the backend with `GAIA_PROCESS_ROLE=combined` and `GAIA_CODE_CONFIG` set to that file's absolute path. Set `VITE_GAIA_CODE_PREVIEW=true` on the Assistant web client. With no backend file the Code router and tool are absent. The UI flag alone grants no access.

```json
{
  "enabled": true,
  "directory": "/var/lib/gaia-code",
  "model": "openai/gpt-6-luna",
  "models": ["openai/gpt-6.3-astra"],
  "image": "registry.example.org/checks@sha256:<64 lowercase hex digits>",
  "targets": [{
    "id": "project",
    "name": "Project",
    "source": "/srv/approved/project",
    "branch": "develop",
    "users": ["<GAIA user ID>"],
    "test": "node --test",
    "interactive": true,
    "shell": true
  }]
}
```

The required `model` is the default. The optional `models` array lists additional allowed GAIA model IDs. Configure those models and credentials on the backend. A task starts on the selected model. With `turnModels` enabled in the capability response, choose a different model in the composer before sending a follow-up or queuing one. The active turn keeps its own model. Omitting `model` uses the current model and older replies retain their attribution. Only configured models are allowed. The host checks queued choices again before dispatch. Removing a task’s current model can make it inaccessible.

Use trusted local repositories containing only data authorized for the selected model. A clone includes committed history. Local uncommitted edits are excluded. File access filters common credential names, symlinks and submodules. It cannot detect arbitrary secrets. Repository content and test output may be transmitted to the configured model. Use a test repository free of secrets. Changing a grant, model or runtime invalidates access to sessions created with the previous policy. Removing a grant blocks subsequent requests. Stop in-flight work before maintenance.

The editor and command APIs require both `interactive` and a paired Code client. With `shell` off the command runner accepts a single command in a fresh copy. With both options enabled, the dedicated clients can attach to a renewable PTY and reconnect using the same credential. It runs in an isolated copy of the review snapshot. Shell writes disappear on exit. Save lasting changes in the editor. The shell has no network, no host mounts and no repository credentials. Checks also run in disposable containers. Provide dependencies in the image. The runner streams Git blobs into an isolated tmpfs and starts the command only after Git finishes successfully. Set `GAIA_CODE_CHECKOUT_MIB` on the executing backend or Local Agent to configure space for files and outputs per container (default 1,024 MiB, integer range 16 to 1,048,576). The container memory limit adds 384 MiB to that value. Budget for concurrency, file metadata, dependency caches and Docker's available memory before increasing it. Transfer time, Git command output and execution time are bounded separately. Text edits are limited to 256 KiB per file. Reviews cap at 100 paths and 60,000 diff characters.

### Enable GitHub imports

Add a `managedRepositories` entry to the Code configuration above for each GAIA user who can import. Use the GAIA account ID for `owner` and GitHub account or organization names for `githubOwners`. Keep the existing runtime settings. You can set `targets` to `[]` when all sources are imported.

```json
{
  "managedRepositories": [
    {
      "owner": "<GAIA user ID>",
      "repositoryGroup": "calendar",
      "githubOwners": ["example"],
      "limit": 25,
      "test": "node --test",
      "github": { "access": "read", "paired": true }
    }
  ]
}
```

- Give each user exactly one policy. Use a group of 1–64 lowercase letters, digits, underscores or hyphens starting with a letter or digit. The group controls which approved targets a task can use together. Imports are private to the importing user.
- Omitting `githubOwners` permits all owners available through the connection. An empty list permits none. The per-user limit defaults to 25 imports and can range from 1 to 128.
- Only set `test` if the same command is appropriate for every imported repository. Preload dependencies in the configured image. Omit it to run without automatic workspace checks. [GitHub publication](#optional-github-publication) has separate permissions. The example grants no push or merge rights.
- Allow outbound HTTPS from the Code host to GitHub for metadata and Git downloads. Protect the server directory and budget space for history, task checkouts and two copies during refresh. There is no cutoff based on GitHub’s reported repository size. A refresh can borrow objects from the previous snapshot while cloning. It becomes independent before replacing the old snapshot. Size storage for the actual Git history and expanded files. For checks, set `GAIA_CODE_CHECKOUT_MIB` on the machine running Docker to fit the checkout, build products and dependencies. This temporary filesystem defaults to 1,024 MiB. Increasing it also raises the container memory budget.
- After changing the policy, pair the client again if prompted. An enabled user can start with Chat and [import a repository](./workspace.md#import-a-github-repository) without a preconfigured source. No token, Git URL or local directory is supplied by the client.

The Code host stores a bare copy of branch history under its private data directory. Each task gets its own checkout. An import or refresh requires the user's current GAIA GitHub connection and checks the repository ID against GitHub. Disconnecting the integration prevents future fetches through that connection. It does **not** revoke an existing server copy. Remove imports before retiring access. Include retained task data and backups in your normal retention policy.

For custom clients, check `managedRepositories` in Code capabilities. Use `GET /api/v1/code/github/repositories?q=calendar&page=1` for the imported list and a page of up to 25 available sources. Follow `hasMore`. Send `{ "action": "import", "repository": "example/calendar", "repositoryId": "123" }` to `POST /api/v1/code/github/repositories` using the selected result. For `refresh` or `remove`, send the action with the displayed `targetId` and `revision`. Reload capabilities and the catalog after success. On a conflict, check for active work and reload before asking the user to confirm again.

## Administer a local repository

An administrator with direct access to the backend machine can grant a small, reviewed repository in the JSON file. Run from the framework root, substitute the actual user ID and keep the command in one argument.

```sh
node apps/code-frontend/tools/repository.ts grant /private/code.json demo /srv/approved/demo develop USER_ID 'node --test'
node apps/code-frontend/tools/repository.ts list /private/code.json all
node apps/code-frontend/tools/repository.ts revoke /private/code.json demo
```

Grant creates an interactive target with a shell and no push destination. It checks the selected branch, an approximate snapshot size and common restricted paths. It cannot prove future commits or the repo history contain no secrets. Review the branch yourself. Do not run concurrent config writers. Stop active jobs before revoking a target. Existing data is retained. This command administers a backend-local copy. Pairing a client does not allow that client to grant its desktop filesystem.

## Try the workflow

In Assistant open **Code** or **New coding task** in a saved chat. Select the repository and submit a task. Only the submitted prompt goes into the separate coding conversation. The model can list files, read, edit, review and run the configured check. Human-only actions use a separate API. Close the panel to continue chatting. Reopen it to inspect progress. One queued follow-up can start automatically after the current turn reaches review. Stopping cancels the active attempt and drops the queued follow-up. After a backend crash, uncertain jobs are blocked for inspection.

### Recovering a retained checkout

A paired interactive client can use **Inspect retained changes** after an interrupted run when the host already recorded a base commit. This takes a snapshot without replaying commands, messages, queued follow-ups or Git actions. Read the diff, then choose **Verify retained checkout**. The host checks the saved revision and branch again. The new review carries no passing evidence until you rerun checks. A missing base, conflicting branch, uncertain publication or hosted Git destination may require manual review on the host. This single-host flow does not elect a new writer across multiple replicas.

Build the separate image from the framework root.

```sh
docker build -f apps/code-frontend/Dockerfile -t gaia-code-web:local .
docker run --rm -p 127.0.0.1:24566:8080 -e CODE_API_ORIGIN=http://host.docker.internal:3001 gaia-code-web:local
```

Use a backend address reachable from the container. The web proxy exposes only the Code API and strips cookies. In Assistant web choose **Code → Devices → Pair GAIA Code**, enter the one-time code in the separate app within two minutes and select the task. A new code replaces the previous unused one. The one-hour access token uses session storage in the web app. Disconnect revokes the credential. A paired client can access all Code sessions within its user's repository grants. It cannot pair other devices or read ordinary Assistant chat history with that token. Treat pairing codes as secrets.

An optional `VITE_GAIA_CODE_ORIGIN` on Assistant web enables **Open in GAIA Code**. Use the HTTPS origin of the separate app or an HTTP loopback origin during development. Only the task ID travels in the link. A new tab may require pairing. No task is created by following a link.

Code projects organize session IDs per owner. They are separate from personal projects and confer no repository access. A task can be pinned and belong to a project. Recents includes unassigned tasks. Archiving a finished task hides the current version in Code. Restoring it or receiving new activity brings it back. Removing a project retains its tasks and checkouts.

In Changes compare the branch, most recent agent turn, committed work, all uncommitted work, staged or unstaged changes. Older sessions may lack a turn snapshot. Use the file navigator to jump to a patch, or open a file in the editor. Stage and unstage by file in the respective comparison views. Resolve partial staging before committing. Filters affect the display only. Side chat asks a separate question about the checkout and cannot make changes. New model calls may incur charges.

Review the diff, edit a file, rerun checks and verify the changes in Assistant. Restoring a checkpoint replaces the checkout and clears current checks. Recheck before committing. Commit creates a local branch commit. For local integration tests only, an administrator may add `publish` to a managed target with the absolute path to an empty, trusted local bare repository without hooks. Push requires its own explicit action and an exact commit match. The destination uses the [task branch](./workspace.md#name-the-task-branch). Never use an untrusted Git target.

## Approved routines

Add an optional `routines` array to the Code configuration. Each entry binds a task to an approved target. Use a dedicated test repository first. The following example uses the `project` target above.

```json
{
  "routines": [
    { "id": "verify", "name": "Run project checks", "targetId": "project", "kind": "checks" },
    { "id": "review", "name": "Review the test plan", "targetId": "project", "kind": "review", "prompt": "Inspect the test plan and report missing coverage." },
    { "id": "maintain", "name": "Update the guide", "targetId": "project", "kind": "maintenance", "prompt": "Update the setup guide for the current scripts. Edit only the guide." }
  ]
}
```

In **Code → Routines**, review the repository, host, branch and prompt. **Run once** creates a fresh checkout. Checks run the configured test command without model inference. A review gives the model read-only tools. Maintenance permits edits within the normal repository policy. The prompt describes the intended changes and does not enforce per-file permissions. Both model modes accept an optional approved `model` and incur normal inference costs. All three modes run verification. Open the saved task to review evidence and approve Git actions separately.

**Recent runs** shows up to five sessions started from the selected routine revision, newest first. Select a row to reopen its existing review. Reopening rechecks access and never starts another run. A change to the definition, target or executor image starts a new history. Older sessions remain available from the task list while their access grants are valid.

In Assistant, select **Schedule recurring runs** to approve 1–30 runs at an interval of 60–10,080 minutes. The first run is due after one interval. Only one schedule per user and routine may exist. Cancel future runs by schedule ID. Stop any active run separately. Paired clients can see the next run and start one-off tasks. They cannot schedule or cancel future runs.

The combined backend scans every 30 seconds. Each scan handles up to 20 due schedules in order, continuing through those already due before retrying temporary account lookup failures. Custom hosts call the function returned by `await enableCodeSessions(builder, file)` with the HTTP server after `builder.start()`. The worker revalidates the account, authority, repository and routine revision at dispatch. A change invalidates future dispatch. Each due slot is consumed before launch. Overlap or interruption can skip a slot. Missed intervals are never replayed in bulk. Review the session history before resubmitting work. Monitor disk usage because retained checkouts and evidence accumulate.

### Watchers and Workflows

Set `statusTools` to `true` in the same file and restart the combined host to register the optional `get_code_task_status` and `get_code_routine_status` observations. This makes the tool available through ordinary GAIA tool discovery and authorization. Keep the setting off if personal tools should never see task status. Project contexts are excluded. The task observation requires an exact owned Code task ID and current access. It returns only state, version and the saved check outcome. Saved evidence may become outdated if the worktree changes.

In the Assistant web app, open **Code → Routines → Alerts and workflows**, or open a task with a published GitHub commit. The available actions depend on the enabled services.

- **Enable alert** checks every five minutes and notifies once. It can match the first check. It reuses an existing active notification for the same condition when one is found. Manage alerts in Watchers.
- **Create workflow draft** saves an editable status check with a condition and a private notification step. Review the draft in Workflows before publishing and running it. Neither button grants repository access.
- For routines the condition is a failed or blocked latest run or failed saved checks. This is a sampled view. A newer successful run can replace a failed run between polls. For a complete audit use task records. Each task also has its own completion notification.
- For hosted CI the condition is a reported failure on the exact pushed commit. A different publication requires a new alert. Pending and missing results are inconclusive.

The routine tool takes `routineId` and `revision` from `GET /code/routines`. It returns `state`, `savedChecks`, `scheduled` and `needsAttention`. Before the first run the state is `never`. A changed definition fails closed. Both tools check the account, role and current grants at observation time. A background observation has no interactive session or fresh approval. Leave `statusTools` disabled when policy requires a fresh sign-in for every read.

Use this source in a personal Watcher with a comparison on `savedChecks` equal to `failed`, or bind the same registered function in a native Workflow tool node.

```json
{
  "kind": "tool",
  "function": "get_code_task_status",
  "arguments": { "sessionId": "<task ID>", "publishedSha": "" }
}
```

For GitHub triage supply the exact published 40-character commit SHA and compare `hostedChecks`. A changed head requires a new observation. Neither observation can start a task, inspect source text or authorize publication. Watchers and Workflows must be enabled separately. Their own scheduling and notification policies apply.

## Optional GitHub publication

GitHub publication is off by default. Choose one approved GitHub.com repository and a target with exactly one GAIA owner in `users`. Set the target’s `branch` to the existing GitHub base branch. Verify the source and remote tips match before starting. Review the repository’s workflows, branch rules and who can see the changes. Pushing a branch or changing a PR can start CI and notifications.

**Managed Docker.** Configure a [managed checkout](#enable-a-managed-checkout) with a test and omit the local test destination `publish`. Add the `github` object below to that target.

**Local Agent.** Create a [device grant](#work-on-a-repository-through-a-paired-local-agent) with `--github-repository example/project` as well as a check and pinned image. Link it to the registered device. Add the same `github` object to the **backend target** created by `link`, alongside `local`. The helper does not supply GitHub credentials. The device compares the requested destination with the exact `owner/repo` in its own grant before exporting a commit. Keep spelling and case identical on both sides. The local test destination `publish` is unavailable on this host.

### Choose the policy and credentials

For local commits in response to a direct chat request, set `"allowChatCommit": true` **on the target**, alongside `branch` and `users`. This optional grant works on either host without GitHub. It permits the model to commit a checked change in the task checkout. It grants no push, pull request or merge access.

If an interactive task can edit files but lacks permission to commit from chat, the tool reports the denial and leaves the edits available for review. Review and commit them before asking GAIA to integrate a newer base. A read-only GitHub connection alone does not grant chat commit permission.

For hosted publication, set the following switches **inside** the target’s `github` object. Choose exactly one credential source. Use `account: true` for the owner’s GAIA GitHub connection, `app` for a pinned installation or `credential` for a server credential. The example below uses a pinned installation and permits manual publication through a ready PR from a paired workbench. Chat publication and merging stay off.

| Setting | Default | What enabling it permits |
| --- | --- | --- |
| `paired` | `false` | Paired Code clients for this owner can approve hosted actions on this target. Without it, hosted approvals require the authenticated Assistant account. |
| `allowChatPush` | `false` | The agent can commit and push the task branch. Includes commit-only requests. Does not permit creating a PR. |
| `allowChatDraft` | `false` | The agent can commit, push and open a draft PR. Includes commit-only and push-only requests. |
| `allowChatReady` | `false` | The coding agent can mark this task’s draft ready in response to a direct message. |
| `allowChatMerge` | `false` | The coding agent can merge an already ready PR on a separate direct request. Requires `allowMerge` and all merge checks. |
| `allowMerge` | `false` | An authorized human can separately request a [direct merge](#git-publication-safeguards) after satisfying the additional checks. Paired clients need both flags. |

Grant only the highest step you need on each target. For example, `github.allowChatDraft` includes the two earlier steps, so you can omit `allowChatCommit` and `github.allowChatPush`. A paired client needs `github.paired` to use those GitHub permissions. A separate target-level `allowChatCommit` still permits a local commit. Ready and merge permissions remain independent. See [the repository actions](#allow-one-chat-to-work-across-repositories) for the exact tool inputs and review requirements.

For a GitHub App installation, configure an approved GAIA profile and install the app on the selected repository. Pin the numeric installation and repository IDs as decimal strings.

```json
{
  "github": {
    "repository": "example/project",
    "paired": true,
    "allowMerge": false,
    "app": {
      "appProfile": "interactive",
      "installationId": "123456",
      "repositoryId": "456789"
    }
  }
}
```

`interactive` uses the existing `integrations.github.app` configuration. A dedicated profile under `integrations.github.appProfiles` can limit the installation itself. Keep the private key on the server. Grant only repository contents and pull requests read/write, checks and commit statuses read, and the implicit metadata read permission. Code never requests administration or workflow write privileges. Changes to workflow files can therefore be rejected. Keep branch protections enabled.

| Operation | Installation token permissions on the pinned repository |
| --- | --- |
| Approved push | Contents write |
| Create draft or mark ready for review | Contents read, pull requests write |
| Read hosted checks | Contents, checks and statuses read |
| Inspect a linked draft in chat | Contents and pull requests read |
| Direct merge after a separate hosted checks read | Contents write, pull requests read |
| Reconcile an uncertain result | Contents read, plus pull requests read for PR actions |

The server obtains a short-lived installation token for each operation. It confirms the repository ID, name and availability before using the reviewed refs. Unavailable profiles, changed destinations and expired credentials stop the operation. There is no fallback to a broader credential. Changing a grant invalidates previously bound tasks.

For a separately managed token, use this alternative.

```json
{
  "github": {
    "repository": "example/project",
    "paired": true,
    "allowMerge": false,
    "credential": "GAIA_CODE_GITHUB_PROJECT"
  }
}
```

Set the named environment variable on the backend with an expiring repository-scoped token covering the operations in the table. Use a name starting with `GAIA_CODE_GITHUB_` followed by uppercase letters, digits or underscores. Keep the token out of JSON, checkouts, Local Agent settings, logs, chat and clients. A static token retains its assigned permissions across operations. Prefer a GitHub App for short-lived, operation-specific authorization.

Restart the affected processes after changing configuration. Start a fresh task because changing a grant can invalidate existing sessions. Git approvals require [recent authentication](#production-access-policy). Follow [the publication steps](./workspace.md#commit-and-publish-a-task-branch). A coding agent cannot change the grant or authorize itself.

### Use the owner's GitHub connection

For one GAIA user, connect GitHub once in Assistant at `/integrations/github`. Each eligible target still needs an exact destination and an operator-defined limit. A Local Agent must approve the same export destination locally. An existing clone, a folder grant and a paired device alone do not enable export.

Add this fragment to an approved target with exactly one owner in `users`. It allows contribution from a paired client while keeping chat publication off.

```json
{
  "github": {
    "repository": "example/calendar",
    "account": true,
    "access": "contribute",
    "paired": true
  }
}
```

Open **GAIA Code access** under the GitHub integration. Choose **Default for approved repositories**, set optional overrides and select **Save Code access**. The initial owner preference is **Read only**. An override applies to the exact repository across its hosts. Each target retains its own limit.

| Access | Scope |
| --- | --- |
| `read` | Read available GitHub state for approved task revisions. No hosted writes. |
| `contribute` | Permit eligible pushes and pull request updates. Direct merge stays off. |
| `maintain` | Permit separately enabled merges, tags, releases and deployment reviews. |

Repository overrides use a case-insensitive `owner/repo` name across all hosts. A disconnected Local Agent may temporarily disappear from the list. Saving settings while it is offline preserves narrower overrides and caps any wider override at the new default. Reconnect the agent to review or change its override.

Effective access is the lower of the owner’s selection and the target’s ceiling. If `github.access` is omitted, the ceiling is `contribute` or `maintain` when `allowMerge` is enabled. GitHub permissions, task access, chat switches and branch rules still apply. An owner setting cannot authorize an unapproved repository. Local commits use separate workspace permissions.

The Assistant account can read and update `/api/v1/code/github/preferences`. For a POST, send the current `version`, default `level` and `repositories` map keyed by `owner/repo`. Refresh on a conflict. Paired Code tokens cannot change these preferences. A client should open the same Assistant origin without credentials in the URL. Changing policy can invalidate active work or require pairing again.

Native clients open `/integrations/github` on the paired server. If Assistant has its own origin, route that path to the trusted Assistant UI or open the GitHub integration directly in Assistant. For the separate web workbench, configure the [Assistant origin](#access-and-reconnection) at build time. Keep tokens and pairing codes out of redirects.

## Task API and progress

### Select workspace permissions and repositories

Read the selected target from `GET /api/v1/code/capabilities`. Send only offered options on `POST /api/v1/code/sessions`. Re-read capabilities after changing host or account.

| Target capability | Create field | Semantics |
| --- | --- | --- |
| `baseBranches` | `baseBranch` | Omit to use `branch`. Use the live list below to choose another approved branch. |
| `relatedTargetIds` | `additionalTargetIds` | Omit for the eligible group, send `[]` for the primary repository only, or send up to 15 distinct approved target IDs. |
| `accessModes` | `accessMode` | Omit for `workspace`. Choose `read` for inspection or `full` only with explicit informed consent. |

#### Offer starting branches

An interactive Managed Docker target can add `"baseBranches": ["develop", "release/calendar"]` to its configuration. For a repository where every suitable local branch may be read, use `"baseBranches": ["*"]` instead. Omitting the setting keeps the configured base only. Keep a named list for repositories with branches intended for different audiences.

For a Local Agent, approve folder registration and enable **Use other local branches** on Windows or **Offer other local branches for this connection** on macOS. The CLI equivalent is `--allow-code-branches` on the Code-only connection with `--require-code-only` and `--register-code-folders`. The choice applies to the repositories on this connection. Disconnect to revoke it. The switch does not authorize access outside those repositories or grant GitHub permissions.

A paired client can read `GET /api/v1/code/targets/{targetId}/branches`. The response includes `defaultBranch`, `branches` (up to 500, default first) and `truncated`. Discovery reads the host's `refs/heads/` without fetching, listing tags or switching branches. For a different local base, include the same `baseBranch` in the repository status query and session creation. Pass the resulting base commit as `expectedBase` so the server can detect a move before checkout. Clients should refresh when the repository changes and fall back to configured choices if discovery is unavailable.

`read` permits questions, reads and inspection. It rejects file changes, commands, debugging, browser control and publishing. Omit delegation, agent edits and active permission overrides. A GAIA review note remains possible when the account can review. `workspace` uses the ordinary host and tool grants. These modes and the selected base and additional targets also apply to a new voice task. Start full-access tasks through the paired text composer.

**Full access can expose credentials.** The paired target must be interactive and explicitly allow `allowFullAccess: true`. The `workspace_command` tool on Managed Docker runs through the configured container runner. On a Local Agent it runs as the agent’s OS user, starting in the task worktree. Commands may reach unrelated files, network services or existing Git credentials outside GAIA’s publishing rules. Only use this on an isolated, trusted account. Do not enable it for routine repository access.

For a local target, start a temporary Code-only agent with `--allow-code-system-access`, a dedicated `--code-config` and `--require-code-only`. Keep `--deny-gui`. The agent rejects `--deny-shell` and `LOCAL_AGENT_DENY_SHELL=true` for this connection. For automatic folder registration the trusted `folderDevices` entry must also permit full access. The agent returns a per-process lease at checkout creation. Subsequent signed requests bind the grant, revision, task, operation and lease and enforce nonce and expiry checks. The CLI disables automatic reconnection for this mode. Restarting the agent invalidates that lease. A saved ordinary connection cannot resume full access to that task.

### Task branches and review actions

When `capabilities.customBranches` is true, clients can supply `branchName` on `POST /code/sessions` or under `newTask` for a new voice session. Omit it for `gaia/<session ID>`. The selected branch is returned as `session.branch`. Keep the Local Agent’s confirmed `expectedBase` separate from the chosen branch name. See [naming rules](./workspace.md#name-the-task-branch). Follow-ups use the existing checkout.

If the user requests a name in the first task message, the agent can use [`repository_branch`](#allow-one-chat-to-work-across-repositories) before editing to replace the automatic name. A branch chosen in the composer takes precedence. Naming the branch grants no permission to commit, push or open a PR.

The global `actions` list can include operations for other targets. For a paired GitHub task, intersect it with the current review’s `githubActions` and check the publication state. A missing or empty session grant offers no hosted writes. For each explicit confirmation, send `POST /code/sessions/{id}/actions` with `action`, a unique `requestId`, the current session `version` and `revision` from the saved review. Check the returned session before offering the next operation.

| Action | Additional input | Expected result |
| --- | --- | --- |
| `commit` | `body` with the commit message, up to 500 characters | `commitSha` and `commitRevision` matching the reviewed tree |
| `push` | None | `pushed` equals `commitSha` |
| `draft` | `body` with a single-line title, up to 200 characters | `pullRequest` points to the verified draft |
| `ready` | None | `pullRequestReady` is true |
| `merge` | `body` with the exact task branch entered by the user | `mergedSha` identifies the verified merge commit |

The server rechecks authorization, version, revision and checks. Do not infer a successful publication from a completed agent turn or retry an uncertain mutation automatically.

### GitHub tools in task chat

Both hosts use the backend GitHub API client. The checkout and model need no GitHub credential or CLI. For a [direct follow-up](./workspace.md#ask-about-github-in-chat) on a published task, the main model can select these actions on `code_workspace` in the user’s language.

| Tool action | Result |
| --- | --- |
| `github_status` | Pushed SHA, combined GitHub status, counts by outcome and a truncation flag. No pull request is required. |
| `github_review` | Linked PR number and draft state after verifying the repository, refs and commits. |
| `github_ready` | Requests review on the task’s existing draft when `allowChatReady` is enabled. |
| `github_merge` | Merges the task’s ready PR when both merge switches are enabled and [merge safeguards](#git-publication-safeguards) pass. |

For example, set the following properties inside the target’s existing `github` object to allow paired clients to request review while keeping merges disabled. Keep the repository and credential configuration.

```json
{
  "paired": true,
  "allowChatReady": true,
  "allowMerge": false,
  "allowChatMerge": false
}
```

**Delegating publication gives the model real write access.** It can misinterpret a request or be influenced by untrusted content. Keep all chat publication permissions off for repositories where a person must review each operation. Retain branch protection, required checks and independent reviews. For chat merges on a trusted target, enable both `allowMerge` and `allowChatMerge`. A paired device also needs `paired`. Changing policy can invalidate an existing session. Start a new task after reconfiguration.

A direct composer sends the task version and `githubHead`, the exact pushed commit shown to the user, on `POST /code/sessions/{id}/turns`. The head identifies a revision and grants no permissions. Omit it for voice, queues, side chats, routines and generated handoffs. The server binds at most one action to the existing PR and reviewed checkout. A model cannot supply an arbitrary repository, PR, branch or token. A status-only turn preserves the previous diff and checks when the checkout stays unchanged.

The ready and merge tools return pending requests. After the model finishes, the server revalidates the user, client, repository policy, reviewed tree, workspace tests and remote state. Only the verified result should be displayed as success. An interrupted external write uses the same [recovery process](#recovering-interrupted-publication) as manual publication. A single turn cannot both mark a draft ready and merge it.

### Synchronize an unpublished checkout

The `git_sync` action requires a writable, paired interactive task. Use a clean checkout with no staged files, push, linked pull request or pending publication. Leave `path` and `revision` empty. The model supplies JSON in `content`. The server selects the approved repository and starting branch. Requests cannot specify a GitHub URL, credentials or another remote.

| Request | Behavior |
| --- | --- |
| `{"operation":"fetch"}` | Inspect the approved host branch. A result of `current` refers only to that host. |
| `{"operation":"fetch","checkGithub":true}` | Compare the host tip with GitHub. A `source-mismatch` means they differ and gives no indication which is newer. |
| `{"operation":"fetch","source":"github"}` | Fetch the selected branch directly from GitHub without moving the task branch. |
| `{"operation":"pull","source":"github"}` | Preview a fast-forward to the GitHub tip. |
| `{"operation":"rebase","source":"github"}` | Preview replaying the task’s own commits on the GitHub tip. |

GitHub reads require `github.paired` and read access to repository contents. Direct updates require a linked checkout. The server fetches the approved branch in a temporary bare repository and verifies the commit. For Local Agent, the device grant must name the matching `githubRepository` and configure a check. GitHub credentials stay on the server. Neither host needs to advance its own starting branch first.

Update the server and Local Agent together. A signed command authorizes one incremental Git pack for the approved task. The agent exchanges binary ranges directly with its configured API. The paired command database receives transfer metadata only. There is no fixed total pack size. Mixed versions cannot exchange these packs. Upgrade both ends before a pull or a reviewed push. The agent refuses older requests to put Git data in a command reply.

- Route `GET` and `PUT` on `/api/v1/code/git-transfer/{id}` to the active Code owner over HTTPS. Plain HTTP works only on loopback. Preserve range and signature headers, allow 512 KiB request bodies and disable caching, redirects and response transformations. The agent opens the connection. It needs no inbound port or GitHub credentials.
- Up to four ranges transfer concurrently. An interrupted range retries independently. If retries are exhausted or the device connection drops, reconnect and preview again promptly on the same agent. The running agent keeps up to four partial downloads for five minutes, allowing time to reauthorize and rebuild large packs. A retry resumes completed windows only if the server, task, grant, source and pack digest still match. Restarting the agent drops that temporary state. A failed transfer cannot advance the task branch.
- The receiver verifies the complete SHA-256 digest and Git object integrity before using the pack. Local Agent also checks the checkout and ancestry. Only exact, tracked, regular `.env.example` templates can follow the approved upstream unchanged. Other protected paths stay blocked. Templates remain outside normal file tools and checks. Before applying an upstream template change, the agent checks the existing file against its tracked Git blob even when Git reports a clean worktree. Use a checkout without Git replacement refs so the agent and the user see the same commits.
- Both hosts check the approved GitHub branch and current checkout before using an existing commit. A task that is already current needs no pack. Managed Docker negotiates against the task base and reuses compressed Git objects where the filesystem permits.
- For Local Agent, the server compares the task base and approved tip on GitHub, then requests an incremental pack using Git protocol v2. Only the commit IDs are advertised for negotiation. No checkout files or unpublished task commits are uploaded by a pull. If GitHub cannot provide a comparison, the server can fetch the branch into private temporary storage and verify ancestry with Git. The agent checks the pack against its own base before changing the task.
- The server can reuse an exact pack or private branch history for the same owner and grant. Each reuse requires fresh GitHub authorization and branch verification. The idle cache holds at most four sources totaling 2 GiB for up to five minutes. Larger transfers still work and are discarded after use. Use a private temporary volume for each host. After an abrupt shutdown the next transfer on that host reclaims marked temporary Git directories whose owning processes have exited. An uncertain or reused process ID prevents removal.
- Allow disk space for the pack and Git objects on each machine. Transfer operations have a 30-minute deadline. GitHub limits, available resources, review limits and task deadlines still apply. File reads and review replies use separate bounded messages.

To apply, repeat the preview with the same operation and source, add `"apply":true` and set `expectedBase` to the full commit ID returned in `source`. The server checks the GitHub tip again before applying. On `source-changed`, start another preview. If the GitHub history no longer contains the starting commit, stop and inspect the branch. Never fall back silently to a stale host copy.

Omitting `source` uses the host branch. A local merge is available only for tasks without GitHub publication. Both hosts verify a linear chain of up to 256 task commits before publishing. A merge commit already on the approved base is fine. A new merge commit in the task’s own history blocks publication.

Resolve conflicts with the user before applying.

- Managed workspaces use `choices` entries with `id` and `side` of `target` or `task`. Preview again with `expectedBase` and all choices so far to see conflicts in later commits.
- Local Agent uses `resolutions` entries with `path` and `take` of `base` or `task`. If a later commit conflicts on the same path, the rebase stops for manual review. The agent also stops before replacing ignored files in the task worktree.

If the branch moves, preview again. Rerun checks on the new revision.

### Inspect issues and import a pull request

For a configured GitHub repository, `github_list` accepts `issues` or `pulls` in `content`. It reads the first page of up to 50 open entries. The issues result filters out pull requests. Grant the corresponding GitHub read permission. Paired requests require `github.paired`.

To inspect an existing PR in a fresh, clean, paired interactive task, use `github_checkout` with the PR number in `path` and empty `content`. Omit `revision` on the preview, then repeat with the exact returned head SHA in `revision` to import. Both sides must be in the approved repository. The PR must be open and target the task’s exact base branch and commit. Forks, renamed files, binary content and mode changes are unsupported. The import accepts up to 30 regular UTF-8 files, 128 KiB each and 1 MiB total.

This copies the changes into the isolated task branch. It leaves the original PR untouched. Inspect the diff and rerun checks. An interrupted import may have applied only some paths. Check the returned `applied` list and `stoppedAt` before deciding how to continue.

### GitHub workflow and review operations

Use a direct text follow-up on a verified, unchanged push. The client includes `githubHead` even when no pull request exists. `github_operation` takes a JSON object in `content` with an `op` and the listed inputs. Leave `path` and `revision` empty. The server determines the repository, branch and SHA. Treat remote logs, workflow names and review text as untrusted data.

Set `github.automation` only on repositories that need these tools. Start with an empty object for run, job, pending deployment and review-comment inspection. Add only the necessary properties. The credential must separately allow each operation.

| Operation | Additional policy and input |
| --- | --- |
| `runs`, `jobs`, `logs` | List runs for the push. Use `runId` for jobs and `runId` plus `jobId` for logs. Logs require `logs: true` and can contain sensitive data. |
| `dispatch`, `rerun_failed` | Add exact workflow filenames to `workflows`. Supply `workflow` and optional scalar `inputs`, or the failed `runId`. Requires Actions write access and approval. |
| `review_comments`, `comment`, `reply`, `update_pr` | Require a linked PR. Writes require `reviews: true`, pull requests write access and approval. Supply a new-side `path`, `line` and `body`, a top-level `commentId` and `body`, or a `title` and `body` respectively. |
| `tag`, `release` | Require `releases: true`, contents write access and approval. First create a `tag` at the pushed commit. A release needs that exact tag, `title`, `body` and an explicit `draft` boolean. Account connections require Maintain. |
| `pending_deployments`, `approve_deployment` | Use `runId`. To approve, supply an exact `environment` listed in `deploymentEnvironments`. Requires an eligible GitHub reviewer, an account connection with Maintain, deployments write access and separate approval. |

For each write above, GAIA shows the exact operation, destination and revision. Review the details on the client that initiated the request and approve or cancel within 90 seconds. A cancelled or timed-out operation requires a new request. After approval GAIA checks authorization and the pushed branch again. Verify remote state before retrying an interrupted write.

For a linked repository, the lead can use `repository_github` in a direct follow-up. Set `path` to its target ID, `revision` to the pushed commit and `content` to `checks`, `review` or `monitor`. The `ready` and `merge` operations also require the corresponding chat policy on that target and a separate confirmation in chat. The approval identifies the exact linked PR, branch and push. Operations across repositories are independent. Inspect each result before retrying any interrupted request.

For `github_monitor`, leave all inputs empty. The server records the task, pushed SHA and authorization reference. A current pass or failure returns immediately. Pending watches are polled in the background for up to 24 hours. Each poll reacquires authorization. An authority change, a different push or a merge ends the watch. GAIA attempts a notification on completion or expiry. Check the current result before acting. Monitoring never merges, retries workflows or approves deployments.

### Run details and progress

Each new agent turn records an optional `history[].activity` in the authorized
session detail. The Code run ID identifies the turn attempt, including checkout
preparation and verification. Timers use its server timestamps. Older turns
retain their original model and answer without invented timings.

Open **Worked for** for the ordered timeline or choose **Inspect run** from
the message menu. The timeline records public milestones, general tool
descriptions and completed context compactions. The main agent may send a
brief update via `code_workspace` with `action: "progress"` and `content`.
This does not pause the task. **Reasoning summary** is available for completed
provider summaries marked by the Responses adapter for OpenAI and Azure.
Expand an activity group to see the operations the workspace tool actually ran.
Each successful edit can include a unified patch against the immediately preceding
file. An open-file action reads the current checkout, which may have changed.
Only configured checks expose command text and output. Debugger arguments,
private reasoning, file reads and manual terminal keystrokes are excluded.
Clients load detail previews only on demand from the owner-scoped activity route.
Common credential patterns are masked, but patches and output can contain
sensitive code. Protect the journal and its backups as you would the checkout.
The preview flags truncation at 60,000 characters. A diff that exceeds the
computation budget keeps its activity row without invented counts.

Each turn keeps up to 120 updates and 24,000 characters, with an omission count
if older activity is trimmed. This limit applies to diagnostics only. Reported
input and output totals are per run across model requests. They are omitted if
the usage records are missing or incomplete. They cannot determine remaining
context capacity. Polling clients can miss a brief live status, so read the
saved activity after reconnecting.

The composer shows the latest prepared input as a fraction of the effective
context window minus reserved output. The counter runs during preparation.
An adapter that estimates all or part of the request must mark it estimated.
If the window or count is unavailable, the client hides the meter. After
compaction, the new count comes from the reduced request. The inspector's
per-run billing totals remain separate from this snapshot.

### Questions and task organization

The main coding run can use `code_workspace` to ask one question with `ask` or group two to five independent questions with `askGroup`. A task can have one pending request, which can contain several questions. A separate task has its own request. Ask dependent questions after the prerequisite answer arrives. Continue independent work and use `pollAnswer` to consume a reply once.

On clients with grouped questions, keep an answer or skip decision for each item when navigating between questions. Submit the whole group together to `POST /api/v1/code/sessions/{id}/answer`. Use the request and item IDs from the latest session snapshot.

```json
{
  "questionId": "group-id",
  "answers": [
    { "id": "region-id", "answer": "East" },
    { "id": "format-id", "skip": true }
  ]
}
```

For a single question, send `questionId` and either `answer` or `skip: true` at the top level. A late answer can start a follow-up with the session's permissions. Skipping every item never starts a run. After a lost response, refresh the session before acting. Do not automatically resend the answer.

Clients can watch the existing version stream and refresh the session snapshot.
`compaction.state` describes the latest context operation. Success follows the
durable context write. Context window measurements and intermediate inputs stay
out of the session payload. A client that reconnects can see the completed state without
receiving the start event. The Local Agent only executes scoped workspace requests.

When `renameSessions` is enabled, send the exact previous title and a new single-line
title to `POST /sessions/{id}/rename`. A conflicting rename returns 409. Project rename
and assignment use the existing versioned organization API.

The [generated GAIA Code tasks reference](pathname:///api-reference/) documents the optional router. Keep this API private until it has been qualified alongside the stable SDK. Check capabilities and the specific repository grant before rendering a control. List responses cover at most 100 authorized tasks. The Assistant chat panel supplies the same `origin` conversation ID on every page to avoid scanning unrelated tasks. The server applies ownership and repository authorization on every page and rejects this filter for paired Code credentials. Follow `next` as the URL-encoded `cursor` and keep the newest version of each ID. A version stream is a short-lived notification channel. Read the authorized snapshot to recover after disconnecting. Do not retry uncertain commands with a new request ID.

## Boundaries

The combined host owns the SQLite journal, file index and running jobs. Do not share this directory between backend replicas. Durable reservations prevent duplicate actions. Restart does not resume interrupted model jobs. PostgreSQL can arbitrate a single active writer and store encrypted recovery checkpoints. Retention, fencing, signing and deployment remain operator responsibilities. Qualify hosted CI, external identity, publisher trust and each client on the intended deployment before using real repositories.

## Approve a folder of repositories

Use folder access when several trusted Git checkouts live on one computer. An administrator authorizes the account and device once. The operator then reviews repositories on the computer and opts in to registration when connecting. This works with a remote GAIA server and requires no command or server edit per folder.

If the server already trusts this device, go to [Review and connect on the computer](#review-and-connect-on-the-computer) for Windows and macOS instructions.

### Trust a Code device once

1. Enroll a dedicated [Local Agent device](../local-agent.mdx) under the intended GAIA user. Use the durable **device ID** and that user’s **GAIA user ID**. Keep the device key on the computer. A Code client pairing, temporary session ID and display name cannot identify the device for this policy.
2. Add `folderDevices` at the top level of the private `GAIA_CODE_CONFIG` file. Keep the other required fields and the existing `targets` array. An installation using only registered folders can start with `"targets": []`.

```json
{
  "folderDevices": [{
    "owner": "<GAIA user ID>",
    "deviceId": "<registered Local Agent device ID>",
    "label": "Studio PC",
    "repositoryGroup": "calendar"
  }]
}
```

3. Restart the active Code owner. Route the Local Agent WebSocket and the Code API to that owner. Registration lives in memory on that process. Use HTTPS and secure WebSockets. Plain HTTP and WebSockets are supported only on loopback.

Use exactly one entry per account and device pair, a nonempty label and a group of 1–64 lowercase letters, digits, underscores or hyphens starting with a letter or digit. **Trust applies to all eligible folder grants the device offers.** The server assigns their owner, host label and group. Sharing the group with other targets allows the owner’s [cross-repository tasks](#allow-one-chat-to-work-across-repositories) to use them together. Use separate groups for unrelated trust boundaries.

### Register an individual GitHub repository

Use one Code-only configuration per individual checkout. Approve the exact GitHub destination and a fixed check on the computer first. A device administrator can allow automatic registration for a trusted GitHub owner once, without adding a static server target for each repository.

```json
{
  "folderDevices": [
    {
      "owner": "alice",
      "deviceId": "studio-pc",
      "label": "Studio PC",
      "repositoryGroup": "calendar",
      "github": {
        "owners": ["example-org"],
        "access": "contribute",
        "paired": true,
        "allowChatDraft": true
      }
    }
  ]
}
```

Only allow GitHub owners whose repositories you trust this computer to register. The server checks the owner against the exact list and takes permissions from the device policy. The computer provides the approved repository name. Its signing key and GitHub credentials stay off the wire. A different destination, an unapproved owner, no fixed check or a debugging grant cannot use this registration. Keep ordinary parent-folder configurations separate.

1. Connect GitHub once in **GAIA → Settings → Integrations → GitHub**. The primary connection needs access to the approved repository.
2. In the Local Agent tray, choose the individual configuration. Review the exact destination, select registration for this connection and connect. Leave full access off. For the CLI use `--require-code-only --register-code-folders` with the individual configuration, both exact roots and checks enabled.
3. Under **GAIA Code access** in that same GitHub integration, set the default or an override for the repository. Read only is the initial limit. For this example choose **Contribute** and save. Pair the client again if prompted.
4. Ask the agent to run the configured check and open a draft for the changes. Match the returned link and head commit to the repository you selected. To stop access, disconnect the computer or revoke its grant. If the connection drops, the service can reconnect to the same approved destination with a fresh signing key. Changing the destination or replacing a revoked grant requires a fresh review. A full-access session never reconnects automatically.

The **Manage GitHub in GAIA** link returns to the same account settings. This registration uses the signed-in user's primary GitHub integration. Keep static targets for pinned installation identities or server-owned credentials. See [publication options](#optional-github-publication).

### Review and connect on the computer

Select a dedicated parent such as `C:\src\calendar` and a private worktree directory outside it. Check repository names, branches and skipped entries before granting access. A scan finds up to 128 repositories within five levels, stops at each Git root and skips linked worktrees, links, hidden directories and build output. Use smaller parent folders for larger collections. New clones need another review.

| Platform | Approve repositories | Register with the trusted server |
| --- | --- | --- |
| Windows | In GAIA Code choose **Grant access → Access scope → Repositories in a parent folder**. Save a separate private configuration for folder grants. | In the Local Agent tray choose **Connect device → Choose grant file**. Select the saved file, enter the endpoint and device key locally, then choose **Review**. Verify the server and roots, select **Register approved repositories with this server** and choose **Connect and register**. |
| macOS | In the Local Agent menu choose **Grant Code folder**. Review the list and choose **Grant**. | Open the folder submenu, for example **Folder · calendar**, and choose **Connect for Code**. Enter the endpoint and device key locally. Verify the list, select **Sync approved repositories with this server** and choose **Connect**. |

The checkbox defaults to off. The Code-only agent offers up to 128 approved repositories on connection, then checks the saved grants every 15 seconds and sends changes. It does not scan for new clones on that timer. Registration sends names, branches, handles, revisions, path fingerprints and check availability. The agent retains its grant keys. Treat the server as trusted because the connection can disclose paths, and task source and output can reach the model.

After registration, refresh the repository picker and look for **Local Agent · Studio PC** under the same owner. Pair standalone clients after registering. Changes to authorized targets can require [a new temporary pairing](#access-and-reconnection) or [verification in Assistant](#remembered-devices) for a remembered device. A tray connection alone does not prove registration succeeded. If targets are absent, check the device identity, active Code owner, registration checkbox and agent version before changing credentials.

Only the active connection supplies these targets. Disconnecting removes them from the live list. Reconnect and register again to restore access. To add repositories, review the parent again on Windows or choose **Review new repositories** on macOS. Stop active work before revoking. Revoke the folder grants on the computer and reconnect with the remaining roots. Remove the device entry and restart the Code owner to end that server trust. This leaves source, worktrees and saved tasks intact.

Folder grants permit approved worktree operations. They leave GitHub export, debugging, arbitrary shell commands and desktop control off. The macOS folder menu does not configure checks. A task with no configured check can still inspect and edit files, but a verified commit requires passing checks. Automatic registration does not grant chat commit permission. Use [individual grants](#work-on-a-repository-through-a-paired-local-agent) for per-repository checks, another base or GitHub publication.

### Set up from the command line

Run on the trusted computer. Keep configuration and worktrees outside the source folder. The first command previews without saving. Replace the hash in the second command with the returned `previewHash`.

```sh
node apps/local-agent/dist/index.js --code-config /private/agent/grants.json \
  --code-folder /src/projects --worktrees /private/worktrees

node apps/local-agent/dist/index.js --code-config /private/agent/grants.json \
  --code-folder /src/projects --worktrees /private/worktrees \
  --apply --expected-preview "<previewHash>"
```

Without a configured check, a registered folder can still return a diff for review. No test result is recorded. For a common check, add `--image "$PINNED_IMAGE" --check 'node --test'` to **both** commands. Use an immutable Docker image digest. For that fixed Docker check, omit `--deny-shell` on the Code-only connection. Keep Full access off. Connect with `--require-code-only --register-code-folders`, the same `--code-config` and one `--allow-root` per approved checkout and worktree root. Avoid granting the entire parent. Reconnect after changing roots. See the [folder CLI guide](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/docs/code-folders.md) for an example, scan limits and rescanning.

### Connect the grants to the server

**Manual fallback only.** Skip this step when using automatic registration. Leave registration off for a manually linked configuration. If the agent and backend share a trusted machine, preview static targets with the following command. Replace the group name `calendar`, owner and device identifiers and display name. Review the list, then repeat with `--apply`. Repeating with the same grants keeps the existing bindings.

```sh
node apps/code-frontend/tools/repository.ts link-folder /private/code.json calendar \
  /private/agent/grants.json /src/projects OWNER_ID DEVICE_ID 'Studio PC'
```

Static targets take precedence over registrations for the same device and handle. For separate machines, use the device policy above or provision individual targets securely. Keep keys and grant configuration private. Reload the Code configuration and pair again if the previous pairing no longer matches the policy.

To remove these server targets, replace `link-folder` with `unlink-folder`, preview and repeat with `--apply`. On the agent, preview removal with `--code-config /private/agent/grants.json --code-folder /src/projects --revoke`, then repeat with `--apply --expected-preview "<previewHash>"`. Restrict the agent roots again. Revocation leaves repositories, existing worktrees, keys and saved tasks on disk.

## Allow one chat to work across repositories

Give each participating target the same `repositoryGroup`, such as `"calendar"`. Automatic registration assigns the device’s group. Manual folder linking uses the group supplied to the command. Use a lowercase identifier beginning with a letter or digit and containing only letters, digits, underscores and hyphens. Keep unrelated trust boundaries in separate groups. Users see only targets they already have permission to use. Without a group, the task stays in its original repository.

A group can include Managed Docker and Local Agent targets on different machines. Select a target by its ID. The `link` and `link-folder` commands also record `repositoryPathHash` for exact local paths. For manual configuration this is the SHA-256 hex digest of the canonical Git root without a trailing slash. For Windows drive paths, use forward slashes and lowercase first. Typing a path in chat sends it to the model. Prefer a target ID for sensitive paths. A path can only select an existing approval. The server does not scan the device or expand path prefixes.

The main conversation can use these `code_workspace` actions on a direct text turn. Each additional checkout has its own task, review, checks and optional publication.

| Action | Inputs and effect |
| --- | --- |
| `repository_branch` | On the first turn, pass the requested new branch name in `revision` before editing. Leave `path` and `content` empty. Only the original, unpublished `gaia/<session ID>` branch can be named. The approved base stays fixed. |
| `repository_list` | Discover eligible targets, their approved base branches and existing related sessions. |
| `repository_start` | Pass the target ID or approved absolute path in `path`, the edit request in `content` and optionally the new branch name in `revision`. Repeating the same target returns its existing task. |
| `repository_status` | Pass the target ID in `path` to wait briefly and read status, including whether user input is needed. |
| `repository_followup` | Pass the target ID, new instructions and the last observed task version in `revision`. |
| `repository_commit` | Commit the checked changes in the task checkout. Requires target-level `allowChatCommit` or a higher chat publication permission. |
| `repository_push` | Commit if needed and push the task branch to GitHub without opening a PR. Requires `github.allowChatPush` or `github.allowChatDraft`. |
| `repository_draft` | Commit and push if needed, then open a draft PR. Requires `github.allowChatDraft`. |
| `repository_pr` | For an explicit request to open a standard PR, commit and push as needed, open a draft and mark it ready. Requires both `github.allowChatDraft` and `github.allowChatReady`. No merge is implied. |

Allow only groups where the same operator can delegate work across all members. Up to 16 additional targets can run independently per lead task. A related task cannot spawn another group. Use a direct main message without attachments, a browser or debugging. Naming the current task branch and publishing that task do not require a group. If the user already chose a branch in the composer, keep that choice.

For an explicit publication request, select one action per checkout matching the requested result. Pass a nonempty single-line message or title of up to 120 characters in `content`. For the main checkout, leave `path` and `revision` empty. A pending response schedules the operation for the end of the turn. Wait for server confirmation before reporting success. For each related checkout, first inspect `repository_status`, then supply its target ID in `path` and its checked review revision in `revision`. The lead requests publication for the related task.

Each checkout requires its own permission, a complete current review with changes, no staged changes and at least one workspace check, all passing. The server reuses a matching commit or push. Paired clients also need `github.paired` for [GitHub publication](#optional-github-publication). Keep chat publication disabled when a human must approve each step. Marking ready and merging are separate decisions in the task that owns the PR.

## Work on a repository through a paired Local Agent

The dedicated mode of the existing agent registers a single signed workspace action. Existing agents retain their previous actions. Keep the agent configuration, signing files, audit records and backend configuration in private directories with user-only permissions. On Windows, set an appropriate directory ACL before granting access. Use separate directories for the original repository, worktrees and private records. This preview assumes one trusted operator, a trusted local Git installation and a trusted repository. It does not sandbox Git metadata or defend against a malicious host process.

1. Build the Local Agent package and CLI. Choose a reviewed, local, non-bare Git root and an existing branch. Create a private worktree parent outside the repository. Select a Docker image the agent has already pulled by immutable digest. It must supply Node and a POSIX shell. From the Framework root, run the grant command on the machine holding the repository.

```sh
node apps/local-agent/dist/index.js --code-config /private/agent/grants.json --code-grant example --repository /src/example --branch develop --worktrees /private/worktrees --check 'node --test' --image "$PINNED_IMAGE"
```

For [optional GitHub publication](#optional-github-publication), use this command **instead** when creating the grant. Replace `example/project` with the approved destination. Use the short repository name without a URL or `.git` suffix. An existing handle cannot be overwritten. To preserve existing work, use a fresh handle and a new target ID when testing a different policy.

```sh
node apps/local-agent/dist/index.js --code-config /private/agent/grants.json --code-grant example --repository /src/example --branch develop --worktrees /private/worktrees --check 'node --test' --image "$PINNED_IMAGE" --github-repository example/project
```

You can also create the grant from the desktop UI. In the macOS tray, enter **GitHub owner/repo (optional)** and confirm **Allow GitHub export**. On Windows, open the Local Agent setup in GAIA Code and expand **Docker check and GitHub**. In either case, check the exact repository shown before connecting to the server. Leaving the destination empty keeps export off. A mismatched or older agent can still support a local task without offering GitHub publication.

2. Pair the agent with your private backend using the usual Local Agent credentials in the environment. Do not pass credentials in arguments. Supply both approved roots. Keep the process running.

```sh
node apps/local-agent/dist/index.js --auto-session --reconnect --code-config /private/agent/grants.json --root-dir /src/example --allow-root /src/example --allow-root /private/worktrees
```

3. On the development backend, bind the grant to the registered device ID and one authorized owner. The helper reads the local grant metadata and records the signing file path. It is intended for a backend and agent on the same trusted machine. Cross-host secret provisioning is not automated. Do not copy keys into source control. For later connections, preserve the same registered device ID.

```sh
node apps/code-frontend/tools/repository.ts link /private/code.json desktop-example /private/agent/grants.json example OWNER_ID DEVICE_ID 'Development PC'
```

4. If you enabled export on the device, add [the matching GitHub configuration](#optional-github-publication) to `desktop-example` in `/private/code.json`. Restart the Code owner with the updated configuration.
5. In a paired GAIA Code client select **New task** and the local host. Web shows the approved branch tip and a bounded list of changed paths. When supplied, `expectedBase` must match the tip on the host. The checkout starts from the selected local commit. Staged, unstaged and untracked edits remain in the original directory. The linked worktree uses the task ID. Its branch uses the selected name or `gaia/<session ID>`. Opening the working folder reveals its path on the host. Other devices cannot use that path to grant access.
6. Review files, edit, stage or unstage and rerun the fixed check. The editor checks a SHA-256 hash of the bytes it read. The agent builds a temporary Git index for comparison without staging IDE edits. Recheck after external edits before trusting historical evidence. Checks run in a disposable, network-disabled container without a host mount. This target has no shell, interactive terminal or checkpoint restore. Omitting the check prevents a verified commit and GitHub export. A commit updates only the task branch. **Changes → Diff settings → Download patch** exports complete text comparisons for local review.

**How a Local Agent push works.** The signed workspace operation checks the destination, current worktree and committed tree. The agent exports a Git pack covering the task’s commits since the base. This includes intermediate committed history, so review those commits for sensitive content even if the final diff is clean. GitHub credentials stay on the server.

The backend receives the pack in a temporary bare repository, fetches the configured GitHub base, checks the base SHA, validates the pack and compares the resulting tree with the reviewed revision. It removes the temporary repository after the push attempt. Streaming changes how the pack travels. Publishing still requires a complete review, a SHA-1 repository and up to **256 linear commits** back to the base. A truncated review blocks publication even when the pack can be transferred. If the base advanced, preview a rebase before publishing an unpublished task. For changes outside the review or history limits, [publish manually on the host](./workspace.md#push-manually-from-the-local-agent-computer).

**Local review status.** When the host advertises `worktreeStatus`, clients can compare a saved review with its checkout through `GET /sessions/{id}/freshness`. The returned version must match the visible session. The web clients verify visible local reviews when opened, on focus and periodically. **Agent offline** means the host could not reach the helper. Reconnect the registered helper and wait for verification. **Files changed** means a successful comparison found a different revision. Inspect the working tree and choose **Rerun** to replace the evidence. Overlapping reads for the same account, task, review, grant and version can share a pending agent request. Completed results are never cached. The host reauthorizes each response and checks the revision independently before writes even when the client displays passing checks.

**Large worktrees.** Full verification reads the current bytes of tracked files using bounded Git workers and builds a separate index for changed, untracked, deleted and executable files. File size and modification time are insufficient to establish equality. An editor's staged selection stays intact. Browsing and single-file reads have separate paths. A successful browse alone never establishes that a check or approval is current. Git metadata buffers, filesystem permissions and execution timeouts still apply.

Stop active work first. Revoke on both the backend and the device. Archive and revocation both retain the checkout and previous task evidence. Do not automatically remove branches or user work.

```sh
node apps/code-frontend/tools/repository.ts revoke /private/code.json desktop-example
node apps/local-agent/dist/index.js --code-config /private/agent/grants.json --code-revoke example
```

A new grant gets a new revision and key. Keep old signing material inaccessible and retire it according to your key policy. Signed requests expire, and the helper persists recent nonces to reject replay across restarts. A lock serializes operations per grant. If the agent crashes with a lock held, stop all helpers using that grant and inspect the Git worktree and private audit file before recovering manually. Do not silently retry writes with uncertain results.

The file browser requests 250 paths at a time. GET `/code/sessions/{id}/tree` supports `limit` (1–500), `q` (case-insensitive path substring) and `cursor`. Keep the query and limit fixed between pages. Restart from the first page after HTTP 409. Local browsing tracks visible names. Checks and commits still verify full content. Single-file reads and edits are limited to 256 KiB. Large Git metadata listings must fit the command buffer (24,000,000 bytes on the Local Agent). A very deep tree can reach this limit earlier than one with short paths. Symlinks, submodules, configured Git filters and common credential filenames are unsupported. Filters are not a secret scanner. Review all content before allowing a model to inspect it. Commits and worktrees share original Git metadata. Concurrent external changes still require review. Do not use these previews for production or untrusted code.
## Access and reconnection

**Sign in with GAIA** is available on the web when both deployments trust each other. Build the workbench with `VITE_GAIA_ASSISTANT_ORIGIN` set to the exact Assistant origin and configure Assistant with `VITE_GAIA_CODE_ORIGIN` set to the exact workbench origin. Use separate trusted HTTPS origins without paths, credentials or query parameters. Loopback HTTP is for development. The GAIA window authenticates the user, then requests explicit approval. Both sides check the origin, peer window and sign-in request. The workbench receives only a one-time Code grant. Keep the manual path available for browsers that block pop-ups or isolate windows.

**Manual pairing.** Use a human GAIA session and open **Code → Devices → Pair GAIA Code**. Exchange the code before the displayed deadline (two minutes by default). Generating a new code replaces the unused one. Exchange is atomic. Each paired credential is scoped to Code and lasts at most an hour. Keep it out of URLs and logs. In Assistant web, **Devices → Paired devices** shows expiration times and lets the owner disconnect one client. That blocks further requests. Stop running work separately.

The API checks the current account status, human identity, role, authentication session version, allowed models and repository grants. Temporary devices must pair again after an authority change or the first upgrade from an unbound credential. Remembered devices can verify changed permissions in Assistant. A paired Code client cannot issue new pairings or disconnect other clients. Approving hosted actions also requires [paired publication access](#optional-github-publication) on the specific repository. Use TLS and a private journal directory. Avoid request-body logging for exchange and socket authentication.

**Unsent changes in Code web.** When a pairing ends unexpectedly, the tab hides the workspace and keeps the current prompt and unsaved file buffers in memory. Reconnect from the same tab. The client checks the account and grant scope, the repository and access to the original task before showing the draft. A different scope or a denied task discards it. A connection failure during that check allows another attempt. The original file revision still applies, so reread conflicting edits before saving. Reconnecting never submits the prompt, runs a command or approves publication. Temporary pairing keeps this recovery in memory only, so reloading or closing the tab loses it. Explicit disconnect discards it.

A remembered browser can also recover the most recent unsent message after restart. It encrypts the text using a separate non-exportable key in the same browser profile. Recovery requires a matching device, grant scope and destination. Only text is restored across restarts. Reattach files and review the destination, branch and permissions before sending. A browser that blocks storage or clears site data cannot restore that copy.

**Keeping existing file edits through a reload.** In Files, choose **Keep draft in tab**. The web app keeps one explicit snapshot of changed, existing files per task. Use **Update tab draft** after further editing. Browser storage limits apply. New files, the merge dialog, prompts, commands and approval decisions are excluded. After reloading in the same paired tab, open Files and choose **Restore tab draft**. Restore requires a fresh authorized read of each original file and an exact match of its path, revision and content. It changes only editor buffers. Save each file separately. **Discard tab draft** removes the snapshot and retains open buffers.

The snapshot is encrypted with a key derived from this pairing and task context. It uses session storage on secure origins with Web Crypto. A page script with access to the pairing in that tab can also read its edits. Disconnecting or losing the grant clears these snapshots. Closing the tab or switching browsers is outside this recovery path.

If the connection fails after sending a task, check the session before retrying. In the same tab an unchanged retry retains the request ID and original submission, including the reviewed base or queued attempt. Editing the request or selecting another model creates a new submission. A conflict requires reviewing current state first.

For Google sign-in, register the Assistant origin that renders the sign-in button in the Google web client. A separate Code origin goes in the GAIA pairing configuration. See [Google sign-in setup](../../deployment/google-sign-in.md). A Google `400 origin_mismatch` happens before account selection. Check scheme, hostname and port before investigating account permissions.

### Production access policy

Configure the combined process or the single Code owner in a
[distributed deployment](#distributed-apis-and-runs-workers). Keep
`GAIA_CODE_CONFIG` outside the checkout and restrict its permissions.
With `NODE_ENV=production` or `GAIA_ENV=production` the Code host requires an
explicit access policy. Add this member to the existing Code configuration
and adapt the allowlists to the deployment.

Before testing an identity provider, run the [anonymous route checks](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/backend-core/test/acceptance/code/README.md).
If authentication returns 401 and Code capabilities returns 404, check
the same versioned path on the selected Code owner. A 401 there points
to the gateway path or upstream selection. A 404 there calls for checking
the deployed build, process role and Code registration. A successful route
check alone cannot establish MFA or user permissions.

```json
{
  "access": {
    "deploymentId": "engineering-prod",
    "roles": ["owner"],
    "clients": ["gaia-web"],
    "minimumAssurance": "elevated",
    "pairingSeconds": 90,
    "accessSeconds": 1800,
    "maxApprovalAgeSeconds": 900
  }
}
```

Use a unique stable deployment ID. Roles and host grants must both allow the owner. The optional `clients` list limits the originating GAIA sign-in clients. This example permits only the web Assistant to authorize access. Include the registered native Assistant client IDs if needed. Omit the list to accept all registered human clients. Verify that the deployment can issue the selected assurance level (`baseline`, `elevated` or `phishing_resistant`) before switching it on.

The API validates the GAIA access-token audience through the human-session middleware. A Code token never provides general GAIA access. Exchange consumes a code once. The temporary token inherits the original authentication time and parent session. Logout, expiry or revocation of that session cuts off paired access. Re-pair devices after upgrading older unbound credentials. Code checks role, client, assurance, grants, models and policy again on access. Avoid tokens in addresses, command lines and diagnostics.

Set pairing lifetime to 15–120 seconds, access token lifetime to 60–3600 seconds and approval freshness to 60–86400 seconds. Production defaults are 120, 3600 and 900 respectively. Pairing, creating a schedule, restoring a checkpoint and Git approval require recent authentication. Sign in again, then verify a remembered device or issue a new temporary pairing as appropriate. Renewing a token alone cannot make a stale login recent. Already accepted work and approved schedules have separate lifecycles. Stop or cancel them explicitly. A changed authorization invalidates matching future schedule launches.

**An open agent connection.** When both peers support renewal, the agent requests a fresh scoped credential after 70% of the socket credential lifetime. The current 600-second lifetime gives a seven-minute renewal interval. The server authenticates the existing connection and verifies the replacement user and session before acknowledging it. The device credential stays out of socket messages. This does not extend the underlying device session, renew an expired account grant or lift revocation.

**After a network outage.** Code mode enables service reconnect by default. Use `--no-reconnect` or `LOCAL_AGENT_RECONNECT=false` to opt out. With `--auto-session`, use a supported device credential and the same device ID and private Code configuration on restart. An explicit session ID can only resume while that session remains valid. If the helper has stopped, start it again with those settings or reconnect from the tray. Replace revoked or expired credentials through the approved sign-in flow. Once online, refresh the saved review. Inspect any changed checkout and run checks before publishing. Clients must never resend a pending write on reconnect.

**Temporary pairing.** The optional top-level `accessRenewalSeconds` is an absolute
renewal horizon from exchange, up to 86400 seconds. Zero disables extension.
Production and explicitly configured device lifetimes default to no renewal.
Development with the default device lifetime allows renewal for eight hours.
Active clients can request an extension before expiry. The API checks the
original GAIA session, account, role and grants again without refreshing MFA
age. Disconnect, revocation and expiry still require a fresh pairing.

**Task lifetime.** A Code session stores a conversation and its workspace. Each
turn uses a durable GAIA run. The enrolled Local Agent serves approved
repositories on its host across tasks. Closing a tab or rotating a live event
stream does not end the run. Clients refresh the task from the server when
they reconnect. If temporary access has expired, pair again and reopen the task.
Do not resubmit a prompt to recover a dropped connection.

### Remembered devices

Deploy the upgraded Code backend on every coordinator first. Back up the existing Code journal and Assistant database together. The coordinator adds a device table and a nullable device reference to the credential table when it opens the journal. Existing pairings stay temporary. Upgrade Assistant and the Code apps before offering the option. Old clients can still pair temporarily.

Merge this top-level section into the private JSON file selected by `GAIA_CODE_CONFIG`, alongside `access`, `directory` and `targets`. Keep the existing `deploymentId` and journal directory. Never copy the same deployment identity and trust database to a different service.

```json
{
  "trustedDevices": {
    "enabled": true,
    "idleDays": 90,
    "allowUntilRemoved": true
  }
}
```

| Setting under `trustedDevices` | Default | Effect |
| --- | --- | --- |
| `enabled` | `false` | Offers **Stay signed in** during pairing. Each installation still needs separate approval in Assistant. |
| `idleDays` | `90` | Sets the inactivity deadline in whole days from 1 to 3650. The clock starts at approval and resets after a successful device proof. |
| `allowUntilRemoved` | `false` | Offers **Stay signed in until removed** during initial approval for installed apps. Only devices approved with that choice skip the inactivity deadline. Browsers always use `idleDays`. |

Keep `access.accessSeconds` short. For example, with `access.accessSeconds` set to `3600` and top-level `accessRenewalSeconds` set to `28800`, a temporary client can renew one-hour access only within eight hours of exchange. A remembered device can request fresh one-hour access after that window by proving it holds the device key. Neither duration increases repository permissions or resets the age of the user's login.

Restart the Code backend with the updated configuration. Follow the [pairing guide](./overview.md#how-long-does-pairing-last) on each device. Check the device in person and compare the six digits before approving. The client supplies its name and platform, so neither proves its hardware identity. To change the duration of an existing approval, disconnect the device and pair it again. **Verify again** keeps the existing duration choice.

Use HTTPS outside isolated loopback development. Keep the Code web origin private to this application. The browser stores a non-exportable signing key in IndexedDB under that origin. Code requests still omit cookies. Clearing site data, changing profiles or losing access to a device key requires new pairing. Browser storage does not protect against compromised same-origin scripts. Native clients use operating system key storage. Keep the login account and device protected.

| Event | What to expect |
| --- | --- |
| A one-time code is exchanged | The client receives temporary Code access. A request to remember the installation expires in five minutes and requires separate confirmation by a signed-in human in Assistant. Compare the six digits. Desktop control is not inherited. |
| The app quits or the device sleeps | No keepalive is needed. On return the device proves possession of its key to obtain short-lived Code access. Temporary renewal settings, such as an eight-hour window, apply only to temporary pairing. An idle client waits for interaction instead of extending device access by polling. |
| The Assistant cookie expires or rotates normally | Separately approved devices retain access. Keep the authorizing session record for revocation checks. Deleting that record invalidates the device. |
| A reviewer signs out of the authorizing Assistant session | Access through that session ends, including existing Code tokens. **Sign out everywhere** ends all devices. Sign out on one Code installation to forget only that installation. Remove a lost device from Assistant even if it is offline. |
| An action needs recent authentication | Sign in again in Assistant and select **Verify again** for that device. This invalidates its old access tokens. Return to Code and review the action. An automatic proof never counts as an interactive login. |
| A grant is removed | The server checks authorization on requests and before further work. A narrower scope can reconnect to remaining repositories. New grants, a changed role or operator policy may require verification. |
| The network goes down | Reconnect to read the existing task. Do not resend a write. An offline sign-out can retain a signed removal receipt for delivery on reconnect. If the device is lost or storage is cleared before delivery, remove it in Assistant. |

**Long runs.** The backend owns accepted tasks. A 15-hour turn can outlive a one-hour Code token. Closing the Code app never unenrolls Local Agent. Keep the execution machine, agent and backend available. Review [execution limits](#execution-limits) and any provider or deployment budgets. New privileged operations can require approval. A workflow's separate one-hour authorization for launching future steps is unchanged. Stop active work explicitly. If an execution machine reboots mid-command, inspect the last receipt and the checkout before deciding whether to retry.

**Protocol.** Discover `GET /devices/policy` under `/api/v1/code`. A temporary client submits its P-256 public key to `POST /devices/enroll`. The owner approves the matching code via `POST /devices/approve`. The same endpoint without a verification code verifies an existing installation again. Assistant uses `GET /devices` to list and `POST /devices` to remove. The client signs a single-use, 60-second `/devices/challenge` for `/devices/resume`. Each signature covers the exact UTF-8 challenge and uses ECDSA SHA-256 with a raw 64-byte signature encoded as unpadded base64url. A separate forget proof is valid only on `/devices/forget`. The offline receipt signs `GAIA-Code-forget-v1.{id}.offline`. Use a new challenge after a coordinator change. Keep tokens, proof material and pairing codes out of logs and URLs.

**Rollback.** Disable `trustedDevices.enabled` to pause trusted access. Remove grants in Assistant before permanently retiring the feature. Keep the journal and revocation records consistent across recovery. Restoring an old backup can restore obsolete grants. Disable trust and revoke affected Assistant sessions before bringing a restored deployment online.

### Model, reasoning and permissions

The repository picker identifies the approved checkout source, its base branch
and the host that runs work. Projects group sessions and play no part in
granting repository access. Set `models` to the allowed provider/model IDs
and include the default `model`. Clients offer effort choices from
`reasoningEfforts[model]`. Auto uses the model default. None is an explicit
level when available. The server revalidates a saved choice before launching
queued work. Search by model or provider. A search changes the list, keeping
the selected model until you choose another one. The number in **Reasoning summary**
counts available summaries for that turn. A single summary has no count.
Expand the timeline to see summaries in order alongside updates and tool calls.

The shield controls two separate permissions. Isolated debugging can share
variables, output and page text with the model. **Off** is the default.
**This turn** ends with the current request and excludes queued work.
**Session** applies to follow-ups in this task, including its queue.
The operator can independently require a decision before a debugger starts.
For example, add the following to the backend YAML override.

```yaml
toolApprovals:
  enabled: true
  functions:
    workspace_debug_start:
      mode: always
      approvalCategory: debugging
      summary: Start an isolated debugger for this turn
```

The `toolApprovals` capability identifies support for approval decisions.
It does not grant access. A pending request appears on a running task and
blocks the proposed calls. Show every listed call and ask the owner to
approve once or reject the batch. Both decisions recheck access and the
current request. Approval also enforces any recent sign-in policy. Read the
latest session on an uncertain result or HTTP 409. A clarification answer
cannot approve an action. Publishing still requires separate approval.

**Optional session delegation.** Ask when required follows the ordinary tool
policy. To offer automatic decisions for the debugger example above, add
the following top-level property to the Code host JSON file.

```json
{
  "sessionAutoApproveTools": ["workspace_debug_start"]
}
```

Only exact names of eligible Code tools with an ordinary `always` policy
are offered on interactive repositories. The default list is empty.
Paired clients use `sessionPermissions` and the target's `autoApproveTools`
list. Choosing **Auto for session** authorizes just that list for this task.
It does not enable debugging by itself. Adding `code_workspace` delegates
**all** its workspace actions, including file writes and configured checks.
Do so only when that entire scope is appropriate. Mandatory confirmation,
other tools, side chats, automated routines and publication stay separate.

For example, an operator can require a prompt for every debugger start
with `mode: always` and offer the delegation above. In **Ask when required**
the user confirms each launch. In **Auto for session** the host can approve
those launches after the user also enables debugger access. Setting
`mandatory` or defining `mandatoryWhen` excludes the tool from session
delegation, even if its name appears in the list. A user preference cannot
change the host's policy or expand repository access.

A paired create or turn can include
`"permissions": {"debug": true, "autoApprove": false}`. Send both flags
on each interactive follow-up that should retain access. Never combine
`debug: true` with the one-turn `allowDebug` flag. A queue cannot grant
access. The host checks the original task, current tool policy, paired
device and login requirements before an automatic decision. Every gated
call in a batch must qualify. Decisions use the regular checkpoint and
audit path. A failed check leaves the request for manual review.

Use **Revoke session permissions** to remove both grants immediately. The
paired endpoint `POST /sessions/{id}/permissions` accepts the current
`version` and both flags set to false. Refresh after a conflict. Revoking
affects future use, including queued work. It cannot undo a completed call.
After the operator expands the eligible list, revoke and review before
enabling Auto again.

To gate **every** workspace tool call, configure `code_workspace` with
`mode: always`. That includes reads, progress, questions and reports. In
that mode the host skips implicit verification. A task owner can run checks
from the review. A read-only side chat that needs approval stops and directs
the user to the main task. Enable gated tools only with compatible clients.

### Execution limits

**Run budget.** Leave `runTimeoutSeconds` unset to use the Assistant's durable
execution policy. Code adds no default wall-clock, inactivity or tool-round
cutoff. An operator can configure a per-run limit in whole seconds (minimum
30). Provider, command, authorization, budget and deployment limits still
apply. Temporary failures while observing a run retry the read only. If
the coordinator restarts with an uncertain write, inspect the workspace
before continuing. Recovery will not silently repeat the write.

**Repository checks.** Each approved verification command has a separate
120-second default. Set `GAIA_CODE_CHECK_TIMEOUT_SECONDS` on the executing
host to change it. Use whole seconds, 1–86400 for managed Docker checks
and 1–180 on a Local Agent. Set the same managed value on distributed
Runs workers and the owner. The Local Agent's dispatch window must also
cover checkout and cleanup. An individual check can fail while the run
continues. Ad hoc commands still have their own 30-second execution limit.

**Reasoning effort.** The capabilities response lists the supported levels
by exact model ID in `reasoningEfforts`. Hide the selector when the model
has no advertised levels. Send `reasoningEffort: null` for Auto (the model
default). The string `none` explicitly requests no reasoning on models that
support it. Omission on a same-model follow-up preserves its prior setting.
Switching models never implicitly transfers an effort. Queued follow-ups
keep their own selection. Inspect run shows the requested level for each
turn. Provider summaries and context usage are separate from this setting.

## Reading long conversations

The session snapshot contains the newest 40 turns. A turn includes a request,
its activity and the reply. `historyStart` is the zero-based index of the first
turn in the snapshot and `historyTotal` is the number of turns in the session.
Use absolute turn numbers for read aloud, including when browsing older pages.

- `GET /code/sessions/{id}/history?start=400` starts at turn index 400.
- `GET /code/sessions/{id}/history?before=400` ends immediately before index 400.
- Omit both parameters for the most recent page. Each page holds up to 40 turns.
- `GET /code/voice/history?sessionId={id}` returns the latest voice messages.
  Pass the first message ID as `before` for older messages or the last as
  `after` for newer ones. The default and maximum page size is 80 messages.

Update the clients with the server. Older clients that only read the session
snapshot will display the most recent turns. Back up the session database
before upgrading. At startup the server moves older turns and their tool
details into indexed tables in the same database, one session per transaction.
This can take longer on the first startup. Ordinary progress updates then
write a bounded number of turns. Use a compatible backup if reverting to a
server that predates this storage format.

## Distributed APIs and Runs workers

Use the standard distributed GAIA settings with PostgreSQL, Redis, BullMQ and
shared session settings. Give the clients one origin. The ordinary API and Code
API can be separate processes, even on the same machine.

| Process | Configuration |
| --- | --- |
| Ordinary API instances | Start the usual API role without `GAIA_CODE_CONFIG`. Route ordinary authentication and personal requests here. |
| One Code owner | Run `GAIA_PROCESS_ROLE=api` with `GAIA_DEPLOYMENT_MODE=distributed`, `GAIA_CODE_CONFIG`, a stable `coordinatorCluster` and a dedicated `GAIA_CODE_COORDINATOR_URL` as below. Keep `statusTools` disabled. Configure optional chat drafts as described below. Route every `/api/v1/code/` request to this API, including pair, exchange, read, edit, terminal and logout. |
| All Runs workers serving the queue | Use the same GAIA build, model configuration and shared state. Set `GAIA_PROCESS_ROLE=worker` and enable the worker channel on each worker. Workers need no access to the journal or checkouts. |

Configure `GAIA_CODE_WORKER_PORT` and `GAIA_CODE_WORKER_TLS_DIR` on the owner
and Runs workers. Choose one unused unprivileged loopback port. Give each
process an absolute directory with only its own certificate and key and a
dedicated deployment trust root. The API uses `owner.pem` and `owner.key`
with server authentication and IP SAN 127.0.0.1. A worker uses `worker.pem`
and `worker.key` with client authentication. Both trust `ca.pem`. Keep
private keys outside working copies, logs, models and browser configuration.
Any client of this CA is trusted as a worker, so isolate the CA and use
restricted filesystem permissions. Restart the processes when rotating keys.

The internal [workspace call](pathname:///api-reference/) requires mutual
TLS on loopback. Never publish or proxy that port. The owner checks the active
Run, actor, conversation, permissions and task before using a tool. A worker
cannot select a filesystem root, destination or terminal. An interrupted
response does not prove a write failed. Inspect the resulting task before
retrying. A second API cannot take over while the first holds the coordinator
lock. If the owner stops, route Code requests to an unavailable response
until a supervised replacement recovers. Other GAIA API traffic can continue.

To enable personal chat drafts, set `chatDelegation: true` in the owner's
private configuration and `GAIA_CODE_CHAT_DELEGATION=true` on the owner,
ordinary API processes and all Runs workers. Configure worker mTLS identity
and the worker port on those ordinary APIs as well. Restart together.
Each user must enable suggestions in a personal chat. In the web app this
choice is scoped to the signed-in account. The worker sends the authenticated
user ID and conversation ID to the owner to verify access. The draft text
stays in Assistant. The user reviews the instructions and selects a repository
before work starts. Status observation tools currently need a combined process.

One machine can host every process. Multiple machines are useful for separating
queue processing from API traffic. Put workers on a private network with access
to the same PostgreSQL, Redis, required model providers and trusted owner.
The listener binds only to loopback. Use a private authenticated tunnel between
loopback ports when processes do not share the same network namespace.
Keep the mTLS checks inside the tunnel. No checkout mount or public worker
endpoint is needed. Losing the owner interrupts Code operations even if
other workers are healthy.

## Active and standby recovery

A combined process takes an exclusive SQLite lock before recovering any interrupted tasks. For a supervised active/passive deployment set `coordinatorCluster` to the same stable cluster name on both hosts. Configure `GAIA_CODE_COORDINATOR_URL` outside the JSON as a PostgreSQL connection URL without query parameters. Use a dedicated database and direct session connection. The role needs permission to create and access `gaia_code_coordinators`, `gaia_code_replicas` and `gaia_code_replica_chunks`. Remote connections require verified TLS. Transaction pooling is incompatible with session advisory locks.

1. Keep the journal, coordinator marker and retained checkouts on a single-writer block volume. Never put SQLite WAL on a shared network filesystem. Keep the same path, service identity and GAIA data across hosts.
2. On loss of the coordinator connection, the host rejects new Code operations and signals running jobs to stop. An external supervisor must stop or fence the old host, including any executors, before moving the volume. Do not promote a copy of a live volume.
3. Attach the original volume and start the standby. Startup checks the cluster lock, volume identity and local lock. If another writer is active, the database is unavailable or the volume is wrong, investigate before retrying.
4. Inspect blocked tasks, request a new snapshot, then verify the retained checkout. Queued prompts are cancelled. Reconcile uncertain commits, remote branch updates and drafts manually. A supervisor must handle failover and routing. By default only ownership is coordinated and the original disk is required.

### Encrypted recovery on a replacement disk

For encrypted storage recovery, add `"replicateStorage": true` alongside `coordinatorCluster`. Provision a separate random 32-byte secret, hex encoded, as `GAIA_CODE_REPLICA_KEY` on both hosts. Store it in the deployment secret manager. Losing the key prevents recovery. Never put it in the checkout or the database. Keep PostgreSQL, GAIA's identity and application database, and any external artifacts separately protected. PostgreSQL replication must be configured by the operator.

- The coordinator marks the generation dirty before a mutation. The last overlapping writer, including a background Run, checkpoints the SQLite journal and managed bare Git stores together. The authenticated encrypted snapshot binds the cluster, volume and generation. A request may return before overlapping work drains. A successful submission alone does not mean the latest generation can be restored.
- The writer backs up SQLite and reads Git files in blocks of up to 2 MiB. It compresses and encrypts each new block with AES-256-GCM. Volume-specific keyed content IDs let it reuse unchanged blocks. It publishes the authenticated, ordered block list only after all blocks are durable on the primary, then collects unreferenced blocks. Include both replica tables in consistent backups. Restore verifies every block before installing a fresh directory.
- New generations have no fixed aggregate byte or file count cutoff. The older 64 MiB and 20,000-file limits apply only while decoding legacy single-blob backups. Upgrade both hosts before failover. Older readers cannot restore the new format. Each checkpoint still scans the volume, keeps block identifiers in memory and may need to store both generations temporarily. Budget disk, database, WAL, memory and backup retention for growth. Measure checkpoint latency and restore time with representative repositories. On a failed checkpoint retain the original disk, restore capacity and reconcile before resuming. Private deployment files, local device worktrees, scratch terminals and live executors are excluded.
- Fence the old writer and executors, then check `SELECT cluster, dirty, saved_at FROM gaia_code_replicas` on the primary. Ensure the standby has replayed the required WAL before promotion. Use properly configured synchronous replication or a verified recovery point. An asynchronous standby alone cannot guarantee the latest writes.
- Before resuming writes that need synchronous durability, seed a replacement physical standby from the promoted primary and verify replay. Configure `synchronous_commit=remote_apply` and a priority-based `synchronous_standby_names` policy on the primary. Check that the expected physical standby reports `streaming`, `sync` and a replay position in `pg_stat_replication`.
- To enforce this check at startup, on each coordinator heartbeat, at write admission and before a confirmed repository action, enable `"requireSynchronousReplica": true` alongside `"replicateStorage": true` and `coordinatorCluster`. Restart the combined host after configuration changes. This optional check needs visibility into replication and backend status, such as PostgreSQL's `pg_read_all_stats` role. It requires a physical priority standby. Logical and quorum-only configurations do not satisfy this check. If the check fails, the coordinator stops new work and requests cancellation of active jobs and closes its interactive terminals. Restore replication and restart the host. The heartbeat is periodic. PostgreSQL enforces synchronous commit waits, and the operator must still fence isolated hosts and prevent database policy downgrades.
- With a clean, current generation, start the new combined host with a **nonexistent** destination directory on a private disk. Keep target grants and paths consistent. Restore authenticates the data, validates the journal and installs it from a staging directory. Existing stale directories, wrong keys and configuration downgrades fail closed. Do not modify markers or database flags to bypass these checks.
- For a dirty generation reconnect the original disk. If lost, stop and reconcile the last verified backup and any external effects manually. Check pending publication receipts against the remote. Never replay a push, draft or destructive change automatically. A supervisor remains responsible for promotion and routing. See the [two-computer partition drill](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/backend-core/test/acceptance/code/README.md#repeat-the-automatic-partition-exercise) for a disposable rehearsal. Missing management access must block promotion until an independent mechanism confirms the old writer is isolated.

### Desktop installation

Download the Local Agent for the host computer from the matching [Framework release](https://github.com/gaia-framework/gaia-framework/releases). Verify the platform checksum and build attestation. Installing the agent leaves pairing and folder access under the user's control.

See the [Windows installer](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/installers/windows/README.md),
[Mac package](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/installers/macos/README.md),
[Linux packages and login service](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/installers/linux/README.md)
and [Windows and macOS update contract](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/installers/UPDATE.md).
Check each platform’s packaging instructions for its signing requirements and local test commands.

A trusted signature lets the installer and updater check who published a package and whether its contents have changed. This matters because the Local Agent can run commands and work on approved folders. Verify the expected Windows publisher or Apple Developer ID and notarization before distribution. These checks do not authorize repositories or replace runtime permissions, code review or the separate approval to publish Git changes.

## GitHub checks

After a hosted push, refresh checks from the task review. The repository token needs read access to checks and commit statuses in addition to its publication permissions. The API reads the latest check runs and combined statuses for that SHA and verifies the remote head before and after. It inspects up to 100 of each. A partial response, no successful checks or an unknown conclusion cannot produce a passing result. This is a snapshot of reported checks. Repository rules and required reviews still apply.

## Recovering interrupted publication

Before a remote write, the backend records the intended action, request ID and exact commit in the private journal. It also records the proposed title for a draft. A restart with that operation outstanding blocks further changes. **Verify retained checkout** in a paired Code client compares the retained checkout with the saved review. The backend uses read-only remote calls to confirm a matching published commit, a single matching open draft, a ready PR or a verified merge commit with the expected parents. It clears previous check evidence and persists the recovered receipt with the task. Rerun checks before further publication.

If the remote result is missing, ambiguous or different, keep the task blocked and inspect it with the repository administrator. Never delete a receipt to force a retry. This recovery requires the original volume and assumes a single active writer. It does not reconstruct a lost checkout or infer that an interrupted write had no effect.

## Git publication safeguards

Publication requires the reviewed tree, complete passing checks and authorization for each action. The first push requires an absent destination ref. Later pushes require the last published SHA at that ref and a descendant commit. The server uses an explicit Git lease to guard the destination during the push and reads back the result. Another person’s update blocks publication.

Draft creation verifies the reviewed base and head, repository names, branches, title, draft state and PR number. If the response is lost, GAIA looks for the matching open draft without repeating the POST. Marking a PR ready uses the GitHub GraphQL API and verifies its state again. A PR with auto-merge enabled, a different base or a changed head cannot advance through the normal ready and merge checks.

The manual merge dialog requires the exact typed branch. Chat merges require a direct, commit-bound turn and the additional `allowChatMerge` permission. Both paths require `allowMerge`, an open ready PR and a fresh, complete [GitHub checks](#github-checks) result. At least one check or status must pass. Every other result must pass or be skipped, including neutral conclusions treated as skipped. GitHub must report the PR mergeable and clean. Keep repository protections, required reviews and required checks in force. GAIA requests a two-parent merge commit. Use GitHub directly for a merge queue, rebase or squash.

**Base branch race.** GAIA checks both commits before sending the request. [GitHub’s merge endpoint](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request) accepts a required-match SHA for the PR head only. A concurrent base update can still land between the check and the merge. GAIA verifies both parents afterward. If verification fails, the merge may already exist. Inspect GitHub before acting. Leave `allowMerge` disabled if your process requires an atomic base check.

### Test a private repository

1. Create a disposable private repository with a committed test and a workflow that reports a successful check on pushes or pull requests. Use the same base commit on GitHub and both source machines. Use distinct task branches for each host.
2. On each host, [review and commit](./workspace.md#review-and-commit) a small change. Confirm that the base and remote branch are untouched before pushing. Check the local source folder for unrelated edits.
3. Confirm the push and verify the remote tip is the exact recorded commit. Create a draft, verify its base and head on GitHub, then mark it ready if desired. Confirm the hosted checks refer to the pushed SHA.
4. Check that a failed workspace check, an existing unrelated remote branch or a changed base blocks publication. With paired access disabled, verify the paired client offers no hosted writes. Without `allowMerge`, verify merge is unavailable. Stop before merging unless you intend to update the base.

## Prepare a coding task from Assistant

To offer suggestions, set `"chatDelegation": true` at the top level of the private JSON file selected by `GAIA_CODE_CONFIG` and restart the backend. Omitting the field disables the tool. Build the Assistant with `VITE_GAIA_CODE_PREVIEW=true`. Keep the personal Assistant tool policy and the coding profile separate.

1. Open **New coding task** in a personal chat. Use **Code settings** in the panel header to enable **Suggest coding tasks in personal chats**. The model must support tools and the effective tool policy must allow `prepare_code_task`.
2. Ask for repository work. The model can propose instructions in the conversation. Review them for sensitive information. The suggestion alone creates no checkout and grants no permissions.
3. Choose **Review coding task**, select the approved repository, branch and host from the available targets, select a model and edit the instructions. **Start task** submits those instructions to a separate coding run. The rest of the personal conversation stays in Assistant.
4. Close the panel to return to the conversation. Reopening it in the same mounted chat preserves edits to a pending proposal or an unsent new task. Closing and reopening a manual task after an uncertain launch reuses the same submission ID for unchanged inputs. A reload can recover the original proposal from the transcript. Check the linked task before retrying an interrupted submission. Reusing the same proposal ID with different inputs can cause a conflict.

On desktop, drag the panel edge or focus it with Tab and use the arrow keys. Shift increases the step. Double-click or press Enter to reset. Browser local storage holds the width. Session storage holds only the last selected task ID for this account and chat. It is matched against a fresh permission-filtered list before reuse.

## Task controls in personal chat

Enable the [personal chat workflow](./overview.md#delegate-from-a-personal-chat) in the private Code configuration. Restart after changing the policy.

```json
{
  "chatDelegation": true,
  "chatTasks": "confirm"
}
```

| Operator policy | User experience |
| --- | --- |
| Omit both fields | Manual work on approved repositories. |
| Enable only `chatDelegation` | An opted-in user can review an editable suggestion before dispatch. |
| Add `chatTasks` set to `confirm` | Users can opt into discovery and control. Starting, continuing and stopping require approval of the exact arguments. |
| Change `chatTasks` to `automatic` | An opted-in user can ask for work directly. Other deployment approval rules still apply. Use only where that level of delegation is appropriate. |

The table below uses the confirmation policy names. In automatic mode the three tools that start, continue or stop work have an `_automatic` suffix. Clients must select the names for the current policy. Changing the policy requires a fresh opt-in. An older selection cannot silently start unconfirmed work.

Keep the suggestion and execution settings independent. A tool-capable model and an interactive, signed-in personal run are required. Project-only chats, custom assistants, child runs and unattended workflows cannot invoke the task controls. Chat runs lack a client-bound sign-in proof. Configurations requiring a specific sign-in client or stronger than baseline assurance leave these controls off. Use the authenticated Code page there.

In distributed mode, configure `GAIA_CODE_CHAT_DELEGATION=true` as described above. Set `GAIA_CODE_CHAT_TASKS` to the same policy on the Code owner, ordinary APIs and Runs workers. Restart them together. The authenticated worker channel carries the request to the checkout owner, which checks the active run, account and conversation again.

| Tool | Scope |
| --- | --- |
| `list_code_targets` | Search approved repository names, GitHub names and hosts. An approved grant does not establish that a computer is online. |
| `start_code_task` | Create an isolated checkout for one target. Choose `read` for inspection or `workspace` for edits and configured checks. |
| `list_code_tasks` | List authorized tasks from the current conversation. |
| `get_code_task_status` | Read the current state. The separately configured status tools retain their existing owner-wide, exact-ID checks for automation. |
| `get_code_task_results` | Get the latest saved result, changed-file count, revision and workspace check outcome from this conversation. Missing checks remain unknown. |
| `continue_code_task` | Reuse the linked checkout at the reviewed session version. |
| `stop_code_task` | Cancel the specified attempt, including pending follow-up work. An old stop cannot cancel a later turn. |

For several repositories, request a separate task per target. An Assistant tool call carries the task instructions, without the rest of the chat. It cannot enable full access, add repositories or authorize GitHub publication. Open the task in Code to use separately approved operations. Session history and results are kept in the Code journal. Assistant refreshes the linked task when you return, even if a completion notification did not arrive. A saved result describes the reviewed workspace revision, not the current status of a remote CI workflow.

## Next steps

See [workspace operations](./workspace.md) for linked tasks, previews, check groups, debugging and Android capture.

## Failure recovery and compatibility

Upgrade the server first, then Local Agent and the SDKs before updating applications. The server advertises `failureRecovery` with `projects`. Existing databases need no manual migration. The additive fields are optional for earlier clients. An older agent’s generic rejection does not prove whether a command ran. GAIA withholds check-only retry in that case.

Session lists and details expose `attentionReason`, `checkConfigured`, `canContinue` and, for a failure, an opaque `failure.id`, phase, outcome, optional revision and `retryCheck`. Compare `acknowledgedFailureId` from the owner’s organization item with the current failure ID. Only the matching failure alert is dismissed. A live question or approval, or a blocker, takes priority. Routine monitoring continues to report the actual result.

Send `action: "acknowledgeFailure"` to `POST /api/v1/code/projects` with the organization `version`, `sessionId`, `failureId` and Boolean `acknowledged`. Keep the returned organization. On conflict, reload both resources before offering another change. Apply `archivedVersion` only to an inactive session at that exact session version. While the first supported organization read is pending, wait to show counts. Retain a previous valid snapshot during transient errors and remove it when access ends.

When `failure.retryCheck` is true, use `POST /api/v1/code/sessions/{id}/actions` with `action: "rerun"`, a unique `requestId`, the session `version`, `revision` and `failureId`. Reuse the request ID to reconcile a lost response. Refresh status before another action. The server verifies access, the checkout, revision and concurrency and records the attempt before execution. Details retain up to 50 check-only retry receipts in `checkAttempts`. The original failed turn remains in history. A restart with unconfirmed work requires inspection. Clients must never infer eligibility from text, exception strings or the presence of a diff.
