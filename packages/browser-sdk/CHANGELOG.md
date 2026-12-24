# @gaia-framework/browser-sdk

## 2.17.0

### Minor Changes

- 45db453: Add versioned Agent Team templates, evidence checks, shared deliverables, peer receipts, execution strategies and workflow team selection. Coordinate shared readers and exclusive writers across backend processes with renewable leases. Let owners reuse accepted findings in a project and select ordered backup models for eligible worker failures. Correct readiness for exhausted tasks and expose truncated review previews.

### Patch Changes

- Updated dependencies [45db453]
  - @gaia-framework/core-sdk@2.28.0

## 2.17.0-rc.0

### Minor Changes

- 45db453: Add versioned Agent Team templates, evidence checks, shared deliverables, peer receipts, execution strategies and workflow team selection. Coordinate shared readers and exclusive writers across backend processes with renewable leases. Let owners reuse accepted findings in a project and select ordered backup models for eligible worker failures. Correct readiness for exhausted tasks and expose truncated review previews.

### Patch Changes

- Updated dependencies [45db453]
  - @gaia-framework/core-sdk@2.28.0-rc.0

## 2.16.0

### Minor Changes

- b013916: Add opt-in Agent Teams to the TypeScript SDKs. Use `client.agentTeams` to manage presets, inspect a Run's plan, assign tasks, review findings and follow board events. Clients can read deployment limits, navigate to the exact child attempt and evaluate team outcomes with inclusive usage summaries.
- 51a85f3: Inspect Agent Teams from a Run or conversation. Optional team details include task dependencies, assignment attempts, waits, review decisions, peer delivery and remaining allowances. Correlate committed transitions with distributed traces and monitor backlog, recovery, usage coverage and team outcomes in the observability profile.

### Patch Changes

- Updated dependencies [b013916]
- Updated dependencies [636c4a5]
- Updated dependencies [51a85f3]
- Updated dependencies [5f1c51a]
  - @gaia-framework/core-sdk@2.27.0

## 2.16.0-rc.0

### Minor Changes

- b013916: Add opt-in Agent Teams to the TypeScript SDKs. Use `client.agentTeams` to manage presets, inspect a Run's plan, assign tasks, review findings and follow board events. Clients can read deployment limits, navigate to the exact child attempt and evaluate team outcomes with inclusive usage summaries.
- 51a85f3: Inspect Agent Teams from a Run or conversation. Optional team details include task dependencies, assignment attempts, waits, review decisions, peer delivery and remaining allowances. Correlate committed transitions with distributed traces and monitor backlog, recovery, usage coverage and team outcomes in the observability profile.

### Patch Changes

- Updated dependencies [b013916]
- Updated dependencies [636c4a5]
- Updated dependencies [51a85f3]
- Updated dependencies [5f1c51a]
  - @gaia-framework/core-sdk@2.27.0-rc.0

## 2.15.2

### Patch Changes

- Updated dependencies [aa03cb1]
- Updated dependencies [3f9522b]
- Updated dependencies [c7c6428]
- Updated dependencies [bdc86a8]
- Updated dependencies [6c84528]
  - @gaia-framework/core-sdk@2.26.0

## 2.15.2-rc.0

### Patch Changes

- Updated dependencies [aa03cb1]
- Updated dependencies [3f9522b]
- Updated dependencies [c7c6428]
- Updated dependencies [bdc86a8]
- Updated dependencies [6c84528]
  - @gaia-framework/core-sdk@2.26.0-rc.0

## 2.15.1

### Patch Changes

- Updated dependencies [1310e1d]
  - @gaia-framework/core-sdk@2.25.0

## 2.15.1-rc.0

### Patch Changes

- Updated dependencies [1310e1d]
  - @gaia-framework/core-sdk@2.25.0-rc.0

## 2.15.0

### Minor Changes

- cc956f2: Add opt-in Gemini Live 1 and Gemini Live Duplex 1 voice calls with GAIA task delegation and optional camera sharing. Clients can discover the available delegation modes and send rate-limited JPEG frames on supported Live calls.
  
  Speed up eligible delegated tool requests with Gemini reasoning. GAIA sends approval questions and verified task outcomes to the active Gemini Live call for spoken delivery.
  
  Improve recognition of spoken lookups when a transcript drops a word. When an incoming voice request is unclear, GAIA can ask for clarification without starting a task or granting permission.
  
  Allow per-model time budgets for the first tool decision and optional shadow measurements of early tool planning. Shadow planning is disabled by default.
  
  Save Azure GPT-Live assistant audio independently of full-call recording. Azure supports session replay while OpenAI retains individual reply clips.

