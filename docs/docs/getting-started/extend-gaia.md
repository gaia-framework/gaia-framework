---
title: Extend GAIA with your first tool
sidebar_position: 6
---

In this walkthrough you add a read-only tool to your own backend that returns your team's support hours. The handler stays in your application repository, which can be private. The stock GAIA chat frontend can use it as soon as you deploy your backend and enable the tool.

To reuse the same tool in several apps, you can [export it from a package](../guides/add-new-tool.md#tools-from-a-package). If it belongs in the stock backend, you can [propose a built-in tool](../guides/add-new-tool.md#contribute-a-built-in-tool) for other GAIA operators to enable.

## Start in your own repository

Use Node 24 and create the following `package.json` in your application directory:

```json
{
  "name": "support-assistant",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc",
    "start": "node --env-file-if-exists=.env dist/index.js"
  }
}
```

Install the dependencies from the public npm registry. Run these commands in your app directory.

```sh
npm install --save-exact @gaia-framework/backend-core
npm install --save-dev typescript@5.9 @types/node@24
```

Commit your lockfile. Ignore `node_modules/`, `dist/`, `.env`, `config.local.yaml` and any generated `keys/` directory in Git.

Create `tsconfig.json` alongside `package.json`:

```json
{
  "compilerOptions": {
    "module": "NodeNext",
    "target": "ES2022",
    "rootDir": "src",
    "outDir": "dist",
    "strict": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

## Register your tool

Create `src/supportHours.ts` in the backend application:

```ts
import { defineFunctionToolSchemas, type ToolSpec } from "@gaia-framework/backend-core";

const schemas = defineFunctionToolSchemas({
  get_support_hours: {
    name: "get_support_hours",
    description: "Look up the support team's regular office hours.",
    parameters: { type: "object", properties: {} },
  },
});

export const supportHours: ToolSpec = {
  id: "support",
  description: "Support team information",
  functions: [{
    schema: schemas.get_support_hours,
    handler: async () => "Monday to Friday, 09:00–17:00 Eastern.",
  }],
};
```

Create `src/index.ts`. This is the complete entrypoint for this app. The `.js` suffix is the filename Node loads after TypeScript compiles the project.

```ts
import { startGaiaBackend } from "@gaia-framework/backend-core";
import { supportHours } from "./supportHours.js";

await startGaiaBackend({ tools: [supportHours] });
```

## Configure and start the backend

Copy the [`examples/backend-app-starter/config.yaml`](https://github.com/gaia-framework/gaia-framework/blob/HEAD/examples/backend-app-starter/config.yaml) into the root of your repo as `config.yaml`. This gives the walkthrough a disposable in-memory SQLite database. Start the process from that directory. For another configuration location, set `GAIA_FRAMEWORK_CONFIG_DIR` in the process environment or `.env`.

Use a private `config.local.yaml` alongside it to enable the collection and replace the starter's example owner credentials:

```yaml
initialOwnerEmail: ${INITIAL_OWNER_EMAIL}
initialOwnerPassword: ${INITIAL_OWNER_PASSWORD}
tools:
  capabilities:
    support:
      enabled: true
```

Prepare your private `.env` for local development:

1. Set `HOST=127.0.0.1`, `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD`.
2. Copy [`apps/backend/src/commands/auth-keys.ts`](https://github.com/gaia-framework/gaia-framework/blob/HEAD/apps/backend/src/commands/auth-keys.ts) to a private directory. From there, run `node auth-keys.ts generate --output-dir ./keys`. It uses only Node's built-in modules. Copy the five settings from `keys/auth-runtime-secrets.json` into `.env`, preserving the public key map as JSON text. [Authentication key setup](../deployment/authentication-setup.md#2-generate-authorization-secrets)
3. Set `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` to a separate random 32-byte value encoded as 64 hex characters. Keep these keys stable across starts.

The starter leaves chat providers disabled. To test the tool in chat with OpenAI, merge the [OpenAI configuration example](../core-concepts/config.md#configuration-reference) into your `config.local.yaml`, set `OPENAI_API_KEY` in `.env`, and choose a tool-capable model your account can use. You can also configure a [different model provider](../core-concepts/llms.md).

```sh
npm run build
npm start
```

In a second terminal, run `curl -f http://localhost:3001/health/ready`. A successful response verifies backend startup without making a model call.

To try the tool locally, keep your backend running. In a Framework checkout, set `VITE_API_BASE_URL=http://localhost:3001` and `VITE_GAIA_AUTH_EMAIL_ENABLED=true` in `apps/frontend/.env`. After [installing the workspace dependencies](./setup.md), run `yarn build:frontend`, then `yarn start:frontend` from the Framework root to start just the chat UI.

Open `http://localhost:3000`, sign in with your owner account, choose your model, and enable `get_support_hours` in **Settings → Tools**. Ask “Use the support hours tool to tell me when the team is available.” Open the tool result in the conversation. It should contain `Monday to Friday, 09:00–17:00 Eastern.`

## Run your app with the stock UIs

Build and deploy the backend that contains your registrations. Use the framework chat image to talk to it. If you also need the administrative console, deploy the Admin image separately. Both take their public settings when the container starts. [Pull and configure the frontend images](../deployment/overriding-containers.md#reuse-the-chat-and-admin-frontends).

The example's Compose launcher and installation scripts are optional. For a complete independent application with its own routes, providers, worker and migrations, see [gaia-example-app](https://github.com/gaia-framework/gaia-example-app) and its [hands-on extension tutorial](https://github.com/gaia-framework/gaia-example-app/blob/HEAD/docs/extending-the-app.md). For additional extension points, see [tool schemas and approvals](../guides/add-new-tool.md), [model providers](../guides/add-llm-provider.md) and [plugins](../core-concepts/plugins.md).
