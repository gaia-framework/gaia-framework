# @gaia-framework/node-sdk

Node.js transport and composed GAIA API client built on `core-sdk`. Use it for
server applications, CLI clients and automation that calls an existing GAIA backend.
It does not start backend-core or expose the user's machine as a Local Agent.

## Use

The example uses the Docker Quickstart API at `http://localhost:3000/api/v1`.
For local development with Yarn, set `GAIA_API_URL=http://localhost:3001/api/v1` in your script's environment.

```ts
import { GaiaFrameworkClient } from "@gaia-framework/node-sdk";

const gaia = new GaiaFrameworkClient({
  endpoint: process.env.GAIA_API_URL ?? "http://localhost:3000/api/v1",
  auth: { credential: { getAccessToken: () => process.env.GAIA_ACCESS_TOKEN } },
});

const models = await gaia.models.getModels("llm");
```

Provide a valid GAIA access token through your application's private credential
handling. `getAccessToken` may be asynchronous; the caller owns token refresh and
storage. An API key or explicit token is another supported credential form. The
endpoint includes the deployed API base path. `setAuth` / `clearAuth` update transport
authentication; the SDK is not an automatic browser-cookie login flow.

The client exposes domain API clients and re-exports core SDK contracts. Browser
microphone capture, WebAuthn UI and playback/LiveKit media bindings belong to
`browser-sdk` or another platform adapter, not this Node wrapper.

## Development

From the repository root:

```sh
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/node-sdk build
yarn workspace @gaia-framework/node-sdk test
yarn workspace @gaia-framework/node-sdk typecheck:tests
```

The build emits ESM/CommonJS bundles and declarations in `dist`. Engines allow
Node 22+, with Node 24 used for repository work. Tests exercise the composed client
against a local HTTP server: authentication changes, request headers, API errors,
cancellation and Run SSE decoding. They do not require an account or provider key.

TypeScript consumers can use `NodeNext` or bundler resolution. From the repository
root, `yarn build:sdks && yarn test:packed-sdks` verifies external ESM, CommonJS and
bundler consumers using packed archives rather than workspace links.

See [core SDK](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/core-sdk/README.md), [user CLI](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/cli/README.md), and
[authentication guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/core-concepts/auth.md).
