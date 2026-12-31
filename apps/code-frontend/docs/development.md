# Develop and deploy the web client

Start with the [local setup](../README.md#run-locally). Run commands from the Framework root. Use a disposable task and repository when developing tools that can write files or perform actions on a page.

## Configuration

| Setting | Read by | Purpose |
| --- | --- | --- |
| `GAIA_CODE_CONFIG` | Code backend | Absolute path to the private [server configuration](../../../docs/docs/using-gaia/gaia-code/server.md). The backend must be able to read this file. |
| `VITE_GAIA_CODE_PREVIEW` | Assistant | Set to `true` to show the Code page and pairing action. The backend still controls access. |
| `VITE_GAIA_CODE_ORIGIN` | Assistant | Public origin of the workbench for task links and optional popup pairing. |
| `GAIA_CODE_UPSTREAM` | [Vite](../vite.config.ts) at startup | Backend origin for the development proxy. Supply the scheme and host with an optional port, without `/api/v1`. |
| `VITE_GAIA_ASSISTANT_ORIGIN` | [Access page](../src/pages/Access.tsx) at build time | Trusted Assistant origin for the optional sign-in window. A one-time pairing code also works. |
| `VITE_GAIA_CODE_CHROME_EXTENSION_ID` | [Chrome setup](../src/browser/shared/chrome.ts) at build time | Leave unset for the official listing. An override changes the install link only. Register the installed ID on the paired desktop separately. |
| `CODE_ASSISTANT_ORIGIN` | Container startup | Optional Assistant origin. Use HTTPS or loopback HTTP. Overrides the build value. Set the corresponding Code origin on Assistant. |
| `CODE_API_ORIGIN` | [Nginx](../code.conf.template) at container startup | Upstream API origin. The image defaults to `http://backend:3001`. |

Vite exposes `VITE_` values to the browser. Keep bridge keys and server credentials out of the build. Set the proxy target only to a server you trust with pairing requests. Both development and production forward `/api/v1/code/` and strip browser cookies from proxied requests.

## Source layout

| Area | Responsibility |
| --- | --- |
| [Access](../src/pages/Access.tsx) and [Workbench](../src/Workbench.tsx) | Pairing, task selection and authorized operations |
| [State](../src/state) | Session selection, message drafts and editor tab drafts |
| [Shared client](../../../packages/code-preview-client/src) | Typed Code requests and responses shared with the Assistant pairing page |
| [Buffers](../src/components/editor/Buffers.tsx), [panels](../src/components/layout/Panels.tsx) and [previews](../src/preview) | Per-task editor state, tab layout, lazy readers and local diffs |
| [Agents](../src/agents), [attachments](../src/attachments) and [speech](../src/speech) | Delegation, media selection, call state and playback |
| [Browser](../src/browser) | Destination selection, input, frame updates and handoff. See the [host contract](../../../docs/docs/architecture/code-task-browser.md). |

## Working with several tasks

The [task list](../src/components/navigation/useTaskList.ts) reads one paginated index for the workspace. Only the selected task needs an activity stream and detailed updates. A workspace change cancels the previous index read. The sidebar pauses polling in hidden tabs and refreshes when the user returns.

[Task index updates](../src/components/navigation/taskIndex.ts) keep the newest version of each summary without retaining its diff, history or attachments. A background refresh updates rows in place so an incoming event cannot move a different task under the pointer. An explicit refresh restores recency order. [TaskRows](../src/components/navigation/TaskRows.tsx) renders the list in batches of 40, while search and status filters use the whole index.

On the server, the [Code journal](../../../packages/backend-core/src/modules/code/infrastructure/persistence/Journal.ts) keeps up to 1,000 compact listings per SQLite connection, favoring recent tasks when a client scans older pages. Each page rechecks the owner's current repository grants, model access and policy. Job writes invalidate the corresponding entry, and changes from another connection invalidate the cache. A cold read still loads the session document.

When changing this flow, exercise more than one API page, switch tasks during a pending update and check that the previous task's diff disappears. With an unsent draft, cancel the switch and verify that the draft is intact. Confirm the discard and check that the next task opens with a clean composer. The [navigation tests](../test/history.test.ts) cover ordering and stale responses.

## Build and test

```sh
yarn workspace @gaia-framework/code-frontend lint
yarn workspace @gaia-framework/code-frontend test
node --import tsx --test "packages/code-preview-client/test/*.test.ts"
yarn workspace @gaia-framework/code-frontend build
```

The build type-checks the app and writes static files to `apps/code-frontend/build`. [Framework CI](../../../.github/workflows/main.yml) runs these checks. Framework's [release workflow](../../../AGENTS.md#package-and-platform-releases) owns the platform version. This private workspace has no independent release tag.

For changes to desktop integration, see [Chrome setup and troubleshooting](../../local-agent/docs/chrome.md) and [testing browser interactions](task-browser.md#implementation-and-testing). Use a test profile without personal tabs.

## Container

Build with the repository root as the Docker context. Pass optional `VITE_` settings as build arguments. Use the backend address reachable from the container.

```sh
docker build -f apps/code-frontend/Dockerfile -t gaia-code-web .
docker run --rm -p 127.0.0.1:8080:8080 -e CODE_API_ORIGIN=https://gaia.example.org gaia-code-web
```

For popup pairing across origins, configure the exact trusted origin on each side. The packaged workbench uses a fixed `/pair-assistant` redirect to the configured Assistant origin and discards incoming query parameters. Serve the Assistant pairing window at `/code?pair=window` with its opener intact. The browser checks the origin, opener and request state, and the user approves before a pairing code is returned. A manual one-time code also works when popups are unavailable.

Replace the example backend before running. Serve through HTTPS outside local development. Keep the [Nginx template](../code.conf.template) API path restrictions, response streaming and cookie isolation if you supply a different reverse proxy.
