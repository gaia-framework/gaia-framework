# @gaia-framework/backend-core

## 7.20.0

### Minor Changes

- 65af9c1: Add opt-in remembered GAIA Code devices. Assistant can approve and remove installations, and Code clients can reconnect using a signed device challenge after temporary access expires. Existing temporary pairing remains available.
- 6311344: Keep Code failures in Recent while clearing individual alerts across devices. Allow an explicit check-only retry when verification provably never started and the retained checkout is unchanged.

### Patch Changes

- dbec638: Use named options to distinguish temporary access renewal from trusted device sign-in. Existing pairing behavior is unchanged.
- ae83a9f: GAIA Code now checks the current Local Agent worktree after an edit. Registered folders without an approved check can return a diff for review without attempting to run a command.
- b84bf35: Verify trusted device access across storage replicas using the same renewal options as the server.

## 7.20.0-rc.2

### Patch Changes

- b84bf35: Verify trusted device access across storage replicas using the same renewal options as the server.

## 7.20.0-rc.1

### Patch Changes

- dbec638: Use named options to distinguish temporary access renewal from trusted device sign-in. Existing pairing behavior is unchanged.

## 7.20.0-rc.0

### Minor Changes

- 65af9c1: Add opt-in remembered GAIA Code devices. Assistant can approve and remove installations, and Code clients can reconnect using a signed device challenge after temporary access expires. Existing temporary pairing remains available.
- 6311344: Keep Code failures in Recent while clearing individual alerts across devices. Allow an explicit check-only retry when verification provably never started and the retained checkout is unchanged.

### Patch Changes

- ae83a9f: GAIA Code now checks the current Local Agent worktree after an edit. Registered folders without an approved check can return a diff for review without attempting to run a command.

## 7.19.0

### Minor Changes

- e62d4bc: GAIA Code can pull or rebase clean, unpublished tasks directly from GitHub on Managed Docker and Local Agent. The connected GitHub account needs read access. The original host branch stays unchanged. Update Local Agent alongside the server to stream large Git updates and reviewed exports without a fixed total pack size limit.
  
  Import GitHub repositories without a cutoff based on GitHub’s size estimate. Reuse verified history on refresh and transfer Git objects over authenticated binary ranges with retries.
  
  Managed rebase previews now show conflicts in later commits after you resolve the earlier ones. Chat can explain when a checkout lacks permission to commit or publish.
  
  Speed up GitHub synchronization by negotiating against the approved base, reusing compressed Git objects on Managed Docker and requesting incremental packs for Local Agent. Skip redundant downloads and diff generation for up-to-date checkouts. Keep other devices responsive during a long transfer on a server with multiple replicas.

### Patch Changes

- Updated dependencies [e62d4bc]
  - @gaia-framework/action-executor-core@1.4.0

## 7.19.0-rc.0

### Minor Changes

- e62d4bc: GAIA Code can pull or rebase clean, unpublished tasks directly from GitHub on Managed Docker and Local Agent. The connected GitHub account needs read access. The original host branch stays unchanged. Update Local Agent alongside the server to stream large Git updates and reviewed exports without a fixed total pack size limit.
  
  Import GitHub repositories without a cutoff based on GitHub’s size estimate. Reuse verified history on refresh and transfer Git objects over authenticated binary ranges with retries.
  
  Managed rebase previews now show conflicts in later commits after you resolve the earlier ones. Chat can explain when a checkout lacks permission to commit or publish.
  
  Speed up GitHub synchronization by negotiating against the approved base, reusing compressed Git objects on Managed Docker and requesting incremental packs for Local Agent. Skip redundant downloads and diff generation for up-to-date checkouts. Keep other devices responsive during a long transfer on a server with multiple replicas.

### Patch Changes

- Updated dependencies [e62d4bc]
  - @gaia-framework/action-executor-core@1.4.0-rc.0

## 7.18.0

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
- fe888d9: Start a GAIA Code conversation without a checkout, then attach an approved repository on a later turn while keeping the same history. Advertise the deployment’s optional web destination for session links. A suggested repository does not grant access.
- a3c6348: Support turn-scoped connections to existing Chrome tabs from paired GAIA Code clients. Add explicit tab discovery and improve reconnects while an earlier desktop share is closing.
  
  Document signed desktop bridge polling and its error responses in the backend OpenAPI reference.
- 538e2c0: Keep Chrome requests alive while the desktop user chooses a website permission. Reject expired decisions and stop waiting when the task ends.
- 66fc5ea: Keep the newest 40 GAIA Code turns in the session snapshot and load earlier turns and call transcripts on demand. Older turns retain their original positions for tool details, review and read aloud. Upgrade the Code clients alongside the backend so users can browse archived turns.
  
  Let the coding agent group two to five independent questions. Save spoken drafts across calls, submit a complete set of answers or skips in one request, and deliver late replies in one follow-up. Existing single questions and tool approvals remain separate. Return typed call transcripts while keeping older recordings readable.
- cfbc8ca: Generate separate Code task and private worker OpenAPI documents with the backend package. Include the Code documents in the API reference, release checksums and compatibility checks.
- d634098: GAIA Code now accepts images, audio and video on supported models and stores them with the task through the configured media service. A server can also enable assignment-only subagents and teams. The lead retains control of the workspace and its approval policy. Agent activity includes the context budget of each worker when available.
  
  Improve voice recovery between utterances during long Code calls.
- 935587d: Support optional nonblocking questions, session renaming and durable context compaction updates for GAIA Code. Keep browser previews responsive across device sizes and recover uncertain input without replaying a gesture.
- 54c69ad: Record each answered or skipped GAIA Code question in the run timeline. Clients can display replies between the actions that preceded and followed them, including grouped questions submitted together.
- 7f17ce9: Allow operators to offer per-session approval for specific Code tools. Keep mandatory decisions and publishing separate, recheck the grant on queued work and let the paired user revoke access.
- b5bd633: Add opt-in read aloud, voice calls, task-scoped transcript and recording playback, and voice delegation to the existing GAIA Code runner. Voice requests use paired access, repository grants and the same tool approval checks as typed tasks.
  
  Fix an issue where the regular Assistant could accept a typed question during a GPT Live 1.2 WebSocket call without speaking the reviewed answer.
  
  Recover incomplete spoken answers to grouped questions with an explicit read-back, and prevent Google Duplex calls from falling behind when the client schedules audio playback. Update voice media workers before the API gateway to accept the optional playback setting.
  
  Restore missing spaces between Google and Vertex voice caption fragments when the complete read-back matches the Code task update. This lets clients show the saved audio alongside its matching update.
  
  Keep a separated comma or colon after “Code answer” out of a spoken draft while preserving punctuation within the answer.
  
  Require read-back on GPT Live 1.1 for OpenAI Code calls. Discard contradictory unconfirmed choices and allow a separate confirmed reply when a pause splits an answer.
  
  Keep Code calls connected after individual recognition failures, bind delayed answers to the original question and read Azure confirmation prompts separately from chat history. Give callers more time after “Code answer” and confirm delayed replies without slowing down other Vertex turns.
  
  Flush pending microphone audio when a delegated Google or Vertex call goes quiet on mute. Ask for clarification if the provider transcribes only “Code”.
  
  Select an offered answer by number during a Code call. Read the choice back and require explicit confirmation before saving a draft.
  
  Explain when xAI rejects a Code voice call because of credits or a spending limit without exposing provider account details.
  
  Reconnect an idle Code voice call after a Muse stream failure without replaying previous speech or commands.
- 3799a27: Add an optional task browser for paired GAIA Code clients. Users can inspect a saved project, visit approved sites, share selected Chrome tabs or manually control a paired Computer. Eligible destinations support explicit handoff to the coding agent, visual observations and manual takeover. Browser input checks the current controller and page version before acting.
- 9f36281: Include public progress, provider summaries, elapsed time and verified usage in GAIA Code turn details. Accept decoded clarification choices and preserve completed compactions on their original turns.
  
  Support on-demand edit patches and check output, context budget snapshots and bounded renewal of active Code pairings.
  
  Use the Assistant durable run policy by default, retry transient observation failures and honor model-specific reasoning effort on Code turns and queued follow-ups.
  
  Surface pending workspace and debugger tool approvals to the task owner. Bind each decision to the live run and current policy, and retain delivered final answers when a model omits the report tool.
- e42ba42: Let GAIA Code users steer an active turn by text or confirmed voice instructions. Clients can verify delivery after reconnecting and keep queued follow-ups separate.
  
  Recover quiet voice calls after temporary connection failures, improve recognition of short spoken choices and retry interrupted Azure input counts.
- 2be385e: GAIA Code supports parallel edits in shared task workspaces and separate Git worktrees, with approval checks and per-agent message history. Empty file searches give the lead a next step. Reapplying a completed worker edit requires reading the current file first.
- fe888d9: Let authorized GAIA Code users import and refresh private Managed Docker sources through their existing GitHub connection. Removing an import revokes its Code target without changing the upstream repository.
- 408e3db: Let people discover approved repositories and start, inspect, continue and stop GAIA Code tasks in personal Assistant chats. Operators can require exact confirmation or enable automatic dispatch. Keep existing draft-only configurations unchanged. Show clearer task titles and coding task settings, preserve unsent instructions while changing preferences, and give the agent the right tool guidance for chat, read-only review and editable checkouts.

### Patch Changes

