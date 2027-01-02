# GAIA Code for the web

Work on a repository in a paired GAIA session. Ask the coding agent to make a change, follow the run, inspect files and diffs, and try the result in a browser before deciding what to publish.

[Development](docs/development.md) · [Tasks and voice](docs/tasks.md) · [Workspace](docs/workspace.md) · [Browser](docs/task-browser.md) · [GAIA Framework](../../README.md)

[![GAIA Code on the web showing the fix for overnight events, passing checks and the calendar diff](docs/media/gaia-code-web-cover.jpg)](docs/media/gaia-code-web.mp4)

**[Watch the calendar fix (1:58)](docs/media/gaia-code-web.mp4)** · [Set up repositories and permissions (0:40)](docs/media/gaia-code-setup.mp4) · [Chapter guide](docs/walkthroughs.md)

Both videos show the running web client with sample repositories, simulated agent replies and GitHub results.

## Returning to a workspace

Use temporary pairing on shared computers. In a private browser, select **Stay signed in on this browser** when offered. Match the six digits under **Code → Devices → Paired devices** in Assistant. Reopening the browser gets fresh Code access and can restore the most recent encrypted draft after checking the original task. Nothing is sent automatically. **Sign out** forgets the browser. See [server policy and recovery](../../docs/docs/using-gaia/gaia-code/server.md#remembered-devices).

## Run locally

Use Node.js 24 and the repository's Yarn version. On your [GAIA server](../../docs/docs/getting-started/setup.md), set `GAIA_CODE_CONFIG` to the absolute path of the [private configuration file](../../docs/docs/using-gaia/gaia-code/server.md) with an approved repository. Set `VITE_GAIA_CODE_PREVIEW=true` on GAIA Assistant to show the Code page. Restart the affected services after changing their settings.

Run these commands from the Framework root.

```sh
yarn install --immutable
yarn workspace @gaia-framework/core-sdk build
yarn workspace @gaia-framework/code-frontend dev
```

Open the local URL printed by Vite. In GAIA Assistant, open **Code → Devices → Pair GAIA Code**. Enter the one-time code in the workbench, select the repository and start a task. The development proxy expects the API at `http://127.0.0.1:3001`. For a different server or an optimized build, see [configuration](docs/development.md#configuration).

## Use a Chrome tab on your computer

Install [GAIA Code · Connect from chat](https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg) on the Windows PC or Mac that runs Chrome. To build locally, [prepare and load the unpacked extension](../local-agent/docs/chrome.md#install-a-development-build) instead. Either installation needs the [desktop bridge and server grant](../local-agent/docs/chrome.md#configure-the-server-and-desktop).

After pairing, [share one tab from the toolbar](../local-agent/docs/chrome.md#share-one-or-more-tabs-from-the-toolbar). Try asking GAIA to read its page title, then stop sharing. The private browser uses a separate profile and does not need the extension.

## Where to start

| Goal | Guide |
| --- | --- |
| Send media, delegate work or answer a group of questions | [Tasks and agents](docs/tasks.md) |
| Follow a run by voice or redirect it while it works | [Conversation and calls](docs/tasks.md#conversation-and-calls) · [Steering](docs/tasks.md#guiding-an-active-task) |
| Edit files, recover drafts or run a standalone app | [Workspace](docs/workspace.md) |
| Try a page in an isolated browser or operate a paired Computer | [Choose a destination](docs/task-browser.md#pick-a-destination) |
| Use tabs already open in desktop Chrome | [Store setup](../local-agent/docs/chrome.md) · [Install from source](../local-agent/docs/chrome.md#install-a-development-build) · [Chat examples](../local-agent/docs/chrome.md#connect-from-a-task-message) |
| Change or deploy this client | [Source layout, tests and deployment](docs/development.md) |

The web client is part of the Framework release. Its [shared Code client](../../packages/code-preview-client) handles the API contract. The server and the paired device determine which actions are available.
