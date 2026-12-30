# Web workbench

First check for an existing workbench URL. The Assistant page at `/code` can issue pairing codes. The standalone workbench runs at its own origin. Both must reach the same Code owner.

## Development

Check that the chosen Framework revision contains `apps/code-frontend`. If it is absent, locate a matching Code-enabled revision before running Yarn. Keep the selected branch intact and explain the mismatch if it lacks Code.

Use Node.js 24 and the repository's Yarn release. From the Framework root containing `apps/code-frontend`, follow [the source setup](../../../../docs/docs/using-gaia/gaia-code/overview.md#2-start-the-web-workbench).

```sh
yarn install --immutable
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/code-frontend dev
```

The proxy defaults to `http://127.0.0.1:3001`. For a remote server set `GAIA_CODE_UPSTREAM` to the trusted origin in the launching shell before starting Vite. For example, with the API at `https://gaia.example.org/api/v1`, use `$env:GAIA_CODE_UPSTREAM = 'https://gaia.example.org'` in PowerShell or `export GAIA_CODE_UPSTREAM=https://gaia.example.org` in a POSIX shell. Open the loopback URL Vite prints. If the port is busy, pass a free `--port` to the dev command and update any popup trust settings for that exact origin. Save drafts and open file buffers before restarting or reloading.

## Container

Use the [container instructions](../../../../apps/code-frontend/docs/development.md#container) for the matching image or a local build. At startup set `CODE_API_ORIGIN` to the backend origin reachable **from the container**. A backend on the Docker network can use `http://backend:3001`. Use HTTPS for remote connections.

## Connect

- Both proxies append the API path. A request to `/api/v1/api/v1/code/exchange` means the configured upstream already includes the prefix. Remove it from the proxy setting and restart the affected service.
- For **Sign in with GAIA**, check `VITE_GAIA_CODE_ORIGIN` in Assistant and the reciprocal `VITE_GAIA_ASSISTANT_ORIGIN` at workbench build time or `CODE_ASSISTANT_ORIGIN` at container startup. Match the exact scheme, host and port. Keep credentials out of `VITE_` settings.
- Alternatively use **Pairing code → Connect**. Confirm the expected target under **New task**. If access expires, use **Reconnect GAIA Code**. Do not forward the user's Assistant cookies through the proxy.