- d80ef87: Resume tool approvals and rejections that arrive while the previous worker is still finishing. Recover saved decisions after a restart and clear late approval notifications.
- 1e34380: Keep the latest explicit screenshot of a versioned workspace preview available for review until the next prompt. Exclude connected Chrome and private sites from workspace evidence, and clarify when a shared page cannot scroll further.
- 4459ff1: Document each GAIA Code target's GitHub access level, the tools eligible for session approval and the option to open a regular pull request instead of a draft.
- 6f82c84: Show the paired Computer's display name and distinguish multiple active desktops. Tell paired Code clients when call history is disabled.
- e5be506: Bind Code cancellation to the selected turn, interrupt pending observations and checkout requests, and safely acknowledge repeated stop requests. Older clients can still stop a job using its exact session version.
- 305b996: Recognize direct Chrome requests in plain English from paired GAIA Code clients. Match named tabs locally and keep simple tab lists read-only.
- 03f884d: Require an explicit choice to enable coding suggestions and verify that the draft belongs to the signed-in user's personal chat. Update the Code owner and Runs workers together.
- adff066: Keep GAIA Code responsive during parallel work. Reuse compact session summaries while checking current access on each refresh, avoid rebuilding static agent team schemas, and pace Windows process launches so task updates and cancellations can run between them.
- 935587d: Return a specific reason when a GAIA Code operation requires stronger or more recent authentication. Keep access denials for role, client and repository grants separate.
  
  Read individual managed files by their literal Git paths and check size before loading content. Stop outstanding file reads when the client disconnects and recheck access before returning a preview.
- 9a793b4: Report when a GAIA Code worker cannot open an isolated browser because all slots are occupied. The worker can tell the lead that no action ran and request a fresh read when capacity returns.
- 4cbba3d: Allow Code model discovery to retry after a timeout. Resolve workspace tools outside the checkout and isolate temporary files for desktop grants and sandbox checks.
- 233416a: Use @gaia-framework/config 0.3.2 for configuration loading, environment overrides and typed reads. Existing configuration files continue to work.
- a039dc1: Keep running desktop sessions responsive during brief machine management reconnects by rechecking the original assignment and fresh authorization without replaying commands or input.
- d96c4e8: Honor `enabled=false` when listing connected-device rules and `hasMedia=false` when listing device or fleet events. Events without a payload, with empty media lists or with unrelated text mentioning media fields are included in the no-media results. Omit the filter to retrieve both groups.
- 95a2eb2: Group the route-specific WebSocket authorization and renewal options and simplify the voice task resume guard. Preserve session ownership checks and the behavior of the workspace acceptance fixture.
- 8c8dbde: Release private copies of temporary camera frames after realtime vision analysis finishes. Keep frames saved to the library during analysis, retained evidence and media used by other records intact.
- Updated dependencies [7c5e87f]
- Updated dependencies [54c69ad]
- Updated dependencies [935587d]
- Updated dependencies [3799a27]
- Updated dependencies [9f36281]
- Updated dependencies [4cbba3d]
- Updated dependencies [e61c7bb]
- Updated dependencies [c3127ad]
  - @gaia-framework/action-executor-core@1.3.0

## 7.18.0-rc.1

### Patch Changes

- 95a2eb2: Group the route-specific WebSocket authorization and renewal options and simplify the voice task resume guard. Preserve session ownership checks and the behavior of the workspace acceptance fixture.

## 7.18.0-rc.0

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
- fe888d9: Start a GAIA Code conversation without a checkout, then attach an approved repository on a later turn while keeping the same history. Advertise the deployment’s optional web destination for session links. A suggested repository does not grant access.
- a3c6348: Support turn-scoped connections to existing Chrome tabs from paired GAIA Code clients. Add explicit tab discovery and improve reconnects while an earlier desktop share is closing.
  
  Document signed desktop bridge polling and its error responses in the backend OpenAPI reference.
- 538e2c0: Keep Chrome requests alive while the desktop user chooses a website permission. Reject expired decisions and stop waiting when the task ends.
- 66fc5ea: Keep the newest 40 GAIA Code turns in the session snapshot and load earlier turns and call transcripts on demand. Older turns retain their original positions for tool details, review and read aloud. Upgrade the Code clients alongside the backend so users can browse archived turns.
  
  Let the coding agent group two to five independent questions. Save spoken drafts across calls, submit a complete set of answers or skips in one request, and deliver late replies in one follow-up. Existing single questions and tool approvals remain separate. Return typed call transcripts while keeping older recordings readable.
- cfbc8ca: Generate separate Code task and private worker OpenAPI documents with the backend package. Include the Code documents in the API reference, release checksums and compatibility checks.
- d634098: GAIA Code now accepts images, audio and video on supported models and stores them with the task through the configured media service. A server can also enable assignment-only subagents and teams. The lead retains control of the workspace and its approval policy. Agent activity includes the context budget of each worker when available.
  
  Improve voice recovery between utterances during long Code calls.
- 935587d: Support optional nonblocking questions, session renaming and durable context compaction updates for GAIA Code. Keep browser previews responsive across device sizes and recover uncertain input without replaying a gesture.
- 54c69ad: Record each answered or skipped GAIA Code question in the run timeline. Clients can display replies between the actions that preceded and followed them, including grouped questions submitted together.
- 7f17ce9: Allow operators to offer per-session approval for specific Code tools. Keep mandatory decisions and publishing separate, recheck the grant on queued work and let the paired user revoke access.
- b5bd633: Add opt-in read aloud, voice calls, task-scoped transcript and recording playback, and voice delegation to the existing GAIA Code runner. Voice requests use paired access, repository grants and the same tool approval checks as typed tasks.
  
  Fix an issue where the regular Assistant could accept a typed question during a GPT Live 1.2 WebSocket call without speaking the reviewed answer.
  
  Recover incomplete spoken answers to grouped questions with an explicit read-back, and prevent Google Duplex calls from falling behind when the client schedules audio playback. Update voice media workers before the API gateway to accept the optional playback setting.
  
  Restore missing spaces between Google and Vertex voice caption fragments when the complete read-back matches the Code task update. This lets clients show the saved audio alongside its matching update.
  
  Keep a separated comma or colon after “Code answer” out of a spoken draft while preserving punctuation within the answer.
  
  Require read-back on GPT Live 1.1 for OpenAI Code calls. Discard contradictory unconfirmed choices and allow a separate confirmed reply when a pause splits an answer.
  
  Keep Code calls connected after individual recognition failures, bind delayed answers to the original question and read Azure confirmation prompts separately from chat history. Give callers more time after “Code answer” and confirm delayed replies without slowing down other Vertex turns.
  
  Flush pending microphone audio when a delegated Google or Vertex call goes quiet on mute. Ask for clarification if the provider transcribes only “Code”.
  
  Select an offered answer by number during a Code call. Read the choice back and require explicit confirmation before saving a draft.
  
  Explain when xAI rejects a Code voice call because of credits or a spending limit without exposing provider account details.
  
  Reconnect an idle Code voice call after a Muse stream failure without replaying previous speech or commands.
- 3799a27: Add an optional task browser for paired GAIA Code clients. Users can inspect a saved project, visit approved sites, share selected Chrome tabs or manually control a paired Computer. Eligible destinations support explicit handoff to the coding agent, visual observations and manual takeover. Browser input checks the current controller and page version before acting.
- 9f36281: Include public progress, provider summaries, elapsed time and verified usage in GAIA Code turn details. Accept decoded clarification choices and preserve completed compactions on their original turns.
  
  Support on-demand edit patches and check output, context budget snapshots and bounded renewal of active Code pairings.
  
  Use the Assistant durable run policy by default, retry transient observation failures and honor model-specific reasoning effort on Code turns and queued follow-ups.
  
  Surface pending workspace and debugger tool approvals to the task owner. Bind each decision to the live run and current policy, and retain delivered final answers when a model omits the report tool.
- e42ba42: Let GAIA Code users steer an active turn by text or confirmed voice instructions. Clients can verify delivery after reconnecting and keep queued follow-ups separate.
  
  Recover quiet voice calls after temporary connection failures, improve recognition of short spoken choices and retry interrupted Azure input counts.
- 2be385e: GAIA Code supports parallel edits in shared task workspaces and separate Git worktrees, with approval checks and per-agent message history. Empty file searches give the lead a next step. Reapplying a completed worker edit requires reading the current file first.
- fe888d9: Let authorized GAIA Code users import and refresh private Managed Docker sources through their existing GitHub connection. Removing an import revokes its Code target without changing the upstream repository.
- 408e3db: Let people discover approved repositories and start, inspect, continue and stop GAIA Code tasks in personal Assistant chats. Operators can require exact confirmation or enable automatic dispatch. Keep existing draft-only configurations unchanged. Show clearer task titles and coding task settings, preserve unsent instructions while changing preferences, and give the agent the right tool guidance for chat, read-only review and editable checkouts.

### Patch Changes

- d80ef87: Resume tool approvals and rejections that arrive while the previous worker is still finishing. Recover saved decisions after a restart and clear late approval notifications.
- 1e34380: Keep the latest explicit screenshot of a versioned workspace preview available for review until the next prompt. Exclude connected Chrome and private sites from workspace evidence, and clarify when a shared page cannot scroll further.
- 4459ff1: Document each GAIA Code target's GitHub access level, the tools eligible for session approval and the option to open a regular pull request instead of a draft.
- 6f82c84: Show the paired Computer's display name and distinguish multiple active desktops. Tell paired Code clients when call history is disabled.
- e5be506: Bind Code cancellation to the selected turn, interrupt pending observations and checkout requests, and safely acknowledge repeated stop requests. Older clients can still stop a job using its exact session version.
- 305b996: Recognize direct Chrome requests in plain English from paired GAIA Code clients. Match named tabs locally and keep simple tab lists read-only.
- 03f884d: Require an explicit choice to enable coding suggestions and verify that the draft belongs to the signed-in user's personal chat. Update the Code owner and Runs workers together.
- adff066: Keep GAIA Code responsive during parallel work. Reuse compact session summaries while checking current access on each refresh, avoid rebuilding static agent team schemas, and pace Windows process launches so task updates and cancellations can run between them.
- 935587d: Return a specific reason when a GAIA Code operation requires stronger or more recent authentication. Keep access denials for role, client and repository grants separate.
  
  Read individual managed files by their literal Git paths and check size before loading content. Stop outstanding file reads when the client disconnects and recheck access before returning a preview.
