# Connect Chrome to a GAIA Code task

Use Chrome 116 or later on Windows or macOS. Install the extension in the profile where the pages are already open. A paired client, including a phone or tablet, can then use that desktop through the native bridge. Pairing by itself gives no access to Chrome.

| Choose | How control starts | Best for |
| --- | --- | --- |
| **Share this tab** | Click the extension on each tab, connect in Code, then choose **Give control** if needed. | Reviewing a group first or keeping control yourself |
| **Connect from chat** | Opt in on the desktop, then send a direct `@chrome` instruction from a paired task. The instruction hands control to the agent for that turn. | Working with one open tab without switching to Chrome |

The chat build also supports toolbar sharing. Start with the toolbar build if you do not need chat access. Both use the profile's existing sign-in state. Choose a dedicated test profile or **Private browser** in Code to keep personal browsing separate.

## Pair a client with a configured desktop

Three connections work together. The administrator authorizes a desktop for one GAIA user on a repository. Chrome launches a local helper that authenticates to that server. You pair each Code client with your GAIA account. The browser talks to the desktop helper even when you send the task from a phone or tablet.

1. On the computer running Chrome, install **GAIA Code · Connect from chat** from the deployment's **Install Chrome extension** link once it is published, or use the development instructions below. Check that the [native host is registered](#check-register-or-update) for that extension ID and Chrome user. Installing the extension by itself does not install the helper.
2. Open **Extension options → Chrome access**. Choose **Connect from chat** for direct requests or **Toolbar sharing** for tab-by-tab selection. Both start off in a new combined installation. The toolbar-only development build needs just the toolbar click. Review the disclosed page data and Chrome permission prompt.
3. In Assistant, sign in as the authorized user, open **Code** and select **Pair GAIA Code**. Enter the displayed server address and one-time code directly in the Code client. Keep **No desktop access** selected if offered. The optional **Computer** permission controls an entire desktop and is separate from Chrome tab sharing. Never paste a pairing code or desktop key into chat.
4. Start a task in the Chrome-enabled repository. With one allowed test tab open, try `@chrome "Field notes" Read the heading without changing anything.` Approve the site on the desktop when prompted. Verify that control ends when the turn finishes. A chat listener does not appear as a manually shared tab in the destination list.

Already paired on the same authorized deployment? Use that client directly. Repeat the pairing step only for a new client or when the server requires it. Keep Chrome running and the desktop awake. Neither a foreground Chrome window nor a pinned extension icon is required.

## Install a development build

There is no public Chrome Web Store listing for these builds yet. Code can show setup instructions. You must load the reviewed build in Chrome and confirm its permissions yourself. Run all commands below from the framework root.

1. For toolbar sharing only, use the existing `apps/local-agent/browser/extension` folder. For chat access, build a separate copy in a new folder under an existing parent directory.

   ```sh
   node apps/local-agent/browser/native/prepare.mjs /absolute/path/gaia-chrome-chat
   ```

2. Open `chrome://extensions` in the intended profile, enable **Developer mode**, choose **Load unpacked** and select the appropriate folder. Keep that folder in place. The preparation command never overwrites an existing folder or registers a native host.
3. Copy the extension ID. Pinning the extension is optional. The chat build opens **Chrome access** on first install. Choose **Copy ID** there or open **Details → Extension options** later. Leave both sharing switches off until the bridge and server are configured.

The chat build adds Chrome's debugger, storage and alarm permissions on installation. It requests access to all HTTPS sites and HTTP pages on `127.0.0.1` only when you enable **Connect from chat**. A toolbar-only build needs neither debugger access nor persistent site permissions.

## Website decisions

The desktop extension controls website permissions for every paired client. New setups ask before using an unapproved site. **Allow once** authorizes this request. **Allow for this site** remembers the exact origin on that Chrome profile. **Allow for all sites** also allows future tab lists without prompting, within the desktop and server policies. Manage saved sites in the extension options. A prompt for the tab directory covers titles and sites only.

A chat request opens a decision window on the desktop running Chrome, including when you started it from a phone. Check the displayed origin and tab title before authorizing access. A saved site includes the scheme, hostname and port. Subdomains are separate. With **Ask** enabled, `@chrome tabs` can prompt for the directory first and then for the selected site. Closing a decision window declines the request. A stopped turn cannot use a late decision.

Profiles that opted in to all eligible sites on version 0.4 retain that choice. Switch to **Ask** to review new sites. Remove individual origins to forget them. Turning off chat clears the website choices and requests removal of the optional Chrome site permissions. Chrome's installation prompt and site grant remain separate from GAIA's runtime controls.

## Distribution

