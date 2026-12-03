---
sidebar_label: HTTP API Reference
---

# HTTP API Reference

GAIA publishes OpenAPI 3.1.1 contracts for its HTTP interfaces. The contracts describe request and
response bodies, authentication, parameters, uploads, downloads and event-stream endpoints. Their
examples use synthetic identities and credentials. Use the specification shipped with the backend
version you run; optional provider and operational routes can depend on deployment configuration.

## Browse and download

For typed Node and browser clients, see the [Official GAIA SDKs quickstarts](./sdks.md).

Open the [hosted API reference](pathname:///api-reference/) to browse endpoints and examples without running
GAIA. The service selector includes each operational listener. The [MCP gateway contract](pathname:///api-reference/mcp-gateway.yaml) describes requests between the backend and its private gateway. Download the backend contract as [YAML](pathname:///api-reference/openapi.yaml) or
[JSON](pathname:///api-reference/openapi.json). The hosted reference follows the documentation site's build;
its [manifest](pathname:///api-reference/openapi-manifest.json) records the source revision and package versions.

For a specific release, download its specifications from
[GitHub Releases](https://github.com/gaia-framework/gaia-framework/releases). Each release includes both formats
for all services, `openapi-manifest.json` and `openapi-SHA256SUMS.txt`. Choose the release that
matches your installation; the framework release tag and individual package versions can differ.
Release assets remain available independently of GitHub Actions artifact retention.

The hosted reference is read-only and does not send API requests or retain credentials. Its code
samples use `https://gaia.example.com`; replace that placeholder with the relevant service's origin.
Open an operation such as `GET /health` to see its request as cURL, JavaScript Fetch, Python Requests,
or Go’s standard `net/http` library. cURL is selected initially. The Fetch snippet also works in
TypeScript and in Node.js with built-in `fetch`. For Python, install the `requests` package and
run `import requests` before using the snippet.
The downloaded contracts retain their relative server URLs for use with your own deployment. To try
requests against your own installation, enable its reference as described below. Neither reference
implies that every optional provider or integration is enabled.

## Open your backend's reference

The backend's interactive reference is opt-in. Set this in the consuming application's GAIA configuration
and restart the API process:

```yaml
openapi:
  enabled: true
```

With the default `apiBasePath: /api/v1`, the API exposes:

| Path | Content |
| --- | --- |
| `/api/v1/docs` | Interactive Scalar API reference |
| `/api/v1/openapi.json` | OpenAPI document as JSON |
| `/api/v1/openapi.yaml` | The same document as YAML |

These documentation routes are public when enabled. API operations retain their existing
authentication and authorization. The renderer and its configuration are served locally; the page
does not use a CDN, save entered authentication, or enable Scalar telemetry. A custom API prefix
also changes the documentation paths. The generated paths include that prefix, and `servers: [{url:
'/'}]` keeps requests on the serving origin.

The specification includes the full framework HTTP surface, including optional operations and the
documentation routes themselves. Inclusion does not enable an operation or prove that a particular
provider is configured. The voice-media worker, shared worker probes, MCP gateway, FCM preflight listener and CLI
loopback callback have separate documents because they run on separate listeners.

## Authenticate each operation

Read an operation's `security` requirements before sending a request. Each entry in the security
array is an alternative; multiple schemes within one entry must be satisfied together.

| Scheme | Use |
| --- | --- |
| `bearerAuth` | GAIA access token in `Authorization: Bearer …` |
| `apiKeyAuth` | API key in `x-api-key`; capabilities and operation policy still apply |
| `browserSession` / `browserSessionDevelopment` | Production / development HttpOnly access cookie |
| `csrfToken` | `X-GAIA-CSRF` proof paired with cookie authentication for protected writes |
| `workspaceRunToken` | Run-scoped workspace callbacks |
| `deviceAuth` | Device credential; use the operation's documented header format |
| Provider signature schemes | Signed webhook bytes or dedicated provider identity |

Human-session operations do not accept API keys merely because another operation does. Sensitive
account and administrator actions can require additional assurance. Authentication examples are
placeholders and cannot be used as credentials.

Native and CLI OAuth token requests use `application/x-www-form-urlencoded`; ordinary JSON is
rejected. Browser clients use HttpOnly cookies, the session CSRF token, a trusted Origin and the
recognized `X-GAIA-Client` where required. Prefer the [Browser and Node SDKs](./api.md) for their
session handling. The interactive reference cannot replace the browser's Origin and cookie rules.

## Streams and binary content

`text/event-stream` responses are continuous SSE streams. Their examples show framing, event names,
IDs and JSON event payloads. Use a streaming client, retain the documented cursor, and send
`Last-Event-ID` or the operation's replay parameter when reconnecting. Do not parse the entire
response as one JSON value. Run and user event endpoints have different replay and retention rules;
read the endpoint description.

Multipart uploads describe fields and binary parts. Download bodies and workspace artifact uploads
carry bytes, so a displayed string example explains the content rather than supplying an actual
file. Workspace artifact headers must match the uploaded bytes' length, MIME type, path and SHA-256.
Media delivery URLs can expire; retain canonical media IDs as described in [API](./api.md).

WebSocket frames, MQTT messages and WebRTC media are separate protocols. Their HTTP setup and
control endpoints appear here; the protocols themselves remain documented in
[Realtime](./realtime.md), [Connected Devices](../using-gaia/connected-devices.mdx), and
[Realtime Media](../using-gaia/realtime-media.mdx).

## Use generated contracts offline

From a repository checkout with its Yarn dependencies installed:

```sh
yarn openapi:generate
yarn build:backend
yarn openapi:check
```

Generation runs without starting the backend, opening a database or contacting providers.
`openapi:check` generates all service documents, runs the contract tests and lints the results.
The backend-core package includes its generated JSON/YAML specifications under `build/openapi/`.
See [OpenAPI Generation and Maintenance](../guides/openapi-generation.md) for artifact locations, extension
examples and the review workflow.
