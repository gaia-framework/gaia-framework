# @gaia-framework/core-sdk

## 2.28.0

### Minor Changes

- 45db453: Add versioned Agent Team templates, evidence checks, shared deliverables, peer receipts, execution strategies and workflow team selection. Coordinate shared readers and exclusive writers across backend processes with renewable leases. Let owners reuse accepted findings in a project and select ordered backup models for eligible worker failures. Correct readiness for exhausted tasks and expose truncated review previews.

## 2.28.0-rc.0

### Minor Changes

- 45db453: Add versioned Agent Team templates, evidence checks, shared deliverables, peer receipts, execution strategies and workflow team selection. Coordinate shared readers and exclusive writers across backend processes with renewable leases. Let owners reuse accepted findings in a project and select ordered backup models for eligible worker failures. Correct readiness for exhausted tasks and expose truncated review previews.

## 2.27.0

### Minor Changes

- b013916: Add opt-in Agent Teams to the TypeScript SDKs. Use `client.agentTeams` to manage presets, inspect a Run's plan, assign tasks, review findings and follow board events. Clients can read deployment limits, navigate to the exact child attempt and evaluate team outcomes with inclusive usage summaries.
- 636c4a5: Support Ideogram 4.6 design layers and Ideogram 3.0 text extraction for saved images. Expose model capabilities, optional instructions and editable text settings, and reopen approved `layerize_image` chat results without another provider call.
- 51a85f3: Inspect Agent Teams from a Run or conversation. Optional team details include task dependencies, assignment attempts, waits, review decisions, peer delivery and remaining allowances. Correlate committed transitions with distributed traces and monitor backlog, recovery, usage coverage and team outcomes in the observability profile.
- 5f1c51a: Pin chats, page through long transcripts, open sources from earlier conversations and find voice sessions with outstanding questions.
  
  Use `conversations.setPin` with the displayed pin revision and `messages.getPage` when the server advertises paging. Existing array reads remain available. The backend can also limit history reads for plain-text Runs and rebuild the affected part of a recall index in batches.

## 2.27.0-rc.0

### Minor Changes

- b013916: Add opt-in Agent Teams to the TypeScript SDKs. Use `client.agentTeams` to manage presets, inspect a Run's plan, assign tasks, review findings and follow board events. Clients can read deployment limits, navigate to the exact child attempt and evaluate team outcomes with inclusive usage summaries.
- 636c4a5: Support Ideogram 4.6 design layers and Ideogram 3.0 text extraction for saved images. Expose model capabilities, optional instructions and editable text settings, and reopen approved `layerize_image` chat results without another provider call.
- 51a85f3: Inspect Agent Teams from a Run or conversation. Optional team details include task dependencies, assignment attempts, waits, review decisions, peer delivery and remaining allowances. Correlate committed transitions with distributed traces and monitor backlog, recovery, usage coverage and team outcomes in the observability profile.
- 5f1c51a: Pin chats, page through long transcripts, open sources from earlier conversations and find voice sessions with outstanding questions.
  
  Use `conversations.setPin` with the displayed pin revision and `messages.getPage` when the server advertises paging. Existing array reads remain available. The backend can also limit history reads for plain-text Runs and rebuild the affected part of a recall index in batches.

## 2.26.0

### Minor Changes

