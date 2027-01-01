# @gaia-framework/action-executor-core

## 1.4.0

### Minor Changes

- e62d4bc: Pull or rebase a paired Local Agent task directly from its approved GitHub branch without updating the original clone. An updated server and agent stream large Git transfers in both directions without a fixed total pack size limit.
  
  Use the shared range protocol for resumable downloads and reviewed uploads. Allow tracked `.env.example` templates to follow the approved upstream without exposing them through file tools.
  
  Keep the selected file content when resolving a rename conflict during a Local Agent merge or rebase. Stop if multiple commits conflict on the same path or if incoming files would overwrite ignored files in the task worktree.
  
  Deliver large file reads, branch lists and review results in smaller messages to avoid false disconnects. Report missing files in an authorized checkout so GAIA can correct a filename and continue the task.
  
  Reduce redundant Git commands and file scans on large Local Agent checkouts while checking actual file contents before applying updates. Protect local edits to tracked templates even when Git reports a clean worktree. Require a checkout without Git replacement refs. Support long Windows task paths.

## 1.4.0-rc.0

### Minor Changes

- e62d4bc: Pull or rebase a paired Local Agent task directly from its approved GitHub branch without updating the original clone. An updated server and agent stream large Git transfers in both directions without a fixed total pack size limit.
  
  Use the shared range protocol for resumable downloads and reviewed uploads. Allow tracked `.env.example` templates to follow the approved upstream without exposing them through file tools.
  
  Keep the selected file content when resolving a rename conflict during a Local Agent merge or rebase. Stop if multiple commits conflict on the same path or if incoming files would overwrite ignored files in the task worktree.
  
  Deliver large file reads, branch lists and review results in smaller messages to avoid false disconnects. Report missing files in an authorized checkout so GAIA can correct a filename and continue the task.
  
  Reduce redundant Git commands and file scans on large Local Agent checkouts while checking actual file contents before applying updates. Protect local edits to tracked templates even when Git reports a clean worktree. Require a checkout without Git replacement refs. Support long Windows task paths.

## 1.3.0

### Minor Changes

- 7c5e87f: Keep built-in Local Agent permissions consistent when targeting a device, including read-only repository discovery. Add opt-in managed GAIA Code sessions for combined and distributed backends. Installation requires explicit repository grants, a private journal and a pinned Docker runtime. Existing deployments remain disabled by default.
  
  Add a Code-only Local Agent mode for approved Git worktrees, fixed offline checks and review across paired clients.
  
  Support approved checks, reviews and maintenance with bounded Assistant schedules. Add commit-specific GitHub checks and an optional read-only task status tool for Watchers and Workflows. Revalidate access during runs and before publication.
  Renew scoped Local Agent socket credentials in place, recheck paired Code access against the current account and grants, and guard publication against concurrent remote updates. Support optional PostgreSQL admission for a single active Code host with a retained volume.
  
  Bind Code access to active GAIA sign-ins, enforce deployment approval policies and support encrypted PostgreSQL recovery checkpoints. Add local desktop agent packaging and signed update verification.
  
  Stream encrypted recovery checkpoints and Docker checkouts for larger repositories. Add paged path search and direct file access for approved Local Agent worktrees.
  
  Add optional isolated debug adapters, per-turn debugging consent and browser evidence. Enable signed Local Agent debugging only for opted-in worktrees. Add distributed Code worker transport, reviewed branch rebases and merge previews.
  
  Support separate program and breakpoint files for project debugging. Require verified Chromium sandboxing and allow optional read-only JSON routes scoped to a specific revision and HTML entry.
  
  Add optional saved Code check groups and tightly scoped, read-only browser debugger service routes. Include a Windows release signing preflight for the Local Agent.
  
  Add paired Code workflows with reviewed dependencies, bounded parallel launches, cancellation and recovery from task receipts.
  
  Preserve the selected file contents when a single side renames a file during branch replay. Browse repository files for debugger entry points and project breakpoints.
  
  Omit street address and postal code from the Windows Public Trust profile template and check the signed certificate before replacing a release file.
  
  Keep optimized .NET debugging usable when the adapter declines locals, block stale indirect workflow dependencies and verify signed Windows installer payloads. Allow separate Local Agent build directories for installer rehearsals.
- 54c69ad: Connect approved folders from the Local Agent tray to a trusted server without running a command for each folder. Coordinate independent managed and local checkouts in one Code conversation. Name task branches in chat or in branch settings. Enable commit, push or draft publication per repository for checked changes.
  
  Allow repository owners to opt into GitHub publication from paired clients and approved local worktrees. Ask about hosted CI or a linked draft in the task conversation. Administrators can separately allow the coding agent to mark a draft ready or merge a ready PR from a direct follow-up. Both actions verify the reviewed commit, PR identity and checks.
  
  Select session access, additional repositories and approved starting branches. Enable system commands only for explicitly approved, paired sessions. Reuse the owner's GAIA GitHub integration and limit access per repository. Inspect and import PRs, synchronize the approved branch, review comments and use permissioned workflow and release tools from chat. Monitor checks across restarts.
- 3799a27: Add an optional task browser for paired GAIA Code clients. Users can inspect a saved project, visit approved sites, share selected Chrome tabs or manually control a paired Computer. Eligible destinations support explicit handoff to the coding agent, visual observations and manual takeover. Browser input checks the current controller and page version before acting.
- 9f36281: Include public progress, provider summaries, elapsed time and verified usage in GAIA Code turn details. Accept decoded clarification choices and preserve completed compactions on their original turns.
  
  Support on-demand edit patches and check output, context budget snapshots and bounded renewal of active Code pairings.
  
  Use the Assistant durable run policy by default, retry transient observation failures and honor model-specific reasoning effort on Code turns and queued follow-ups.
  
  Surface pending workspace and debugger tool approvals to the task owner. Bind each decision to the live run and current policy, and retain delivered final answers when a model omits the report tool.