### Patch Changes

- Updated dependencies [d0561b2]
- Updated dependencies [cc956f2]
  - @gaia-framework/core-sdk@2.24.0

## 2.15.0-rc.0

### Minor Changes

- cc956f2: Add opt-in Gemini Live 1 and Gemini Live Duplex 1 voice calls with GAIA task delegation and optional camera sharing. Clients can discover the available delegation modes and send rate-limited JPEG frames on supported Live calls.
  
  Speed up eligible delegated tool requests with Gemini reasoning. GAIA sends approval questions and verified task outcomes to the active Gemini Live call for spoken delivery.
  
  Improve recognition of spoken lookups when a transcript drops a word. When an incoming voice request is unclear, GAIA can ask for clarification without starting a task or granting permission.
  
  Allow per-model time budgets for the first tool decision and optional shadow measurements of early tool planning. Shadow planning is disabled by default.
  
  Save Azure GPT-Live assistant audio independently of full-call recording. Azure supports session replay while OpenAI retains individual reply clips.

### Patch Changes

- Updated dependencies [d0561b2]
- Updated dependencies [cc956f2]
  - @gaia-framework/core-sdk@2.24.0-rc.0

## 2.14.1

### Patch Changes

- 9466cfb: Honor the selected voice on direct WebRTC calls. Select a live audio track in mixed streams, handle streamless audio and interrupted responses, and release the WebRTC peer when negotiation fails.
- Updated dependencies [529ec7b]
- Updated dependencies [9466cfb]
- Updated dependencies [9466cfb]
  - @gaia-framework/core-sdk@2.23.0

## 2.14.1-rc.0

### Patch Changes

- 9466cfb: Honor the selected voice on direct WebRTC calls. Select a live audio track in mixed streams, handle streamless audio and interrupted responses, and release the WebRTC peer when negotiation fails.
- Updated dependencies [529ec7b]
- Updated dependencies [9466cfb]
- Updated dependencies [9466cfb]
  - @gaia-framework/core-sdk@2.23.0-rc.0

## 2.14.0

### Minor Changes

- b565e83: Add destination-specific Activity briefings, ongoing objectives, reviewed successor plans, saved routines and optional outcome learning. Share the Insights interruption budget for eligible assignment alerts and spoken offers. Use ActivityClient.continuity and ActivityClient.updateContinuity to manage these features.
- f20e564: Add opt-in music generation and editing with Google Lyria 4, a music provider extension point, the generate_music chat tool, an explicit music catalog and library delivery through the music client.
- 06d46ce: Add an owner-only Activity feed and opt-in delegated assignments. Review plans, recheck evidence, authorize supported actions and continue a task on another signed-in device with a short-lived code. The SDK exposes the new endpoints through ActivityClient.
  
  Prepare dependency updates for npm, pnpm and Yarn workspaces. Enable specific GitHub release actions and authorize them individually or once for an exact plan. Verify results independently and pause on changed or uncertain evidence.
  
  Link verified merges to tags, drafts, workflow dispatches and downstream releases. Check signed npm provenance and distribution tags. Cap plan changes, inspect delivery health and page through older work. Recover interrupted notifications and block duplicate operations across assignments. Control read-only tracking with explicit approval in chat and voice.

### Patch Changes

- Updated dependencies [b565e83]
- Updated dependencies [f20e564]
- Updated dependencies [06d46ce]
  - @gaia-framework/core-sdk@2.22.0

## 2.14.0-rc.0

### Minor Changes

- b565e83: Add destination-specific Activity briefings, ongoing objectives, reviewed successor plans, saved routines and optional outcome learning. Share the Insights interruption budget for eligible assignment alerts and spoken offers. Use ActivityClient.continuity and ActivityClient.updateContinuity to manage these features.
- f20e564: Add opt-in music generation and editing with Google Lyria 4, a music provider extension point, the generate_music chat tool, an explicit music catalog and library delivery through the music client.
- 06d46ce: Add an owner-only Activity feed and opt-in delegated assignments. Review plans, recheck evidence, authorize supported actions and continue a task on another signed-in device with a short-lived code. The SDK exposes the new endpoints through ActivityClient.
  
  Prepare dependency updates for npm, pnpm and Yarn workspaces. Enable specific GitHub release actions and authorize them individually or once for an exact plan. Verify results independently and pause on changed or uncertain evidence.
  
  Link verified merges to tags, drafts, workflow dispatches and downstream releases. Check signed npm provenance and distribution tags. Cap plan changes, inspect delivery health and page through older work. Recover interrupted notifications and block duplicate operations across assignments. Control read-only tracking with explicit approval in chat and voice.