- 9a793b4: Report when a GAIA Code worker cannot open an isolated browser because all slots are occupied. The worker can tell the lead that no action ran and request a fresh read when capacity returns.
- 4cbba3d: Allow Code model discovery to retry after a timeout. Resolve workspace tools outside the checkout and isolate temporary files for desktop grants and sandbox checks.
- 233416a: Use @gaia-framework/config 0.3.2 for configuration loading, environment overrides and typed reads. Existing configuration files continue to work.
- a039dc1: Keep running desktop sessions responsive during brief machine management reconnects by rechecking the original assignment and fresh authorization without replaying commands or input.
- d96c4e8: Honor `enabled=false` when listing connected-device rules and `hasMedia=false` when listing device or fleet events. Events without a payload, with empty media lists or with unrelated text mentioning media fields are included in the no-media results. Omit the filter to retrieve both groups.
- 8c8dbde: Release private copies of temporary camera frames after realtime vision analysis finishes. Keep frames saved to the library during analysis, retained evidence and media used by other records intact.
- Updated dependencies [7c5e87f]
- Updated dependencies [54c69ad]
- Updated dependencies [935587d]
- Updated dependencies [3799a27]
- Updated dependencies [9f36281]
- Updated dependencies [4cbba3d]
- Updated dependencies [e61c7bb]
- Updated dependencies [c3127ad]
  - @gaia-framework/action-executor-core@1.3.0-rc.0

## 7.17.0

### Minor Changes

- dc074f4: Add an opt-in Z.ai provider for GLM 5.4 with reasoning controls, streaming, function calls, JSON output, images and MP4 input.
- cdd4cec: Add Arlen-1 to Abliteration AI discovery for eligible Global projects, with text and image input, tool calls, streaming, and model-specific reasoning controls.
- bb8de13: Add Silk Compute as an opt-in chat provider with live model discovery, reasoning controls, image input on verified models, streaming, and function calls with GAIA approvals.
- 45db453: Add versioned Agent Team templates, evidence checks, shared deliverables, peer receipts, execution strategies and workflow team selection. Coordinate shared readers and exclusive writers across backend processes with renewable leases. Let owners reuse accepted findings in a project and select ordered backup models for eligible worker failures. Correct readiness for exhausted tasks and expose truncated review previews.

## 7.17.0-rc.0

### Minor Changes

- dc074f4: Add an opt-in Z.ai provider for GLM 5.4 with reasoning controls, streaming, function calls, JSON output, images and MP4 input.
- cdd4cec: Add Arlen-1 to Abliteration AI discovery for eligible Global projects, with text and image input, tool calls, streaming, and model-specific reasoning controls.
- bb8de13: Add Silk Compute as an opt-in chat provider with live model discovery, reasoning controls, image input on verified models, streaming, and function calls with GAIA approvals.
- 45db453: Add versioned Agent Team templates, evidence checks, shared deliverables, peer receipts, execution strategies and workflow team selection. Coordinate shared readers and exclusive writers across backend processes with renewable leases. Let owners reuse accepted findings in a project and select ordered backup models for eligible worker failures. Correct readiness for exhausted tasks and expose truncated review previews.

## 7.16.0

### Minor Changes

- b013916: Add opt-in Agent Teams with durable plans, dependent tasks, explicit review, saved specialists, scoped notes and Live capability negotiation. Standard subagents gain wait-any, faster dispatch, corrected reused-worker event attribution and tighter private-memory exclusions. Resuming a Run keeps reasoning summaries separate and avoids repeating them across checkpoints. Team evaluation samples report outcomes and aggregate usage without including messages, instructions or identifiers.
- 636c4a5: Support Ideogram 4.6 design layers and Ideogram 3.0 text extraction for saved images. Expose model capabilities, optional instructions and editable text settings, and reopen approved `layerize_image` chat results without another provider call.
- 51a85f3: Inspect Agent Teams from a Run or conversation. Optional team details include task dependencies, assignment attempts, waits, review decisions, peer delivery and remaining allowances. Correlate committed transitions with distributed traces and monitor backlog, recovery, usage coverage and team outcomes in the observability profile.
- 3cfb22b: Separate Local Docker workspace commands from runner credentials, managed Git authentication and desktop passwords. Upgrade the backend and both executor images together after retaining active workspaces. Existing workspaces keep their files and move to a private command journal on first attachment. The built-in profile is now `local-docker` and still recognizes `legacy-docker`.
- 5f1c51a: Pin chats, page through long transcripts, open sources from earlier conversations and find voice sessions with outstanding questions.
  
  Use `conversations.setPin` with the displayed pin revision and `messages.getPage` when the server advertises paging. Existing array reads remain available. The backend can also limit history reads for plain-text Runs and rebuild the affected part of a recall index in batches.

### Patch Changes

- e11234c: Isolate each Puppeteer tool call in its own browser context and restrict navigation and network requests to public web destinations. Operators can add blocked address ranges with `tools.puppeteer.blockedCidrs` and require Chromium sandboxing on supported Linux hosts with `tools.puppeteer.requireSandbox`.
- 1fa6aad: Restrict deployment-wide execution status and history to administrators and owners. Polling clients retain identifiers, status, attempts, triggers and timestamps. Queue details, raw errors, metadata and worker lease fields remain internal.
- 643fe8c: Show the saved Desk receipt when another reader or worker finishes an operation during recovery. A delayed reader now sees the confirmed result or the warning to check the provider before retrying.

## 7.16.0-rc.0

### Minor Changes

- b013916: Add opt-in Agent Teams with durable plans, dependent tasks, explicit review, saved specialists, scoped notes and Live capability negotiation. Standard subagents gain wait-any, faster dispatch, corrected reused-worker event attribution and tighter private-memory exclusions. Resuming a Run keeps reasoning summaries separate and avoids repeating them across checkpoints. Team evaluation samples report outcomes and aggregate usage without including messages, instructions or identifiers.
- 636c4a5: Support Ideogram 4.6 design layers and Ideogram 3.0 text extraction for saved images. Expose model capabilities, optional instructions and editable text settings, and reopen approved `layerize_image` chat results without another provider call.
- 51a85f3: Inspect Agent Teams from a Run or conversation. Optional team details include task dependencies, assignment attempts, waits, review decisions, peer delivery and remaining allowances. Correlate committed transitions with distributed traces and monitor backlog, recovery, usage coverage and team outcomes in the observability profile.
- 3cfb22b: Separate Local Docker workspace commands from runner credentials, managed Git authentication and desktop passwords. Upgrade the backend and both executor images together after retaining active workspaces. Existing workspaces keep their files and move to a private command journal on first attachment. The built-in profile is now `local-docker` and still recognizes `legacy-docker`.
- 5f1c51a: Pin chats, page through long transcripts, open sources from earlier conversations and find voice sessions with outstanding questions.
  
  Use `conversations.setPin` with the displayed pin revision and `messages.getPage` when the server advertises paging. Existing array reads remain available. The backend can also limit history reads for plain-text Runs and rebuild the affected part of a recall index in batches.

### Patch Changes

- e11234c: Isolate each Puppeteer tool call in its own browser context and restrict navigation and network requests to public web destinations. Operators can add blocked address ranges with `tools.puppeteer.blockedCidrs` and require Chromium sandboxing on supported Linux hosts with `tools.puppeteer.requireSandbox`.
- 1fa6aad: Restrict deployment-wide execution status and history to administrators and owners. Polling clients retain identifiers, status, attempts, triggers and timestamps. Queue details, raw errors, metadata and worker lease fields remain internal.
- 643fe8c: Show the saved Desk receipt when another reader or worker finishes an operation during recovery. A delayed reader now sees the confirmed result or the warning to check the provider before retrying.

## 7.15.0

### Minor Changes

- aa03cb1: Add an owner-scoped Run inspection endpoint and SDK client for retained timeline, approval, context and usage data. Extend optional OpenTelemetry reporting with agent execution, inference, voice and queue diagnostics. Use matched HTTP routes, bounded metric dimensions and filtered trace exports.
- 3f9522b: Inspect retained conversations across model changes, tool requests and subagents. Add owner-scoped configuration revisions, optional client measurement coverage and separate telemetry for reported costs and deployment estimates. Apply the conversation inspection database migration before upgrading the API and workers.
- c7c6428: Extend Run inspection with execution intervals, subagent accounting, diagnostics and owner feedback. Add a filtered evaluation sample endpoint and opt-in, batched client timing reports. Apply the included database migration before updating workers. Client timing reports default to off.
- f7d04dd: Add Claude Opus 5.6 and Claude Sonnet 5.6 to Anthropic and Azure Foundry, with configurable Azure deployments and five reasoning effort levels.
- 274c861: Add Gemini Helium to Google Gemini and to Vertex AI in `global` and `us`, with five reasoning levels and automatic video processing.
- bdc86a8: Save and restore private interactive answer selections across devices. The Messages client supports revision-checked updates and reset without changing the original conversation transcript.
- 6c84528: Add Desk to manage contacts, private documents and drafts, review Google and Microsoft actions, and opt in to Insights follow-ups for sent mail.
  
  Prepare, revise and review mail and file operations from chat or supported voice calls. Add approved reply tracking and inbox schedules, and let clients open verified original messages in Gmail and Outlook.
  
  Recheck saved recipients before mail and calendar writes, keep contacts linked across To, Cc and Bcc edits, and retain older unfinished reviews. Honor cancelled mailbox checks and temporary pauses. Distinguish skipped work from unconfirmed writes during recovery.
  
  Number grouped inbox excerpts to match each original message link. Keep the matching sender linked when turning a draft into a reply. Handle Gmail threads with unlabeled messages while still verifying the original sent message.
  
  Preserve sent-mail filters and the fields needed to revise a pending Desk action. Distinguish a batch stopped before dispatch from an unconfirmed provider write.
  
  Resume scheduled Gmail checks after temporary quota limits. Stop follow-ups and briefings if the connected mailbox disappears during a check, even if the same account later reconnects.
  
  Recheck linked address book permissions before dispatching email or calendar invitations. Offer reply tracking only for sent messages with a usable recipient and thread.
  
  Protect private Desk editors when another browser tab switches accounts. Clients can send `expectedOwnerId` during preparation to reject a changed session before storing a proposal.
- bdc86a8: Tool authors can set `requiresExplicitSelection` to keep a tool discoverable while excluding it from default chat, agent and voice tool selections.

