# @gaia-framework/core-sdk

Shared GAIA API clients, request/response models, authentication contracts and voice
session/recovery primitives. Browser SDK and Node SDK compose these clients with
platform-specific transports. Backend implementation, UI and device execution are
outside this package.

## Choose a transport

Most applications should start with [browser-sdk](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/browser-sdk/README.md) or
[node-sdk](https://github.com/gaia-framework/gaia-framework/blob/develop/packages/node-sdk/README.md), which expose a ready-to-use `GaiaFrameworkClient`.
Use core-sdk directly when implementing another transport or reusing individual clients:

```ts
import { ModelsClient, type Transport } from "@gaia-framework/core-sdk";

export async function listModels(transport: Transport) {
  return new ModelsClient(transport).getModels("llm");
}
```

`Transport.request(path, init, token?)` owns HTTP execution, authentication and
response handling. The clients accept request-scoped cancellation/headers where
supported. Supply the complete API root, including the deployment's base path, in
platform transport configuration.

Public clients include conversations/messages, native Runs, models, Media,
integrations, connected devices, speech/voice, images/videos and admin APIs. Shared
voice primitives coordinate protocol state; they do not capture a microphone or
play sound by themselves. Consumer platforms own audio and WebSocket integration.

## Request cancellation

External identity claim/unlink token creation and session exchange accept an
optional `RequestOptions` argument with `signal`, `headers` and a token override.
Conversation and assistant methods also forward `RequestOptions.signal` to the
transport. Existing calls without options keep their behavior.

Use an `AbortController` for caller cancellation or `AbortSignal.timeout(...)` for
an application deadline. With the browser/Node fetch transports, the signal covers
HTTP response body reads as well as the initial request. The SDK does not add a
default deadline or replay an aborted request. Cancellation ends the client request;
it does not prove a backend mutation was rejected or cancel a submitted Run.

## Development and packaging

From the repository root (Node 24 is the repository default):

```sh
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/core-sdk test
```

TypeScript emits intermediate declarations into `build/types`; Rollup builds the
ESM/CommonJS JavaScript and declaration bundles in `dist`. The package engine
allows Node 22 and newer; CI builds SDKs on both Node 22 and 24. Tests use the
configured TypeScript runner. This repository's workspace
dependency resolves local code; a consuming app outside the monorepo installs a
published version and its lockfile chooses the exact release.

Declarations support `NodeNext` and bundler resolution. ESM imports use `.d.ts`
declarations; CommonJS imports use a separate `.d.cts` bundle. Both resolve through
the package's public exports. Run `yarn test:packed-sdks` after `yarn build:sdks`
to compile and load all three SDK archives in a temporary external project.

See [API documentation](https://github.com/gaia-framework/gaia-framework/tree/develop/docs/docs) and the browser/Node package READMEs for
authentication and usage. Prefer public exports over imports into `src`.
