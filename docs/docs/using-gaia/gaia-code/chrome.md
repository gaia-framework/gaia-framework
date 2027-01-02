---
sidebar_position: 5
slug: /using-gaia/gaia-code-chrome
title: Connect Chrome
---

# Connect Chrome to a GAIA Code task

Start with [GAIA Code setup](./overview.md) to pair a client and run your first task.

Install the extension on the Windows PC or Mac where Chrome runs. A phone, tablet or second computer only needs a paired GAIA Code client.

Chrome can use your signed-in accounts. The desktop bridge can share titles, site names, page text, screenshots and controls with GAIA and the selected model. The run may retain these details. Test on a harmless page first.

| Goal | Choose |
| --- | --- |
| Ask for one existing tab by name for a single turn | **Connect from chat** |
| Select tabs yourself and decide when to give control | **Toolbar sharing** |
| Test without sharing your Chrome profile | [Workspace preview or Private browser](../../architecture/code-task-browser.md) |

Already set up? [Pair a client](#pair-a-client-with-a-configured-desktop) or [try a chat request](#connect-from-a-task-message).

## Install from the Chrome Web Store

1. In a Code task, open **Browser → Install Chrome extension**. On a phone or tablet, copy the Store link and open it on the paired desktop. You can also open [GAIA Code · Connect from chat](https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg) directly. The listing is unlisted.
2. In the desktop profile you want to use, check the publisher **Johnson Tech LLC**. Choose **Add to Chrome**, review the permissions and confirm. Leave both sharing methods off until the bridge is ready.
3. [Configure the server and desktop](#configure-the-server-and-desktop), then [register the native host](#check-register-or-update). For a single combined Store installation use `gdmfihlgaffpcdicfglppceflbikpmhg` for both `extensionId` and `chatExtensionId`. A Store update keeps the same ID.
4. [Pair the client and enable your sharing method](#pair-a-client-with-a-configured-desktop). Start with a single test page. Website decisions happen on the desktop even when you send instructions from a phone.

### Switch from an unpacked installation

Stop active shares and disable **Connect from chat** on the old build. Keep the original desktop key, host name, server policy and pairing. To run both builds during the transition, [add the Store ID to the existing registration](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/docs/chrome.md#desktop-bridge-and-key) with `allowStoreExtension`, then run the [check and update](#check-register-or-update). Enable chat on the Store version only. Verify a single approved page before retiring the development build. An unpacked ID and saved website permissions belong to that installation.

## Install a development build

Use Chrome 116 or later and Node.js 24. Run `yarn install --immutable` from a trusted Framework checkout. Use the same desktop account that runs Chrome.

### Choose one folder

For the combined build, choose a new permanent folder outside the checkout. On Windows run the following in PowerShell.

```powershell
node apps/local-agent/browser/native/prepare.ts "$env:LOCALAPPDATA\GAIA-Code-Chrome"
```

On macOS use Terminal.

```sh
node apps/local-agent/browser/native/prepare.ts "$HOME/GAIA-Code-Chrome"
```

For toolbar sharing alone, run `yarn workspace @gaia-framework/local-agent-app browser:build` and use `apps/local-agent/dist/browser/extension`. The source folders contain TypeScript. Chrome needs the compiled build.

### Load the extension in Chrome

1. Open `chrome://extensions` in your chosen profile. Enable **Developer mode**, choose **Load unpacked** and select the folder containing the generated `manifest.json`.
2. Copy the 32-letter ID Chrome assigns. For the combined build, put that ID in both extension fields below. Keep the folder in place. To update an unpacked build, rebuild and reload it in Chrome.
3. If someone else manages the desktop, ask them to check the registered extension ID before pairing. See [developer installation and upgrade instructions](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/docs/chrome.md#install-a-development-build).

## Configure the server and desktop

The Code server authorizes the repository, user and desktop. Chrome launches a local program called the native host to connect that desktop to the server. Each Code client pairs separately. You can use the Chrome bridge with a managed repository or a linked repository.

### Server policy

Use the [task browser configuration guide](../../architecture/code-task-browser.md) to set `interactive: true` on a repository in the `targets` array of the file named by `GAIA_CODE_CONFIG`. Use a new target ID when introducing a different policy so existing tasks retain their original grant. Set `agentDebug: true` on the target for agent control, including chat requests. This setting also permits debugger features. Manual viewing alone does not require it.

**Plan the change before issuing pairing codes.** A device credential is bound to the entire set of targets available to its user. Even an added target changes that binding for affected users. Check paired devices, outstanding codes, drafts, scheduled work and workflows before editing the policy. Schedule the change, then pair affected temporary clients again. For [remembered devices](./server.md#remembered-devices), sign in to Assistant and use **Verify again** to confirm the new permissions. Never rewrite stored credential hashes. Leave unrelated users outside the new target's `users` list and keep previous targets unchanged.

Add the following object to that target's `browser.chrome` array. Replace `developer-id` with a GAIA user ID from the target's `users` and set `keyFile` to the server's private key path. Use a unique host ID across the server. This example permits direct chat requests for one origin and leaves tab discovery off. The separate `browser.origins` setting applies to the private browser.

```json
{
  "id": "work-pc",
  "label": "Work Chrome",
  "owner": "developer-id",
  "keyFile": "/private/gaia/work-pc.key",
  "origins": ["https://example.com"],
  "allowTaskRequests": true,
  "allowSelectedHttps": false
}
```

### Desktop bridge and key

Give the server and desktop separate protected copies of the same random **32-byte binary key**. Keep these files outside the checkout, extension and client bundle. Restrict access to the service identity or desktop user. On macOS the desktop key must have no group or other permission bits. Reuse the provisioned key if the desktop is already configured.

For a new host only, change to a private directory with restricted permissions before generating the key. Generate it once. The command fails if the file already exists.

```sh
node -e "require('node:fs').writeFileSync('work-pc.key',require('node:crypto').randomBytes(32),{mode:0o600,flag:'wx'})"
```

Use your operating system's access controls to protect both files. On Windows set the directory ACL for the intended user or service before generating or transferring the key. Transfer the second copy through your secure provisioning channel. Keep the bridge configuration and launch scripts writable only by the intended administrator or desktop user.

Save a UTF-8 `bridge.json` file in the desktop's private directory. The following commands assume `%LOCALAPPDATA%\GAIA-Code-Bridge` on Windows or `$HOME/.gaia-code-bridge` on macOS. Keep that directory separate from the extension. Replace the example key path with the **absolute desktop path** to the copied key. JSON does not expand shell variables or `~`. Use escaped backslashes or forward slashes for Windows paths.

```json
{
  "host": "work-pc",
  "endpoint": "https://gaia.example.org/api/v1/code/browser-bridge",
  "keyFile": "C:/private/gaia/work-pc.key",
  "origins": ["https://example.com"],
  "extensionId": "gdmfihlgaffpcdicfglppceflbikpmhg",
  "chatExtensionId": "gdmfihlgaffpcdicfglppceflbikpmhg",
  "allowTaskRequests": true,
  "allowSelectedHttps": false
}
```

Match `host` to the server entry's `id`. For `endpoint`, append `/code/browser-bridge` to the server API base (normally ending in `/api/v1`). Use HTTPS without credentials, query, fragment or redirects. HTTP is accepted only on `127.0.0.1`, which must be reachable on the machine running Chrome.

The example uses the Store ID. For toolbar-only sharing use its ID in `extensionId`, omit `chatExtensionId` and turn off `allowTaskRequests` on the desktop and server. For chat, both sides must enable it.

Both sides check exact origins. To allow discovery and selection across HTTPS sites, enable `allowSelectedHttps` **on both sides**. This also permits toolbar sharing across HTTPS origins. Keep `origins` as an array. Loopback HTTP always requires an explicit entry.

### Check, register or update

Run these commands from the Framework root as the Chrome user with Node.js 24. Keep the checkout and Node installation in place. Replace the path with the actual private configuration under your home or local app data directory.

```sh
node apps/local-agent/browser/native/register.ts "/absolute/path/to/bridge.json" --check
node apps/local-agent/browser/native/register.ts "/absolute/path/to/bridge.json"
```

The first command validates local inputs offline. The second registers a new native host. To change an existing registration, stop sharing, check the new configuration, then append `--update` to the second command. See [platform paths and registration details](https://github.com/gaia-framework/gaia-framework/blob/develop/apps/local-agent/docs/chrome.md#check-register-or-update).

## Pair a client with a configured desktop

1. Verify the Code server is using the intended target. The combined backend or distributed API owner takes the `GAIA_CODE_CONFIG` path at startup and reads the file again when checking grants. Reload the extension from `chrome://extensions` after changing the desktop bridge configuration.
2. In **Details → Extension options → Chrome access**, enable the method you need. **Connect from chat** asks Chrome for access to all HTTPS sites and HTTP pages at `127.0.0.1`. Chrome requires this grant for chat even if your server allows just one site. **Toolbar sharing** works independently. The toolbar-only build needs just the toolbar click.
3. In Assistant, sign in as the authorized user, open **Code → Devices** and select **Pair GAIA Code**. Keep **No desktop access** selected if offered. The optional **Computer** permission controls an entire desktop and is separate from Chrome tab sharing. Enter the displayed **Server address** and one-time **Pairing code** directly in the Code client. Use the displayed API base here, without the bridge suffix. Never paste a pairing code or desktop key into chat.
4. Select the Chrome-enabled repository in that client. Keep Chrome running and the desktop awake. If your client already has a valid pairing for this policy, reuse it. Each new client needs its own pairing code.

For a first chat test, open only one `https://example.com/` tab in the approved profile using the sample policy. Send `@chrome example.com Read the main heading without changing anything.` in a new task. Choose **Allow once** on the desktop. Compare the answer with the page and check that control ends after the turn. **No toolbar click, pin or manual connection in the Browser pane is required for chat.**

## Website decisions

The desktop extension controls website permissions for every paired client. New setups ask before using an unapproved site. **Allow once** authorizes this request. **Allow for this site** remembers the exact origin on that Chrome profile. **Allow for all sites** also allows future tab lists without prompting, within the desktop and server policies. Manage saved sites in the extension options. A prompt for the tab directory covers titles and sites only.

When approval is needed, the decision window opens on the desktop running Chrome, including when you started the request from a phone. Check the displayed origin and tab title before authorizing access. A saved site includes the scheme, hostname and port. Subdomains are separate. With **Ask before using a new site** enabled, searching tabs can prompt for the directory first and then for the selected site. Closing a decision window declines the request. A stopped turn cannot use a late decision.

Profiles that opted in to all eligible sites on version 0.4 retain that choice. Switch to **Ask** to review new sites. Remove individual origins to forget them. Turning off chat clears the website choices and requests removal of the optional Chrome site permissions. Chrome's installation prompt and site grant remain separate from GAIA's runtime controls.

## Share one or more tabs from the toolbar

1. In a normal Chrome window, open an approved site and click the extension on the tab. Use Ctrl+Shift+Y on Windows or Command+Shift+Y on Mac if Chrome assigned the shortcut.
2. Repeat for each additional tab **before connecting**. Choose up to eight fully loaded tabs in one window at the same origin. An existing group or pinned tab stays in place. Group membership alone never grants access.
3. Open **Browser** in the paired task, refresh connections and choose the desktop. The first connection fixes the selected set. Switch between these tabs in Code without bringing Chrome forward. You can minimize Chrome. Keep the desktop awake.
4. Review all selected tabs before choosing **Give control**. Send a new instruction in the paired task. The agent may switch among the selected tabs during that turn. An arrow on the extension badge marks the controlled tab. A temporary GAIA group can also show the selected position. Site titles and favicons stay unchanged.
5. **Take over** returns control to you. **Stop** or clicking the extension on a shared tab releases the set and removes unmodified temporary grouping. The pages stay open. To change the set, stop and select the tabs again.

## Connect from a task message

Enable **Connect from chat** in the extension options and accept Chrome's site access prompt. Keep exactly one approved desktop listening for that user and target. Stop any existing task browser or Chrome share first. A chat listener does not appear as a manually shared tab in the destination list.

Start a new task or send a direct follow-up in an idle paired task. Begin the message with a request like one of the examples below. **Asking to use a tab authorizes control for that turn without a separate Give control step.** The desktop can still prompt for permission. Routines, queued messages, steering notes, page content and model output cannot initiate a handoff.

| Example | What happens |
| --- | --- |
| `Use my open YouTube tab and summarize it` | Chrome looks for one matching tab on the approved site. |
| `Use my "Field notes" tab and read the heading` | Chrome matches a case-insensitive title fragment. Use double quotes. |
| `Check my active Chrome tab` | Chrome uses the active tab in the last focused normal Chrome window at lookup time. |
| `List my open Chrome tabs` | Share eligible titles and site origins with the model. This request only lists tabs. The agent cannot select or control one. |
| `Search my open Chrome tabs for the supplies page and select it` | Share the same directory and let the model select one eligible tab. |

Direct matching happens in Chrome. A named request does not send a list of unrelated tabs. If several pages match, GAIA stops. Retry with a more specific quoted title. With **Allow for this site** saved, a future direct request for that origin needs no further website decision while access remains valid. Each turn still needs an explicit request.

The `@chrome` shortcuts still work. Follow the selector with your instructions.

- `@chrome example.com Check the heading.` matches a hostname or subdomain. Use a bare hostname without a scheme, port or path.
- `@chrome "Field notes" Check the mobile layout.` matches a title.
- `@chrome active Read the selected date.` uses the active tab.
- `@chrome tabs Find the calendar demo and check the date.` lets the model choose from the directory.

**Only list or search tabs if it is safe to share the list.** Both require the broader HTTPS policy above. The list excludes URL paths, query strings and native tab IDs. Titles themselves can contain private information. To authorize selection, give the identifying details and requested action together. The model can call `selectTab` with one returned ID. You do not need to copy an ID or click the extension. The IDs last up to two minutes and expire if the URL changes.

The chat connection ends with the turn. Use **Take over** to interrupt agent control or **Stop** to close the browser sooner. To disable future requests, turn off **Connect from chat**. If Chrome reports **Check access**, try the switch again to remove the grants or disable the extension in Chrome. Stop any separate toolbar share as well.

## Privacy and recovery

- Only fully loaded, non-incognito web tabs are eligible. Browser controls, OS dialogs and other tabs remain outside the shared page. A toolbar share uses video-only tab capture. A chat share uses Chrome's debugger for screenshots of the selected page. Neither captures microphone or tab audio.
- Page text, including off-screen text, controls, tab titles and screenshots sent to the model can be saved with the run. Stopping access preserves that history. Handle sign-in and sensitive actions yourself. Detection of sensitive fields cannot cover every site. Never expose a remote debugging socket or copy a profile directory.
- The development build declines links marked for download, submission of forms containing a file input, and recognizable English controls such as **Place order**, **Pay now** and **Delete account**. Stop sharing and finish those steps directly in Chrome. Custom controls, scripts and other languages can behave differently. There is no file-transfer grant or universal transaction detector. Do not delegate a page where an unexpected action would be unacceptable.
- Navigation, a changed URL, a closed or discarded tab, a lost capture or a disconnected host can end sharing. Check the page before retrying. The bridge signs sequenced requests, verifies replies and does not replay a delivered action.
- To retire a desktop, stop its shares, disable chat, remove its server entry, rotate its key and remove the matching extension and user registration. Verify paths before deleting only files created for this installation.

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| No **Connect from chat** switch | Check the extension name. Prepare the combined build, load its folder and register the ID shown by Chrome. The toolbar-only folder cannot enable chat. |
| Toolbar click opens setup or shows `!` | Enable **Toolbar sharing** in the combined build. Choose a fully loaded approved page. Stop an existing share before switching sites, windows or selected sets. |
| The desktop is missing in **Browser** | For chat, send the direct request in the task. For manual sharing, first click the extension on a tab and look for the `ON` badge, then refresh destinations. Confirm the paired user and repository. |
| **Enable Connect from chat on one approved Chrome desktop** | Check the extension switch and Chrome site grants. Keep one approved listener active. Check both `allowTaskRequests` flags, the target's `interactive` and `agentDebug` settings and the Chrome entry's `owner`. |
| Bridge check passes but Chrome cannot connect | Verify the registered launcher paths, Chrome ID, accessible API endpoint and matching key copies. The desktop and server clocks must agree within 30 seconds. Reload the extension after correcting the configuration. |
| Registration already exists | Do not overwrite an unfamiliar installation. For this installation, verify the paths and use [the update procedure](#check-register-or-update) to add a new ID. |
| No match, multiple matches or discovery disabled | Check the exact allowed origin on both sides, profile and page title. Use a unique quoted title. Listing or searching tabs requires both `allowSelectedHttps` flags. |
| The page did not scroll | The page may already fit or be at its edge. Scroll over the intended panel or in the other direction. |
| Unsupported control or a page stops sharing | Select a standard page control. Text entry supports plain text and search inputs and text areas. A visible password, file, payment or one-time code field can stop sharing. Handle sensitive steps yourself in Chrome. |
| Approval timed out | Look for the popup on the desktop running Chrome. The bridge must respond within 12 seconds and sends heartbeats while waiting. The popup closes after 110 seconds. The server ends the request within two minutes. Check the page before sending a fresh instruction. |
