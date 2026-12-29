---
sidebar_position: 1
slug: /using-gaia/gaia-code
sidebar_label: Overview and setup
title: GAIA Code
description: Set up a coding workspace, pair a client and review a change on your GAIA server.
---

# GAIA Code

Start a coding task from **Code** in GAIA Assistant or connect a standalone workbench for the editor, terminal, browser and agent activity. A task has its own conversation, checkout and history. You can start an investigation on a phone, inspect the changes on a desktop and decide what to publish.

For automated reviews of GitHub pull requests, see the separate [Code Review Action](../code-review.mdx).

## Find the right guide

| I want to… | Start here |
| --- | --- |
| Install a client and pair it | [Choose a client](#choose-a-client) and [run your first task](#run-your-first-task) |
| Approve repositories and control access | [Server configuration](./server.md) |
| Inspect a checkout, run checks or debug a task | [Workspace operations](./workspace.md) |
| Delegate work by voice | [Voice calls and speech](./speech.md) |
| Connect an existing browser tab | [Connect Chrome](./chrome.md) |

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

Copy the [managed checkout example](./server.md#enable-a-managed-checkout) into a private JSON file outside the checkout. Replace the example paths, model, test image, branch and GAIA user ID. Apply the following settings and restart the affected services.

| Service | Setting | Purpose |
| --- | --- | --- |
| Backend | `GAIA_PROCESS_ROLE=combined` | Run the API and task owner together. |
| Backend | `GAIA_CODE_CONFIG=/absolute/path/to/code.json` | Load approved targets and users. In a container use the mounted path. |
| Assistant web | `VITE_GAIA_CODE_PREVIEW=true` | Show **Code**. The existing configuration name is unchanged. |
| Assistant web | `VITE_GAIA_CODE_ORIGIN` | Optional trusted workbench origin for task links and browser pairing. |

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
2. Enter the one-time code in the standalone client connected to the same server. If the code expires, issue a fresh one.
3. Confirm the account, repository, host and base branch. Revoke devices from **Devices → Paired sessions**.

On the web, **Sign in with GAIA** also works when both apps trust each other's origins. Set `VITE_GAIA_ASSISTANT_ORIGIN` on the workbench and follow [access and reconnection](./server.md#access-and-reconnection). Pairing authorizes a client. A repository grant controls which work it can perform.

### 4. Review a change

Start with **Find the date filtering tests. Explain the boundary cases and leave files unchanged.** Expand **Worked for** and inspect the tools used. Then ask for a specific fix and a regression test. Review pending decisions, inspect **Changes** and run the configured checks. Confirm the results match the revision under review. A passing check from an earlier revision cannot establish that a later edit works.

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

| Mode | Where work happens | When to use it |
| --- | --- | --- |
| Managed checkout | The owner creates a separate checkout. Commands and checks run in disposable containers. | The server has access to the approved source and a test image. Save lasting edits through the editor. |
| [Paired Local Agent](./server.md#work-on-a-repository-through-a-paired-local-agent) | An enrolled host uses its repository grant, approved root and private worktree directory. | Source lives on a developer or build machine. Check the expected base first. |
| [Distributed GAIA](./server.md#distributed-apis-and-runs-workers) | One active owner serves the Code routes. Runs workers use an authenticated channel. | API and Runs processes are separate. Route Code requests to the active owner. Never share a writable journal between owners. |

## Work with the agent

- **Guide a running task.** Use **Steer** for a correction in the active attempt or **Queue** for a follow-up. Review questions individually and submit the group together. Stop cancels the active attempt and drops its queued follow-up.
- **Choose permissions.** Session auto-approval covers eligible operations. Mandatory approvals still apply. Debugging requires an approved runtime and session permission.
- **Delegate.** Under **Agent options**, choose independent **Subagents** or a coordinated **Agent team**. Share a workspace for related edits, choose separate worktrees to review proposals before applying them, or choose advice only for analysis. Inspect assignments, visible messages and individual context usage in **Agents**. The lead handles checks and publication. Teams require enabled subagents and `AGENT_TEAMS_ENABLED=true`.
- **Attach media.** Use **+** or paste an image. Choose a model that accepts the selected format. The server stages chunks, stores accepted files as Media and restores them in history. Configure `BLOB_STORAGE_ENABLED=true` with a filesystem or Azure Blob store. A prompt attachment stays outside the checkout.
- **Call the agent.** Enable [speech and voice](./speech.md). Select separate coding, calling and read-aloud settings. Start a call in a task or select a target first. Say **Code task** followed by the instruction. Check the transcript and receipt. Hanging up leaves accepted work running.
- **Inspect and test.** Use Files, Changes, Terminal and available debugger tools. Compare revisions, review individual hunks and check linked tasks across repositories. Side conversations keep discussion separate from coding instructions.
- **Automate repeatable work.** Configure [approved routines](./server.md#approved-routines), saved checks, watchers or linked workflows. Limit each grant to reviewed repositories, users and commands.
- **Publish deliberately.** Configure [GitHub access](./server.md#optional-github-drafts) only when needed. Inspect the diff and current checks in Assistant before approving publication. Reconcile uncertain pushes and pull requests before retrying.

## Test in a browser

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
