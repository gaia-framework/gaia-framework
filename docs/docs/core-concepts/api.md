---
sidebar_position: 1
---

# API

The [HTTP API Reference](./http-reference.md) explains the generated OpenAPI 3.1.1 specifications,
opt-in interactive reference, operation-specific authentication, streams and binary requests.
Maintainers and application authors can use [OpenAPI Generation and Maintenance](../guides/openapi-generation.md)
for source ownership, generation and custom-router extensions.

## OAuth Session Flow

Native and CLI public clients use Authorization Code with PKCE S256. They exchange the one-time
code at `POST /oauth/token` using `application/x-www-form-urlencoded`. Later refresh requests use:

```text
grant_type=refresh_token&refresh_token=grt_...&client_id=gaia-ios
```

The response contains a 15-minute ES256 access token and a rotated opaque refresh token. Browser
clients do not receive either value in JavaScript; they use secure HttpOnly cookies and
`POST /auth/session/refresh` with the Browser SDK's session-bound CSRF token.

## API Key Flow

API keys authenticate directly through `Authorization: Bearer sk-gaia...` or the route's documented
API-key header. They are not exchanged at an OAuth or human-session token endpoint. Bot Service,
Workspace, Realtime, and local-agent delegation retain separate capability-bound exchanges.

Use the [HTTP reference](./http-reference.md#authenticate-each-operation) to check which routes accept an API key. Use a human session for interactive admin operations. For a bot, create a scoped credential through [GAIA Admin](../using-gaia/clients/admin-dashboard.md).

## Conversation Execution

All bundled Conversation and Assistant execution uses Runs. Create or select a durable Conversation,
call `POST /runs`, and consume `GET /runs/:runId/events` or the recovery/result endpoints. The former
direct Chat and Assistant-chat endpoints are not part of the API.

Prompt and Assistant APIs are authenticated, private, and owner-scoped. Their create and update
contracts do not accept `visibility`; stale clients that send it receive `400`. Cross-user reads and
mutations return `404`, and serialized resources contain required ownership metadata but no publication
state. `GET /prompts/public` is not part of the API.

### Subagents

The authenticated [Subagents API](./subagents.md#public-api) adds durable workers under parent Runs.
The [generated HTTP reference](pathname:///api-reference/) includes the six worker operations:
spawn, list, inspect, follow-up, Run history and close, together with the canonical Run APIs.
Download the full [JSON](pathname:///api-reference/openapi.json) or
[YAML](pathname:///api-reference/openapi.yaml) contract. Router-owned Zod/OpenAPI definitions feed
the same generation pipeline used by CI, the documentation site and versioned release assets.

## Knowledge Embeddings

`POST /embeddings` ingests authenticated text into the configured knowledge projection. Optional
`profile`, `model`, and `dimension` selectors must resolve to one exact embedding space.
`POST /embeddings/search` accepts the same selectors and searches only the active generation. The
Core, browser, and Node SDKs expose these operations as `client.embeddings.createEmbedding()` and
`client.embeddings.search()`. See [Embeddings](./embeddings.md) for request examples and generation
activation behavior.

## Message Media

A Message media request accepts exactly one source:

```json
{ "type": "image", "url": "data:image/png;base64,..." }
```

or:

```json
{ "type": "image", "mediaId": "018f..." }
```

The latter reuses an existing media item owned by the authenticated user. Message responses contain
the permanent `mediaId` plus temporary delivery fields:

```json
{
  "type": "image",
  "mediaId": "018f...",
  "url": "https://temporary-delivery.example/...",
  "urlExpiresAt": "2026-08-10T18:00:00.000Z"
}
```

Do not persist or resend the temporary URL. Keep `mediaId` and refresh only the affected item through
`GET /media/:id` when delivery expires or fails. Canonical Message and Run records contain no base64,
signed URLs, bucket names, object keys, or filesystem paths. See [Object Storage](./storage.md) for the
complete persistence and delivery lifecycle.

## Media Library

The authenticated Media API provides the server-authoritative Library:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/media` | Page, filter, search, and sort listed media |
| `GET` | `/media/:id` | Get metadata and a fresh signed delivery URL |
| `PUT` | `/media/:id/library` | Add an owned item to the Library |
| `DELETE` | `/media/:id/library` | Remove an item from the Library without deleting bytes |
| `DELETE` | `/media/:id` | Permanently delete an unreferenced item |

Permanent deletion returns `409 media_in_use` while any durable Message, Run, approval, tool, or
device-event reference remains. Filesystem byte delivery uses an expiring capability URL under
`/media/content/:token`; clients receive that URL from normal Message or Media DTOs and should not
construct it themselves. Azure Blob returns native SAS URLs instead.
