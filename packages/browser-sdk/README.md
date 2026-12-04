# @gaia-framework/browser-sdk

Browser transport and composed GAIA API client on top of `core-sdk`. It adds browser
session/authentication flows, WebAuthn helpers, realtime connections and browser audio/
RTC integration. It is used by GAIA's React frontend and shared auth UI.

## Use

The example uses the Docker Quickstart API at `http://localhost:3000/api/v1`.
For local development with Yarn, set `endpoint` to `http://localhost:3001/api/v1`.

```ts
import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";

const gaia = new GaiaFrameworkClient({
  endpoint: "http://localhost:3000/api/v1",
  auth: { session: { mode: "cookies", clientId: "gaia-web" } },
});

const models = await gaia.models.getModels("llm");
```

Use a complete backend API root and a backend configured for the frontend's origin.
Cookie sessions require the normal login, CSRF, CORS and browser cookie settings;
constructing the client does not sign in. Credential-based authentication is also
available through `GaiaAuthOptions`; do not bundle backend API keys or provider secrets
into browser code. `setAuth` / `clearAuth` update the transport's authentication state.

Cookie-authenticated requests use the browser's current cookie, and the SDK fetches
a CSRF token on demand for writes. If the user signs in again elsewhere while this
client is open, call `await gaia.synchronizeBrowserSession()` in the open tab's recovery
flow before the user retries a protected action. It replaces cached CSRF credentials from the current cookie
session and rejects if that session cannot be loaded. It only reads `/auth/session`;
it does not sign in, rotate the session, replay mutations or renew socket authority.
Existing socket listeners remain registered. In bearer mode this method is a no-op.

Audio capture/playback require browser permissions and, where applicable, a user
gesture and secure context. The optional `livekit-client` peer is needed for LiveKit
RTC integration; ordinary HTTP API usage does not require a room connection. The
package does not start a backend, provision LiveKit, or supply microphone hardware.

## Development

From the repository root:

```sh
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/browser-sdk build
yarn workspace @gaia-framework/browser-sdk test
yarn workspace @gaia-framework/browser-sdk typecheck:tests
```

The public export supplies ESM/CommonJS bundles and declarations from `dist`; the
package's build tooling supports Node 22+, with Node 24 used by the repository.
HTTP/auth/protocol unit coverage is separate from signed-in browser, passkey,
microphone and subjective audio acceptance.

Declarations support `NodeNext` and bundler resolution. Run `yarn build:sdks` and
`yarn test:packed-sdks` from the repository root to verify the packed SDK family
with external ESM, CommonJS and bundler consumers.

See [frontend consumer](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/frontend/README.md),
[shared auth UI](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/auth-ui/README.md), and
[GPT Live guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/docs/core-concepts/live.md).