The unpacked folder is intended for development. An approved [Chrome Web Store listing](https://developer.chrome.com/docs/webstore/publish) lets end users install the reviewed build and receive updates without enabling Developer mode. Configure `VITE_GAIA_CODE_CHROME_EXTENSION_ID` with the published ID when building the Code web client. The store package must include only the extension files, never bridge configuration, installation scripts or keys. Document the use of the debugger, host permissions, paired site data, model processing and retention in the listing and privacy notice. Review the [distribution rules](https://developer.chrome.com/docs/extensions/how-to/distribute) before release.

The store distributes the extension. The [native host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) still needs to be registered once on the computer running Chrome. A deployment can use the shared extension ID with its own bridge and backend. Users running modified extension code can load their own unpacked build and register its ID. Cloning the repository does not require a separate store listing.

See the [release guide](chrome-store/README.md) for the packaged build, reviewer materials and screenshots. Use the issued Store ID in the native client build setting `GAIA_CODE_CHROME_EXTENSION_ID` and the web setting above after the listing is available. Never substitute the local unpacked ID.

## Configure the server and desktop

Use the [task browser configuration guide](../../../docs/docs/architecture/code-task-browser.md) to configure an interactive target in the file named by `GAIA_CODE_CONFIG`. Use a new target ID when introducing a different policy so existing tasks retain their original grant. Pair an authorized user on that target. Set `agentDebug: true` on the target for agent control, including chat requests. This setting also permits debugger features.

**Plan the change before issuing pairing codes.** A device credential is bound to the entire set of targets available to its user. Even an added target changes that binding for affected users. Check paired devices, outstanding codes, drafts, scheduled work and workflows before editing the policy. If there are active connections, schedule a change and re-pair the affected clients. Never rewrite stored credential hashes. A new target protects old task records but does not preserve active device credentials. Leave unrelated users outside its `users` list and keep previous targets unchanged.

Add a unique desktop entry to the target's `browser.chrome` list. Its `owner` is the GAIA user ID in the target's `users`, not an email address or a Chrome profile ID. Use a unique host ID across the server. This example permits direct chat requests for a specific site and leaves tab discovery off.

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

Give the server and desktop separate protected copies of the same random **32-byte binary key**. Keep these files outside the checkout, extension and client bundle. Restrict access to the service identity or desktop user. On macOS the desktop key must have no group or other permission bits.

For example, in a private directory with restricted permissions, use Node.js 24 or later to generate a new key without printing it. The command fails if the file already exists.

```sh
node -e "require('node:fs').writeFileSync('work-pc.key',require('node:crypto').randomBytes(32),{mode:0o600,flag:'wx'})"
```

Use your operating system's access controls to protect both files. On Windows set the directory ACL for the intended user or service before generating or transferring the key. Transfer the second copy through your secure provisioning channel. Keep the bridge configuration and launch scripts writable only by the intended administrator or desktop user.

Create a local `bridge.json` outside the checkout. Replace the examples with the desktop's absolute key path, server endpoint, approved origins and actual extension IDs. Use escaped backslashes or forward slashes for Windows paths.

```json
{
  "host": "work-pc",
  "endpoint": "https://gaia.example.org/api/v1/code/browser-bridge",
  "keyFile": "C:/private/gaia/work-pc.key",
  "origins": ["https://example.com"],
  "extensionId": "abcdefghijklmnopabcdefghijklmnop",
  "chatExtensionId": "abcdefghijklmnopabcdefghijklmnop",
  "allowTaskRequests": true,
  "allowSelectedHttps": false
}
```

- Match `host` to the server entry's `id`. Use HTTPS. HTTP is accepted only for loopback fixtures on `127.0.0.1`.
- **Toolbar only** — use its ID for `extensionId`. Omit `chatExtensionId` and omit or disable `allowTaskRequests` on both sides.
- **Chat build only** — use its ID for both `extensionId` and `chatExtensionId`. Enable `allowTaskRequests` on both sides.
- **Adding chat alongside an existing toolbar installation** — retain the original `extensionId`, set `chatExtensionId` to the new build's ID and enable `allowTaskRequests` on both sides.
- Both the desktop and server check `origins`. Use exact protocol, hostname and port with no path or trailing slash. A matching tab title or domain never expands the allowed origins.
- **Optional discovery** — setting `allowSelectedHttps` to `true` on both sides permits any selected HTTPS origin, including toolbar shares, and enables `@chrome tabs` for chat. This is broader than an origin list. Keep `origins` as an array even if empty. HTTP loopback origins always need an explicit entry.

### Check, register or update

Check the local configuration first. This checks the inputs and key file without connecting to the server or writing a registration.

```sh
node apps/local-agent/browser/native/register.mjs /absolute/path/bridge.json --check
```

For a new installation, register the host for the current desktop user.

```sh
node apps/local-agent/browser/native/register.mjs /absolute/path/bridge.json
```

To update the allowed extension IDs on an existing installation, stop sharing, edit the same configuration file, run the check again and use the following command instead of a new installation.

```sh
node apps/local-agent/browser/native/register.mjs /absolute/path/bridge.json --update
```

The updater checks the existing launcher, Node executable, checkout, configuration path and an already registered `extensionId` before replacing the manifest. It does not rebuild the extension. For a new chat build, prepare a fresh folder, load it and verify the ID. If the ID changed, keep the existing primary ID while adding the new chat ID. Disable the old build and remove obsolete grants after switching. Avoid registering the same listener in multiple profiles.

Windows stores the launcher and manifest under `%LOCALAPPDATA%\GAIA\Code\Tab` and uses `HKCU\Software\Google\Chrome\NativeMessagingHosts\org.gaiaframework.code.tab`. On macOS the files are in `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`. A first installation refuses to overwrite an existing launcher or manifest.

## Share one or more tabs from the toolbar

1. In a normal Chrome window, open an approved site and click the extension on the tab. Use Ctrl+Shift+Y on Windows or Command+Shift+Y on Mac if Chrome assigned the shortcut.
2. Repeat for each additional tab **before connecting**. Choose up to eight fully loaded tabs in one window at the same origin. An existing group or pinned tab stays in place. Group membership alone never grants access.
3. Open **Browser** in the paired task, refresh connections and choose the desktop. The first connection fixes the selected set. Switch between these tabs in Code without bringing Chrome forward. You can minimize Chrome. Keep the desktop awake.
4. Review all selected tabs before choosing **Give control**. The agent may switch among them. An arrow on the extension badge marks the controlled tab. A temporary GAIA group can also show the selected position. Site titles and favicons stay unchanged.
5. **Take over** returns control to you. **Stop** or clicking the extension on a shared tab releases the set and removes unmodified temporary grouping. The pages stay open. To change the set, stop and select the tabs again.

## Connect from a task message

Enable **Connect from chat** in the extension options and accept Chrome's site access prompt. Keep exactly one approved desktop online for that user and target. Stop any existing task browser or Chrome share first.

Start a new task or send a direct follow-up in an idle paired task. Put the selector at the beginning of the message. **Sending it authorizes control for that turn without a separate Give control step.** Routines, queued messages, page content and model output cannot initiate this handoff.

| Example | Selection |
| --- | --- |
| `@chrome example.com Check the heading.` | One open tab matching the hostname or a subdomain. Use a bare hostname without a scheme, port or path. |
| `@chrome "Field notes" Check the mobile layout.` | One tab with that case-insensitive phrase in the title. Use double quotes. |
| `@chrome active Read the selected date.` | The active tab in the last focused normal Chrome window at lookup time. Use a title if the active tab could change. |
| `@chrome tabs Find the calendar demo and check the date.` | Share eligible titles and site origins with the model so it can choose one tab. Requires the broader HTTPS policy above. |

Direct matching happens in Chrome. If several pages match, use a more specific title. A named request does not send a list of unrelated tabs. **Only use `@chrome tabs` if it is safe to share the list.** The directory uses short-lived selection IDs and excludes URL paths, query strings and native tab IDs. Titles themselves can contain private information. The agent can select one returned tab within two minutes while its URL is unchanged. Listing alone does not attach a tab.

The chat connection ends with the turn. Use **Take over** to interrupt agent control or **Stop** to close the browser sooner. To disable future requests, turn off **Connect from chat**. This clears the local preference and removes the optional site permissions. Stop any separate toolbar share as well.

## Privacy and recovery

- Only fully loaded, non-incognito web tabs are eligible. Browser controls, OS dialogs and other tabs remain outside the shared page. A toolbar share uses video-only tab capture. A chat share uses Chrome's debugger for screenshots of the selected page. Neither captures microphone or tab audio.
- Page text, including off-screen text, controls, tab titles and screenshots sent to the model can be saved with the run. Stopping access preserves that history. Handle sign-in and sensitive actions yourself. Detection of sensitive fields cannot cover every site. Never expose a remote debugging socket or copy a profile directory.
- Navigation, a changed URL, a closed or discarded tab, a lost capture or a disconnected host can end sharing. Check the page before retrying. The bridge signs sequenced requests, verifies replies and does not replay a delivered action.
- If a connection fails, check the extension ID, native host registration, access switch, server grant, desktop clock and exact origin on both sides. The desktop has 12 seconds to respond. While a decision is open, the host sends signed heartbeats. The popup closes after 110 seconds and the server ends an unanswered request after at most two minutes. Reload the extension after a desktop configuration change, then start a fresh share.
- To retire a desktop, stop its shares, disable chat, remove its server entry, rotate its key and remove the matching extension and user registration. Verify paths before deleting only files created for this installation.

## Verify a setup

Run `node --test apps/local-agent/browser/test/*.test.mjs` from the framework root. For a live check, use an isolated profile with synthetic pages. Share two same-origin tabs and leave a third unshared. Ask the agent to edit a field on the second tab while Chrome is minimized. Check that only the second tab changed and that **Stop** ends access.

For chat, try a unique title, an ambiguous title and a disallowed site with the restricted policy. Verify that only the unique approved match connects. If discovery is enabled, request the test directory and select one tab. Disable chat, confirm Chrome removed the optional site grants and verify that a new request cannot connect.