- aa03cb1: Add an owner-scoped Run inspection endpoint and SDK client for retained timeline, approval, context and usage data. Extend optional OpenTelemetry reporting with agent execution, inference, voice and queue diagnostics. Use matched HTTP routes, bounded metric dimensions and filtered trace exports.
- 3f9522b: Inspect retained conversations across model changes, tool requests and subagents. Add owner-scoped configuration revisions, optional client measurement coverage and separate telemetry for reported costs and deployment estimates. Apply the conversation inspection database migration before upgrading the API and workers.
- c7c6428: Extend Run inspection with execution intervals, subagent accounting, diagnostics and owner feedback. Add a filtered evaluation sample endpoint and opt-in, batched client timing reports. Apply the included database migration before updating workers. Client timing reports default to off.
- bdc86a8: Save and restore private interactive answer selections across devices. The Messages client supports revision-checked updates and reset without changing the original conversation transcript.
- 6c84528: Add Desk to manage contacts, private documents and drafts, review Google and Microsoft actions, and opt in to Insights follow-ups for sent mail.
  
  Prepare, revise and review mail and file operations from chat or supported voice calls. Add approved reply tracking and inbox schedules, and let clients open verified original messages in Gmail and Outlook.
  
  Recheck saved recipients before mail and calendar writes, keep contacts linked across To, Cc and Bcc edits, and retain older unfinished reviews. Honor cancelled mailbox checks and temporary pauses. Distinguish skipped work from unconfirmed writes during recovery.
  
  Number grouped inbox excerpts to match each original message link. Keep the matching sender linked when turning a draft into a reply. Handle Gmail threads with unlabeled messages while still verifying the original sent message.
  
  Preserve sent-mail filters and the fields needed to revise a pending Desk action. Distinguish a batch stopped before dispatch from an unconfirmed provider write.
  
  Resume scheduled Gmail checks after temporary quota limits. Stop follow-ups and briefings if the connected mailbox disappears during a check, even if the same account later reconnects.
  
  Recheck linked address book permissions before dispatching email or calendar invitations. Offer reply tracking only for sent messages with a usable recipient and thread.
  
  Protect private Desk editors when another browser tab switches accounts. Clients can send `expectedOwnerId` during preparation to reject a changed session before storing a proposal.

## 2.26.0-rc.0

### Minor Changes

- aa03cb1: Add an owner-scoped Run inspection endpoint and SDK client for retained timeline, approval, context and usage data. Extend optional OpenTelemetry reporting with agent execution, inference, voice and queue diagnostics. Use matched HTTP routes, bounded metric dimensions and filtered trace exports.
- 3f9522b: Inspect retained conversations across model changes, tool requests and subagents. Add owner-scoped configuration revisions, optional client measurement coverage and separate telemetry for reported costs and deployment estimates. Apply the conversation inspection database migration before upgrading the API and workers.
- c7c6428: Extend Run inspection with execution intervals, subagent accounting, diagnostics and owner feedback. Add a filtered evaluation sample endpoint and opt-in, batched client timing reports. Apply the included database migration before updating workers. Client timing reports default to off.
- bdc86a8: Save and restore private interactive answer selections across devices. The Messages client supports revision-checked updates and reset without changing the original conversation transcript.
- 6c84528: Add Desk to manage contacts, private documents and drafts, review Google and Microsoft actions, and opt in to Insights follow-ups for sent mail.
  
  Prepare, revise and review mail and file operations from chat or supported voice calls. Add approved reply tracking and inbox schedules, and let clients open verified original messages in Gmail and Outlook.
  
  Recheck saved recipients before mail and calendar writes, keep contacts linked across To, Cc and Bcc edits, and retain older unfinished reviews. Honor cancelled mailbox checks and temporary pauses. Distinguish skipped work from unconfirmed writes during recovery.
  
  Number grouped inbox excerpts to match each original message link. Keep the matching sender linked when turning a draft into a reply. Handle Gmail threads with unlabeled messages while still verifying the original sent message.
  
  Preserve sent-mail filters and the fields needed to revise a pending Desk action. Distinguish a batch stopped before dispatch from an unconfirmed provider write.
  
  Resume scheduled Gmail checks after temporary quota limits. Stop follow-ups and briefings if the connected mailbox disappears during a check, even if the same account later reconnects.
  
  Recheck linked address book permissions before dispatching email or calendar invitations. Offer reply tracking only for sent messages with a usable recipient and thread.
  
  Protect private Desk editors when another browser tab switches accounts. Clients can send `expectedOwnerId` during preparation to reject a changed session before storing a proposal.

## 2.25.0