### Patch Changes

- Updated dependencies [b565e83]
- Updated dependencies [f20e564]
- Updated dependencies [06d46ce]
  - @gaia-framework/core-sdk@2.22.0-rc.0

## 2.13.0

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

- Updated dependencies [8357f44]
- Updated dependencies [c220079]
  - @gaia-framework/core-sdk@2.21.0

## 2.13.0-rc.0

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

- Updated dependencies [8357f44]
- Updated dependencies [c220079]
  - @gaia-framework/core-sdk@2.21.0-rc.0

## 2.12.2

### Patch Changes

- 9f5fe51: Enable automatic renewal by default for supported user-session, Live and Realtime WebSockets. A capable client can refresh GAIA authorization without reconnecting the call. Set `auth.websocketRenewal.enabled` to `false` to restore authenticated reconnect for new connections. Older clients keep their existing behavior.
  
  Reuse a freshly renewed browser session across tabs, including when the access token lifetime is five minutes.
- Updated dependencies [9f5fe51]
- Updated dependencies [9f5fe51]
  - @gaia-framework/core-sdk@2.20.0

## 2.12.2-rc.0

### Patch Changes

- 9f5fe51: Enable automatic renewal by default for supported user-session, Live and Realtime WebSockets. A capable client can refresh GAIA authorization without reconnecting the call. Set `auth.websocketRenewal.enabled` to `false` to restore authenticated reconnect for new connections. Older clients keep their existing behavior.
  
  Reuse a freshly renewed browser session across tabs, including when the access token lifetime is five minutes.
- Updated dependencies [9f5fe51]
- Updated dependencies [9f5fe51]
  - @gaia-framework/core-sdk@2.20.0-rc.0

## 2.12.1

### Patch Changes

- Updated dependencies [9a3fef5]
- Updated dependencies [b877cc9]
  - @gaia-framework/core-sdk@2.19.0

## 2.12.1-rc.0

### Patch Changes

- Updated dependencies [9a3fef5]
- Updated dependencies [b877cc9]
  - @gaia-framework/core-sdk@2.19.0-rc.0

## 2.12.0

### Minor Changes

- bb8bbc0: Add opt-in Adaptive Identity for built-in GAIA and named assistants. The API and SDKs expose scoped journals, reflection, profile history and owner controls. Regular chats and supported voice sessions can use and contribute evidence while Fresh chats exclude adaptive identity.
  
  Report reflection worker health and pending work, preview the affected tendencies before removal, and promote independently supported paraphrases while preserving their sources and project controls.

### Patch Changes

- Updated dependencies [bb8bbc0]
  - @gaia-framework/core-sdk@2.18.0

## 2.12.0-rc.0

### Minor Changes

- bb8bbc0: Add opt-in Adaptive Identity for built-in GAIA and named assistants. The API and SDKs expose scoped journals, reflection, profile history and owner controls. Regular chats and supported voice sessions can use and contribute evidence while Fresh chats exclude adaptive identity.
  
  Report reflection worker health and pending work, preview the affected tendencies before removal, and promote independently supported paraphrases while preserving their sources and project controls.

### Patch Changes

- Updated dependencies [bb8bbc0]
  - @gaia-framework/core-sdk@2.18.0-rc.0

## 2.11.2

### Patch Changes

- Updated dependencies [9a4de8a]
- Updated dependencies [ca4f875]
- Updated dependencies [3d8b039]
  - @gaia-framework/core-sdk@2.17.0

## 2.11.2-rc.0

### Patch Changes

- Updated dependencies [9a4de8a]
- Updated dependencies [ca4f875]
- Updated dependencies [3d8b039]
  - @gaia-framework/core-sdk@2.17.0-rc.0

## 2.11.1

### Patch Changes

- Updated dependencies [9304c47]
  - @gaia-framework/core-sdk@2.16.0

## 2.11.1-rc.0

### Patch Changes

- Updated dependencies [9304c47]
  - @gaia-framework/core-sdk@2.16.0-rc.0

## 2.11.0

### Minor Changes

- 5f3a308: Add versioned workflow definitions, visual and chat authoring, trigger bindings, and execution history. Run a published workflow with the native engine, a self-hosted Temporal service, or Temporal Cloud. Expose workflow authoring, versioned account and device bindings, scope-aware function discovery, and approval recovery controls in the JavaScript SDKs. Discover linked GitHub installations and their readable repositories when configuring a workflow.

### Patch Changes

- Updated dependencies [456a30d]
- Updated dependencies [de10731]
- Updated dependencies [5f3a308]
  - @gaia-framework/core-sdk@2.15.0