### Patch Changes

- b5c3a55: Use model output limits for chat by default, align automatic compaction and request accounting, and identify replies truncated by an output limit. Configure the fallback for unknown model limits with `ai.llm.options.fallbackOutputTokens`. Remove GPT-4o audio preview and transcription entries from the OpenAI chat catalog while retaining Speech support.
- 5a01d85: Register Google and Vertex realtime event handlers synchronously so they are ready when a voice session starts.
- f0534e7: GitHub tools now use the selected primary account even when the same GitHub user has authorized both the GitHub App and personal OAuth.

## 7.15.0-rc.0

### Minor Changes

- aa03cb1: Add an owner-scoped Run inspection endpoint and SDK client for retained timeline, approval, context and usage data. Extend optional OpenTelemetry reporting with agent execution, inference, voice and queue diagnostics. Use matched HTTP routes, bounded metric dimensions and filtered trace exports.
- 3f9522b: Inspect retained conversations across model changes, tool requests and subagents. Add owner-scoped configuration revisions, optional client measurement coverage and separate telemetry for reported costs and deployment estimates. Apply the conversation inspection database migration before upgrading the API and workers.
- c7c6428: Extend Run inspection with execution intervals, subagent accounting, diagnostics and owner feedback. Add a filtered evaluation sample endpoint and opt-in, batched client timing reports. Apply the included database migration before updating workers. Client timing reports default to off.
- f7d04dd: Add Claude Opus 5.6 and Claude Sonnet 5.6 to Anthropic and Azure Foundry, with configurable Azure deployments and five reasoning effort levels.
- 274c861: Add Gemini Helium to Google Gemini and to Vertex AI in `global` and `us`, with five reasoning levels and automatic video processing.
- bdc86a8: Save and restore private interactive answer selections across devices. The Messages client supports revision-checked updates and reset without changing the original conversation transcript.
- 6c84528: Add Desk to manage contacts, private documents and drafts, review Google and Microsoft actions, and opt in to Insights follow-ups for sent mail.
  
  Prepare, revise and review mail and file operations from chat or supported voice calls. Add approved reply tracking and inbox schedules, and let clients open verified original messages in Gmail and Outlook.
  
  Recheck saved recipients before mail and calendar writes, keep contacts linked across To, Cc and Bcc edits, and retain older unfinished reviews. Honor cancelled mailbox checks and temporary pauses. Distinguish skipped work from unconfirmed writes during recovery.
  
  Number grouped inbox excerpts to match each original message link. Keep the matching sender linked when turning a draft into a reply. Handle Gmail threads with unlabeled messages while still verifying the original sent message.
  
  Preserve sent-mail filters and the fields needed to revise a pending Desk action. Distinguish a batch stopped before dispatch from an unconfirmed provider write.
  
  Resume scheduled Gmail checks after temporary quota limits. Stop follow-ups and briefings if the connected mailbox disappears during a check, even if the same account later reconnects.
  
  Recheck linked address book permissions before dispatching email or calendar invitations. Offer reply tracking only for sent messages with a usable recipient and thread.
  
  Protect private Desk editors when another browser tab switches accounts. Clients can send `expectedOwnerId` during preparation to reject a changed session before storing a proposal.
- bdc86a8: Tool authors can set `requiresExplicitSelection` to keep a tool discoverable while excluding it from default chat, agent and voice tool selections.

### Patch Changes

- b5c3a55: Use model output limits for chat by default, align automatic compaction and request accounting, and identify replies truncated by an output limit. Configure the fallback for unknown model limits with `ai.llm.options.fallbackOutputTokens`. Remove GPT-4o audio preview and transcription entries from the OpenAI chat catalog while retaining Speech support.
- 5a01d85: Register Google and Vertex realtime event handlers synchronously so they are ready when a voice session starts.
- f0534e7: GitHub tools now use the selected primary account even when the same GitHub user has authorized both the GitHub App and personal OAuth.

## 7.14.0

### Minor Changes

- 1310e1d: Make GPT-Live 1.2 the default for new OpenAI calls without a saved choice. Camera and screen sharing are optional and start off. The media worker negotiates an H.264 video track alongside duplex audio. GPT-Live 1.1 remains selectable. Existing GPT-Live 1.1 and Azure calls retain their audio-only transport. Upgrade the backend and media workers together.
  
  Clients can stream H.264 directly when the connected model advertises videoStreamFps. The default target is 30 fps. GPT-Live 1.2 requires native H.264 streaming. Audio stays connected when the client cannot encode video.
  
  Clarify GPT-Live hosted tool instructions so clear requests go to GAIA for approval before execution. Defer redundant correction checks while the hosted model considers a follow-up. Ask voice tasks to report declined operations without supplying a substitute answer.

## 7.14.0-rc.0

### Minor Changes

- 1310e1d: Make GPT-Live 1.2 the default for new OpenAI calls without a saved choice. Camera and screen sharing are optional and start off. The media worker negotiates an H.264 video track alongside duplex audio. GPT-Live 1.1 remains selectable. Existing GPT-Live 1.1 and Azure calls retain their audio-only transport. Upgrade the backend and media workers together.
  
  Clients can stream H.264 directly when the connected model advertises videoStreamFps. The default target is 30 fps. GPT-Live 1.2 requires native H.264 streaming. Audio stays connected when the client cannot encode video.
  
  Clarify GPT-Live hosted tool instructions so clear requests go to GAIA for approval before execution. Defer redundant correction checks while the hosted model considers a follow-up. Ask voice tasks to report declined operations without supplying a substitute answer.

## 7.13.0

### Minor Changes

- d0561b2: Add on-request work updates, time-aware next steps, read-only goal comparisons and evidence-backed advice for draft assignments. Keep Fresh conversations isolated and support cancelling pending audio continuations without restarting delegated work.
- 5f0850a: Add opt-in Meta Muse Realtime Voice with streaming captions for both speakers, GAIA or Meta-hosted delegation, existing tool approvals, interruptions, and assistant recordings. Expose the supported delegation modes in the Live model catalog.
- cc956f2: Add opt-in Gemini Live 1 and Gemini Live Duplex 1 voice calls with GAIA task delegation and optional camera sharing. Clients can discover the available delegation modes and send rate-limited JPEG frames on supported Live calls.
  
  Speed up eligible delegated tool requests with Gemini reasoning. GAIA sends approval questions and verified task outcomes to the active Gemini Live call for spoken delivery.
  
  Improve recognition of spoken lookups when a transcript drops a word. When an incoming voice request is unclear, GAIA can ask for clarification without starting a task or granting permission.
  
  Allow per-model time budgets for the first tool decision and optional shadow measurements of early tool planning. Shadow planning is disabled by default.
  
  Save Azure GPT-Live assistant audio independently of full-call recording. Azure supports session replay while OpenAI retains individual reply clips.

### Patch Changes

- 28a4fee: Fix Insights alert ranking with the configured model by requesting JSON in the input and reading the final text from multipart replies.

## 7.13.0-rc.0

### Minor Changes

- d0561b2: Add on-request work updates, time-aware next steps, read-only goal comparisons and evidence-backed advice for draft assignments. Keep Fresh conversations isolated and support cancelling pending audio continuations without restarting delegated work.
- 5f0850a: Add opt-in Meta Muse Realtime Voice with streaming captions for both speakers, GAIA or Meta-hosted delegation, existing tool approvals, interruptions, and assistant recordings. Expose the supported delegation modes in the Live model catalog.
- cc956f2: Add opt-in Gemini Live 1 and Gemini Live Duplex 1 voice calls with GAIA task delegation and optional camera sharing. Clients can discover the available delegation modes and send rate-limited JPEG frames on supported Live calls.
  
  Speed up eligible delegated tool requests with Gemini reasoning. GAIA sends approval questions and verified task outcomes to the active Gemini Live call for spoken delivery.
  
  Improve recognition of spoken lookups when a transcript drops a word. When an incoming voice request is unclear, GAIA can ask for clarification without starting a task or granting permission.
  
  Allow per-model time budgets for the first tool decision and optional shadow measurements of early tool planning. Shadow planning is disabled by default.
  
  Save Azure GPT-Live assistant audio independently of full-call recording. Azure supports session replay while OpenAI retains individual reply clips.

### Patch Changes

- 28a4fee: Fix Insights alert ranking with the configured model by requesting JSON in the input and reading the final text from multipart replies.

## 7.12.0

### Minor Changes

- baafed9: Azure Foundry deployments can now use the `gpt-6.3-astra` Responses template with a custom deployment name. GAIA respects its 1,050,000-token window, 922,000-token input limit and 128,000-token output limit.
- 2516e12: New task Runs use automatic context management by default and load authorized conversation history without a five-message cutoff. The stock YAML sets `mode: auto`. Explicit and inherited automatic settings both use local token estimates when provider context information is missing. Selected Azure, NVIDIA, Groq, Cloudflare and xAI models now have individual context windows. Selected Perplexity Agent routes use a larger local estimate when metadata is missing. Set `ai.llm.options.execution.context.mode` to `disabled` to keep token-based trimming without automatic compaction. Native provider extensions that call `prepareRequest` should supply a context adapter and a known input window. Longer inputs and provider compaction can increase usage.
- 529ec7b: Add Meta Muse Image 2 and opt-in Muse Video 2 to the Media Library and chat tools. The catalog exposes exact image sizes, ordered references, video editing and continuation, voice matching and soundtrack reuse. Existing image edit limits default to four, with configurable limits up to ten for supported models.
- 9466cfb: Add scoped work lookup, typed Insights relationships, optional Activity planning preferences, routine versions and outcome summaries. Apply the additive migrations before enabling planning. A configured Azure OpenAI deployment can now serve GPT-Live 1.1 through the managed voice worker. Azure Realtime uses the v1 WebSocket API with optional deployment aliases for GPT-Realtime-2.1. Voice discovery skips unconfigured ElevenLabs accounts and watch builds keep the optimized SDK bundle separate from TypeScript output. Existing clients can continue using manual outlines. New previews and successor assignments require current evidence and separate approval. Read-only routine previews can request corrected values without putting a Run into recovery.