### Minor Changes

- 1310e1d: Make GPT-Live 1.2 the default for new OpenAI calls without a saved choice. Camera and screen sharing are optional and start off. The media worker negotiates an H.264 video track alongside duplex audio. GPT-Live 1.1 remains selectable. Existing GPT-Live 1.1 and Azure calls retain their audio-only transport. Upgrade the backend and media workers together.
  
  Clients can stream H.264 directly when the connected model advertises videoStreamFps. The default target is 30 fps. GPT-Live 1.2 requires native H.264 streaming. Audio stays connected when the client cannot encode video.
  
  Clarify GPT-Live hosted tool instructions so clear requests go to GAIA for approval before execution. Defer redundant correction checks while the hosted model considers a follow-up. Ask voice tasks to report declined operations without supplying a substitute answer.

## 2.25.0-rc.0

### Minor Changes

- 1310e1d: Make GPT-Live 1.2 the default for new OpenAI calls without a saved choice. Camera and screen sharing are optional and start off. The media worker negotiates an H.264 video track alongside duplex audio. GPT-Live 1.1 remains selectable. Existing GPT-Live 1.1 and Azure calls retain their audio-only transport. Upgrade the backend and media workers together.
  
  Clients can stream H.264 directly when the connected model advertises videoStreamFps. The default target is 30 fps. GPT-Live 1.2 requires native H.264 streaming. Audio stays connected when the client cannot encode video.
  
  Clarify GPT-Live hosted tool instructions so clear requests go to GAIA for approval before execution. Defer redundant correction checks while the hosted model considers a follow-up. Ask voice tasks to report declined operations without supplying a substitute answer.

## 2.24.0

### Minor Changes

- d0561b2: Add on-request work updates, time-aware next steps, read-only goal comparisons and evidence-backed advice for draft assignments. Keep Fresh conversations isolated and support cancelling pending audio continuations without restarting delegated work.
- cc956f2: Add opt-in Gemini Live 1 and Gemini Live Duplex 1 voice calls with GAIA task delegation and optional camera sharing. Clients can discover the available delegation modes and send rate-limited JPEG frames on supported Live calls.
  
  Speed up eligible delegated tool requests with Gemini reasoning. GAIA sends approval questions and verified task outcomes to the active Gemini Live call for spoken delivery.
  
  Improve recognition of spoken lookups when a transcript drops a word. When an incoming voice request is unclear, GAIA can ask for clarification without starting a task or granting permission.
  
  Allow per-model time budgets for the first tool decision and optional shadow measurements of early tool planning. Shadow planning is disabled by default.
  
  Save Azure GPT-Live assistant audio independently of full-call recording. Azure supports session replay while OpenAI retains individual reply clips.

## 2.24.0-rc.0

### Minor Changes

- d0561b2: Add on-request work updates, time-aware next steps, read-only goal comparisons and evidence-backed advice for draft assignments. Keep Fresh conversations isolated and support cancelling pending audio continuations without restarting delegated work.
- cc956f2: Add opt-in Gemini Live 1 and Gemini Live Duplex 1 voice calls with GAIA task delegation and optional camera sharing. Clients can discover the available delegation modes and send rate-limited JPEG frames on supported Live calls.
  
  Speed up eligible delegated tool requests with Gemini reasoning. GAIA sends approval questions and verified task outcomes to the active Gemini Live call for spoken delivery.
  
  Improve recognition of spoken lookups when a transcript drops a word. When an incoming voice request is unclear, GAIA can ask for clarification without starting a task or granting permission.
  
  Allow per-model time budgets for the first tool decision and optional shadow measurements of early tool planning. Shadow planning is disabled by default.
  
  Save Azure GPT-Live assistant audio independently of full-call recording. Azure supports session replay while OpenAI retains individual reply clips.

## 2.23.0

### Minor Changes

