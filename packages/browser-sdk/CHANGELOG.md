# @gaia-framework/browser-sdk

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