## 7.12.0-rc.0

### Minor Changes

- baafed9: Azure Foundry deployments can now use the `gpt-6.3-astra` Responses template with a custom deployment name. GAIA respects its 1,050,000-token window, 922,000-token input limit and 128,000-token output limit.
- 2516e12: New task Runs use automatic context management by default and load authorized conversation history without a five-message cutoff. The stock YAML sets `mode: auto`. Explicit and inherited automatic settings both use local token estimates when provider context information is missing. Selected Azure, NVIDIA, Groq, Cloudflare and xAI models now have individual context windows. Selected Perplexity Agent routes use a larger local estimate when metadata is missing. Set `ai.llm.options.execution.context.mode` to `disabled` to keep token-based trimming without automatic compaction. Native provider extensions that call `prepareRequest` should supply a context adapter and a known input window. Longer inputs and provider compaction can increase usage.
- 529ec7b: Add Meta Muse Image 2 and opt-in Muse Video 2 to the Media Library and chat tools. The catalog exposes exact image sizes, ordered references, video editing and continuation, voice matching and soundtrack reuse. Existing image edit limits default to four, with configurable limits up to ten for supported models.
- 9466cfb: Add scoped work lookup, typed Insights relationships, optional Activity planning preferences, routine versions and outcome summaries. Apply the additive migrations before enabling planning. A configured Azure OpenAI deployment can now serve GPT-Live 1.1 through the managed voice worker. Azure Realtime uses the v1 WebSocket API with optional deployment aliases for GPT-Realtime-2.1. Voice discovery skips unconfigured ElevenLabs accounts and watch builds keep the optimized SDK bundle separate from TypeScript output. Existing clients can continue using manual outlines. New previews and successor assignments require current evidence and separate approval. Read-only routine previews can request corrected values without putting a Run into recovery.

## 7.11.0

### Minor Changes

- b565e83: Add destination-specific Activity briefings, ongoing objectives, reviewed successor plans, saved routines and optional outcome learning. Share the Insights interruption budget for eligible assignment alerts and spoken offers. Use ActivityClient.continuity and ActivityClient.updateContinuity to manage these features.
- f20e564: Add opt-in music generation and editing with Google Lyria 4, a music provider extension point, the generate_music chat tool, an explicit music catalog and library delivery through the music client.
- 06d46ce: Add an owner-only Activity feed and opt-in delegated assignments. Review plans, recheck evidence, authorize supported actions and continue a task on another signed-in device with a short-lived code. The SDK exposes the new endpoints through ActivityClient.
  
  Prepare dependency updates for npm, pnpm and Yarn workspaces. Enable specific GitHub release actions and authorize them individually or once for an exact plan. Verify results independently and pause on changed or uncertain evidence.
  
  Link verified merges to tags, drafts, workflow dispatches and downstream releases. Check signed npm provenance and distribution tags. Cap plan changes, inspect delivery health and page through older work. Recover interrupted notifications and block duplicate operations across assignments. Control read-only tracking with explicit approval in chat and voice.

### Patch Changes

- 3121d66: Start OpenAI Live negotiation after constructing the connection so the media worker can still cancel startup immediately.
- 1a78ce2: Bind new Docker GUI workspace VNC ports to 127.0.0.1 by default. For direct remote viewers, configure workspace-executor.vncBindAddress on a protected network. Existing containers keep their bindings until replaced.

## 7.11.0-rc.0

### Minor Changes

- b565e83: Add destination-specific Activity briefings, ongoing objectives, reviewed successor plans, saved routines and optional outcome learning. Share the Insights interruption budget for eligible assignment alerts and spoken offers. Use ActivityClient.continuity and ActivityClient.updateContinuity to manage these features.
- f20e564: Add opt-in music generation and editing with Google Lyria 4, a music provider extension point, the generate_music chat tool, an explicit music catalog and library delivery through the music client.
- 06d46ce: Add an owner-only Activity feed and opt-in delegated assignments. Review plans, recheck evidence, authorize supported actions and continue a task on another signed-in device with a short-lived code. The SDK exposes the new endpoints through ActivityClient.
  
  Prepare dependency updates for npm, pnpm and Yarn workspaces. Enable specific GitHub release actions and authorize them individually or once for an exact plan. Verify results independently and pause on changed or uncertain evidence.
  
  Link verified merges to tags, drafts, workflow dispatches and downstream releases. Check signed npm provenance and distribution tags. Cap plan changes, inspect delivery health and page through older work. Recover interrupted notifications and block duplicate operations across assignments. Control read-only tracking with explicit approval in chat and voice.

### Patch Changes

- 3121d66: Start OpenAI Live negotiation after constructing the connection so the media worker can still cancel startup immediately.
- 1a78ce2: Bind new Docker GUI workspace VNC ports to 127.0.0.1 by default. For direct remote viewers, configure workspace-executor.vncBindAddress on a protected network. Existing containers keep their bindings until replaced.

## 7.10.0

### Minor Changes

- 8357f44: Add goal targets, ordered work estimates, linked evidence, six-week forecasts and rolling feedback comparisons to Insights. Let each account choose a time zone and save it with working hours, including weekend and overnight shifts. Show the equivalent device time without moving saved deadlines. Support opt-in spoken briefings with one-time call-bound answers. Existing generic voice offers and goal edits remain supported.
- c220079: Add opt-in proactive Insights with private evidence, scoped delivery, voice offers, and owner-confirmed actions. The deployment and owner controls default to off.
  
  Review new and changed items across devices, see change history, and preview why alert settings keep GAIA quiet. Reviews preserve read status and never dismiss inbox items.
  
  Track private goals, group eligible updates across devices and optionally retain scoped feedback for up to seven days. Opt in to periodic feedback reviews, read-only evidence investigations and ordered GitHub release, public npm and consumer milestone checks. The SDK exposes the same revision-checked controls.
  
  Choose inbox-only delivery or a lower daily model limit. Discuss an item in an editable chat draft after reviewing its summary. Opening Insights never starts a chat or sends a message.
  
  Opt in to missing-day questions in the current chat or supported voice call. Review the original commitment and your reply together. Fresh conversations stay excluded.
  
  Set Preview only, personal model and alert limits, temporary focus periods and availability checks in Insights. Select individual eligible integrations and opt into feedback reflections in Adaptive Identity. Review the exact time of a linked reminder before approving it.
  
  Track open commitments beyond the recent context window, verify pull request head and review status, and reconcile uncertain actions against authorized creation records. Server operators can force preview mode, deny individual connector types and cap per-account usage. Review the new deployment defaults in the Proactive Intelligence guide before enabling the feature.
  
  Protect exact deadlines, reserve urgent alert capacity, confirm delivery across devices and explicitly authorize one-time task reminders. Check scheduling conflicts, discover downstream dependencies in selected repositories and review reversible ranking suggestions. All new exceptions and extended learning require owner consent.
  
  Opt into learning from repeated actions and preserving time for upcoming deadlines. Review linked release updates and suggested delivery changes. Restore timing or forget observed actions in Goals & learning. Recover eligible individual alerts after a transport outage without changing the notification ID.
  
  Follow persistent situations from private goals. Review evidence and scheduling changes, confirm or exclude related updates, and limit read-only comparisons against earlier passing checks. Ask about blockers in chat or voice and approve a new manual goal or link. Review optional Adaptive Identity evidence behind suggestions. Conflicting ratings fall back to ordinary ranking, and accepted release-specific timing can be reversed.
  
  Review the sources, topics and delivery options needed to finish setup. Web settings flag conflicting edits from another device. Opening an Insights notification preserves an unfinished chat or settings draft in another tab. Independent alerts can reach an offline Android device separately, and lock-screen payloads omit private content.

### Patch Changes

- d343e0d: Keep the full companion gesture and expression catalog available on follow-up turns. Give the reaction model recent pose context, preserve light gestures and distinguish deliberate stillness from unavailable or delayed reactions in debug logs.

## 7.10.0-rc.0

### Minor Changes

- 8357f44: Add goal targets, ordered work estimates, linked evidence, six-week forecasts and rolling feedback comparisons to Insights. Let each account choose a time zone and save it with working hours, including weekend and overnight shifts. Show the equivalent device time without moving saved deadlines. Support opt-in spoken briefings with one-time call-bound answers. Existing generic voice offers and goal edits remain supported.
- c220079: Add opt-in proactive Insights with private evidence, scoped delivery, voice offers, and owner-confirmed actions. The deployment and owner controls default to off.
  
  Review new and changed items across devices, see change history, and preview why alert settings keep GAIA quiet. Reviews preserve read status and never dismiss inbox items.
  
  Track private goals, group eligible updates across devices and optionally retain scoped feedback for up to seven days. Opt in to periodic feedback reviews, read-only evidence investigations and ordered GitHub release, public npm and consumer milestone checks. The SDK exposes the same revision-checked controls.
  
  Choose inbox-only delivery or a lower daily model limit. Discuss an item in an editable chat draft after reviewing its summary. Opening Insights never starts a chat or sends a message.
  
  Opt in to missing-day questions in the current chat or supported voice call. Review the original commitment and your reply together. Fresh conversations stay excluded.
  
  Set Preview only, personal model and alert limits, temporary focus periods and availability checks in Insights. Select individual eligible integrations and opt into feedback reflections in Adaptive Identity. Review the exact time of a linked reminder before approving it.
  
  Track open commitments beyond the recent context window, verify pull request head and review status, and reconcile uncertain actions against authorized creation records. Server operators can force preview mode, deny individual connector types and cap per-account usage. Review the new deployment defaults in the Proactive Intelligence guide before enabling the feature.
  
  Protect exact deadlines, reserve urgent alert capacity, confirm delivery across devices and explicitly authorize one-time task reminders. Check scheduling conflicts, discover downstream dependencies in selected repositories and review reversible ranking suggestions. All new exceptions and extended learning require owner consent.
  
  Opt into learning from repeated actions and preserving time for upcoming deadlines. Review linked release updates and suggested delivery changes. Restore timing or forget observed actions in Goals & learning. Recover eligible individual alerts after a transport outage without changing the notification ID.
  
  Follow persistent situations from private goals. Review evidence and scheduling changes, confirm or exclude related updates, and limit read-only comparisons against earlier passing checks. Ask about blockers in chat or voice and approve a new manual goal or link. Review optional Adaptive Identity evidence behind suggestions. Conflicting ratings fall back to ordinary ranking, and accepted release-specific timing can be reversed.
  
  Review the sources, topics and delivery options needed to finish setup. Web settings flag conflicting edits from another device. Opening an Insights notification preserves an unfinished chat or settings draft in another tab. Independent alerts can reach an offline Android device separately, and lock-screen payloads omit private content.

