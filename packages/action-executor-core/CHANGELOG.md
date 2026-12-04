# @gaia-framework/action-executor-core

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
