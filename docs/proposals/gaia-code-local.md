# GAIA Code local preview

This local development preview supports a combined host or distributed processes with one Code owner. Keep it off public endpoints. The Calendar acceptance host is a separate test harness.

For paired clients, see [speech settings, voice commands and task approvals](gaia-code-speech.md).

## Enable a managed checkout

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

## Administer a local repository

An administrator with direct access to the backend machine can grant a small, reviewed repository in the JSON file. Run from the framework root, substitute the actual user ID and keep the command in one argument.

```sh
node apps/code-frontend/tools/repository.ts grant /private/code.json demo /srv/approved/demo develop USER_ID 'node --test'
node apps/code-frontend/tools/repository.ts list /private/code.json all
node apps/code-frontend/tools/repository.ts revoke /private/code.json demo
```

Grant creates an interactive target with a shell and no push destination. It checks the selected branch, an approximate snapshot size and common restricted paths. It cannot prove future commits or the repo history contain no secrets. Review the branch yourself. Do not run concurrent config writers. Stop active jobs before revoking a target. Existing data is retained. This command administers a backend-local copy. Pairing a client does not allow that client to grant its desktop filesystem.

## Try the workflow

In Assistant open **Code** or **Delegate a coding task** in a saved chat. Select the repository and submit a task. Only the submitted prompt goes into the separate coding conversation. The model can list files, read, edit, review and run the configured check. Human-only actions use a separate API. Close the panel to continue chatting. Reopen it to inspect progress. One queued follow-up can start automatically after the current turn reaches review. Stopping cancels the active attempt and drops the queued follow-up. After a backend crash, uncertain jobs are blocked for inspection.

### Recovering a retained checkout

A paired interactive client can use **Inspect retained changes** after an interrupted run when the host already recorded a base commit. This takes a snapshot without replaying commands, messages, queued follow-ups or Git actions. Read the diff, then choose **Verify retained checkout**. The host checks the saved revision and branch again. The new review carries no passing evidence until you rerun checks. A missing base, conflicting branch, uncertain publication or hosted Git destination may require manual review on the host. This single-host flow does not elect a new writer across multiple replicas.

Build the separate image from the framework root.

```sh
docker build -f apps/code-frontend/Dockerfile -t gaia-code-web:local .
docker run --rm -p 127.0.0.1:24566:8080 -e CODE_API_ORIGIN=http://host.docker.internal:3001 gaia-code-web:local
```

Use a backend address reachable from the container. The web proxy exposes only the Code API and strips cookies. In Assistant choose **Pair GAIA Code**, enter the one-time code in the separate app within two minutes and select the task. A new code replaces the previous unused one. The one-hour access token uses session storage in the web app. Disconnect revokes the credential. A paired client can access all Code sessions within its user's repository grants. It cannot pair other devices or read ordinary Assistant chat history with that token. Treat pairing codes as secrets.

An optional `VITE_GAIA_CODE_ORIGIN` on Assistant web enables **Open in GAIA Code**. Use the HTTPS origin of the separate app or an HTTP loopback origin during development. Only the task ID travels in the link. A new tab may require pairing. No task is created by following a link.

Code projects organize session IDs per owner. They are separate from personal projects and confer no repository access. A task can be pinned and belong to a project. Recents includes unassigned tasks. Archiving a finished task hides the current version in Code. Restoring it or receiving new activity brings it back. Removing a project retains its tasks and checkouts.

In Changes compare the branch, most recent agent turn, committed work, all uncommitted work, staged or unstaged changes. Older sessions may lack a turn snapshot. Use the file navigator to jump to a patch, or open a file in the editor. Stage and unstage by file in the respective comparison views. Resolve partial staging before committing. Filters affect the display only. Side chat asks a separate question about the checkout and cannot make changes. New model calls may incur charges.

Review the diff, edit a file, rerun checks and verify the changes in Assistant. Restoring a checkpoint replaces the checkout and clears current checks. Recheck before committing. Commit creates a local branch commit. For local integration tests only, an administrator may add `publish` to a target with the absolute path to an empty, trusted local bare repository without hooks. Push requires its own explicit action and an exact commit match. The destination branch is fixed to `gaia/<session ID>`. Never use an untrusted Git target.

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

## Optional GitHub drafts

Disabled by default. Give one owner a managed target. Replace `publish` with exactly one GitHub credential source. For a GitHub App installation, configure an approved GAIA profile and install the app on the selected repository. Pin the numeric installation and repository IDs as decimal strings.