- 529ec7b: Add Meta Muse Image 2 and opt-in Muse Video 2 to the Media Library and chat tools. The catalog exposes exact image sizes, ordered references, video editing and continuation, voice matching and soundtrack reuse. Existing image edit limits default to four, with configurable limits up to ten for supported models.
- 9466cfb: Add scoped work lookup, typed Insights relationships, optional Activity planning preferences, routine versions and outcome summaries. Apply the additive migrations before enabling planning. A configured Azure OpenAI deployment can now serve GPT-Live 1.1 through the managed voice worker. Azure Realtime uses the v1 WebSocket API with optional deployment aliases for GPT-Realtime-2.1. Voice discovery skips unconfigured ElevenLabs accounts and watch builds keep the optimized SDK bundle separate from TypeScript output. Existing clients can continue using manual outlines. New previews and successor assignments require current evidence and separate approval. Read-only routine previews can request corrected values without putting a Run into recovery.

### Patch Changes

- 9466cfb: Honor the selected voice on direct WebRTC calls. Select a live audio track in mixed streams, handle streamless audio and interrupted responses, and release the WebRTC peer when negotiation fails.

## 2.23.0-rc.0

### Minor Changes

- 529ec7b: Add Meta Muse Image 2 and opt-in Muse Video 2 to the Media Library and chat tools. The catalog exposes exact image sizes, ordered references, video editing and continuation, voice matching and soundtrack reuse. Existing image edit limits default to four, with configurable limits up to ten for supported models.
- 9466cfb: Add scoped work lookup, typed Insights relationships, optional Activity planning preferences, routine versions and outcome summaries. Apply the additive migrations before enabling planning. A configured Azure OpenAI deployment can now serve GPT-Live 1.1 through the managed voice worker. Azure Realtime uses the v1 WebSocket API with optional deployment aliases for GPT-Realtime-2.1. Voice discovery skips unconfigured ElevenLabs accounts and watch builds keep the optimized SDK bundle separate from TypeScript output. Existing clients can continue using manual outlines. New previews and successor assignments require current evidence and separate approval. Read-only routine previews can request corrected values without putting a Run into recovery.

### Patch Changes

- 9466cfb: Honor the selected voice on direct WebRTC calls. Select a live audio track in mixed streams, handle streamless audio and interrupted responses, and release the WebRTC peer when negotiation fails.

## 2.22.0

### Minor Changes

- b565e83: Add destination-specific Activity briefings, ongoing objectives, reviewed successor plans, saved routines and optional outcome learning. Share the Insights interruption budget for eligible assignment alerts and spoken offers. Use ActivityClient.continuity and ActivityClient.updateContinuity to manage these features.
- f20e564: Add opt-in music generation and editing with Google Lyria 4, a music provider extension point, the generate_music chat tool, an explicit music catalog and library delivery through the music client.
- 06d46ce: Add an owner-only Activity feed and opt-in delegated assignments. Review plans, recheck evidence, authorize supported actions and continue a task on another signed-in device with a short-lived code. The SDK exposes the new endpoints through ActivityClient.
  
  Prepare dependency updates for npm, pnpm and Yarn workspaces. Enable specific GitHub release actions and authorize them individually or once for an exact plan. Verify results independently and pause on changed or uncertain evidence.
  
  Link verified merges to tags, drafts, workflow dispatches and downstream releases. Check signed npm provenance and distribution tags. Cap plan changes, inspect delivery health and page through older work. Recover interrupted notifications and block duplicate operations across assignments. Control read-only tracking with explicit approval in chat and voice.

## 2.22.0-rc.0

### Minor Changes

