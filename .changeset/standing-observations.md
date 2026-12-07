---
"@gaia-framework/backend-core": minor
"@gaia-framework/core-sdk": minor
"@gaia-framework/browser-sdk": minor
"@gaia-framework/node-sdk": minor
"@gaia-framework/local-agent": patch
---

Add Watchers to observe registered tools and connected-device events, evaluate standing instructions, and deliver matching notifications or Runs. Include owner-scoped management and check history in the browser and Node clients. Completed watchers can be edited after their final delivery settles. Add a Watchers notification preference for visible-tab toasts and optional push. Spotify playlist reads now bind the selected account and follow every page. Playlist creation and track additions support Spotify's current API routes.

Allow a connected device to publish a camera artifact for a command triggered by a native rule.

List every page of GitHub pull requests with stable IDs, PR numbers and browser links for tracking new additions.

Keep calendar watcher checks on their local schedule across daylight-saving changes and worker restarts.

Standalone installations using Redis and BullMQ can run a worker alongside the API with verifier-only credentials for scheduled tasks and watchers.