```json
{
  "github": {
    "repository": "example/project",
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
| Approved draft | Contents read, pull requests write |
| Read hosted checks | Contents, checks and statuses read |
| Reconcile an uncertain push or draft | Contents read, plus pull requests read for drafts |

The server obtains a short-lived installation token for each operation. It confirms the repository ID, name and availability before using the reviewed refs. Unavailable profiles, changed destinations and expired credentials stop the operation. There is no fallback to a broader credential. Changing a grant invalidates previously bound tasks.

For a separately managed token, use this alternative.

```json
{ "github": { "repository": "example/project", "credential": "GAIA_CODE_GITHUB_PROJECT" } }
```

Set the named environment variable on the backend with an expiring repository-scoped token authorized for contents and pull requests. Keep tokens out of the JSON, checkout and client. Check the destination and repository visibility independently. Only an authenticated human in Assistant can approve a GitHub push and then separately open a draft. The paired client and agent cannot approve these actions. The adapter checks the expected base and head against GitHub. If an operation has an uncertain outcome, inspect the remote before doing anything else. There is no automatic retry, CI approval or merge.

## API and verification

### Run details and progress

Each new agent turn records an optional `history[].activity` in the authorized
session detail. The Code run ID identifies the turn attempt, including checkout
preparation and verification. Timers use its server timestamps. Older turns
retain their original model and answer without invented timings.

Open **Worked for** for the ordered timeline or choose **Inspect run** from
the message menu. The timeline records public milestones, general tool
descriptions and completed context compactions. The main agent may send a
brief update via `code_workspace` with `action: "progress"` and `content`.
This does not pause the task. **Show reasoning** is available for completed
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

When `questions` is enabled, interactive coding runs may call `code_workspace` with
`ask` and continue independent work. Only the main run may ask. Use `pollAnswer`
to consume a reply once. The server accepts one pending question at a time per task.
The client sends the question ID with an answer or skip to `POST /sessions/{id}/answer`.
A late answer starts a follow-up with the session's normal permissions. A skipped
question never starts a new run. When a response is lost, read the session again
before acting. Do not automatically resubmit an answer.

Clients can watch the existing version stream and refresh the session snapshot.
`compaction.state` describes the latest context operation. Success follows the
durable context write. Context window measurements and intermediate inputs stay
out of the session payload. A client that reconnects can see the completed state without
receiving the start event. The Local Agent only executes scoped workspace requests.

When `renameSessions` is enabled, send the exact previous title and a new single-line
title to `POST /sessions/{id}/rename`. A conflicting rename returns 409. Project rename
and assignment use the existing versioned organization API.

The [preview OpenAPI description](gaia-code-v1.openapi.yaml) documents the optional router. Keep this API private until it has been qualified alongside the stable SDK. Check capabilities and the specific repository grant before rendering a control. List responses cover at most 100 authorized tasks. The Assistant chat panel supplies the same `origin` conversation ID on every page to avoid scanning unrelated tasks. The server applies ownership and repository authorization on every page and rejects this filter for paired Code credentials. Follow `next` as the URL-encoded `cursor` and keep the newest version of each ID. A version stream is a short-lived notification channel. Read the authorized snapshot to recover after disconnecting. Do not retry uncertain commands with a new request ID.

For the paired worktree browser check set `GAIA_CODE_QA_LOCAL=true` and provide a passing review with an added file and an edited file. It checks the host path control, permissions, patch download and line-number columns. The check does not alter the repository.

For a browser regression check, create a disposable reviewed task with several uncommitted text changes and a last-turn snapshot. Use a loopback preview. Supply `GAIA_CODE_QA_URL` (origin), `GAIA_CODE_QA_SESSION` (task ID) and `GAIA_CODE_QA_PAIR` (a fresh single-use pairing code) privately to the test process. Optionally set `PUPPETEER_EXECUTABLE_PATH` for an existing Chrome installation. From the Framework root, run the following.

```sh
node packages/backend-core/test/acceptance/code/workspace/managed-browser.ts
```

The test validates JSON response shapes against the preview contract. It checks all six comparisons, file navigation, split view, comment cancellation, phone and tablet widths, and sign-out. It rejects network writes except exchange and logout. It never sends a follow-up prompt or approves a repository change.

## Boundaries

The combined host owns the SQLite journal, file index and running jobs. Do not share this directory between backend replicas. Durable reservations prevent duplicate actions. Restart does not resume interrupted model jobs. PostgreSQL can arbitrate a single active writer and store encrypted recovery checkpoints. Retention, fencing, signing and deployment remain operator responsibilities. Qualify hosted CI, external identity, publisher trust and each client on the intended deployment before using real repositories.

## Work on a repository through a paired Local Agent

The dedicated mode of the existing agent registers a single signed workspace action. Existing agents retain their previous actions. Keep the agent configuration, signing files, audit records and backend configuration in private directories with user-only permissions. On Windows, set an appropriate directory ACL before granting access. Use separate directories for the original repository, worktrees and private records. This preview assumes one trusted operator, a trusted local Git installation and a trusted repository. It does not sandbox Git metadata or defend against a malicious host process.

1. Build the Local Agent package and CLI. Choose a reviewed, local, non-bare Git root and an existing branch. Create a private worktree parent outside the repository. Select a Docker image the agent has already pulled by immutable digest. It must supply Node and a POSIX shell. From the Framework root, run the grant command on the machine holding the repository.

```sh
node apps/local-agent/dist/index.js --code-config /private/agent/grants.json --code-grant example --repository /src/example --branch develop --worktrees /private/worktrees --check 'node --test' --image "$PINNED_IMAGE"
```

2. Pair the agent with your private backend using the usual Local Agent credentials in the environment. Do not pass credentials in arguments. Supply both approved roots. Keep the process running.

```sh
node apps/local-agent/dist/index.js --auto-session --reconnect --code-config /private/agent/grants.json --root-dir /src/example --allow-root /src/example --allow-root /private/worktrees
```

3. On the development backend, bind the grant to the registered device ID and one authorized owner. The helper reads the local grant metadata and records the signing file path. It is intended for a backend and agent on the same trusted machine. Cross-host secret provisioning is not automated. Do not copy keys into source control. For later connections, preserve the same registered device ID.

```sh
node apps/code-frontend/tools/repository.ts link /private/code.json desktop-example /private/agent/grants.json example OWNER_ID DEVICE_ID 'Development PC'
```

4. In a paired GAIA Code client select **New task** and the local host. Web shows the approved branch tip and a bounded list of changed paths. When supplied, `expectedBase` must match the tip on the host. The checkout starts from the selected local commit. Staged, unstaged and untracked edits remain in the original directory. A new branch and linked worktree use the task ID. Opening the working folder reveals its path on the host. Other devices cannot use that path to grant access.
5. Review files, edit, stage or unstage and rerun the fixed check. The editor checks a SHA-256 hash of the bytes it read. The agent builds a temporary Git index for comparison without staging IDE edits. Recheck after external edits before trusting historical evidence. Checks run in a disposable, network-disabled container without a host mount. No shell, interactive terminal, checkpoint restore or publication is exposed on this target. Omitting the check leaves verification unavailable and prevents a verified commit. A commit updates only the task branch. **Changes → Diff settings → Download patch** exports complete text comparisons for local review.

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

**Manual pairing.** Use a human GAIA session and open **Code → Pair GAIA Code**. Exchange the code before the displayed deadline (two minutes by default). Generating a new code replaces the unused one. Exchange is atomic. Each paired credential is scoped to Code and lasts at most an hour. Keep it out of URLs and logs. In Assistant, **Paired sessions** shows expiration times and lets the owner disconnect one client. That blocks further requests. Stop running work separately.

The API checks the current account status, human identity, role, authentication session version, allowed models and repository grants. Pair again after an authority change or the first upgrade from an unbound credential. A paired Code client cannot issue new pairings, disconnect other clients or approve hosted GitHub publication. Use TLS and a private journal directory. Avoid request-body logging for exchange and socket authentication.

**Unsent changes in Code web.** When a pairing ends unexpectedly, the tab hides the workspace and keeps the current prompt and unsaved file buffers in memory. Reconnect from the same tab. The client checks the account and grant scope, the repository and access to the original task before showing the draft. A different scope or a denied task discards it. A connection failure during that check allows another attempt. The original file revision still applies, so reread conflicting edits before saving. Reconnecting never submits the prompt, runs a command or approves publication. Reloading or closing the tab loses the in-memory draft. Explicit disconnect discards it.

**Keeping existing file edits through a reload.** In Files, choose **Keep draft in tab**. The web app keeps one explicit snapshot of changed, existing files per task. Use **Update tab draft** after further editing. Browser storage limits apply. New files, the merge dialog, prompts, commands and approval decisions are excluded. After reloading in the same paired tab, open Files and choose **Restore tab draft**. Restore requires a fresh authorized read of each original file and an exact match of its path, revision and content. It changes only editor buffers. Save each file separately. **Discard tab draft** removes the snapshot and retains open buffers.

The snapshot is encrypted with a key derived from this pairing and task context. It uses session storage on secure origins with Web Crypto. A page script with access to the pairing in that tab can also read its edits. Disconnecting or losing the grant clears these snapshots. Closing the tab or switching browsers is outside this recovery path.

If the connection fails after sending a task, check the session before retrying. In the same tab an unchanged retry retains the request ID and original submission, including the reviewed base or queued attempt. Editing the request or selecting another model creates a new submission. A conflict requires reviewing current state first.

For Google sign-in, register the Assistant origin that renders the sign-in button in the Google web client. A separate Code origin goes in the GAIA pairing configuration. See [Google sign-in setup](../docs/deployment/google-sign-in.md). A Google `400 origin_mismatch` happens before account selection. Check scheme, hostname and port before investigating account permissions.

### Production access policy

Configure the combined process or the single Code owner in a
[distributed deployment](#distributed-apis-and-runs-workers). Keep
`GAIA_CODE_CONFIG` outside the checkout and restrict its permissions.
With `NODE_ENV=production` or `GAIA_ENV=production` the Code host requires an
explicit access policy. Add this member to the existing Code configuration
and adapt the allowlists to the deployment.

Before testing an identity provider, run the [anonymous route checks](../../packages/backend-core/test/acceptance/code/README.md).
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

The API validates the GAIA access-token audience through the human-session middleware. A Code token never provides general GAIA access. Exchange consumes a code once. The resulting token inherits the original authentication time and parent session. Logout, expiry or revocation of that session cuts off paired access. Re-pair devices after upgrading older unbound credentials. Code checks role, client, assurance, grants, models and policy again on access. Avoid tokens in addresses, command lines and diagnostics.

Set pairing lifetime to 15–120 seconds, device lifetime to 60–3600 seconds and approval freshness to 60–86400 seconds. Production defaults are 120, 3600 and 900 respectively. Pairing, creating a schedule, restoring a checkpoint and Git approval require recent authentication. Sign in again and issue a fresh pairing when required. Renewing a token alone cannot make a stale login recent. Already accepted work and approved schedules have separate lifecycles. Stop or cancel them explicitly. A changed authorization invalidates matching future schedule launches.

**An open agent connection.** When both peers support renewal, the agent requests a fresh scoped credential after 70% of the socket credential lifetime. The current 600-second lifetime gives a seven-minute renewal interval. The server authenticates the existing connection and verifies the replacement user and session before acknowledging it. The device credential stays out of socket messages. This does not extend the underlying device session, renew an expired account grant or lift revocation.

**After a network outage.** Code mode enables service reconnect by default. Use `--no-reconnect` or `LOCAL_AGENT_RECONNECT=false` to opt out. With `--auto-session`, use a supported device credential and the same device ID and private Code configuration on restart. An explicit session ID can only resume while that session remains valid. If the helper has stopped, start it again with those settings or reconnect from the tray. Replace revoked or expired credentials through the approved sign-in flow. Once online, refresh the saved review. Inspect any changed checkout and run checks before publishing. Clients must never resend a pending write on reconnect.

**Active pairing.** The optional top-level `accessRenewalSeconds` is an absolute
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
they reconnect. If access has expired, pair again and reopen the task.
Do not resubmit a prompt to recover a dropped connection.

### Model, reasoning and permissions

The repository picker identifies the approved checkout source, its base branch
and the host that runs work. Projects group sessions and play no part in
granting repository access. Set `models` to the allowed provider/model IDs
and include the default `model`. Clients offer effort choices from
`reasoningEfforts[model]`. Auto uses the model default. None is an explicit
level when available. The server revalidates a saved choice before launching
queued work. Search by model or provider. A search changes the list, keeping
the selected model until you choose another one. The number in **Show reasoning**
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

The internal [workspace call](gaia-code-worker.openapi.yaml) requires mutual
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
Each user must still enable suggestions in chat. Only the authenticated
actor ID goes to the owner for a draft access check. The user reviews the
instructions and selects a repository before work starts. Status observation
tools currently need a combined process.

One machine can host every process. Multiple machines are useful for separating
queue processing from API traffic. Put workers on a private network with access
to the same PostgreSQL, Redis, required model providers and trusted owner.
The listener binds only to loopback. Use a private authenticated tunnel between
loopback ports when processes do not share the same network namespace.
Keep the mTLS checks inside the tunnel. No checkout mount or public worker
endpoint is needed. Losing the owner interrupts Code operations even if
other workers are healthy.

For a transport regression check, build backend-core and run
`node packages/backend-core/test/acceptance/code/workspace/worker-transport.ts`
from the repository root with OpenSSL 3 on PATH. It creates a disposable CA,
verifies worker identity and rejection paths, and removes the test keys.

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
- For a dirty generation reconnect the original disk. If lost, stop and reconcile the last verified backup and any external effects manually. Check pending publication receipts against the remote. Never replay a push, draft or destructive change automatically. A supervisor remains responsible for promotion and routing. See the [two-computer partition drill](../../packages/backend-core/test/acceptance/code/README.md#repeat-the-automatic-partition-exercise) for a disposable rehearsal. Missing management access must block promotion until an independent mechanism confirms the old writer is isolated.

After building backend-core, run `node packages/backend-core/test/acceptance/code/storage/standby.ts` and `node packages/backend-core/test/acceptance/code/storage/replicated-storage.ts` from the repository root. The default drill uses two disposable PostgreSQL 17 containers, streams WAL, promotes a physical standby, restores a receipt, interrupts a writer and exercises refusal cases. Add `--with-api` to the replicated-storage command to exercise production-mode authorization, the GAIA API, checkout edits, scheduling and a real local Git push after promotion. Use `--sync --replicate-identity` for a two-promotion replay and GAIA session recovery drill with three isolated pgvector containers. This option includes the API test. The test stops the Code host before terminating the primary. It does not provide automatic promotion, independent host fencing or production identity-provider configuration. If Docker has exhausted its address pools, provide a free private subnet in `GAIA_TEST_DOCKER_SUBNET`.

### Desktop installation

See the [Windows installer](../../apps/local-agent/installers/windows/README.md),
[Mac package](../../apps/local-agent/installers/macos/README.md),
[Linux packages and login service](../../apps/local-agent/installers/linux/README.md)
and [Windows and macOS update contract](../../apps/local-agent/installers/UPDATE.md).
See [qualification results](../../packages/backend-core/test/acceptance/code/PHASE-8.md)
for the tested platforms and remaining release checks.

A trusted signature lets the installer and updater check who published a package and whether its contents have changed. This matters because the Local Agent can run commands and work on approved folders. Verify the expected Windows publisher or Apple Developer ID and notarization before distribution. These checks do not authorize repositories or replace runtime permissions, code review or the separate approval to publish Git changes.

## GitHub checks

After a hosted push, refresh checks from the task review. The repository token needs read access to checks and commit statuses in addition to its publication permissions. The API reads the latest check runs and combined statuses for that SHA and verifies the remote head before and after. It inspects up to 100 of each. A partial response, no successful checks or an unknown conclusion cannot produce a passing result. This is a snapshot of reported checks. Repository rules and required reviews still apply.

## Recovering interrupted publication

Before sending a push or draft request, the backend records the intended action, request ID and exact commit in the private journal. It also records the proposed title for a draft. A restart with that operation outstanding blocks further changes. **Verify retained checkout** in a paired Code client compares the retained tree, branch, staged content and destination. It can confirm a matching published commit, or a single matching open GitHub draft. The operation uses read-only remote calls. It clears previous check evidence and persists the recovered receipt with the task. Rerun checks before further publication.

If the remote result is missing, ambiguous or different, keep the task blocked and inspect it with the repository administrator. Never delete a receipt to force a retry. This recovery requires the original volume and assumes a single active writer. It does not reconstruct a lost checkout or infer that an interrupted write had no effect.

## Git publication safeguards

Publication requires the reviewed tree, complete passing checks and separate approvals. The server requires the destination ref to match its last publication or be absent on the first push. The next commit must descend from the prior publication. A remote read verifies the new tip. For GitHub drafts the API checks the reviewed base and head, repository names, branches, title, draft state and PR number. If a response is lost, the adapter searches for the matching open draft without repeating the POST. Unexpected or ambiguous results require operator review. Use a disposable repository to qualify the hosted flow before enabling it.

## Prepare a coding task from Assistant

To offer suggestions, set `"chatDelegation": true` at the top level of the private JSON file selected by `GAIA_CODE_CONFIG` and restart the backend. Omitting the field disables the tool. Build the Assistant with `VITE_GAIA_CODE_PREVIEW=true`. Keep the personal Assistant tool policy and the coding profile separate.

1. Open **Delegate a coding task** in a personal chat. Use **Code settings** in the panel header to enable **Suggest coding tasks in personal chats**. The model must support tools and the effective tool policy must allow `prepare_code_task`.
2. Ask for repository work. The model can propose instructions in the conversation. Review them for sensitive information. The suggestion alone creates no checkout and grants no permissions.
3. Choose **Review coding task**, select the approved repository, branch and host from the available targets, select a model and edit the instructions. **Start task** submits those instructions to a separate coding run. The rest of the personal conversation stays in Assistant.
4. Close the panel to return to the conversation. Reopening it in the same mounted chat preserves edits to a pending proposal or an unsent new task. Closing and reopening a manual task after an uncertain launch reuses the same submission ID for unchanged inputs. A reload can recover the original proposal from the transcript. Check the linked task before retrying an interrupted submission. Reusing the same proposal ID with different inputs can cause a conflict.

On desktop, drag the panel edge or focus it with Tab and use the arrow keys. Shift increases the step. Double-click or press Enter to reset. Browser local storage holds the width. Session storage holds only the last selected task ID for this account and chat. It is matched against a fresh permission-filtered list before reuse.

## Review individual hunks

Update the backend, executor, paired Local Agent and web client together. In a paired Code client with interactive checkout access, open **Changes** and choose **Unstaged** to stage a hunk or **Staged** to unstage it. Inspect the other scope to verify the index. The working files stay intact. The server compares the selected hunk with the current Git diff before applying it. Refresh if the file or index changed.

Use a complete, unfiltered text diff. Hunk controls are unavailable for incomplete comparisons, renames, mode changes, binary files and views that hide imports or whitespace. An unsupported host must reject a hunk action without staging the entire file. The preview still commits the exact reviewed tree. Resolve any partially staged state and rerun checks before requesting a commit.

## Compare work across two repositories

In GAIA Code web, open **Linked tasks** after starting two tasks. Optionally narrow
the choices to a Code project. Select two distinct tasks, including tasks on
different repositories. The panel shows saved reviews, model, host, branch,
revision, changed paths and check output. Expand a check to see the last 8,000
characters. Use **Open task** for the full review or **Refresh** for new results.
A saved check describes its recorded revision. It cannot certify a new checkout.

**Rerun both checks** asks each writer independently. One may finish while the
other fails. A lost acknowledgement offers **Retry request** on the affected
task with the same request ID, version and payload. Refresh after a conflict.
When the paired server advertises `linkedChecks`, it saves the latest ordered
pair for this account before dispatch. The record contains two task IDs,
versions, review revisions and independent request IDs. Reopen **Linked tasks**
and choose **Open last check pair** after a restart. **Resume pending checks**
reuses the original IDs only for unchanged, authorized reviews. Completed or
advanced tasks are excluded. Opening the pair never submits anything. Forgetting
a pair clears the record and leaves both tasks running. A new pair replaces
the previous record. Older servers keep retries in the open panel only.

Use **Prepare handoff here** on the destination. Type instructions or insert the
other agent’s last summary, remove anything private, choose a permitted model
and select **Send handoff**. The selected model receives those instructions
within the destination session. Treat imported summaries as untrusted text.
The panel does not attach the source transcript, checks, files or credentials.
Each destination retains its own access checks and publication approvals.
It cannot combine commits, authorize publication or roll back both tasks as a
transaction. Routines are excluded from receiving handoffs.

### Verification

Run `yarn workspace @gaia-framework/code-frontend test`, then the workspace's
`lint` and `build` scripts. For a live exercise, use disposable repositories with
one passing and one failing check. Drop one response after the server accepts
a rerun. Retry only that task, verify the identical request ID and check both
versions. Approve an edited summary on the destination with a different model.
Verify that the peer's version stays unchanged. Revoke a grant or advance a
version in a second client and confirm that the panel requires a fresh review.


## Advanced workflows in the local preview

| Workflow | Available scope | Limits |
| --- | --- | --- |
| Linked reviews | Web, WinUI, SwiftUI and Android Code apps | Two independent writers. One saved pair per account. No automatic handoff or shared transcript. |
| Revision comparison | Web, WinUI, SwiftUI and Android, interactive managed repositories | Select two distinct retained revisions. Arbitrary remote refs are excluded. |
| File merge | The same Code clients, interactive managed repositories | Compare a regular text file present in the task, the common base and the configured source branch. This does not merge an entire branch. |
| Branch rebase | All four dedicated clients on interactive managed targets | Clean unpublished linear commits only. Preview whole-file choices, then apply separately. |
| Debug controls | Paired clients with optional debugger images | Managed guests or an opted-in Local Agent. The host advertises runtime profiles. See [installation and limits](../../apps/workspace-executor/docker/debug/README.md). |
| Checks before a routine | All Code clients and the shared HTTP API | Set `requiresPassing` to a checks routine ID. The latest saved run for its current definition must have passed. A missing, running or failed run blocks a manual request. A scheduled occurrence is consumed without dispatch. No backlog or automatic retries. |
| Managed extensions | Paired Code clients, interactive managed target | Operator-defined commands run against a snapshot in a network-isolated guest. Results describe that revision and are untrusted. |
| Android WebView capture | Standalone developer tool | Static local HTML, fresh API 37 emulator and app-only PNG. No connected phones or personal AVDs. |
| Linux agent | x86-64 Linux guests and Debian 12 ARM64 | Test DEB, RPM and APK installation, update, rollback, grant preservation, revocation and removal. See [Linux packaging](../../apps/local-agent/installers/linux/README.md). |

### Previewing files in a checkout

In a paired interactive session, open **Files** and select a Markdown or
HTML file. Switch between **Preview** and **Source** to compare the rendered
document with the text you are editing. **Copy page** on web and Android
and **Copy file contents** on Windows copy the current source, including
unsaved edits. Switching views does not save changes or rerun checks.
Review the source before sharing it.

| Content | Where to review it |
| --- | --- |
| Markdown | Preview headings, tables, lists, links and fenced code. Open Source to edit the original formatting. |
| Static HTML | Inspect text, layout and styles offline. A page can use up to four relative CSS files from the same checkout with a combined budget of 256 KiB. |
| Interactive site | Choose **Run app** on a saved HTML entry to open a separate Chromium session. The rendered file remains available in Files. |
| Other text files | Open the file in the source editor. The existing 256 KiB limit applies per text file, independently of the repository size. |

The preview uses the same authenticated file reads as the editor. It does
not expose the checkout as a web server. Browser resources, fonts, scripts
and network access are restricted, so a static page can look different from
a running app. File switching uses the selected task's checkout. The managed
backend resolves a literal Git path and checks the blob size before reading
its content. If the reviewed task changes during a read, reload the review.

#### Interact with an app

On web, Windows and Android, opening Markdown or HTML goes straight to
the document preview. You can read and copy a page without starting any
project code. A page that only mounts a JavaScript component may have no
visible HTML until you run it.

Save the files you want to test, select the HTML entry and choose **Run
app**. Click or tap the rendered app, focus a field to type, scroll and
follow links within the app. Back and Forward step through the app's
history. Reload refreshes the same snapshot. To include new saved changes,
stop the app and launch again. The browser uses the task's existing
interactive session. Guest changes do not write back to the checkout.

The page follows the size of its pane. Resizing preserves form values and
navigation history. Zoom magnifies the picture independently of app layout.
Older pinned images still use the original 1280 × 720 layout.

An active interactive session has no fixed end time. Successful authorized
reads and input renew a 30-minute idle timeout. Visible clients can renew
without requesting new frames. Hidden views should stop polling. Stop the
app when finished to free a slot immediately. Revocation, a lost host,
a changed checkout or expired credentials can still end access.

The host needs permission to run an isolated session, Docker and the
[optional Chromium image and policy](../../apps/workspace-executor/docker/debug/README.md).
The guest starts a local development server with preinstalled dependencies.
It has its own temporary browser profile. GAIA credentials and the user's
browser cookies stay outside the guest. Use test data in forms. The app
can read text entered into its fields. External APIs require explicit
operator configuration. Live input is available only with a compatible
server and guest image.

### Reviewing changes and using the debugger

The repository configuration selects a check command. It may be as narrow
as a syntax check or run a full project test suite. In a managed task it
runs on an isolated copy with networking disabled. Supply the toolchain
and dependencies in the approved image. A zero exit code means the
command succeeded. It does not certify the entire task or replace hosted CI.

Checks describe the saved revision. **Checks failed** means at least one
configured check returned a failure. Open Verification to see the command and
output. **No check results** means there is no evidence for this revision,
including after edits or restores. **Checks incomplete** indicates an unknown
outcome. Only a complete review with all configured checks passing qualifies
for the existing publication flow. Approval remains a separate step.

In web Files, save your work and select **Merge**. Resolve each block with
the current text, incoming text, both or a manual edit. Compare the base as
needed. Saving records a file edit and retains the prior checkpoint. Reopen
the comparison if the target tip, file or task changed. Rerun checks. The
source is the configured local mirror, which must already be up to date.
This operation does not fetch remote refs, push, create merge commits,
resolve renames or handle binary files.

For an entire task branch, select **Rebase** after committing the changes
locally. The source is the operator's approved local mirror. Refresh the mirror
before starting. Each commit is replayed onto that tip with Git merge-tree,
using a temporary index. Choose the complete task or upstream version of a
conflicting text file, binary file or set of related rename paths. A choice
can discard the other side's changes. Review each round before **Apply rebase**.
The operation retains the old head at `refs/gaia/pre-rebase/<old-sha>`.
It rewrites the task's local commit IDs and clears verification. Rerun checks
and review the result before any publication.

Use recent Git with `merge-tree --write-tree --merge-base`. The preview
limits replay to 256 linear commits and 256 conflict decisions. Published
branches, rewritten upstream history, merge commits, unsafe paths and
unsupported file types need separate review. Binary diffs still block
automatic publication. Never force-push a rebased task.

### Enabling structured debugging

Follow [the debugger image guide](../../apps/workspace-executor/docker/debug/README.md)
to install individual profiles. The standard execution image stays unchanged.
Deploy the matching Code owner, Runs worker and Local Agent versions together.
Only the host of the isolated checkout needs the images.

On a paired target with `shell` and `interactive` enabled, choose **Terminal**
and open the debugger. Set a relative entry file and optional first breakpoint.
The controls follow the selected runtime. An isolated launch always starts from
the reviewed revision. Restart keeps the session's breakpoints and watches.
Human-operated debuggers share the renewable session. Automated debugger
runs retain a separate five-minute safety budget. A workspace check uses
its own snapshot and never depends on debugger output.

For manual agent investigations, grant `agentDebug: true` only on selected
managed targets. Require recent authentication via your deployment policy.
The user must also allow debugging for this turn or session. Debugger output,
selected variables and browser text can be sent to the model. The client
can inspect revision-labelled captures under **Browser evidence**.
A passing test or screenshot does not authorize publication.

### Operator configuration

Add `requiresPassing` to the downstream routine. Both targets must be granted
to the same account. The prerequisite must be an independent checks routine
without a prerequisite of its own. The result describes the saved upstream
revision, which may differ from its current remote branch tip. Publishing
still requires a separate decision.

```json
{
  "routines": [
    { "id": "library", "name": "Test library", "targetId": "lib", "kind": "checks" },
    { "id": "app", "name": "Test app", "targetId": "app", "kind": "checks", "requiresPassing": "library" }
  ]
}
```

For an extension, add an entry to `extensions` in the Code configuration.
Use a trusted image with Node, a shell and any required tools, pinned as
`registry/repository@sha256:<64 lowercase hex digits>`. Never put credentials
in a recipe. Authorized users can read its command. A configuration example
can be generated with the following command from the Framework root.

```sh
node apps/code-frontend/tools/browser-check.ts app "$PINNED_PLAYWRIGHT_IMAGE" index.html phone
```

The browser recipe supports phone, tablet and desktop viewports. Use it only
with trusted static fixtures. Recreate any old recipes and provision the
[Chromium profile](../../apps/workspace-executor/docker/debug/README.md#chromium-isolation)
on the Docker host. The generated recipe declares `sandbox: "chromium"`
and leaves Chromium sandboxing enabled. This profile is limited to approved
browser checks and debugging. No general shell permissions change.

A check reports the requested and actual layout widths, title, images without
alt attributes and a small capture when it fits the output limit. The requested
widths are 390 px for phones, 820 px for tablets and 1440 px for desktops.
The check fails on a different layout width, horizontal overflow or missing alt
attributes. A phone rendering a 980 px layout may be missing a viewport meta
tag even if the entire page appears to fit. Run these checks alongside
accessibility reviews and physical-device tests.
The terminal shows the exact command before execution. Removing the entry
or changing its command, image or target grant invalidates the extension
revision. The host rechecks running extensions every 500 ms and before
returning output. Removal does not revoke ordinary terminal access, which
is a separate grant.

For a separate native rendering check, set `ANDROID_HOME` and `JAVA_HOME`
to the Android SDK and JDK 17 or later. Install platform 37.0, build tools
37.0.0, emulator, platform tools and the Google Play x86_64 API 37.0 image.
Run from a trusted checkout with Node 24. Supply one self-contained HTML file
up to 256 KiB and a new output filename. The tool disables JavaScript,
file access and network loads, and records hashes for the input and PNG.
Use a local disk with room for a fresh AVD. Set `GAIA_PREVIEW_TEMP` to choose
a scratch directory.

```sh
node apps/code-frontend/tools/android-check/capture.ts example.html phone.png phone
node apps/code-frontend/tools/android-check/capture.ts example.html tablet.png tablet
```

### Installer and availability boundaries

The manual `code-macos-installer.yml` workflow builds two ad hoc test versions
from the same revision on a GitHub-hosted Mac. It checks the receipt, app version
and embedded helper after each Installer transaction, simulates failed validation,
restores the earlier package and removes it. Use a disposable hosted guest.
For a developer Mac use `apps/local-agent/installers/macos/test/test-payloads.sh` on an isolated sparse APFS image.
Neither rehearsal qualifies Developer ID trust, notarization or a real user upgrade.

A standalone deployment can use backups and manual recovery. Keep the previous
writer offline until restore and authorization checks pass. Before claiming
automatic cross-site recovery, exercise external fencing, independent routing,
replicated state, isolation and failback in separate failure domains. Stopping
a local process does not test loss of the entire host.

## Debugging a Windows application

In GAIA Code for Windows, choose **Debug a local Windows app**. This separate desktop flow requires explicit approval, a trusted unpackaged x64 .NET build, matching portable symbols, local source and the supported NetCoreDbg archive. Attach is restricted to the app started from that debugger window. Local builds run with the current Windows user's permissions. A remote request or a model cannot start this desktop debugger. Use the isolated Code debugger for untrusted projects. See the Windows client README for build and adapter requirements.

## Saved check groups

On a server advertising `checkBatches`, open **Linked tasks → Check a group of tasks** in GAIA Code web or the corresponding Linked tasks view on Windows, Apple and Android. Choose two to eight reviews. The server validates all selected versions and revisions before replacing the previous group. The saved group belongs to the current user. It is separate from paired handoffs and is hidden as a whole if a member becomes inaccessible.

Clients submit checks in small batches. An accepted request can still produce a failed test. Open the individual tasks for their results. Closing the app leaves accepted operations running. Resume uses the original request IDs for unchanged reviews only. A changed review requires a fresh selection. Forgetting a group does not cancel work. The client must stay open for pending submissions. To start independent work on fresh checkouts, use a server workflow.

## Approved routine workflows

In a paired GAIA Code client, open **Routines → Workflow**. The server must advertise `workflows`. Add two to eight different operator-approved routines in execution order. For each step, choose earlier steps that must pass. A required check from the routine definition always applies. Review each repository, host, instructions, mode and model before starting. A review agent can inspect a checkout. A maintenance agent can edit its own checkout. Neither receives another task's transcript, secrets or publication approval.

One plan per owner can be active. The server starts up to two tasks concurrently. It accepts a dependent step only after its prerequisites have saved passing checks. A superseded required check, missing result or changed task version blocks pending work that depends on that result, including indirect dependencies. For example, if Build changes after Review starts, Review keeps its actual result but cannot unlock a pending Verify step that depends on it. Independent branches can still finish. **Complete** means scheduling has finished. Inspect the per-step status and open a task for its logs or changes.

Closing the workflow panel leaves the dispatcher active. New launches require the originating pairing, parent session, authority, repository access and routine definitions to remain valid and stop after one hour at the latest. Signing out or revoking the grant blocks pending launches. **Cancel pending** only prevents additional starts. Stop already accepted tasks individually.

A paired client reads the latest plan via `GET /code/workflow`. To submit, use `POST /code/workflow` with a unique `requestId` and ordered `steps` containing `id`, `revision` and `after` (routine IDs). Send `{ "cancel": "<workflow-id>" }` to stop pending starts. Reuse the request ID only with the original plan. The coordinator persists the launch intent before each submission and recovers from the task receipt. If the receipt is missing after interruption, the step is blocked for review. Inspect the existing tasks before approving a new plan.

## Capturing a review on an isolated Android emulator

On a trusted workstation with the Android capture prerequisites, run
`node apps/code-frontend/tools/android-check/session.ts <API-base> <task-id> index.html phone new.png`
with one fresh pairing code on redirected standard input. Use the full HTTPS URL ending in `/api/v1` or HTTP on loopback. Use `tablet` for the larger layout. Never include the code in the command line, environment, repository or logs.

The tool reads an authorized HTML file up to 256 KiB. It launches a new temporary emulator, then rechecks the task and file before writing the PNG and adjacent JSON receipt. A stale review invalidates the result. Keep both files private. This is a static WebView check without JavaScript, network or access to existing devices. It does not exercise a native APK or upload evidence. For interactive web apps use the sandboxed browser debugger and its [operator-approved service routes](../../apps/workspace-executor/docker/debug/README.md).