### Patch Changes

- d343e0d: Keep the full companion gesture and expression catalog available on follow-up turns. Give the reaction model recent pose context, preserve light gestures and distinguish deliberate stillness from unavailable or delayed reactions in debug logs.

## 7.9.0

### Minor Changes

- 9f5fe51: Enable automatic renewal by default for supported user-session, Live and Realtime WebSockets. A capable client can refresh GAIA authorization without reconnecting the call. Set `auth.websocketRenewal.enabled` to `false` to restore authenticated reconnect for new connections. Older clients keep their existing behavior.
  
  Reuse a freshly renewed browser session across tabs, including when the access token lifetime is five minutes.
- 9f5fe51: Use `runs.decideCompanion` to request an optional presentation cue for an owned Run without a voice call. Activity requests send no chat text to the configured model. Explicit dialogue requests can use a limited excerpt of the triggering message and optional communication preferences. These requests share the voice companion model and rate limits.
- 9f5fe51: Add authenticated AI direction for the optional voice companion. Configure the direction model with `voiceMedia.companionModel`. The default uses GPT-6 Luna. Each decision can direct a short sequence, respond to a task status or draw on eligible preferences and identity traits with the caller's consent.

### Patch Changes

- fa6e230: Report voice connection health and recovery automatically through normal logging and telemetry. Detailed request timings and provider WebRTC samples now use the existing debug log level. The separate latency diagnostics switch has been removed.

## 7.9.0-rc.0

### Minor Changes

- 9f5fe51: Enable automatic renewal by default for supported user-session, Live and Realtime WebSockets. A capable client can refresh GAIA authorization without reconnecting the call. Set `auth.websocketRenewal.enabled` to `false` to restore authenticated reconnect for new connections. Older clients keep their existing behavior.
  
  Reuse a freshly renewed browser session across tabs, including when the access token lifetime is five minutes.
- 9f5fe51: Use `runs.decideCompanion` to request an optional presentation cue for an owned Run without a voice call. Activity requests send no chat text to the configured model. Explicit dialogue requests can use a limited excerpt of the triggering message and optional communication preferences. These requests share the voice companion model and rate limits.
- 9f5fe51: Add authenticated AI direction for the optional voice companion. Configure the direction model with `voiceMedia.companionModel`. The default uses GPT-6 Luna. Each decision can direct a short sequence, respond to a task status or draw on eligible preferences and identity traits with the caller's consent.

### Patch Changes

- fa6e230: Report voice connection health and recovery automatically through normal logging and telemetry. Detailed request timings and provider WebRTC samples now use the existing debug log level. The separate latency diagnostics switch has been removed.

## 7.8.0

### Minor Changes

- 9a3fef5: Add GPT-6.3 Astra to OpenAI Responses chat with resumable private audio and MP4 uploads, segmented long recordings, configurable recording limits, optional Fast mode, full-timeline and range review, and deployment-controlled GAIA or OpenAI-hosted video processing. GAIA retains the original attachments and projects audio and video independently when changing models. The expanded model catalog reports optional attachment limits. Workers use FFmpeg and ffprobe for local media processing.
- b877cc9: Add an authenticated Media Library image upload API and TypeScript SDK method. The React Media Library can upload and name images. The Create video dialog accepts saved images, file uploads, and pasted images as references.
  
  Library video generation can finish after navigation, refresh or a lost connection. Pass `delivery: "library"` in the video SDK request options to opt into server-side completion notifications. The default request still cancels on disconnect.
  
  Generated videos have a separate 128 MiB storage default, configurable with BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES. Provider-specific limits still apply.

### Patch Changes

- 339fed8: Keep models from healthy providers available when another provider fails discovery. Model listings now query only the requested category and distinguish rejected Bedrock API keys from permission failures.

## 7.8.0-rc.0

### Minor Changes

- 9a3fef5: Add GPT-6.3 Astra to OpenAI Responses chat with resumable private audio and MP4 uploads, segmented long recordings, configurable recording limits, optional Fast mode, full-timeline and range review, and deployment-controlled GAIA or OpenAI-hosted video processing. GAIA retains the original attachments and projects audio and video independently when changing models. The expanded model catalog reports optional attachment limits. Workers use FFmpeg and ffprobe for local media processing.
- b877cc9: Add an authenticated Media Library image upload API and TypeScript SDK method. The React Media Library can upload and name images. The Create video dialog accepts saved images, file uploads, and pasted images as references.
  
  Library video generation can finish after navigation, refresh or a lost connection. Pass `delivery: "library"` in the video SDK request options to opt into server-side completion notifications. The default request still cancels on disconnect.
  
  Generated videos have a separate 128 MiB storage default, configurable with BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES. Provider-specific limits still apply.

### Patch Changes

- 339fed8: Keep models from healthy providers available when another provider fails discovery. Model listings now query only the requested category and distinguish rejected Bedrock API keys from permission failures.

## 7.7.0

### Minor Changes

- b584176: Add Abliteration AI as a Responses API provider with project-scoped model discovery, streaming, reasoning effort, and GAIA function tools.
- bb8bbc0: Add opt-in Adaptive Identity for built-in GAIA and named assistants. The API and SDKs expose scoped journals, reflection, profile history and owner controls. Regular chats and supported voice sessions can use and contribute evidence while Fresh chats exclude adaptive identity.
  
  Report reflection worker health and pending work, preview the affected tendencies before removal, and promote independently supported paraphrases while preserving their sources and project controls.
- 5564174: Add Gemini Transcribe 1 and Gemini Transcribe Live 1 to the Gemini Developer API transcription catalog.
- 5e38112: Update OpenTelemetry to the 3.x SDK line (`@opentelemetry/sdk-node` 0.302, `core`, `resources`, `sdk-logs` and `sdk-metrics` 3.1, `api` 1.10). Every OpenTelemetry package now resolves to a single SDK version. Applications that install their own OpenTelemetry SDK alongside GAIA should use the 3.x line. The `@opentelemetry/sdk-trace-node` and `@opentelemetry/api-logs` packages are replaced by `@opentelemetry/sdk-trace` and the Logs API in `@opentelemetry/api`. Telemetry configuration and exported signals are unchanged.

### Patch Changes

- 600ccc9: Require nodemailer 10.1.4 or later for its address parsing and resource limit security fixes.

## 7.7.0-rc.0

### Minor Changes

- b584176: Add Abliteration AI as a Responses API provider with project-scoped model discovery, streaming, reasoning effort, and GAIA function tools.
- bb8bbc0: Add opt-in Adaptive Identity for built-in GAIA and named assistants. The API and SDKs expose scoped journals, reflection, profile history and owner controls. Regular chats and supported voice sessions can use and contribute evidence while Fresh chats exclude adaptive identity.
  
  Report reflection worker health and pending work, preview the affected tendencies before removal, and promote independently supported paraphrases while preserving their sources and project controls.
- 5564174: Add Gemini Transcribe 1 and Gemini Transcribe Live 1 to the Gemini Developer API transcription catalog.
- 5e38112: Update OpenTelemetry to the 3.x SDK line (`@opentelemetry/sdk-node` 0.302, `core`, `resources`, `sdk-logs` and `sdk-metrics` 3.1, `api` 1.10). Every OpenTelemetry package now resolves to a single SDK version. Applications that install their own OpenTelemetry SDK alongside GAIA should use the 3.x line. The `@opentelemetry/sdk-trace-node` and `@opentelemetry/api-logs` packages are replaced by `@opentelemetry/sdk-trace` and the Logs API in `@opentelemetry/api`. Telemetry configuration and exported signals are unchanged.

### Patch Changes

- 600ccc9: Require nodemailer 10.1.4 or later for its address parsing and resource limit security fixes.

## 7.6.0

### Minor Changes

- 0ebb396: Add optional Familiar-1 speech-to-speech calls over GAIA voice media hosting.
- 9a4de8a: Support FLUX 3.1 Video from Black Forest Labs, including mixed-media references, start-frame animation, video editing, and quality and speed controls.
- ca4f875: Add opt-in background memory consolidation, typed recall, evidence and revision history, and owner controls. Existing saved-memory tools and REST operations remain available when learning is disabled.
  
  Regular managed voice calls can learn from caller speech when background learning is enabled. Fresh chats stay excluded. Explicit voice saves can speak the committed memory destination.
  
  Add source-backed historical lookup for a calendar day and scoped Organize now controls for Personal and project memory.
- 3d8b039: Add opt-in Ideogram v2 image generation, editing and saved-image operations, plus video generation through Ideogram's partner models. Expose provider-specific upscale choices and reuse the Media Library layer editor for text reconstructed by Ideogram.
- dfce2b1: Add Sand AI MAGI-2 video generation with native text and saved-image guidance in chat and the Media Library.

## 7.6.0-rc.0

### Minor Changes

- 0ebb396: Add optional Familiar-1 speech-to-speech calls over GAIA voice media hosting.
- 9a4de8a: Support FLUX 3.1 Video from Black Forest Labs, including mixed-media references, start-frame animation, video editing, and quality and speed controls.
- ca4f875: Add opt-in background memory consolidation, typed recall, evidence and revision history, and owner controls. Existing saved-memory tools and REST operations remain available when learning is disabled.
  
  Regular managed voice calls can learn from caller speech when background learning is enabled. Fresh chats stay excluded. Explicit voice saves can speak the committed memory destination.
  
  Add source-backed historical lookup for a calendar day and scoped Organize now controls for Personal and project memory.
