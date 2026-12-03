---
name: build-gaia-app
description: Build or extend a standalone TypeScript application on GAIA Framework. Use when a developer wants to start a GAIA backend in their own repository, register a custom tool, or verify that chat can call an application-owned tool.
---

# Build a GAIA app

Work in the developer's application repository. Use its package manager, lockfile and installed Framework version. For a new app, follow the [first-tool walkthrough](../../../docs/docs/getting-started/extend-gaia.md). The links here open files in the same Framework revision. If you copied this skill into an app, resolve those links from the original skill directory in your Framework checkout, or open the [upstream copy](https://github.com/gaia-framework/gaia-framework/blob/HEAD/.agents/skills/build-gaia-app/SKILL.md). Match examples to the installed release when APIs differ.

## Start or extend the app

- **New app.** Use Node 24, TypeScript with NodeNext modules, and the published `@gaia-framework/backend-core` package. Start with the walkthrough's manifest and [development config](../../../examples/backend-app-starter/config.yaml). Generate fresh local auth keys, set a disposable owner and use an isolated database. Keep secrets outside version control.
- **Existing app.** Trace its entrypoint to the `tools` registration and its configuration directory. In the example app, start with `src/index.ts` and `src/backendOptions.ts`. Add to the existing registrations so routes, other tools and shutdown handling keep working. For validation alone, use an existing read-only tool.

## Register one tool

Give the tool collection an `id` and each callable function a distinct name. Use `defineFunctionToolSchemas` to describe the arguments, then bind that schema to the handler in a `ToolSpec`. Choose a read-only first example with an observable result. In a minimal entrypoint, pass the spec to `startGaiaBackend({ tools: [spec] })`. Enable `tools.capabilities.<collection-id>.enabled` in the app's config. Use the [tool guide](../../../docs/docs/guides/add-new-tool.md) for input validation and approvals when the tool can change data.

## Verify it from chat

1. Build and start the app from its configuration directory with its documented commands. Check `GET /health/ready` on its configured host and port.
2. Use a configured tool-capable model and a disposable signed-in account. In chat, enable the function in **Settings → Tools**. Ask for a specific result that requires the tool. To test via HTTP, check `GET /api/v1/tools`, then create a conversation with `POST /api/v1/conversations` using a title and configured model. Send its `id` as `conversationId` in `POST /api/v1/runs`, along with the prompt in `content` and the selected function in `tools: [{ name: "<function-name>" }]`. See the [Run request example](../../../docs/docs/core-concepts/runs.md#api-flow).
3. Inspect the tool call and its result in the conversation or the app's run records. Verify the exact function and returned value. A fluent answer alone cannot prove the handler ran. Report the commands, readiness result and tool evidence. If model access is unavailable, run the build and local handler tests, and identify the chat check as pending.
