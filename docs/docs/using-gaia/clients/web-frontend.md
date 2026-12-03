---
sidebar_position: 0
---

# Web Frontend

The React app in `apps/frontend` is the browser client for chats, projects, saved media, Knowledge, scheduled tasks and connected devices. Run it alongside the backend using the [local setup guide](../../getting-started/setup.md) or point the [frontend container](../../deployment/overriding-containers.md#reuse-the-chat-and-admin-frontends) at an existing backend.

For account security and sign-in methods, open **Settings → Account Access**. To connect a provider, open **Settings → Integrations**, then choose the provider to manage its linked accounts or reconnect. Operators manage access to the installation through the separate [Admin dashboard](./admin-dashboard.md).

## GitHub Integration Controls

The Integrations page presents two separate GitHub App actions:

- **Install App** opens GitHub's installation configuration for the deployer-defined GAIA App.
- **Authorize GitHub** establishes the current user's private App user authorization, enables
  installation listing, and supplies user-scoped authority for GitHub tools and Workspace Git.

After authorization, **List installations** shows only installations visible to that GitHub user.
Linking one creates a private GAIA link; the account name and type shown after linking come from
GitHub, not client input. If authorization is revoked or repository access is denied, the page
shows an actionable reconnect or access message without exposing provider payloads.

An organization installation can be linked independently by multiple GAIA users. The frontend
must never infer that one user's linked row belongs to another user, and unlinking affects only the
current user's credential.

## Assistant Message Rendering

The web frontend renders assistant messages from ordered `Message.content` items. The expected display order for tool-using runs is the same order persisted by the backend:

```ts
[
	{ type: "reasoning_text", text: "..." },
	{ type: "intermediate_text", contentItemId: "msg_...", text: "..." },
	{ type: "tool_invocation", toolInvocationId: "ti_...", status: "completed" },
	{ type: "reasoning_text", text: "..." },
	{ type: "intermediate_text", contentItemId: "msg_...", text: "..." },
	{ type: "tool_invocation", toolInvocationId: "ti_...", status: "requires_approval" },
	{ type: "reasoning_text", text: "..." },
	{ type: "text", text: "Done ..." },
]
```

`reasoning_text` is rendered behind the reasoning toggle. `intermediate_text` is rendered as optional progress/commentary. `tool_invocation` is rendered as sanitized tool activity. `text` is the final assistant answer.

Render every `reasoning_text` item as its own ordered block. Reasoning summaries can appear multiple times in one assistant response and may be interleaved with intermediate messages and tool invocations. They should be closed by default, independently expandable, and should not be grouped into a single top-of-message section.

The chat settings include a `Show Reasoning Summaries` toggle. When disabled, clients should hide persisted `reasoning_text` content items and transient streaming `reasoningText` while leaving final `text`, enabled intermediate messages, and enabled tool invocation projections intact.

The frontend should not infer this ordering from aggregate strings. Live streams and recovered approval runs should hydrate ordered content items directly and use aggregate `intermediateText` only as a compatibility fallback for older recovery snapshots.

## Workspace Artifact Attachments

An Assistant Message may include a published Workspace file after its text and tool content:

```ts
{
  type: "file",
  mediaId: "...",
  url: "https://temporary-delivery.example/...",
  urlExpiresAt: "...",
  fileName: "completed-project.zip",
  mimeType: "application/zip",
  fileSize: 48213,
}
```

The frontend retains `mediaId` as identity and treats `url` as temporary delivery state. A failed or
expired download refreshes only that Media item. General files and documents are download actions,
not inline executable previews. Published artifacts also appear in the Media Library under the file
filter. Copy, speech, notifications, and future model context do not embed signed URLs or file bytes.

## Markdown and Math

Assistant, intermediate and reasoning text use `react-markdown` in
`apps/frontend/src/components/Chat/Messages/Message.tsx`. Fenced code blocks use the local
`CodeBlock` renderer. Links pass through GAIA's URL validation and delivery handling.

The current renderer does not configure a math parser or KaTeX/MathJax integration.
LaTeX-style expressions are not rendered as mathematical notation. Adding that
support requires both delimiter parsing and a renderer, with tests for escaping,
code blocks and untrusted message content.