- 3d8b039: Add opt-in Ideogram v2 image generation, editing and saved-image operations, plus video generation through Ideogram's partner models. Expose provider-specific upscale choices and reuse the Media Library layer editor for text reconstructed by Ideogram.
- dfce2b1: Add Sand AI MAGI-2 video generation with native text and saved-image guidance in chat and the Media Library.

## 7.5.0

### Minor Changes

- b21f691: Add Empero model discovery, streaming Responses chat and PiVo speech synthesis.
- 9b13033: Add Meta Muse Ember 1.1 to the chat model catalog with reasoning, image input, and function tool support through the existing Responses integration.
- 9304c47: Support Nano Banana 3 on Google AI and Vertex AI, including image generation, conversational and painted edits, raster operations on saved images, and editable layer documents for the Media Library and chat.

## 7.5.0-rc.0

### Minor Changes

- b21f691: Add Empero model discovery, streaming Responses chat and PiVo speech synthesis.
- 9b13033: Add Meta Muse Ember 1.1 to the chat model catalog with reasoning, image input, and function tool support through the existing Responses integration.
- 9304c47: Support Nano Banana 3 on Google AI and Vertex AI, including image generation, conversational and painted edits, raster operations on saved images, and editable layer documents for the Media Library and chat.

## 7.4.0

### Minor Changes

- 0e8f801: Add opt-in Cohere Transcribe 2 and Nano file transcription with word timestamps.
- 456a30d: Add optional Vidu Q3 Pro, Q3 Turbo and Q4 Preview video generation from text or a saved first frame, with model- and mode-specific duration limits. Q4 Preview text-to-video supports five, ten or fifteen seconds at 720p. Q4 Preview also supports start/end frames and image guidance, and Vidu Q2 supports still-image generation and reference editing.
- de10731: Add Wan 3.0 and HappyWan video models with frame guidance, saved image, video and audio references, editing and extension.
- 5f3a308: Add versioned workflow definitions, visual and chat authoring, trigger bindings, and execution history. Run a published workflow with the native engine, a self-hosted Temporal service, or Temporal Cloud. Expose workflow authoring, versioned account and device bindings, scope-aware function discovery, and approval recovery controls in the JavaScript SDKs. Discover linked GitHub installations and their readable repositories when configuring a workflow.

### Patch Changes

- d2b51b6: Allow workflow draft revision headers from configured web origins. Run the workflow acceptance fixtures as TypeScript and verify browser authoring directly against the disposable backend.
- 891821c: Pin the workflow designer acceptance proxy to its local test backend and make workflow template key ordering explicit.

## 7.4.0-rc.2

### Patch Changes

- d2b51b6: Allow workflow draft revision headers from configured web origins. Run the workflow acceptance fixtures as TypeScript and verify browser authoring directly against the disposable backend.

## 7.4.0-rc.1

### Patch Changes

- 891821c: Pin the workflow designer acceptance proxy to its local test backend and make workflow template key ordering explicit.

## 7.4.0-rc.0

### Minor Changes

- 0e8f801: Add opt-in Cohere Transcribe 2 and Nano file transcription with word timestamps.
- 456a30d: Add optional Vidu Q3 Pro, Q3 Turbo and Q4 Preview video generation from text or a saved first frame, with model- and mode-specific duration limits. Q4 Preview text-to-video supports five, ten or fifteen seconds at 720p. Q4 Preview also supports start/end frames and image guidance, and Vidu Q2 supports still-image generation and reference editing.
- de10731: Add Wan 3.0 and HappyWan video models with frame guidance, saved image, video and audio references, editing and extension.
- 5f3a308: Add versioned workflow definitions, visual and chat authoring, trigger bindings, and execution history. Run a published workflow with the native engine, a self-hosted Temporal service, or Temporal Cloud. Expose workflow authoring, versioned account and device bindings, scope-aware function discovery, and approval recovery controls in the JavaScript SDKs. Discover linked GitHub installations and their readable repositories when configuring a workflow.

## 7.3.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

## 7.3.0-rc.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

## 7.2.0

### Minor Changes

- e247323: Add optional Perplexity Agent chat with model discovery and cited web search, and a separate Perplexity Search API tool for tool-capable models.
- 92604af: Add optional MiniMax providers for chat through the Responses API, image and video generation, and speech.
- e437e5e: Expose per-model hosted search independently of function calling. Add optional domain and recency filters to the Perplexity search tool.
- ab512a9: Add image generation and whole-image editing for three Requesty Gemini Flash Image routes.
- 6bf98b8: Add Requesty image generation and whole-image editing through Azure GPT Image, MAI Image 2.5, GPT Image 2.5 Flare and GPT Image 2.5 Sunburst.
- b664b21: Add Requesty GPT Image 2 to the image generation and editing tools.
- faffe15: Add an optional Requesty chat provider with authenticated discovery of managed and provider-specific routes through the Responses API.

## 7.2.0-rc.0

### Minor Changes

- e247323: Add optional Perplexity Agent chat with model discovery and cited web search, and a separate Perplexity Search API tool for tool-capable models.
- 92604af: Add optional MiniMax providers for chat through the Responses API, image and video generation, and speech.
- e437e5e: Expose per-model hosted search independently of function calling. Add optional domain and recency filters to the Perplexity search tool.
- ab512a9: Add image generation and whole-image editing for three Requesty Gemini Flash Image routes.
- 6bf98b8: Add Requesty image generation and whole-image editing through Azure GPT Image, MAI Image 2.5, GPT Image 2.5 Flare and GPT Image 2.5 Sunburst.
- b664b21: Add Requesty GPT Image 2 to the image generation and editing tools.
- faffe15: Add an optional Requesty chat provider with authenticated discovery of managed and provider-specific routes through the Responses API.

## 7.1.0

### Minor Changes

- 1fc40ec: Add Alibaba Cloud Model Studio support for Qwen Responses chat, Qwen image generation and reference editing, and HappyHorse text-to-video.
- a4fcd6a: Add an optional Amazon Bedrock chat provider with regional model discovery and streaming.
- c821109: Support MAI-Transcribe-2.5 and MAI-Transcribe-2 for Azure file transcription, with optional per-model Speech resources, browser recording support, and speaker and word annotations.
- 56af3e9: Support MP4 attachments in Gemini chat and expose video input in the model catalog. Conversations can switch to a text-only model and return to the original attachment. The SDK requests the expanded v1 model catalog, where clients can check `inputModalities` for `video` and ignore unfamiliar values.
- a694a94: Add Hugging Face Inference Providers chat through the Responses API with provider-pinned discovery, tool calls and vision inputs.
- 1d7a809: Discover NVIDIA hosted chat models and expose their vendor-qualified IDs in the model picker.
- ce67d46: Add an optional Google Cloud Vertex AI route for Gemini alongside the existing Gemini Developer API provider. Vertex uses the deployment's Google Cloud identity, project and location.
- c262b5b: Add opt-in Together AI serverless chat, image and video generation, file transcription and speech synthesis.

## 7.1.0-rc.0

### Minor Changes

- 1fc40ec: Add Alibaba Cloud Model Studio support for Qwen Responses chat, Qwen image generation and reference editing, and HappyHorse text-to-video.
- a4fcd6a: Add an optional Amazon Bedrock chat provider with regional model discovery and streaming.
- c821109: Support MAI-Transcribe-2.5 and MAI-Transcribe-2 for Azure file transcription, with optional per-model Speech resources, browser recording support, and speaker and word annotations.
- 56af3e9: Support MP4 attachments in Gemini chat and expose video input in the model catalog. Conversations can switch to a text-only model and return to the original attachment. The SDK requests the expanded v1 model catalog, where clients can check `inputModalities` for `video` and ignore unfamiliar values.
- a694a94: Add Hugging Face Inference Providers chat through the Responses API with provider-pinned discovery, tool calls and vision inputs.
- 1d7a809: Discover NVIDIA hosted chat models and expose their vendor-qualified IDs in the model picker.
- ce67d46: Add an optional Google Cloud Vertex AI route for Gemini alongside the existing Gemini Developer API provider. Vertex uses the deployment's Google Cloud identity, project and location.
- c262b5b: Add opt-in Together AI serverless chat, image and video generation, file transcription and speech synthesis.

## 7.0.0

### Major Changes

- b878d82: Use Gemini 4 Live by default for Google voice calls and add Gemini 4 Live Translate. Applications that explicitly select `gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025` must switch to `gemini-4-live` or omit the model. Gemini 3.8 Live and Gemini 3.8 Live Extended Thinking remain available. Gemini voice pauses approval-gated tools for the signed-in caller to approve or reject in GAIA. Expose available translation providers, models, and target languages through the Speech API and SDK. Remove the deprecated Gemini 4 Argon chat model from the Google catalog. Applications that select Argon should switch to Gemini 4 Carbon or Neon.
- 988d4e6: Configure each approved code-review workflow with its full commit-pinned `ref`. In custom `codeReview.oidc` configuration, replace the singular workflow settings with `approvedWorkflows: [{ ref }]` and remove each entry's separate `sha` property. In the stock config, set `CODE_REVIEW_APPROVED_WORKFLOW_REF` and optionally `CODE_REVIEW_ADDITIONAL_APPROVED_WORKFLOW_REF`. GAIA derives the approved commit from each ref and verifies it against GitHub's signed workflow claims.
- f2bda57: Remove the deprecated `X-GAIA-Capabilities` header from the Run API reference and browser CORS allowlist. Omit it from cross-origin requests. Chat Runs use the saved conversation or assistant delegation preference subject to server policy.
- b878d82: Replace GPT-Live-1 with GPT-Live-1.1 and its 38 voices. Clients that explicitly request the old ID must select `openai:gpt-live-1.1` for new calls. Calls started on the retired model remain readable in history and require a new call to resume speaking. Media workers can optionally enable WebRTC standby. Live session snapshots expose a saved caption's conversation sequence so clients can order captions and tool results after reconnecting.
  
  Verified tool receipts use the selected call voice and require access to `gpt-transcribe`. Voices such as Halo use a second GPT Live session briefly while the receipt is rendered.