## 2.11.0-rc.0

### Minor Changes

- 5f3a308: Add versioned workflow definitions, visual and chat authoring, trigger bindings, and execution history. Run a published workflow with the native engine, a self-hosted Temporal service, or Temporal Cloud. Expose workflow authoring, versioned account and device bindings, scope-aware function discovery, and approval recovery controls in the JavaScript SDKs. Discover linked GitHub installations and their readable repositories when configuring a workflow.

### Patch Changes

- Updated dependencies [456a30d]
- Updated dependencies [de10731]
- Updated dependencies [5f3a308]
  - @gaia-framework/core-sdk@2.15.0-rc.0

## 2.10.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

### Patch Changes

- Updated dependencies [849f453]
  - @gaia-framework/core-sdk@2.14.0

## 2.10.0-rc.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

### Patch Changes

- Updated dependencies [849f453]
  - @gaia-framework/core-sdk@2.14.0-rc.0

## 2.9.2

### Patch Changes

- Updated dependencies [92604af]
- Updated dependencies [e437e5e]
  - @gaia-framework/core-sdk@2.13.0

## 2.9.2-rc.0

### Patch Changes

- Updated dependencies [92604af]
- Updated dependencies [e437e5e]
  - @gaia-framework/core-sdk@2.13.0-rc.0

## 2.9.1

### Patch Changes

- Updated dependencies [c821109]
- Updated dependencies [56af3e9]
  - @gaia-framework/core-sdk@2.12.0

## 2.9.1-rc.0

### Patch Changes

- Updated dependencies [c821109]
- Updated dependencies [56af3e9]
  - @gaia-framework/core-sdk@2.12.0-rc.0

## 2.9.0

### Minor Changes

- b878d82: Use Gemini 4 Live by default for Google voice calls and add Gemini 4 Live Translate. Applications that explicitly select `gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025` must switch to `gemini-4-live` or omit the model. Gemini 3.8 Live and Gemini 3.8 Live Extended Thinking remain available. Gemini voice pauses approval-gated tools for the signed-in caller to approve or reject in GAIA. Expose available translation providers, models, and target languages through the Speech API and SDK. Remove the deprecated Gemini 4 Argon chat model from the Google catalog. Applications that select Argon should switch to Gemini 4 Carbon or Neon.

### Patch Changes

- Updated dependencies [b878d82]
- Updated dependencies [b878d82]
- Updated dependencies [6c07394]
- Updated dependencies [f2bda57]
- Updated dependencies [b878d82]
  - @gaia-framework/core-sdk@2.11.0

## 2.9.0-rc.0

### Minor Changes

- b878d82: Use Gemini 4 Live by default for Google voice calls and add Gemini 4 Live Translate. Applications that explicitly select `gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025` must switch to `gemini-4-live` or omit the model. Gemini 3.8 Live and Gemini 3.8 Live Extended Thinking remain available. Gemini voice pauses approval-gated tools for the signed-in caller to approve or reject in GAIA. Expose available translation providers, models, and target languages through the Speech API and SDK. Remove the deprecated Gemini 4 Argon chat model from the Google catalog. Applications that select Argon should switch to Gemini 4 Carbon or Neon.

### Patch Changes

- Updated dependencies [b878d82]
- Updated dependencies [b878d82]
- Updated dependencies [6c07394]
- Updated dependencies [f2bda57]
- Updated dependencies [b878d82]
  - @gaia-framework/core-sdk@2.11.0-rc.0

## 2.8.0

### Minor Changes

- Add owner-scoped Computers and retained workspaces. The SDKs and CLI can select a Computer, inspect workspaces and hand a desktop between a Run and its owner. Enrolled VMs require durable execution for both explicit and default placement. The machine protocol carries authenticated execution and lifecycle messages.

  Computer inventory and inspection optionally explain blocked execution with `executionUnavailableReason`. Existing clients continue to receive the original availability flag.

  Deploy updated gateways and agents together. Ordinary management and native-capacity agents now negotiate their roles explicitly and use connection-bound session frames. Earlier unnegotiated agents must be updated to reconnect.
- Browser realtime clients can handle blocked audio playback through an optional callback. The core SDK exposes incomplete calendar results and reports oversized voice samples to callers.

### Patch Changes

- Allow browser applications to bundle the SDK without the optional LiveKit voice dependency.

- Publish the standalone package for installation from the public npm registry.
- Add opt-in Kubernetes workspaces with per-owner admission and retained storage. Expose workspace pool resources to clients and improve the handling of interrupted sessions and operator approvals.
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @gaia-framework/core-sdk@2.10.0
