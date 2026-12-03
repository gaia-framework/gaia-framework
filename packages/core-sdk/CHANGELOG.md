# @gaia-framework/core-sdk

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