### Minor Changes

- b878d82: Expose the current administrator session's credential verification requirement before a bot-service key is created.
- d45ced6: Add Black Forest Labs FLUX 3.1 Image generation with automatic or explicit dimensions and JPEG or PNG output. Poll the BFL region that accepted the job and honor cancellation. Remove the unavailable FLUX Pro, Canny and Depth routes.
  
  Fix remote media downloads on Node versions that request an array of resolved addresses, so generated images can be saved to the Library.
  
  Add FLUX 3.1 as an image editor. Edit up to four saved reference images into one PNG or JPEG using the existing approval and Library workflows.
  
  Raise the default image-editing input limit to 16,822,272 pixels per image so a 4096 × 4096 result can be edited again. Deployments can set a lower limit with `ai.images.editing.maxInputPixels`.
  
  Keep internal run and approval recovery images out of the Media Library so editing a saved image does not list extra copies of the original.
- 151bd12: Add Ollama Cloud as an optional chat provider with its own model catalog and credentials. Operators can offer hosted and local Ollama models side by side.
- c3087a0: Add OpenCode Console as an optional chat provider. GAIA discovers eligible workspace models and keeps the gateway and model vendor visible when selecting a route.
- 6c07394: Support painted selections on static FLUX 3.1 and OpenAI image edits. Clients can discover compatible editors, attach a selection to an image edit or conversation Run, and display the selected area on the original sent image after reloading a conversation.
- b878d82: Refresh the Cerebras, NVIDIA, Mistral and OpenRouter catalogs, discover models on current Foundry Local runtimes, and read visible Mistral text from segmented replies. Select a new model for saved settings pointing to retired routes, including the former Lambda hosted inference endpoint.

### Patch Changes

- b878d82: Use an example host for the iOS callback in the OAuth discovery documentation.
- 586961d: Fix SQLite code review workers failing to renew active leases or mark published reviews as complete.

## 7.0.0-rc.0

### Major Changes

- b878d82: Use Gemini 4 Live by default for Google voice calls and add Gemini 4 Live Translate. Applications that explicitly select `gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025` must switch to `gemini-4-live` or omit the model. Gemini 3.8 Live and Gemini 3.8 Live Extended Thinking remain available. Gemini voice pauses approval-gated tools for the signed-in caller to approve or reject in GAIA. Expose available translation providers, models, and target languages through the Speech API and SDK. Remove the deprecated Gemini 4 Argon chat model from the Google catalog. Applications that select Argon should switch to Gemini 4 Carbon or Neon.
- 988d4e6: Configure each approved code-review workflow with its full commit-pinned `ref`. In custom `codeReview.oidc` configuration, replace the singular workflow settings with `approvedWorkflows: [{ ref }]` and remove each entry's separate `sha` property. In the stock config, set `CODE_REVIEW_APPROVED_WORKFLOW_REF` and optionally `CODE_REVIEW_ADDITIONAL_APPROVED_WORKFLOW_REF`. GAIA derives the approved commit from each ref and verifies it against GitHub's signed workflow claims.
- f2bda57: Remove the deprecated `X-GAIA-Capabilities` header from the Run API reference and browser CORS allowlist. Omit it from cross-origin requests. Chat Runs use the saved conversation or assistant delegation preference subject to server policy.
- b878d82: Replace GPT-Live-1 with GPT-Live-1.1 and its 38 voices. Clients that explicitly request the old ID must select `openai:gpt-live-1.1` for new calls. Calls started on the retired model remain readable in history and require a new call to resume speaking. Media workers can optionally enable WebRTC standby. Live session snapshots expose a saved caption's conversation sequence so clients can order captions and tool results after reconnecting.
  
  Verified tool receipts use the selected call voice and require access to `gpt-transcribe`. Voices such as Halo use a second GPT Live session briefly while the receipt is rendered.

### Minor Changes

- b878d82: Expose the current administrator session's credential verification requirement before a bot-service key is created.
- d45ced6: Add Black Forest Labs FLUX 3.1 Image generation with automatic or explicit dimensions and JPEG or PNG output. Poll the BFL region that accepted the job and honor cancellation. Remove the unavailable FLUX Pro, Canny and Depth routes.
  
  Fix remote media downloads on Node versions that request an array of resolved addresses, so generated images can be saved to the Library.
  
  Add FLUX 3.1 as an image editor. Edit up to four saved reference images into one PNG or JPEG using the existing approval and Library workflows.
  
  Raise the default image-editing input limit to 16,822,272 pixels per image so a 4096 × 4096 result can be edited again. Deployments can set a lower limit with `ai.images.editing.maxInputPixels`.
  
  Keep internal run and approval recovery images out of the Media Library so editing a saved image does not list extra copies of the original.
- 151bd12: Add Ollama Cloud as an optional chat provider with its own model catalog and credentials. Operators can offer hosted and local Ollama models side by side.
- c3087a0: Add OpenCode Console as an optional chat provider. GAIA discovers eligible workspace models and keeps the gateway and model vendor visible when selecting a route.
- 6c07394: Support painted selections on static FLUX 3.1 and OpenAI image edits. Clients can discover compatible editors, attach a selection to an image edit or conversation Run, and display the selected area on the original sent image after reloading a conversation.
- b878d82: Refresh the Cerebras, NVIDIA, Mistral and OpenRouter catalogs, discover models on current Foundry Local runtimes, and read visible Mistral text from segmented replies. Select a new model for saved settings pointing to retired routes, including the former Lambda hosted inference endpoint.

### Patch Changes

- b878d82: Use an example host for the iOS callback in the OAuth discovery documentation.
- 586961d: Fix SQLite code review workers failing to renew active leases or mark published reviews as complete.

## 6.0.1

### Patch Changes

- 9e4ef7e: Update Jimp to 1.7.0 so backend image conversion uses the patched Zod 4 dependency.

## 6.0.0

### Major Changes

- Add an optional mutual-TLS MCP gateway and owner-scoped remote MCP endpoints with approved-origin and opt-in public HTTPS policies. Check the selected connection and enabled tool again before dispatch. Negotiate MCP 2026-07-28 using Streamable HTTP. Migrate `type: sse` entries to the provider’s Streamable HTTP URL and `type: http`.
- Remove the Azure Container Instances workspace adapter and its durable qualification flag. Configure local Docker, an enrolled VM, or a Kubernetes pool for workspaces. One-shot `execute_runtime` jobs continue to support Docker and ACI. The default assistant instructions distinguish standalone scripts from work that uses files on a Computer.

  Python runtime jobs on Docker and ACI now read Jupyter text results consistently and report malformed or missing successful results before publishing files.

  Enabled ACI runtimes validate the Azure connection settings at startup, clean up after interrupted provisioning, and enforce output quotas before staging downloads.
- Remove direct OpenAI Sora video generation. Select an enabled Google or Azure video model for requests that used the direct provider. The video tool defaults to Google Omni when enabled and uses a single image attached to the current message as the first frame unless explicit references are supplied.

  Voice cloning now enforces configurable sample upload limits. Calendar integrations retain usable records and flag incomplete provider responses. YouTube playback can fall back when player script evaluation times out.

  Google Calendar rejects an invalid response body before offering an edit or cancellation preview for an existing event.

### Minor Changes

- Support hosted Azure Computers and owner-authorized live desktop sessions. Operators can configure HTTPS or LiveKit for streaming, and clients can select a Computer and take or return control.

  Allow owners to cancel a capacity-blocked hosted start while the Computer is unused and no Azure allocation exists.

  Advertise enabled execution profile IDs in the Computers inventory so clients can offer a picker when adding a Computer.
- Return Apple MCP consent through the deployment's HTTPS callback and let the initiating app session redeem a one-time receipt.
- Report whether Microsoft Account Access created a link or confirmed an existing link to the same GAIA account.
- Add owner-scoped Computers and retained workspaces. The SDKs and CLI can select a Computer, inspect workspaces and hand a desktop between a Run and its owner. Enrolled VMs require durable execution for both explicit and default placement. The machine protocol carries authenticated execution and lifecycle messages.

  Computer inventory and inspection optionally explain blocked execution with `executionUnavailableReason`. Existing clients continue to receive the original availability flag.

  Deploy updated gateways and agents together. Ordinary management and native-capacity agents now negotiate their roles explicitly and use connection-bound session frames. Earlier unnegotiated agents must be updated to reconnect.
- Support personal OAuth connections to operator-configured Streamable HTTP MCP servers. Each user's credentials authorize tool discovery and execution for that account.
- Add opt-in Kubernetes workspaces with per-owner admission and retained storage. Expose workspace pool resources to clients and improve the handling of interrupted sessions and operator approvals.
- Search listed media by partial filename, including literal underscores and percent signs.

### Patch Changes

- Fix the database migration guide link in the README distributed with the backend package.
- Advertise the configured APNs team, topic and environment to authenticated clients and sign provider tokens using the ES256 wire format.
- Publish the standalone package for installation from the public npm registry.
- Register personal MCP OAuth clients for the exact callback used during consent and support reverse-domain Windows callbacks.
- Preserve optional filters and headers in the generated HTTP contract and omit empty JSON payloads for account recovery approval and TOTP enrollment start.

  Align email sign-in and OAuth request fields with backend validation, and recognize the supported admin CLI account email change during operation authorization.

  Return the Assistant object from single-resource reads, expose resolved instructions, and support clearing tools with an explicit null in updates. Nullable stored tools and external IDs are omitted on the public Assistant model. Assistant calls now forward request headers and encode identifiers on mutations.
- Fetch only the signed-in browser session during startup, even when the account has many other sessions.
- Use supported schema validators for backend requests, preserving their accepted inputs and validation errors. Administrator command handlers now return the SDK operation directly.
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @gaia-framework/workspace-machine-protocol@0.2.0
  - @gaia-framework/connected-device-protocol@1.1.3
  - @gaia-framework/mcp-runtime@0.2.0