### Patch Changes

- 935587d: Support optional nonblocking questions, session renaming and durable context compaction updates for GAIA Code. Keep browser previews responsive across device sizes and recover uncertain input without replaying a gesture.
- 4cbba3d: Allow Code model discovery to retry after a timeout. Resolve workspace tools outside the checkout and isolate temporary files for desktop grants and sandbox checks.
- e61c7bb: Use ws 8.23.4 for WebSocket connections in the executor, CLI and Local Agent.

## 1.3.0-rc.0

### Minor Changes

- 7c5e87f: Keep built-in Local Agent permissions consistent when targeting a device, including read-only repository discovery. Add opt-in managed GAIA Code sessions for combined and distributed backends. Installation requires explicit repository grants, a private journal and a pinned Docker runtime. Existing deployments remain disabled by default.
  
  Add a Code-only Local Agent mode for approved Git worktrees, fixed offline checks and review across paired clients.
  
  Support approved checks, reviews and maintenance with bounded Assistant schedules. Add commit-specific GitHub checks and an optional read-only task status tool for Watchers and Workflows. Revalidate access during runs and before publication.
  Renew scoped Local Agent socket credentials in place, recheck paired Code access against the current account and grants, and guard publication against concurrent remote updates. Support optional PostgreSQL admission for a single active Code host with a retained volume.
  
  Bind Code access to active GAIA sign-ins, enforce deployment approval policies and support encrypted PostgreSQL recovery checkpoints. Add local desktop agent packaging and signed update verification.
  
  Stream encrypted recovery checkpoints and Docker checkouts for larger repositories. Add paged path search and direct file access for approved Local Agent worktrees.
  
  Add optional isolated debug adapters, per-turn debugging consent and browser evidence. Enable signed Local Agent debugging only for opted-in worktrees. Add distributed Code worker transport, reviewed branch rebases and merge previews.
  
  Support separate program and breakpoint files for project debugging. Require verified Chromium sandboxing and allow optional read-only JSON routes scoped to a specific revision and HTML entry.
  
  Add optional saved Code check groups and tightly scoped, read-only browser debugger service routes. Include a Windows release signing preflight for the Local Agent.
  
  Add paired Code workflows with reviewed dependencies, bounded parallel launches, cancellation and recovery from task receipts.
  
  Preserve the selected file contents when a single side renames a file during branch replay. Browse repository files for debugger entry points and project breakpoints.
  
  Omit street address and postal code from the Windows Public Trust profile template and check the signed certificate before replacing a release file.
  
  Keep optimized .NET debugging usable when the adapter declines locals, block stale indirect workflow dependencies and verify signed Windows installer payloads. Allow separate Local Agent build directories for installer rehearsals.
- 54c69ad: Connect approved folders from the Local Agent tray to a trusted server without running a command for each folder. Coordinate independent managed and local checkouts in one Code conversation. Name task branches in chat or in branch settings. Enable commit, push or draft publication per repository for checked changes.
  
  Allow repository owners to opt into GitHub publication from paired clients and approved local worktrees. Ask about hosted CI or a linked draft in the task conversation. Administrators can separately allow the coding agent to mark a draft ready or merge a ready PR from a direct follow-up. Both actions verify the reviewed commit, PR identity and checks.
  
  Select session access, additional repositories and approved starting branches. Enable system commands only for explicitly approved, paired sessions. Reuse the owner's GAIA GitHub integration and limit access per repository. Inspect and import PRs, synchronize the approved branch, review comments and use permissioned workflow and release tools from chat. Monitor checks across restarts.
- 3799a27: Add an optional task browser for paired GAIA Code clients. Users can inspect a saved project, visit approved sites, share selected Chrome tabs or manually control a paired Computer. Eligible destinations support explicit handoff to the coding agent, visual observations and manual takeover. Browser input checks the current controller and page version before acting.
- 9f36281: Include public progress, provider summaries, elapsed time and verified usage in GAIA Code turn details. Accept decoded clarification choices and preserve completed compactions on their original turns.
  
  Support on-demand edit patches and check output, context budget snapshots and bounded renewal of active Code pairings.
  
  Use the Assistant durable run policy by default, retry transient observation failures and honor model-specific reasoning effort on Code turns and queued follow-ups.
  
  Surface pending workspace and debugger tool approvals to the task owner. Bind each decision to the live run and current policy, and retain delivered final answers when a model omits the report tool.

### Patch Changes

- 935587d: Support optional nonblocking questions, session renaming and durable context compaction updates for GAIA Code. Keep browser previews responsive across device sizes and recover uncertain input without replaying a gesture.
- 4cbba3d: Allow Code model discovery to retry after a timeout. Resolve workspace tools outside the checkout and isolate temporary files for desktop grants and sandbox checks.
- e61c7bb: Use ws 8.23.4 for WebSocket connections in the executor, CLI and Local Agent.

## 1.2.2

### Patch Changes

- 5447134: Update `ws` to 8.23.0 to prevent unbounded memory use when handling WebSocket pings.

## 1.2.2-rc.0

### Patch Changes

- 5447134: Update `ws` to 8.23.0 to prevent unbounded memory use when handling WebSocket pings.

## 1.2.1

### Patch Changes

- Handle X11 monitor names containing spaces and fall back to the desktop size when the reported layout is incomplete. The CLI waits for command registration before parsing arguments.
- Publish the standalone package for installation from the public npm registry.
- Add opt-in Kubernetes workspaces with per-owner admission and retained storage. Expose workspace pool resources to clients and improve the handling of interrupted sessions and operator approvals.
