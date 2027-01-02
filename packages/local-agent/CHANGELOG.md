# @gaia-framework/local-agent

## 1.7.1

### Patch Changes

- 6311344: Keep Code failures in Recent while clearing individual alerts across devices. Allow an explicit check-only retry when verification provably never started and the retained checkout is unchanged.

## 1.7.1-rc.0

### Patch Changes

- 6311344: Keep Code failures in Recent while clearing individual alerts across devices. Allow an explicit check-only retry when verification provably never started and the retained checkout is unchanged.

## 1.7.0

### Minor Changes

- e62d4bc: Pull or rebase a paired Local Agent task directly from its approved GitHub branch without updating the original clone. An updated server and agent stream large Git transfers in both directions without a fixed total pack size limit.
  
  Use the shared range protocol for resumable downloads and reviewed uploads. Allow tracked `.env.example` templates to follow the approved upstream without exposing them through file tools.
  
  Keep the selected file content when resolving a rename conflict during a Local Agent merge or rebase. Stop if multiple commits conflict on the same path or if incoming files would overwrite ignored files in the task worktree.
  
  Deliver large file reads, branch lists and review results in smaller messages to avoid false disconnects. Report missing files in an authorized checkout so GAIA can correct a filename and continue the task.
  
  Reduce redundant Git commands and file scans on large Local Agent checkouts while checking actual file contents before applying updates. Protect local edits to tracked templates even when Git reports a clean worktree. Require a checkout without Git replacement refs. Support long Windows task paths.

### Patch Changes

- Updated dependencies [e62d4bc]
  - @gaia-framework/action-executor-core@1.4.0

## 1.7.0-rc.0

### Minor Changes

- e62d4bc: Pull or rebase a paired Local Agent task directly from its approved GitHub branch without updating the original clone. An updated server and agent stream large Git transfers in both directions without a fixed total pack size limit.
  
  Use the shared range protocol for resumable downloads and reviewed uploads. Allow tracked `.env.example` templates to follow the approved upstream without exposing them through file tools.
  
  Keep the selected file content when resolving a rename conflict during a Local Agent merge or rebase. Stop if multiple commits conflict on the same path or if incoming files would overwrite ignored files in the task worktree.
  
  Deliver large file reads, branch lists and review results in smaller messages to avoid false disconnects. Report missing files in an authorized checkout so GAIA can correct a filename and continue the task.
  
  Reduce redundant Git commands and file scans on large Local Agent checkouts while checking actual file contents before applying updates. Protect local edits to tracked templates even when Git reports a clean worktree. Require a checkout without Git replacement refs. Support long Windows task paths.

### Patch Changes

- Updated dependencies [e62d4bc]
  - @gaia-framework/action-executor-core@1.4.0-rc.0

## 1.6.0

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

### Patch Changes

- 935587d: Support optional nonblocking questions, session renaming and durable context compaction updates for GAIA Code. Keep browser previews responsive across device sizes and recover uncertain input without replaying a gesture.
- 9f36281: Include public progress, provider summaries, elapsed time and verified usage in GAIA Code turn details. Accept decoded clarification choices and preserve completed compactions on their original turns.
  
  Support on-demand edit patches and check output, context budget snapshots and bounded renewal of active Code pairings.
  
  Use the Assistant durable run policy by default, retry transient observation failures and honor model-specific reasoning effort on Code turns and queued follow-ups.
  
  Surface pending workspace and debugger tool approvals to the task owner. Bind each decision to the live run and current policy, and retain delivered final answers when a model omits the report tool.
- 4cbba3d: Allow Code model discovery to retry after a timeout. Resolve workspace tools outside the checkout and isolate temporary files for desktop grants and sandbox checks.
- fe888d9: Respect Git line-ending conversion when counting uncommitted files before starting a Local Agent worktree. The preview leaves the original checkout unchanged.
- 03f884d: Recover an approved repository after the Local Agent stops during a Code operation. A new worker can take over only when the operating system confirms the previous worker has exited. Existing anonymous locks remain in place.
- e61c7bb: Use ws 8.23.4 for WebSocket connections in the executor, CLI and Local Agent.
- Updated dependencies [7c5e87f]
- Updated dependencies [54c69ad]
- Updated dependencies [935587d]
- Updated dependencies [3799a27]
- Updated dependencies [9f36281]
- Updated dependencies [4cbba3d]
- Updated dependencies [e61c7bb]
- Updated dependencies [c3127ad]
  - @gaia-framework/action-executor-core@1.3.0

## 1.6.0-rc.0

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

### Patch Changes

- 935587d: Support optional nonblocking questions, session renaming and durable context compaction updates for GAIA Code. Keep browser previews responsive across device sizes and recover uncertain input without replaying a gesture.
- 9f36281: Include public progress, provider summaries, elapsed time and verified usage in GAIA Code turn details. Accept decoded clarification choices and preserve completed compactions on their original turns.
  
  Support on-demand edit patches and check output, context budget snapshots and bounded renewal of active Code pairings.
  
  Use the Assistant durable run policy by default, retry transient observation failures and honor model-specific reasoning effort on Code turns and queued follow-ups.
  
  Surface pending workspace and debugger tool approvals to the task owner. Bind each decision to the live run and current policy, and retain delivered final answers when a model omits the report tool.
- 4cbba3d: Allow Code model discovery to retry after a timeout. Resolve workspace tools outside the checkout and isolate temporary files for desktop grants and sandbox checks.
- fe888d9: Respect Git line-ending conversion when counting uncommitted files before starting a Local Agent worktree. The preview leaves the original checkout unchanged.
- 03f884d: Recover an approved repository after the Local Agent stops during a Code operation. A new worker can take over only when the operating system confirms the previous worker has exited. Existing anonymous locks remain in place.
- e61c7bb: Use ws 8.23.4 for WebSocket connections in the executor, CLI and Local Agent.
- Updated dependencies [7c5e87f]
- Updated dependencies [54c69ad]
- Updated dependencies [935587d]
- Updated dependencies [3799a27]
- Updated dependencies [9f36281]
- Updated dependencies [4cbba3d]
- Updated dependencies [e61c7bb]
- Updated dependencies [c3127ad]
  - @gaia-framework/action-executor-core@1.3.0-rc.0

## 1.5.8

### Patch Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

## 1.5.8-rc.0

### Patch Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

## 1.5.7

### Patch Changes

- 5447134: Update `ws` to 8.23.0 to prevent unbounded memory use when handling WebSocket pings.
- Updated dependencies [5447134]
  - @gaia-framework/action-executor-core@1.2.2

## 1.5.7-rc.0

### Patch Changes

- 5447134: Update `ws` to 8.23.0 to prevent unbounded memory use when handling WebSocket pings.
- Updated dependencies [5447134]
  - @gaia-framework/action-executor-core@1.2.2-rc.0

## 1.5.6

### Patch Changes

- Publish the standalone package for installation from the public npm registry.
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @gaia-framework/action-executor-core@1.2.1
  - @gaia-framework/connected-device-protocol@1.1.3
