# @gaia-framework/browser-sdk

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