- b565e83: Add destination-specific Activity briefings, ongoing objectives, reviewed successor plans, saved routines and optional outcome learning. Share the Insights interruption budget for eligible assignment alerts and spoken offers. Use ActivityClient.continuity and ActivityClient.updateContinuity to manage these features.
- f20e564: Add opt-in music generation and editing with Google Lyria 4, a music provider extension point, the generate_music chat tool, an explicit music catalog and library delivery through the music client.
- 06d46ce: Add an owner-only Activity feed and opt-in delegated assignments. Review plans, recheck evidence, authorize supported actions and continue a task on another signed-in device with a short-lived code. The SDK exposes the new endpoints through ActivityClient.
  
  Prepare dependency updates for npm, pnpm and Yarn workspaces. Enable specific GitHub release actions and authorize them individually or once for an exact plan. Verify results independently and pause on changed or uncertain evidence.
  
  Link verified merges to tags, drafts, workflow dispatches and downstream releases. Check signed npm provenance and distribution tags. Cap plan changes, inspect delivery health and page through older work. Recover interrupted notifications and block duplicate operations across assignments. Control read-only tracking with explicit approval in chat and voice.

## 2.21.0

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

## 2.21.0-rc.0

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

## 2.20.0

### Minor Changes

- 9f5fe51: Use `runs.decideCompanion` to request an optional presentation cue for an owned Run without a voice call. Activity requests send no chat text to the configured model. Explicit dialogue requests can use a limited excerpt of the triggering message and optional communication preferences. These requests share the voice companion model and rate limits.
- 9f5fe51: Add `voiceSessions.decideCompanion` and typed requests and responses for AI-directed gestures during an active voice call. Support multi-step responses, activity-only requests and opt-in personalization.

## 2.20.0-rc.0

### Minor Changes

- 9f5fe51: Use `runs.decideCompanion` to request an optional presentation cue for an owned Run without a voice call. Activity requests send no chat text to the configured model. Explicit dialogue requests can use a limited excerpt of the triggering message and optional communication preferences. These requests share the voice companion model and rate limits.
- 9f5fe51: Add `voiceSessions.decideCompanion` and typed requests and responses for AI-directed gestures during an active voice call. Support multi-step responses, activity-only requests and opt-in personalization.

## 2.19.0

### Minor Changes

- 9a3fef5: Add GPT-6.3 Astra to OpenAI Responses chat with resumable private audio and MP4 uploads, segmented long recordings, configurable recording limits, optional Fast mode, full-timeline and range review, and deployment-controlled GAIA or OpenAI-hosted video processing. GAIA retains the original attachments and projects audio and video independently when changing models. The expanded model catalog reports optional attachment limits. Workers use FFmpeg and ffprobe for local media processing.
- b877cc9: Add an authenticated Media Library image upload API and TypeScript SDK method. The React Media Library can upload and name images. The Create video dialog accepts saved images, file uploads, and pasted images as references.
  
  Library video generation can finish after navigation, refresh or a lost connection. Pass `delivery: "library"` in the video SDK request options to opt into server-side completion notifications. The default request still cancels on disconnect.
  
  Generated videos have a separate 128 MiB storage default, configurable with BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES. Provider-specific limits still apply.

## 2.19.0-rc.0

### Minor Changes

- 9a3fef5: Add GPT-6.3 Astra to OpenAI Responses chat with resumable private audio and MP4 uploads, segmented long recordings, configurable recording limits, optional Fast mode, full-timeline and range review, and deployment-controlled GAIA or OpenAI-hosted video processing. GAIA retains the original attachments and projects audio and video independently when changing models. The expanded model catalog reports optional attachment limits. Workers use FFmpeg and ffprobe for local media processing.
- b877cc9: Add an authenticated Media Library image upload API and TypeScript SDK method. The React Media Library can upload and name images. The Create video dialog accepts saved images, file uploads, and pasted images as references.
  
  Library video generation can finish after navigation, refresh or a lost connection. Pass `delivery: "library"` in the video SDK request options to opt into server-side completion notifications. The default request still cancels on disconnect.
  
  Generated videos have a separate 128 MiB storage default, configurable with BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES. Provider-specific limits still apply.

## 2.18.0

### Minor Changes

