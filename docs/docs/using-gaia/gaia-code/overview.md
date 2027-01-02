---
sidebar_position: 1
slug: /using-gaia/gaia-code
sidebar_label: Overview and setup
title: GAIA Code
description: Set up a coding workspace, pair a client and review a change on your GAIA server.
---

# GAIA Code

Start a coding task from **Code** in GAIA Assistant or connect a standalone workbench for the editor, terminal, browser and agent activity. Start in Chat to plan without a repository, or choose an approved repository to work in an isolated checkout. You can start an investigation on a phone, inspect the changes on a desktop and decide what to publish.

For automated reviews of GitHub pull requests, see the separate [Code Review Action](../code-review.mdx).

See the [web walkthroughs](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/code-frontend/docs/walkthroughs.md) for an example that starts on Managed Docker, switches to a paired computer and compares the two tasks.

## Find the right guide

| I want to… | Start here |
| --- | --- |
| Install a client and pair it | [Choose a client](#choose-a-client) and [run your first task](#run-your-first-task) |
| Stay signed in overnight or after a restart | [Choose how long to remember this device](#how-long-does-pairing-last) |
| Ask Assistant to work on a repository | [Delegate from a personal chat](#delegate-from-a-personal-chat) |
| Start a conversation without a repository | [Chat first and attach a repository later](./workspace.md#start-without-a-repository) |
| Open the same session in another client | [Session links](#open-the-same-session-in-another-client) |
| Approve repositories and control access | [Server configuration](./server.md) |
| Work across several repositories | [Approve a local folder](./server.md#approve-a-folder-of-repositories), [configure a group](./server.md#allow-one-chat-to-work-across-repositories) and [coordinate tasks in chat](./workspace.md#work-across-repositories-in-one-conversation) |
| Choose where a task runs | [Repository hosts](#where-tasks-run) |
| Name a branch, push changes or open a pull request | [Commit and publish a task branch](./workspace.md#commit-and-publish-a-task-branch) |
| Enable GitHub for a managed checkout or a Local Agent | [Configure GitHub publication](./server.md#optional-github-publication) |
| Inspect a checkout, run checks or debug a task | [Workspace operations](./workspace.md) |
| Delegate work by voice | [Voice calls and speech](./speech.md) |
| Connect an existing browser tab | [Connect Chrome](./chrome.md) |

## Delegate from a personal chat

You can start work in an ordinary GAIA Assistant conversation on the web, Android, iPhone, iPad or Windows. A GAIA Code app does not have to be installed or open. Your server needs [chat tools](./server.md#task-controls-in-personal-chat) and access to the repository. A Local Agent computer must also be online when the work runs.

In the web app, coding suggestions and task controls are separate choices for each account in that browser. Turning off either choice also updates your other open tabs. If you enabled suggestions in an earlier preview, turn them on again for your account. A suggestion only prepares instructions for your review.

1. In the Assistant web app, select **Coding tasks** above the message box in a new personal chat. In an existing chat, open **New coding task** or the linked task, then **Code settings**. Turn on suggestions to review the instructions first, or enable task controls to let GAIA start work when you ask.
2. Ask “Which repositories can you work on?” GAIA can look up your approved targets. If a project has several hosts, specify one. Try “Use GAIA Code on Managed Docker to fix the calendar week start and run the tests. Don't publish.” For a local checkout try “Use Calendar Reports on Studio PC. Review the date handling without changing files.”
3. Review the approval if prompted. The task runs separately. You can leave the chat, then reopen it to see the current state. Select the task to inspect its activity, answer a question or open the same session in GAIA Code.
4. Ask “What changed?” or “Did the tests pass?” for the saved result. Ask for another change to reuse the checkout, or ask GAIA to stop the active attempt. Stopping does not roll back edits. If several tasks are linked, name the repository.

A request to explain a snippet stays in chat. An attached file or a scratch calculation can use ordinary workspace tools. A desktop action uses the relevant device tools. Ask explicitly for GAIA Code when you want a durable repository checkout with a diff and checks.

If a repository is missing, use **Manage GitHub connection** to return to the same GitHub account in Assistant. Select the repositories in GitHub, return to GAIA Code and import the ones you want on Managed Docker. For local work, approve the folder and register it from the computer’s Local Agent. A connected account alone does not grant permission to run a task or publish it.

## Choose a client

| Client | Getting started |
| --- | --- |
| GAIA Assistant | Sign in and open **Code**, or delegate instructions from a saved chat. |
| [Web workbench](https://github.com/gaia-framework/gaia-framework/tree/develop/apps/code-frontend) | Run the development server below or deploy the [`code-frontend` container](../../deployment/container-images.md#pair-gaia-code). |
| [Android](https://github.com/gaia-framework/gaia-code-android) | Follow the Android project's build and install instructions for a phone or tablet. |
| [iPhone, iPad and Mac](https://github.com/gaia-framework/gaia-code-apple) | Choose the Apple target and follow its Xcode and signing instructions. |
| [Windows](https://github.com/gaia-framework/gaia-code-windows) | Follow the WinUI project's build and installation instructions. |

## Run your first task

### 1. Approve a repository

Start with a [working GAIA server](../../getting-started/setup.md), a signed-in user and a model that supports tools. For a first deployment use a combined backend, Git, Docker and a disposable repository with a committed test. Give the service account a private data directory outside the repository. Preload a trusted test image with the project's dependencies and pin its digest.

If your server already allows GitHub imports, [choose a repository in GAIA Code](./workspace.md#import-a-github-repository) using your existing GitHub connection. You can skip the server setup steps below.

Copy the [managed checkout example](./server.md#enable-a-managed-checkout) into a private JSON file outside the checkout. Replace the example paths, model, test image, branch and GAIA user ID. Apply the following settings and restart the affected services.

| Service | Setting | Purpose |
| --- | --- | --- |
| Backend | `GAIA_PROCESS_ROLE=combined` | Run the API and task owner together. |
| Backend | `GAIA_CODE_CONFIG=/absolute/path/to/code.json` | Load approved targets and users. In a container use the mounted path. |
| Assistant web | `VITE_GAIA_CODE_PREVIEW=true` | Show **Code**. The existing configuration name is unchanged. |
| Assistant web | `VITE_GAIA_CODE_ORIGIN` | Optional trusted workbench origin for task links and browser pairing. |

Assistant web uses `VITE_GAIA_CODE_ORIGIN` for browser pairing. See [session links](#open-the-same-session-in-another-client) for the workbench URL and native handoff.

Browser settings are public. Keep credentials, grants and bridge keys out of `VITE_` variables. Use HTTPS for remote access. Keep the Code owner and its data inside the trusted network.

### 2. Start the web workbench

For a source build use Node.js 24 and the Yarn version pinned by Framework. Run these commands from the repository root.

```sh
yarn install --immutable
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/code-frontend dev
```

Open the address printed by Vite. The development proxy expects `http://127.0.0.1:3001`. Set `GAIA_CODE_UPSTREAM` to use another trusted backend origin without `/api/v1`. In a container set `CODE_API_ORIGIN` and serve the workbench on port `8080` behind HTTPS. The proxy forwards the Code API and strips browser cookies. See [deployment settings](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/code-frontend/docs/development.md).

### 3. Pair a client

1. In Assistant web select **Code → Devices → Pair GAIA Code**. Leave desktop access off unless you need a specific Computer.
2. In the standalone GAIA Code app, connect to the same server. On a personal device, select **Stay signed in** if available. On a shared device, leave it off. Enter the one-time pairing code.
3. If you chose to stay signed in, return to **Code → Devices → Paired devices** in Assistant within five minutes. Compare the six digits with those shown in GAIA Code. Decline any unexpected request or mismatch.
4. For a matching request, [choose the duration](#how-long-does-pairing-last) and select **Approve device**. Return to GAIA Code and check the account, repository, host and base branch.

On the web, **Sign in with GAIA** also works when both apps trust each other's origins. Set `VITE_GAIA_ASSISTANT_ORIGIN` on the workbench and follow [access and reconnection](./server.md#access-and-reconnection). Pairing authorizes a client. A repository grant controls which work it can perform.

### 4. Review a change

Start with **Find the date filtering tests. Explain the boundary cases and leave files unchanged.** Expand **Worked for** and inspect the tools used. Then ask for a specific fix and a regression test. Review pending decisions, inspect **Changes** and run the configured checks. Confirm the results match the revision under review. A passing check from an earlier revision cannot establish that a later edit works.

## How long does pairing last?

**Stay signed in** lets GAIA Code reconnect after the temporary pairing window ends, even if that window is eight hours. **Until removed** is an optional duration for the same remembered device. Choose it in Assistant when approving the device.

| Where you use GAIA Code | What to select | When pairing expires |
| --- | --- | --- |
| Shared computer | Leave **Stay signed in** off. | When temporary access expires. Sign out before leaving the computer. |
| Personal computer, phone, tablet or browser | Select **Stay signed in** in Code and approve in Assistant with the default duration. | After 90 days of inactivity by default. Each successful device renewal restarts the countdown. |
| Dedicated computer such as a Mac mini | Select **Stay signed in** in Code, then **Stay signed in until removed** in Assistant. | No inactivity deadline. This option requires an installed app and [server support](./server.md#remembered-devices). |

For example, if you reopen the app on day 60 and it renews successfully, you have another 90 days under the default policy. You can quit the app or restart your computer. On return, use the same device account or browser profile. Clearing site data or losing the device key requires pairing again.

If you leave the app open and idle, you may see **Reconnect** when you return. Select it to refresh your tasks using the saved device key. As long as the device is still approved, you can continue without another pairing code.

Both remembered options use short-lived access tokens and the same repository permissions. Letting your Assistant login time out normally keeps the device paired. Signing out of the Assistant session that approved it ends that access. To remove just one device, sign out in Code or choose **Disconnect** for it in Assistant. If an action needs a recent login, sign in to Assistant and choose **Verify again** for the device.

### Can a task run overnight?

Yes. The server can keep working on an accepted task while the app is closed, even if temporary access expires. Keep the server and execution host available. If a Mac runs Local Agent, it must stay awake to execute commands. [Execution limits](./server.md#execution-limits) and approvals still apply. Reopen the existing task to check progress without sending the prompt again.

## Open the same session in another client

From a task in Assistant, open GAIA Code to continue in the installed app. On the web, use **Open in app** for the native app or **Open in GAIA Code** for the web workbench. If the browser asks to open another app, you can decline and use the web link. The GAIA Code workbench also has an **Open in app** shortcut. A link never transfers a sign-in, grants repository access or copies the checkout.

- The native URI looks like `gaia-code://session/abc123`. Open it with the official app paired to the same GAIA server and account. A custom scheme does not prove which app will handle the link. The receiving app checks the session using its own connection.
- Configure [the server’s web origin](./server.md#enable-chat-and-session-links) for web fallback. For example, `https://code.example.org/?session=abc123` opens that session in the workbench. The web client may ask you to pair first. Assistant web prefers its explicit `VITE_GAIA_CODE_ORIGIN` when set. Use HTTPS in production.
- If no app or web destination is available, stay in Assistant. If the session is unavailable, check your server, account and current access. Do not put tokens, pairing codes or server overrides into a link.

## Architecture

```text
Assistant or paired client
  └─ GAIA API  /api/v1/code
       └─ Code owner  ·  grants, journal, versions and approvals
            ├─ GAIA Runs  ·  model, tools, delegation and progress
            ├─ Workspace  ·  managed checkout or paired Local Agent
            ├─ Optional services  ·  Media, speech and browser destinations
            └─ Review  ·  diff, checks and publication decisions
```

The owner checks the user, task and repository grant before dispatching work. The model requests operations through GAIA tools. The server validates each operation and records its result. Clients read an authorized snapshot and monitor changes. After reconnecting they can retrieve the latest state without replaying writes.

In a [distributed deployment](./server.md#distributed-apis-and-runs-workers), one active owner serves the Code routes. Runs workers use an authenticated channel. Route Code requests to that owner and keep its writable journal private.

## Where tasks run

Choose a repository and check **Runs on** and the base branch before sending a task. Each approved repository entry has one host. If your administrator configured the same project on two hosts, select the entry for the one you want. To change hosts, start a new task. Opening an existing task on a phone or another computer keeps its original checkout.

| Runs on | Where the checkout lives | How to publish |
| --- | --- | --- |
| [**Managed Docker**](./server.md#enable-a-managed-checkout) | GAIA maintains an isolated checkout on the server. Commands and checks run in disposable Docker containers. Save lasting changes through the editor. | Commit on the server. The administrator can enable GitHub for the target. |
| [**Local Agent · Computer name**](./server.md#work-on-a-repository-through-a-paired-local-agent) | The approved computer creates a linked Git worktree. Check the base revision first. The original folder keeps your uncommitted edits. | Commit on the computer. GitHub publication through GAIA requires matching approval on that computer and the backend. You can also use Git there yourself. |

For example, **Local Agent · Studio PC** identifies the computer hosting the worktree, even when you send the task from an iPhone. The Local Agent can also run its approved check in Docker.

On the web, open **… → Workspace settings** next to the repository to see the Local Agent’s starting commit, check the original folder for changes or refresh its status. GAIA checks the repository automatically and shows warnings next to your prompt.

On either host, leave **Task branch** blank for `gaia/<session ID>` or enter a new name such as `feature/calendar`. A commit stays on the task host. To work across projects, [choose additional repositories](./workspace.md#work-across-repositories-in-one-conversation) and describe each change in the same message. Each checkout retains its own permissions, checks and pull request.

For account-backed repositories, manage [GitHub access in Assistant](./server.md#use-the-owners-github-connection). Ask in chat to publish only the changes you want, or [review each operation manually](./workspace.md#commit-and-publish-a-task-branch). Direct merge requires additional permission and a separate decision.

## Work with the agent

- **Guide a running task.** Use **Steer** for a correction in the active attempt or **Queue** for a follow-up. Review questions individually and submit the group together. Stop cancels the active attempt and drops its queued follow-up.
- **Choose permissions.** Start with [Read only or Workspace](./workspace.md#choose-task-access). Full access on a local host can reach files and credentials outside the checkout. Session auto-approval covers eligible operations. Mandatory approvals still apply. Debugging requires an approved runtime and session permission.
- **Delegate.** Under **Agent options**, choose independent **Subagents** or a coordinated **Agent team**. Share a workspace for related edits, choose separate worktrees to review proposals before applying them, or choose advice only for analysis. Inspect assignments, visible messages and individual context usage in **Agents**. The lead handles checks. You approve each publication step. Teams require enabled subagents and `AGENT_TEAMS_ENABLED=true`.
- **Attach media.** Use **+** or paste an image. Choose a model that accepts the selected format. The server stages chunks, stores accepted files as Media and restores them in history. Configure `BLOB_STORAGE_ENABLED=true` with a filesystem or Azure Blob store. A prompt attachment stays outside the checkout.
- **Call the agent.** Enable [speech and voice](./speech.md). Select separate coding, calling and read-aloud settings. Start a call in a task or select a target first. Say **Code task** followed by the instruction. Check the transcript and receipt. Hanging up leaves accepted work running.
- **Inspect and test.** Use Files, Changes, Terminal and available debugger tools. Compare revisions, review individual hunks and check linked tasks across repositories. Side conversations keep discussion separate from coding instructions.
- **Automate repeatable work.** Configure [approved routines](./server.md#approved-routines), saved checks, watchers or linked workflows. Limit each grant to reviewed repositories, users and commands.
- **Publish deliberately.** Configure [GitHub access](./server.md#optional-github-publication) only when needed. Inspect the diff, destination and current checks before approving each step. Reconcile uncertain pushes and pull requests before retrying.

## Recover a task

Open the task and inspect the saved files first. A failed task can still have useful edits. The check result and the saved diff describe the captured revision. If the Local Agent reports newer files, inspect the current checkout before continuing.

| Action | What happens |
| --- | --- |
| **Retry check** | Runs only the configured check on the same revision when GAIA can prove it never started. It does not call the model, repeat edits, commit or publish. |
| **Rerun checks** | Runs checks again after a completed verdict. Read the output of a failed test first. |
| **Continue** | Focuses the existing session’s composer. Edit the draft or give new instructions. A new turn starts only when you send it. |
| **Acknowledge failure** | Clears this failure from **Needs you** on your devices after refresh. It stays in Recent and keeps the original result and history. **Undo acknowledgment** restores the alert. |
| **Archive** | Puts an inactive task away without deleting it. Search Archived and choose **Restore** to bring it back. New activity also brings it back. |

A new failure alerts you even on the same revision. Acknowledgment never answers a question, approves a tool or clears a blocker. Pinned and project entries refer to the same task. Counts reflect the latest loaded version of each matching task, excluding current archives. A running task with an approval can also need attention.

**No check configured** means the repository has no approved check. A successful edit does not imply tests passed. **Verification outcome unknown** means GAIA could not confirm what ran. Inspect the logs and files before deciding whether to run anything else. If the checkout is unavailable, reconnect the Local Agent or check your repository access first.

## Compare independent tasks

Open **Linked tasks** to compare two existing tasks, even when one runs in Managed Docker and the other runs on a Local Agent. Choose a project to narrow the list or keep **All active tasks** selected. Check the host, branch and review revision on each side before rerunning checks. Each task keeps its own checkout and conversation.

Use **Prepare handoff here** on the receiving task to review and edit the instructions before sending them. Comparing two tasks does not send the other agent a message. For one request that needs changes in several repositories, select the other approved repositories in workspace settings when starting the task.

## Test in a browser

To connect desktop Chrome, install [GAIA Code · Connect from chat](https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg) or [load a development build](./chrome.md#install-a-development-build). Both require a [grant on the server and a bridge on the computer running Chrome](./chrome.md#configure-the-server-and-desktop). On mobile, pair the Code client and use the connected desktop.

Use **Workspace preview** for a saved project or **Private browser** for an approved website in a clean profile. To use an existing signed-in tab, set up the [Chrome extension](./chrome.md) on the machine that runs Chrome. A paired phone can then request a tab on that desktop. Website permissions and server restrictions both apply. A **Computer** provides manual control of a separate enrolled desktop. See [browser architecture and limits](../../architecture/code-task-browser.md).

## Build a client

- Open the [generated API reference](pathname:///api-reference/) and select **GAIA Code tasks**. The desktop bridge appears in the main backend API. **GAIA Code worker** describes the private mutual TLS listener. Keep it off client networks.
- Start with `GET /api/v1/code/capabilities`. Check account and target capabilities before offering an action. Human sessions follow normal GAIA authentication and CSRF rules. Paired clients use scoped bearer tokens. Keep tokens out of logs and URLs.
- List tasks with `GET /api/v1/code/sessions` and follow opaque cursors. Read a selected task by ID. Use the event stream to invalidate cached snapshots. Refresh after reconnect. Fetch earlier turns from the history endpoint and preserve the scroll anchor when prepending a page.
- Reuse the original request ID for an uncertain retry of the same operation. Check the task version and attempt before a new mutation. On conflict, refresh and review the new state.
- Protect prompts, source files, screenshots, call history, command output and journal backups. Review [operator controls and recovery](./server.md) before granting access to real projects.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Code is missing | Check the Assistant runtime flag, signed-in user and enabled backend configuration. |
| No repositories appear | Check the grant, branch, source permissions and host availability. A Local Agent must be connected and authorized for the repository. |
| Pairing fails | Check the backend origin and one-time code expiry. For popup sign-in verify the exact scheme, host and port on both sides. |
| Checks fail to start | Verify the pinned image is available locally, dependencies are present and the container has enough space. |
| Progress disappears | Reopen the task before sending more instructions. Verify that the deployment routes all Code requests to one owner. |
