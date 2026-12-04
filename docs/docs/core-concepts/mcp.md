# MCP in GAIA Framework

GAIA uses the **Model Context Protocol (MCP)** to discover and call tools provided by other services. Start with the connection type that matches who owns the provider account.

| Connection | Who chooses the service | Credentials and visibility |
| --- | --- | --- |
| Shared server | Operator, in deployment config | All callers use the deployment’s access. Suitable for public documentation or a service account intended for everyone who can invoke the tool. |
| Supported personal server | Operator, with `authorization.mode: user-oauth` | Each signed-in user connects their own provider account through **Integrations → MCP servers → Supported servers**. |
| User-added remote server | User, within the deployment’s endpoint policy | The owner chooses the endpoint, enabled tools and optional bearer token under **Integrations → MCP servers → Your remote servers**. |

The MCP servers page is available at `/integrations/mcp`. The Integrations catalog also contains GAIA’s built-in providers such as Google and GitHub. For personal GitHub access, use the built-in GitHub integration.

## Try a shared read-only server

The example connects GAIA directly to Microsoft Learn using its public documentation endpoint. Enable shared remote tools in the backend environment. For Yarn, edit `apps/backend/.env`. For the [Docker Quickstart](../getting-started/quickstart.md#self-host-with-docker-compose), edit `backend.env` in your installation directory (default `~/.gaia/self-hosted`).

```dotenv
MCP_ENABLED=true
MCP_ENABLE_REMOTE=true
MCP_TOOL_ENABLED=true
```

**With Yarn**, copy `.gaia/mcp.example.yaml` to `.gaia/mcp.yaml` at the checkout root and restart the backend. If you already have an MCP config, add the template’s `microsoft-learn` server to it.

### Docker Quickstart

The backend runs in a container, so it needs a mount to read your MCP file. From the checkout root, copy the public template to your installation directory. If `mcp.yaml` already exists there, merge the `microsoft-learn` entry into it instead.

```sh
install -m 644 .gaia/mcp.example.yaml ~/.gaia/self-hosted/mcp.yaml
```

In the installation’s `compose.override.yaml`, add the following mount under `services.backend.volumes`. Keep the existing image settings and other mounts.

```yaml
services:
  backend:
    volumes:
      - type: bind
        source: ${GAIA_HOST_DIR}/mcp.yaml
        target: /app/apps/backend/mcp.yaml
        read_only: true
        bind:
          create_host_path: false
```

In the same `backend.env` as the three switches above, set the path **inside the container**.

```dotenv
GAIA_MCP_CONFIG_PATH=/app/apps/backend/mcp.yaml
```

From the checkout root, apply the change with the Quickstart’s Compose helper.

```sh
. ./infra/compose/self-hosted/compose.sh
dc up -d --no-build --wait
```

### Try the search tool

In the chat app, open **Settings → Tools**, enable `mcp_microsoft_learn__microsoft_docs_search` and ask GAIA to search Microsoft Learn for a topic. Open the tool result to see the matching documentation. This shared example requires no Microsoft account or separate MCP gateway.

## Execution modes

GAIA runs remote MCP clients in its backend by default (`mcp.executionMode: in-process`). Set `mcp.executionMode: gateway` to move tool discovery and execution to the optional `apps/mcp-gateway` service. The backend retains user authentication, tool approvals and OAuth grant management. The gateway authenticates the backend using mutual TLS. Gateway mode supports shared and personal Streamable HTTP connections. An unavailable gateway fails the request. Most deployments can start in-process. Choose the gateway when you want a separate OS process or container with its own mounts and egress rules. [Deploy and test the gateway](../deployment/mcp-gateway.md) · [Issue and rotate certificates](../deployment/mcp-gateway-certificates.md)

### What happens during a gateway tool call

1. GAIA authenticates the caller, resolves the connection for that owner, and applies the tool’s approval policy. For OAuth it obtains or refreshes the owner’s access token in the backend.
2. The backend sends one typed `list` or `call` operation to `POST /v1/execute` over mutual TLS. The request includes the endpoint, connection ID, owner, provider authorization header if needed, and permitted tool names for a user-added endpoint.
3. The gateway verifies the backend service identity, validates the operation, checks its own public endpoint policy for user-added servers, and contacts the provider. It closes the provider session after the operation.
4. GAIA validates the returned tool list or call result and passes it back to the tool pipeline. Gateway failure fails the operation. The gateway receives the provider access credential for the call. Refresh tokens, OAuth state, database access and the encryption key stay in the backend.

Remote endpoints require HTTPS and public network addresses. GAIA validates DNS answers at socket connection time and rejects HTTP redirects. Private operator-managed servers require explicit exact origins in `MCP_PRIVATE_ORIGINS` or, for the gateway data plane, `MCP_GATEWAY_PRIVATE_ORIGINS`. Those exceptions never apply to user-added endpoints.

### Remote transport and protocol revisions

Use `type: http` with the provider’s Streamable HTTP endpoint. GAIA negotiates MCP revision `2026-07-28` in both execution modes. Existing Streamable HTTP providers can negotiate an earlier supported revision. Streamable HTTP accepts JSON or per-request server-sent events (SSE). [MCP transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)

**Migrating a legacy server** — If a deployment file contains `type: sse`, obtain the provider’s Streamable HTTP endpoint, replace its URL and change the type to `http`. If the provider only serves the older two-endpoint HTTP+SSE transport, it must upgrade before GAIA can connect.

## User-added remote servers

User-added servers are disabled by default. Enable MCP, its remote transport and the MCP tool capability, configure a persistent `INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY`, and set `MCP_USER_SERVERS_ENABLED=true`. Choose the endpoint policy on the backend and, in gateway mode, on the gateway as well. User-added connections are created in the UI. For example, to let users add Microsoft Learn, set:

```dotenv
MCP_USER_SERVERS_ENABLED=true
MCP_USER_SERVER_MODE=approved-origins
MCP_USER_SERVER_ORIGINS=https://learn.microsoft.com
```

The user chooses `https://learn.microsoft.com`, enters `/api/mcp` and enables `microsoft_docs_search`. Microsoft Learn needs no token. For a bearer-authenticated service, each user supplies their own token. To allow a full URL for any eligible public endpoint, set `MCP_USER_SERVER_MODE=any-public-https`.

| `MCP_USER_SERVER_MODE` | Endpoints users can add |
| --- | --- |
| `approved-origins` (default) | Public HTTPS endpoints on the comma-separated `MCP_USER_SERVER_ORIGINS` list. An empty list permits none. |
| `any-public-https` | Any public HTTPS MCP endpoint. The origins list is ignored. Each user chooses which services may receive their tool arguments and personal bearer token. |

An origin comprises the scheme, hostname and effective port. Approving `https://learn.microsoft.com` permits `https://learn.microsoft.com/api/mcp` and other eligible paths on that host. A sibling hostname or a different port requires a separate entry. Use a dedicated hostname when different tenants control paths on the same host. Both modes reject private network destinations and redirects. Tightening the policy blocks future tool use for previously saved endpoints outside it. Users can still remove them.

In **Integrations → MCP servers → Your remote servers**, enter a name and the exact tool names to enable. In approved-origins mode, choose a server origin and enter the path from the provider’s MCP URL (for example, `/api/mcp`). A single approved origin is preselected. In any-public-https mode, enter the full HTTPS URL. A personal bearer token is optional and is stored encrypted. Saving the same endpoint replaces its enabled tool list and credential. To keep bearer authentication, supply the token again. Leaving the token blank clears the stored token. Only its owner can discover or invoke the connection. GAIA requires approval to send arguments to a user-added tool. Removing a connection removes its stored credential. Users cannot configure processes, local files, environment variables, request headers or private networks.

MCP descriptions and results are untrusted remote data. The client advertises no filesystem roots, sampling or elicitation capabilities. A provider can still see the arguments and credentials sent to its endpoint. Choose trusted origins and grant the minimum provider scopes needed. In-process execution shares the backend's OS permissions. A gateway with restricted mounts and network access adds an independent isolation boundary.

### User-added tool calls

GAIA registers `user_mcp_connections` to list the caller’s saved connections, `user_mcp_list_tools` to discover a connection’s enabled schemas, and `user_mcp_call_tool` to send a named invocation. First-page discovery sends no cursor. Continuing discovery with a cursor or invoking a tool requires approval of the exact arguments. Tightening the deployment policy takes effect on subsequent discovery and execution.

## Personal OAuth connections

For a service where each user has a separate account, configure a Streamable HTTP server with `authorization.mode` set to `user-oauth`. Enable `mcp.enabled`, `mcp.transports.remote.enabled`, and `tools.capabilities.mcp.enabled`. Set the existing `INTEGRATION_OAUTH_TOKEN_ENCRYPTION_KEY` to a persistent 32-byte hex key, shared by the deployment’s backend processes. Use the provider's exact issuer identifier, including any trailing slash. Set `redirectUri` to the GAIA web app's Integrations page. Register that exact URI with the provider if it requires an approved public client.

For native consent, register the supported apps’ exact callbacks with the same provider client and list them under `nativeRedirectUris`. Windows uses a dedicated reverse-domain OAuth scheme registered in the package manifest. For a custom distribution, use its exact `Desktop.McpOAuthProtocol` followed by `:/oauth/mcp/callback`. For Android, replace the example host `app.example` with the host verified by your Android app, and register that exact HTTPS App Link with the OAuth provider. For iOS, use the public GAIA API base followed by `/integrations/mcp/native/ios/callback`. The provider redirects there after consent. It must include its exact issuer (`iss`) on both success and error responses. A missing or mismatched issuer returns HTTP 400 and leaves the pending request available. GAIA returns to the app scheme with a short-lived receipt that only the initiating iOS session can redeem. The provider code stays on the server. Configure ingress logs to omit callback query strings. GAIA selects the callback using the authenticated GAIA client ID. Dynamic registration sends only the callback for the client starting consent and reuses the resulting registration for that callback. All clients share the same user-owned grant, including connections originally created on the web. Omitting a native callback disables new consent in that app while an existing connection remains usable.

The following example uses a fictional task service. To configure your own, add its entry under `servers` in your active `.gaia/mcp.yaml` or `.gaia/mcp.json`.

```json
{
  "servers": {
    "tasks": {
      "type": "http",
      "enabled": false,
      "url": "https://tasks.example/mcp",
      "authorization": {
        "mode": "user-oauth",
        "issuer": "https://tasks.example",
        "clientId": "registered-public-client",
        "redirectUri": "https://gaia.example/integrations",
        "nativeRedirectUris": {
          "gaia-winui": "com.gaiaframework.desktop:/oauth/mcp/callback",
          "gaia-android": "https://app.example/integrations/native/android/callback",
          "gaia-ios": "https://gaia.example/api/v1/integrations/mcp/native/ios/callback"
        },
        "scope": "tasks.read"
      }
    }
  }
}
```

1. Set `url` to the provider’s Streamable HTTP endpoint and `issuer` to its exact OAuth issuer.
2. Set `redirectUri` to your public GAIA Integrations URL. For a pre-registered public client, register that same callback with the provider and use its `clientId`. Omit `clientId` for dynamic registration.
3. Set the provider’s required `scope`, or omit the field if it uses defaults. Set `enabled: true` and restart GAIA.

The deployer supplies the public client ID. Each user signs in at the provider and grants access to their own account. This setup works with user-added servers disabled. The provider must support authorization code with PKCE, bearer tokens, issuer discovery, and the `iss` authorization response parameter. GAIA sends the configured MCP resource URL during authorization and token exchange. Use HTTPS for hosted endpoints. Local development with a loopback HTTP provider requires an explicit private-origin exception. OAuth metadata endpoints must share the configured issuer origin.

Each user opens **Integrations → MCP servers → Supported servers**, selects **Connect account**, and completes the provider's consent screen. GAIA stores the grant in its encrypted OAuth token store. The server exposes two functions to connected users: `personal_mcp_list_tasks` lists tools and argument schemas under the caller's grant, and `personal_mcp_call_tasks` invokes a named tool under that grant. Each call opens a fresh user-authenticated MCP connection. Deployments can configure their existing GAIA tool approval policy for the server’s call function. Shared backend headers and environment variables are invalid on a personal server.

**Disconnect** removes that user's credential from GAIA. The provider's connected-app settings manage remote grant revocation. Changing the configured resource, issuer, client, callback or scope requires users to connect again.

GAIA limits OAuth starts and completions separately to eight of each per signed-in user in ten minutes. People sharing an office network have independent quotas. A refresh response can omit its expiry. GAIA then uses the renewed access token without retaining the previous deadline.

### Managing connections from an SDK

The backend exposes these operations under `/api/v1/integrations/mcp`. Use a signed-in human session. Browser-session writes also require GAIA’s CSRF token. The TypeScript browser and Node SDKs share `IntegrationsClient`. The .NET SDK exposes the corresponding typed methods on `GaiaProtocolClient`.

| Connection | TypeScript methods | HTTP resources |
| --- | --- | --- |
| Deployer-defined OAuth server | `listPersonalMcpServers`, `startPersonalMcpConnection`, `completePersonalMcpConnection`, `disconnectPersonalMcpServer` | `/servers`, `/servers/{serverId}/connect`, `/servers/{serverId}/complete`, `/servers/{serverId}` |
| User-added HTTPS endpoint | `listMcpEndpoints`, `saveMcpEndpoint`, `removeMcpEndpoint` | `/endpoints`, `/endpoints/{serverId}` |

For hosted Apple consent, the provider sends the browser to `GET /native/ios/callback`. The Apple app calls `POST /servers/{serverId}/apple-receipt` with the returned state and receipt, authenticated by the initiating iOS session. The receipt expires within two minutes and can be used once. The deployment encrypts pending exchange credentials with its integration encryption key. The maintenance worker prunes expired MCP transactions and receipts. The response reports `connected` or `denied`.

For HTTP methods, request bodies, responses and examples, see **Integrations** in the [API reference](pathname:///api-reference/).

## Configuration Sources

### 1 Shipped defaults (framework)

The built-in server list in `packages/backend-core/src/core/infrastructure/mcp/config/mcpServersConfig.ts` is empty. The stock backend configuration disables MCP and both transports.

### 2 Local overrides (.gaia/mcp.*)

To try the public Microsoft Learn server, copy `.gaia/mcp.example.json` to `.gaia/mcp.json` or `.gaia/mcp.example.yaml` to `.gaia/mcp.yaml`. Enable `mcp.enabled`, `mcp.transports.remote.enabled` and `tools.capabilities.mcp.enabled` in the backend configuration. The copied file is gitignored and configures the backend for all its users.

GAIA will search for a local MCP config by walking **upwards** from the current working directory (`process.cwd()`) until it finds one of:

1. `.gaia/mcp.yaml`
2. `.gaia/mcp.yml`
3. `.gaia/mcp.json`

This makes it work whether you run the backend from:

- The monorepo root
- `apps/backend`
- A nested script directory

### 3 External consumer overrides (options.mcpServers)

If GAIA is used as a library (external package consumer), callers can pass MCP server config programmatically via `options.mcpServers` (e.g. through the builder `.addMcpServers(...)`).

This is the right mechanism for:

- Shipping a product on top of GAIA with its own server definitions
- Deterministic config in tests and CI
- Enforcing “this app’s MCP topology” regardless of developer local files

#### External consumer example (builder)

External consumers commonly configure MCP servers at startup via the backend builder:

```ts
import "dotenv/config";
import { initializeGaiaTelemetry } from "@gaia-framework/backend-core/instrumentation";
import type { McpServersConfig } from "@gaia-framework/backend-core";

await initializeGaiaTelemetry();
const { createGaiaBackend } = await import("@gaia-framework/backend-core");

const { mcpConfig } = await import("./config/config.js");
const { mcpServers } = await import("./config/mcpConfig.js");

const mcpServersConfig: McpServersConfig | undefined = mcpConfig.enabled
	? mcpServers
	: undefined;

const backend = createGaiaBackend()
	.addMcpServers(mcpServersConfig);

await backend.start();
```

When you pass MCP servers this way, it becomes the **highest-priority layer** in GAIA’s merge order (see “Precedence”).

## Precedence (merge order)

GAIA merges these sources in the following order (lowest → highest priority):

1. Shipped defaults (`mcpServersConfig.ts`)
2. Local `.gaia/mcp.{yaml|yml|json}`
3. Programmatic config (`options.mcpServers`)

Explicitly supplied MCP servers remain application-owned; automatic discovery does not replace them.

### Merge behavior (by `serverId`)

Each layer merges servers by key (the `serverId` / object key under `servers`).

- If an override layer introduces a new `serverId`, it is added.
- If an override layer uses an existing `serverId`, it overrides that server’s fields.

**Removing a server:** use an override with the same `serverId` and set `enabled: false`.

This works from either `.gaia/mcp.{yaml|yml|json}` or `options.mcpServers`.

For example, a higher-priority layer can disable Microsoft Learn:

```json
{
	"servers": {
		"microsoft-learn": {
			"type": "http",
			"url": "https://learn.microsoft.com/api/mcp",
			"enabled": false
		}
	}
}
```

### Optional: `replaceDefaults`

For advanced use cases (primarily external consumers), a config layer may set:

- `replaceDefaults: true`

When set, that layer **replaces** all lower-priority layers instead of merging.

Typical use cases:

- A host application wants full control and does not want GAIA shipped defaults
- CI/tests want deterministic MCP topology without needing to disable unknown future defaults

## Explicit config path (GAIA_MCP_CONFIG_PATH)

You can explicitly point GAIA to an MCP config file (`.json`, `.yaml`, or `.yml`) using either:

- Environment variable: `GAIA_MCP_CONFIG_PATH`
- Backend config key: `mcp.configPath`

If set, GAIA loads that file instead of searching for `.gaia/mcp.*`.

## Interpolation

The local MCP config loader (`.gaia/mcp.{yaml|yml|json}`) supports simple template interpolation in any string field:

- `${env:VAR_NAME}` → substituted from `process.env.VAR_NAME`
- `${config:some.key.path}` → substituted from GAIA backend config (e.g. values from `config.yaml`)

For a shared server that requires authentication, put the service token in the deployment’s secret store and reference it in the server’s headers.

```yaml
headers:
  Authorization: "Bearer ${env:MCP_SHARED_SERVICE_TOKEN}"
```

Every caller of that shared server acts as the same service account. Scope its permissions accordingly. For separate provider accounts, use the `authorization.mode: user-oauth` example above.

## Transport Safety (stdio vs remote)

For a shared deployment, prefer remote servers (`type: http`) and keep `mcp.transports.stdio.enabled` disabled. Enabling stdio allows the backend to launch the configured commands with its operating-system permissions.

## How MCP Tools Become GAIA Tools

### Tool discovery and caching

When MCP starts, GAIA connects to enabled shared servers and caches the first page returned by each server’s `tools/list`. It refreshes the registry hourly. Tools on later pages are unavailable through this shared registry. Personal discovery can use the provider’s pagination cursor.

### Function naming (`mcp_<serverId>__<tool>`)

GAIA combines the configured server ID and the provider’s tool name. For example, Microsoft Learn’s `microsoft_docs_search` becomes `mcp_microsoft_learn__microsoft_docs_search`.

Choose server IDs and tools that remain distinct after normalization. GAIA replaces punctuation with underscores, collapses repeated underscores and trims leading and trailing underscores. For example, `read.notes` and `read_notes` on the same shared server produce the same function name. Only the last entry with that name is available in the registry.

### toolName vs functionName

GAIA tracks both:

- `toolName`: original MCP name (what is sent to the MCP server)
- `functionName`: GAIA’s namespaced function name (what the LLM/tool router calls)

Execution flow:

1. The LLM chooses a function like `mcp_microsoft_learn__microsoft_docs_search`
2. GAIA looks up the cached tool by `functionName`
3. GAIA executes the underlying MCP tool by calling the server with `toolName`

### Enabling/disabling tools

In GAIA’s tool settings UI, shared MCP tools appear as individual functions named with the `mcp_<serverId>__<toolName>` convention.

When a function is enabled, it becomes available to the LLM like any other tool function.