- bb8bbc0: Add opt-in Adaptive Identity for built-in GAIA and named assistants. The API and SDKs expose scoped journals, reflection, profile history and owner controls. Regular chats and supported voice sessions can use and contribute evidence while Fresh chats exclude adaptive identity.
  
  Report reflection worker health and pending work, preview the affected tendencies before removal, and promote independently supported paraphrases while preserving their sources and project controls.

## 2.18.0-rc.0

### Minor Changes

- bb8bbc0: Add opt-in Adaptive Identity for built-in GAIA and named assistants. The API and SDKs expose scoped journals, reflection, profile history and owner controls. Regular chats and supported voice sessions can use and contribute evidence while Fresh chats exclude adaptive identity.
  
  Report reflection worker health and pending work, preview the affected tendencies before removal, and promote independently supported paraphrases while preserving their sources and project controls.

## 2.17.0

### Minor Changes

- 9a4de8a: Support FLUX 3.1 Video from Black Forest Labs, including mixed-media references, start-frame animation, video editing, and quality and speed controls.
- ca4f875: Add opt-in background memory consolidation, typed recall, evidence and revision history, and owner controls. Existing saved-memory tools and REST operations remain available when learning is disabled.
  
  Regular managed voice calls can learn from caller speech when background learning is enabled. Fresh chats stay excluded. Explicit voice saves can speak the committed memory destination.
  
  Add source-backed historical lookup for a calendar day and scoped Organize now controls for Personal and project memory.
- 3d8b039: Add opt-in Ideogram v2 image generation, editing and saved-image operations, plus video generation through Ideogram's partner models. Expose provider-specific upscale choices and reuse the Media Library layer editor for text reconstructed by Ideogram.

## 2.17.0-rc.0

### Minor Changes

- 9a4de8a: Support FLUX 3.1 Video from Black Forest Labs, including mixed-media references, start-frame animation, video editing, and quality and speed controls.
- ca4f875: Add opt-in background memory consolidation, typed recall, evidence and revision history, and owner controls. Existing saved-memory tools and REST operations remain available when learning is disabled.
  
  Regular managed voice calls can learn from caller speech when background learning is enabled. Fresh chats stay excluded. Explicit voice saves can speak the committed memory destination.
  
  Add source-backed historical lookup for a calendar day and scoped Organize now controls for Personal and project memory.
- 3d8b039: Add opt-in Ideogram v2 image generation, editing and saved-image operations, plus video generation through Ideogram's partner models. Expose provider-specific upscale choices and reuse the Media Library layer editor for text reconstructed by Ideogram.

## 2.16.0

### Minor Changes

- 9304c47: Support Nano Banana 3 on Google AI and Vertex AI, including image generation, conversational and painted edits, raster operations on saved images, and editable layer documents for the Media Library and chat.

## 2.16.0-rc.0

### Minor Changes

- 9304c47: Support Nano Banana 3 on Google AI and Vertex AI, including image generation, conversational and painted edits, raster operations on saved images, and editable layer documents for the Media Library and chat.

## 2.15.0

### Minor Changes

- 456a30d: Add optional Vidu Q3 Pro, Q3 Turbo and Q4 Preview video generation from text or a saved first frame, with model- and mode-specific duration limits. Q4 Preview text-to-video supports five, ten or fifteen seconds at 720p. Q4 Preview also supports start/end frames and image guidance, and Vidu Q2 supports still-image generation and reference editing.
- de10731: Add Wan 3.0 and HappyWan video models with frame guidance, saved image, video and audio references, editing and extension.
- 5f3a308: Add versioned workflow definitions, visual and chat authoring, trigger bindings, and execution history. Run a published workflow with the native engine, a self-hosted Temporal service, or Temporal Cloud. Expose workflow authoring, versioned account and device bindings, scope-aware function discovery, and approval recovery controls in the JavaScript SDKs. Discover linked GitHub installations and their readable repositories when configuring a workflow.

## 2.15.0-rc.0

### Minor Changes

