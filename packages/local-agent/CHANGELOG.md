# @gaia-framework/local-agent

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
