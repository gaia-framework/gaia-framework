---
sidebar_position: 3
slug: /using-gaia/gaia-code-workspace
title: Workspace operations
---

# Workspace operations

Start with [GAIA Code setup](./overview.md) to pair a client and run your first task.

Start with [a configured Code server](./server.md) and a paired client. Available tools depend on the repository grant, installed runtimes and current task state.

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

## Advanced workflows

| Workflow | Available scope | Limits |
| --- | --- | --- |
| Linked reviews | Web, WinUI, SwiftUI and Android Code apps | Two independent writers. One saved pair per account. No automatic handoff or shared transcript. |
| Revision comparison | Web, WinUI, SwiftUI and Android, interactive managed repositories | Select two distinct retained revisions. Arbitrary remote refs are excluded. |
| File merge | The same Code clients, interactive managed repositories | Compare a regular text file present in the task, the common base and the configured source branch. This does not merge an entire branch. |
| Branch rebase | All four dedicated clients on interactive managed targets | Clean unpublished linear commits only. Preview whole-file choices, then apply separately. |
| Debug controls | Paired clients with optional debugger images | Managed guests or an opted-in Local Agent. The host advertises runtime profiles. See [installation and limits](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/workspace-executor/docker/debug/README.md). |
| Checks before a routine | All Code clients and the shared HTTP API | Set `requiresPassing` to a checks routine ID. The latest saved run for its current definition must have passed. A missing, running or failed run blocks a manual request. A scheduled occurrence is consumed without dispatch. No backlog or automatic retries. |
| Managed extensions | Paired Code clients, interactive managed target | Operator-defined commands run against a snapshot in a network-isolated guest. Results describe that revision and are untrusted. |
| Android WebView capture | Standalone developer tool | Static local HTML, fresh API 37 emulator and app-only PNG. No connected phones or personal AVDs. |
| Linux agent | x86-64 Linux guests and Debian 12 ARM64 | Test DEB, RPM and APK installation, update, rollback, grant preservation, revocation and removal. See [Linux packaging](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/installers/linux/README.md). |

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
[optional Chromium image and policy](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/workspace-executor/docker/debug/README.md).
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

Follow [the debugger image guide](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/workspace-executor/docker/debug/README.md)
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
[Chromium profile](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/workspace-executor/docker/debug/README.md#chromium-isolation)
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

The tool reads an authorized HTML file up to 256 KiB. It launches a new temporary emulator, then rechecks the task and file before writing the PNG and adjacent JSON receipt. A stale review invalidates the result. Keep both files private. This is a static WebView check without JavaScript, network or access to existing devices. It does not exercise a native APK or upload evidence. For interactive web apps use the sandboxed browser debugger and its [operator-approved service routes](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/workspace-executor/docker/debug/README.md).
