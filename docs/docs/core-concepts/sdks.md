---
title: Official GAIA SDKs
sidebar_label: Official SDKs
slug: /sdks
---

Use the Node SDK to call a GAIA backend from a server or script. Use the browser SDK from a web app that signs users in to GAIA. Both expose the same typed HTTP clients, so a call such as `gaia.models.getModels("llm")` works in either environment.

| Runtime | npm package | Source and examples |
| --- | --- | --- |
| Node.js 22+ | [@gaia-framework/node-sdk](https://www.npmjs.com/package/@gaia-framework/node-sdk) | [Node SDK README](https://github.com/gaia-framework/gaia-framework/tree/main/packages/node-sdk) |
| Browser | [@gaia-framework/browser-sdk](https://www.npmjs.com/package/@gaia-framework/browser-sdk) | [Browser SDK README](https://github.com/gaia-framework/gaia-framework/tree/main/packages/browser-sdk) |

Both examples read the LLM catalog from your GAIA backend and use the Docker Quickstart URL by default.

| How you run GAIA | API root |
| --- | --- |
| [Docker Quickstart](../getting-started/quickstart.md#self-host-with-docker-compose) | `http://localhost:3000/api/v1` |
| [Local development with Yarn](../getting-started/setup.md) | `http://localhost:3001/api/v1` |

For a hosted installation, use its public API root. An empty list means the backend returned no models for that request.

## Node quickstart

```sh
npm install @gaia-framework/node-sdk
```

Create a user API key under **Settings → API keys** in GAIA and set `GAIA_API_KEY` to that value in your script's environment. Set `GAIA_API_URL` if your backend uses a different API root. Save this as `models.mjs` and run `node models.mjs`.

```js
import { GaiaFrameworkClient } from "@gaia-framework/node-sdk";

const apiKey = process.env.GAIA_API_KEY;
if (!apiKey) throw new Error("Set GAIA_API_KEY to your GAIA user API key.");

const gaia = new GaiaFrameworkClient({
  endpoint: process.env.GAIA_API_URL ?? "http://localhost:3000/api/v1",
  auth: { credential: { apiKey } },
});

const { models } = await gaia.models.getModels("llm");
console.log(models.map((model) => model.id));
```

## Browser quickstart

```sh
npm install @gaia-framework/browser-sdk
```

After the user signs in to GAIA in this browser, run the following in a bundled module in your web app. Replace the local URL with your backend's full API root. If the web app and API have different origins, allow the web app's exact origin in GAIA's credentialed CORS settings and configure cookies for that deployment.

```js
import { GaiaFrameworkClient } from "@gaia-framework/browser-sdk";

const gaia = new GaiaFrameworkClient({
  endpoint: "http://localhost:3000/api/v1",
  auth: { session: { mode: "cookies", clientId: "gaia-web" } },
});

const { models } = await gaia.models.getModels("llm");
console.log(models.map((model) => model.id));
```

The browser sends the current session cookie with requests. The SDK fetches a CSRF token when a write first needs one. If a user signs in again in another tab, an already-open client may still have a token from the previous session. In the original tab, call `await gaia.synchronizeBrowserSession()` to load the current token before the user retries the action.

Keep GAIA API keys and model-provider credentials on the server. See the [HTTP API reference](./http-reference.md) for endpoint details and authentication requirements.

## When to use core-sdk

Both runtime SDKs already include [@gaia-framework/core-sdk](https://www.npmjs.com/package/@gaia-framework/core-sdk) as a dependency. Install it directly when building a custom transport that needs GAIA's shared types and HTTP clients. See the [core SDK README](https://github.com/gaia-framework/gaia-framework/tree/main/packages/core-sdk) for the transport interface.
