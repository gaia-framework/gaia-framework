# @gaia-framework/node-sdk

## 2.9.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

### Patch Changes

- Updated dependencies [849f453]
  - @gaia-framework/core-sdk@2.14.0

## 2.9.0-rc.0

### Minor Changes

- 849f453: Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.
  
  Allow a connected device to publish a camera artifact for a command triggered by a native rule.
  
  List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.
  
  Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.
  
  Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.

### Patch Changes

- Updated dependencies [849f453]
  - @gaia-framework/core-sdk@2.14.0-rc.0

## 2.8.3

### Patch Changes

- Updated dependencies [92604af]
- Updated dependencies [e437e5e]
  - @gaia-framework/core-sdk@2.13.0

## 2.8.3-rc.0

### Patch Changes

- Updated dependencies [92604af]
- Updated dependencies [e437e5e]
  - @gaia-framework/core-sdk@2.13.0-rc.0

## 2.8.2

### Patch Changes

- Updated dependencies [c821109]
- Updated dependencies [56af3e9]
  - @gaia-framework/core-sdk@2.12.0

## 2.8.2-rc.0

### Patch Changes

- Updated dependencies [c821109]
- Updated dependencies [56af3e9]
  - @gaia-framework/core-sdk@2.12.0-rc.0

## 2.8.1

### Patch Changes

- Updated dependencies [b878d82]
- Updated dependencies [b878d82]
- Updated dependencies [6c07394]
- Updated dependencies [f2bda57]
- Updated dependencies [b878d82]
  - @gaia-framework/core-sdk@2.11.0

## 2.8.1-rc.0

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

### Patch Changes

- Publish the standalone package for installation from the public npm registry.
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
