# GAIA Code task browser

The task browser lets a paired Code client operate a page and hand it to the coding agent for a turn. A developer can inspect a saved project, reproduce a problem on an approved site, or share specific Chrome tabs. A paired Computer offers manual desktop control only.

The browser runs at the destination. Code sends bounded input and receives a JPEG frame, supported actions and controller state. The client does not load the site's scripts into its own origin. **Run app** still has its own standalone preview and terminal lifecycle.

## Configure a target

The backend reads Code settings from the JSON file named by `GAIA_CODE_CONFIG` on the combined host or distributed API owner. Code must already be enabled. Merge the following example fields into a **new** repository entry in `targets`. Keep the repository's required ID, name, branch, source or local binding, and test configuration. Omit any destination you do not intend to offer.

```json
{
  "users": ["developer-id"],
  "interactive": true,
  "shell": true,
  "agentDebug": true,
  "browser": {
    "workspace": true,
    "origins": ["https://example.com"],
    "workers": false,
    "chrome": [
      {
        "id": "work-pc",
        "label": "Work Chrome",
        "owner": "developer-id",
        "keyFile": "/private/gaia/work-pc.key",
        "origins": ["https://example.com"]
      }
    ],
    "computers": ["development-vm"]
  }
}
```

The target grant participates in both device authorization and the task's repository policy digest. Changing it can require pairing again and can make existing tasks unavailable under the new policy. Use a separate target ID to introduce a new policy while keeping old tasks accessible.

- `interactive` and a `browser` object enable discovery on the task. Routines cannot open a browser. Omit `browser` to leave this feature off.
- `shell` permits shell access and is required for **Workspace preview**. Keep it off for targets that need only external destinations.
- `agentDebug` permits **Give control** for workspace, private and Chrome destinations and can also enable debugger access. Leave it off for manual browsing. A manual handoff requires confirmation in the client. A direct Chrome request has its own one-turn permission flow.
- `workers` opts into isolated worker browsers. The parent must already have control. This flag alone does not enable subagents.

In a distributed deployment the API owner holds live sessions. The runs worker registers the browser tool alongside the existing Code tools when `GAIA_CODE_WORKER_PORT` is set. Keep the private worker channel and its deployment-specific certificates in `GAIA_CODE_WORKER_TLS_DIR` configured on the owner and worker. Browser state is local to the active owner.

### Workspace preview

Set `browser.workspace` and `shell` to true. For managed repositories, configure `GAIA_CODE_DEBUG_WEB_IMAGE` with the reviewed web adapter image pinned by SHA-256 digest. For linked repositories the local agent must support the browser debugger. The target starts a separate interactive debug session using the saved review snapshot. It leaves the developer's terminal and debugger sessions intact.

Starting a snapshot requires `state: "review"` and a review on the task. The default entry is `index.html`. Use a relative path supported by the Chromium adapter, such as `src/App.tsx`. Unsaved editor changes are excluded. Stop and reopen the destination to use a newer revision. Project networking follows the browser adapter's configured service routes.

### Private browser

Provide Puppeteer and a compatible Chromium installation on the Code host. List canonical public HTTPS origins in `browser.origins`, with no path, trailing slash, wildcard or credentials. Include every origin needed for approved assets and redirects. A path belongs in the URL supplied when opening or navigating.

Each session uses a fresh Chromium context. Its pages can share site data within that context. The egress proxy checks resolved public addresses and honors `tools.puppeteer.blockedCidrs`. Downloads are denied, popups are closed and dialogs are dismissed. Stopping destroys the context. Actions already submitted to a website can persist.

### Connected Chrome

Configure a unique host ID, a permitted owner from the target's `users`, the host's own origin list and a protected file containing a random **32-byte binary key**. Give the native bridge a separate protected copy. Keep keys outside the checkout, extension and client bundle.

Choose how to install the extension in the desktop profile that owns the tabs.