- 456a30d: Add optional Vidu Q3 Pro, Q3 Turbo and Q4 Preview video generation from text or a saved first frame, with model- and mode-specific duration limits. Q4 Preview text-to-video supports five, ten or fifteen seconds at 720p. Q4 Preview also supports start/end frames and image guidance, and Vidu Q2 supports still-image generation and reference editing.
- de10731: Add Wan 3.0 and HappyWan video models with frame guidance, saved image, video and audio references, editing and extension.
- 5f3a308: Add versioned workflow definitions, visual and chat authoring, trigger bindings, and execution history. Run a published workflow with the native engine, a self-hosted Temporal service, or Temporal Cloud. Expose workflow authoring, versioned account and device bindings, scope-aware function discovery, and approval recovery controls in the JavaScript SDKs. Discover linked GitHub installations and their readable repositories when configuring a workflow.

## 2.14.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

## 2.14.0-rc.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

## 2.13.0

### Minor Changes

- 92604af: Add optional MiniMax providers for chat through the Responses API, image and video generation, and speech.
- e437e5e: Expose per-model hosted search independently of function calling. Add optional domain and recency filters to the Perplexity search tool.

## 2.13.0-rc.0

### Minor Changes

- 92604af: Add optional MiniMax providers for chat through the Responses API, image and video generation, and speech.
- e437e5e: Expose per-model hosted search independently of function calling. Add optional domain and recency filters to the Perplexity search tool.

## 2.12.0

### Minor Changes

- c821109: Support MAI-Transcribe-2.5 and MAI-Transcribe-2 for Azure file transcription, with optional per-model Speech resources, browser recording support, and speaker and word annotations.
- 56af3e9: Support MP4 attachments in Gemini chat and expose video input in the model catalog. Conversations can switch to a text-only model and return to the original attachment. The SDK requests the expanded v1 model catalog, where clients can check `inputModalities` for `video` and ignore unfamiliar values.

## 2.12.0-rc.0

### Minor Changes

- c821109: Support MAI-Transcribe-2.5 and MAI-Transcribe-2 for Azure file transcription, with optional per-model Speech resources, browser recording support, and speaker and word annotations.
- 56af3e9: Support MP4 attachments in Gemini chat and expose video input in the model catalog. Conversations can switch to a text-only model and return to the original attachment. The SDK requests the expanded v1 model catalog, where clients can check `inputModalities` for `video` and ignore unfamiliar values.

## 2.11.0

### Minor Changes

- b878d82: Expose the current administrator session's credential verification requirement before a bot-service key is created.
- b878d82: Use Gemini 4 Live by default for Google voice calls and add Gemini 4 Live Translate. Applications that explicitly select `gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025` must switch to `gemini-4-live` or omit the model. Gemini 3.8 Live and Gemini 3.8 Live Extended Thinking remain available. Gemini voice pauses approval-gated tools for the signed-in caller to approve or reject in GAIA. Expose available translation providers, models, and target languages through the Speech API and SDK. Remove the deprecated Gemini 4 Argon chat model from the Google catalog. Applications that select Argon should switch to Gemini 4 Carbon or Neon.
- 6c07394: Support painted selections on static FLUX 3.1 and OpenAI image edits. Clients can discover compatible editors, attach a selection to an image edit or conversation Run, and display the selected area on the original sent image after reloading a conversation.
- b878d82: Replace GPT-Live-1 with GPT-Live-1.1 and its 38 voices. Clients that explicitly request the old ID must select `openai:gpt-live-1.1` for new calls. Calls started on the retired model remain readable in history and require a new call to resume speaking. Media workers can optionally enable WebRTC standby. Live session snapshots expose a saved caption's conversation sequence so clients can order captions and tool results after reconnecting.
  
  Verified tool receipts use the selected call voice and require access to `gpt-transcribe`. Voices such as Halo use a second GPT Live session briefly while the receipt is rendered.

## 2.11.0-rc.0

### Minor Changes

