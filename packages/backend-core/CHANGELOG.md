# @gaia-framework/backend-core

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