- [Chrome Web Store](https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg) distributes the combined extension. Register the published ID with the native host. Mobile clients can copy the link for use on the desktop.
- [Local development](https://github.com/gaia-framework/gaia-framework/blob/345b2f1e31d0118badf87c8b9be9677bcbbbe876/apps/local-agent/docs/chrome.md#install-a-development-build) supports a combined build prepared from source and a smaller toolbar-only build. Use the extension ID assigned to that folder by Chrome.
- [Switching installations](https://github.com/gaia-framework/gaia-framework/blob/345b2f1e31d0118badf87c8b9be9677bcbbbe876/apps/local-agent/docs/chrome.md#switch-from-an-unpacked-installation) can reuse the existing server configuration and desktop key. Keep only one chat listener active per desktop.

With toolbar sharing the user selects each tab separately, in one Chrome window at the same approved origin. A group or pinned tab does not grant access to its neighbors. Up to eight tabs can be selected before Code opens the share. The first capture fixes their opaque IDs and order. With multiple tabs the driver advertises `selectTab`. It cannot create or close Chrome tabs. A changed set requires a new share.

The desktop bridge polls `POST /code/browser-bridge` with signed, sequenced messages. The host verifies the owner, origin, freshness and session identity. Each input is offered once. A share binds to one task. Switching desktop tabs or minimizing Chrome leaves the approved tabs shared. Use **Stop** in Code or stop sharing in the extension to end access to the whole set. The underlying tabs and their signed-in state remain on the desktop.

#### Optional connection from chat

The **Connect from chat** build includes the same toolbar controls. It starts with chat access off. Follow the [desktop setup guide](https://github.com/gaia-framework/gaia-framework/blob/345b2f1e31d0118badf87c8b9be9677bcbbbe876/apps/local-agent/docs/chrome.md) to prepare the extension and register its ID. This build uses Chrome's debugger permission to capture only the selected viewport. It keeps that tab rendering while it is hidden, detaches at the end of the turn and does not forward screencast events to the server.

Set `allowTaskRequests: true` on the target's individual Chrome entry and on the native host. The target also requires `interactive` and `agentDebug`. Both policies must approve the requested origin. Setting `allowSelectedHttps: true` on both sides permits all eligible HTTPS sites and enables directory requests. Plain HTTP is limited to explicitly listed loopback origins. Keep the narrower origin list on shared hosts.

A direct message in a paired Code task can request an open Chrome tab in plain English or use the `@chrome` shortcut. The backend recognizes a request at the beginning of the message. The desktop matches a site or quoted title locally. An ambiguous match stops the handoff. A request for one named tab never expands into a directory search.

| Direct request | Information exposed to the task |
| --- | --- |
| `Use my open YouTube tab and summarize it` | One eligible tab matching the site. |
| `Use my "Field notes" tab and read the heading` | One open tab with that title fragment. |
| `Check my active Chrome tab` | The active tab in the last focused normal Chrome window. |
| `List my open Chrome tabs` | Eligible titles and origins only. This request cannot select or control a tab. |
| `Search my open Chrome tabs for the supplies page and select it` | Eligible titles and origins. The agent can select a single tab using a temporary opaque identifier. |

The existing `@chrome youtube.com`, `@chrome "Field notes"`, `@chrome active` and `@chrome tabs` selectors still accept instructions. See [chat examples](https://github.com/gaia-framework/gaia-framework/blob/345b2f1e31d0118badf87c8b9be9677bcbbbe876/apps/local-agent/docs/chrome.md#connect-from-a-task-message) for the one-turn scope and directory requirements.

The extension applies its local permission policy to the intersection of the desktop and backend grants. An approval can cover one request, an exact origin or all eligible sites. The directory is a separate disclosure. A waiting popup sends an immediate pending message. Signed polls keep the same lookup alive for up to two minutes. A decision needs a current acknowledgement before attachment, and the extension checks the selected tab and URL again. Stop, dismissal or timeout cancels the offer. The host ignores late responses.

The request must come directly from a paired user in a new task or direct turn. A queued message, steering note, routine, page or tool output cannot initiate a connection. The authenticated listener advertises availability without supplying browsing history. List identifiers are valid for at most two minutes and stop working if the page URL changes. The server checks the requesting actor, device and active task. Treat tab titles, page text and screenshots as untrusted. The model can see returned observations and they can be retained with the run.

A desktop can serve one active share. If the previous bridge is still closing, the native host retries only the initial signed registration after a confirmed HTTP 409. It never replays input, or retries a request whose delivery is uncertain. Stop, revoked permissions, browser navigation, or a completed model turn releases the chat connection. A manual toolbar share follows its own lifecycle.

### Paired Computer

Set `interactive: true` on the repository target and list permitted Computer IDs in its `browser.computers` array. GAIA ignores Computer IDs on noninteractive targets. When no target grants access, the capabilities response can omit `pairingComputers`.

A verified human Assistant session can select an eligible `pairingComputers` entry and include its `computerId` in `POST /code/pairings`. Redeeming the code through `POST /code/exchange` binds that optional grant to one device. An ordinary Code pairing cannot claim a desktop.

Discovery requires a running GUI workspace owned by that user on the selected Computer, an active parent run and a current generation. A view already controlled by another human is unavailable. Opening claims a human view through the GUI service. Each input checks the controller and revision. Closing waits for any outstanding input receipt and requests control back for the original run. The grant expires with the original Assistant access and the browser starts handing back control 15 seconds early. Pair again to renew this access.

See [Computer management](./computers-management.md) and [the private GUI adapter](./workspace-private-gui-adapter.md) for deployment prerequisites.

## Request and control flow

Paths below are relative to the configured API base, normally `/api/v1`. The API uses the paired Code bearer token. `GET /code/capabilities` advertises `browserSessions` when at least one interactive grant has a browser configuration. Discovery for the selected task determines actual availability.

Send JSON to `POST /code/sessions/{taskId}/browser`. The route sets `Cache-Control: no-store`. `registerCode.ts` validates the pairing, current authorization and repository policy. Opening a browser and releasing control also apply the configured recent-login check.

| Operation | Request fields in addition to `op` | Result |
| --- | --- | --- |
| `list` | None | Available `targets` and the current device's optional `session` |
| `open` | `targetId`, optional `width` and `height`, plus `address` for a project entry or approved site | A new session under human control |
| `read` | `id` | Current frame, controller, version, actions, tabs and events |
| `release`, `takeover` | `id`, `version` | Updated controller and version |
| Page and tab actions | `id`, `version` and operation arguments | Updated session |
| `close` | `id` | `{"closed":true}` |

For example, send the following body after discovery returns the `private` target with the matching origin.

```json
{
  "op": "open",
  "targetId": "private",
  "address": "https://example.com/",
  "width": 1024,
  "height": 720
}
```

Use only operations in the current `actions` array. Click and scroll use integer `x` and `y` coordinates in the returned frame. Scroll accepts `deltaY` and optional `deltaX`. Navigation uses `address`, tab selection and closure use `tabId`, and typing uses `text` or a supported `key`. Back, forward, reload and resize depend on the destination. The session ID differs from the task ID. Another paired device cannot take over the same task's session.

The host serializes requests and checks authorization before and after driver operations. A controller change, manual navigation or changed active tab can invalidate a pending action. Discard old input, re-read the frame and require a fresh decision. **Take over** reclaims the view for the user. It cannot undo an operation that already reached the destination.

## Model access and retention

After **Give control**, send a new instruction from that paired device. The lead receives `gaiaCodeBrowser` on the eligible turn. An existing run does not gain access retroactively. Side chats, review-only work and routines cannot use the shared browser. Normal tool policies still apply.

The durable `code_browser` tool starts with `read`. It returns a structured observation and available actions. The lead can request `screenshot` when the selected model advertises `image` in `mediaInputs`. This requires enabled object storage (`BLOB_STORAGE_ENABLED=true`) with a configured storage backend. For example, Google and Vertex receive the JPEG as a native function response part at request time. Treat page content as untrusted. Keep sign-in, credentials, purchases and other sensitive decisions under human control.

With `browser.workers` enabled on a managed workspace or private destination, an authorized subagent can open its own disposable session at the lead's entry or address. Workers use structured observations. They do not receive the lead's cookies, screenshots or connected desktop. Takeover and turn completion close worker sessions. At the end of the turn the lead returns control while the user's browser can stay open.

Live frames, controller state, recent browser events, Computer offers and Chrome shares are held in memory. A restart or owner change requires rediscovery and possibly a new pairing or share. `browserActivity` on the task snapshot is a device-scoped summary. Agent progress labels can persist in task history. Page observations and screenshots sent to a model can also be saved with its run. **Stop** ends access without deleting that history.

### Reviewing a workspace screenshot

When the lead requests a screenshot of a **Workspace preview**, the paired task's `debugEvidence` can include one **Workspace preview** image alongside the debugger's **before** and **after** captures. The preview uses the revision opened in the browser, which can predate later edits. A newer capture replaces the previous preview. Closing the browser leaves the image available for review. The next prompt clears this evidence.

Only an explicit model screenshot with a known workspace revision and a JPEG under 500,000 base64 characters qualifies. Watching a live frame or reading the page adds no image. Chrome, private sites, Computers and worker views do not populate this field. This restriction applies to the review view. The run itself can still contain the material shared with the model.

## Limits and recovery

| Resource | Limit |
| --- | --- |
| Sessions | One user browser per task, 12 open or opening sessions per hub including workers |
| Workspace startup | After staging the guest, allow 60 seconds for adapter initialization and browser launch. Remote status reads back off to one per second. No duplicate launch is submitted. |
| Inactivity | 30 minutes without a successful operation. Frame reads count. Background authorization checks do not. |
| Input | Eight pending operations per session, 1,024 printable text units per packet, scroll deltas from −1,200 to 1,200 |
| Resizable view | 160–4,096 pixels per dimension, scaled down above 8,388,608 pixels |
| Private browser | Eight tabs, 512 proxy connections and 128 MiB of transfer per renewable five-minute interval |
| Activity | Most recent 40 browser labels per session |

On an uncertain result, pause input and rediscover with `list`. Never automatically repeat a click, key, text submission or navigation. A 409 means the page, session or controller may have changed. A 410 means the view ended. Check the destination before reopening. A 401 or 403 requires checking authentication and grants. A 429 indicates capacity or pending input. For 502 or 503 check the approved website, runtime and network policy. Signing out or revoking a device closes its browsers.

## Test the browser integration

From `packages/backend-core` with workspace dependencies installed, run the focused host tests.

```sh
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config --exit -t 15000 test/unit/code/browser/SharedBrowser.test.ts test/unit/code/browser/DesktopShares.test.ts test/unit/code/browser/Computers.test.ts
```

The fixtures cover stale input and handoffs, sibling isolation, revoked access, desktop delivery and human GUI control. The provider tests in `src/core/infrastructure/ai/llm/providers/google/tools/GoogleBrowserScreenshots.test.ts` check request serialization and approval recovery with a simulated transport. Use a disposable site and account for live verification. Confirm a distinct visual detail, switch between two selected tabs, leave a third unshared, take control during a turn and verify that stopping removes access.