- b878d82: Expose the current administrator session's credential verification requirement before a bot-service key is created.
- b878d82: Use Gemini 4 Live by default for Google voice calls and add Gemini 4 Live Translate. Applications that explicitly select `gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025` must switch to `gemini-4-live` or omit the model. Gemini 3.8 Live and Gemini 3.8 Live Extended Thinking remain available. Gemini voice pauses approval-gated tools for the signed-in caller to approve or reject in GAIA. Expose available translation providers, models, and target languages through the Speech API and SDK. Remove the deprecated Gemini 4 Argon chat model from the Google catalog. Applications that select Argon should switch to Gemini 4 Carbon or Neon.
- 6c07394: Support painted selections on static FLUX 3.1 and OpenAI image edits. Clients can discover compatible editors, attach a selection to an image edit or conversation Run, and display the selected area on the original sent image after reloading a conversation.
- b878d82: Replace GPT-Live-1 with GPT-Live-1.1 and its 38 voices. Clients that explicitly request the old ID must select `openai:gpt-live-1.1` for new calls. Calls started on the retired model remain readable in history and require a new call to resume speaking. Media workers can optionally enable WebRTC standby. Live session snapshots expose a saved caption's conversation sequence so clients can order captions and tool results after reconnecting.
  
  Verified tool receipts use the selected call voice and require access to `gpt-transcribe`. Voices such as Halo use a second GPT Live session briefly while the receipt is rendered.

## 2.10.0

### Minor Changes

- Support hosted Azure Computers and owner-authorized live desktop sessions. Operators can configure HTTPS or LiveKit for streaming, and clients can select a Computer and take or return control.

  Allow owners to cancel a capacity-blocked hosted start while the Computer is unused and no Azure allocation exists.

  Advertise enabled execution profile IDs in the Computers inventory so clients can offer a picker when adding a Computer.
- Report whether Microsoft Account Access created a link or confirmed an existing link to the same GAIA account.
- Add owner-scoped Computers and retained workspaces. The SDKs and CLI can select a Computer, inspect workspaces and hand a desktop between a Run and its owner. Enrolled VMs require durable execution for both explicit and default placement. The machine protocol carries authenticated execution and lifecycle messages.

  Computer inventory and inspection optionally explain blocked execution with `executionUnavailableReason`. Existing clients continue to receive the original availability flag.

  Deploy updated gateways and agents together. Ordinary management and native-capacity agents now negotiate their roles explicitly and use connection-bound session frames. Earlier unnegotiated agents must be updated to reconnect.
- Support personal OAuth connections to operator-configured Streamable HTTP MCP servers. Each user's credentials authorize tool discovery and execution for that account.
- Add opt-in Kubernetes workspaces with per-owner admission and retained storage. Expose workspace pool resources to clients and improve the handling of interrupted sessions and operator approvals.
- Add an optional mutual-TLS MCP gateway and owner-scoped remote MCP endpoints with approved-origin and opt-in public HTTPS policies. Check the selected connection and enabled tool again before dispatch. Negotiate MCP 2026-07-28 using Streamable HTTP. Migrate `type: sse` entries to the provider’s Streamable HTTP URL and `type: http`.
- Browser realtime clients can handle blocked audio playback through an optional callback. The core SDK exposes incomplete calendar results and reports oversized voice samples to callers.
- Support unnamed and multi-sample voice clones and expose the delegation mode on recovered voice sessions.

### Patch Changes

- Advertise the configured APNs team, topic and environment to authenticated clients and sign provider tokens using the ES256 wire format.
- Publish the standalone package for installation from the public npm registry.
- Preserve optional filters and headers in the generated HTTP contract and omit empty JSON payloads for account recovery approval and TOTP enrollment start.

  Align email sign-in and OAuth request fields with backend validation, and recognize the supported admin CLI account email change during operation authorization.

  Return the Assistant object from single-resource reads, expose resolved instructions, and support clearing tools with an explicit null in updates. Nullable stored tools and external IDs are omitted on the public Assistant model. Assistant calls now forward request headers and encode identifiers on mutations.
