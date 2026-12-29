# Connect Chrome to a GAIA Code task

Install the extension on the Windows PC or Mac where Chrome runs. A phone, tablet or second computer only needs a paired GAIA Code client.

| Goal | Setup |
| --- | --- |
| Use the released extension with automatic updates | [Install from the Chrome Web Store](#install-from-the-chrome-web-store) |
| Run the extension directly from a Framework checkout | [Prepare and load the combined build](#install-a-development-build) |
| Share individual tabs without enabling chat discovery | [Load the toolbar-only folder](#choose-one-folder) or enable only **Toolbar sharing** in the combined build |
| Test a project or approved website without installing anything in Chrome | [Workspace preview or Private browser](../../code-frontend/docs/task-browser.md#pick-a-destination). These destinations have no access to your signed-in Chrome profile. |

Already have the extension and bridge? [Enable access and pair the client](#pair-a-client-with-a-configured-desktop), then [choose a tab in chat](#connect-from-a-task-message) or [share tabs manually](#share-one-or-more-tabs-from-the-toolbar).

| Choose | How control starts | Best for |
| --- | --- | --- |
| **Share this tab** | Click the extension on each tab, connect in Code, then choose **Give control** if needed. | Reviewing a group first or keeping control yourself |
| **Connect from chat** | Opt in on the desktop, then ask for a tab in a paired task using plain English or `@chrome`. Control lasts one turn. | Working with one open tab without switching to Chrome |

The chat build also supports toolbar sharing. Start with the toolbar build if you do not need chat access. Both use the profile's existing sign-in state. Choose a dedicated test profile or **Private browser** in Code to keep personal browsing separate.

## Install from the Chrome Web Store

1. In a Code task, open **Browser → Install Chrome extension**. On a phone or tablet, copy the Store link and open it on the paired desktop. You can also open [GAIA Code · Connect from chat](https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg) directly. The listing is unlisted.
2. In the desktop profile you want to use, check the publisher **Johnson Tech LLC**. Choose **Add to Chrome**, review the permissions and confirm. Leave both sharing methods off until the bridge is ready.
3. [Configure the server and desktop](#configure-the-server-and-desktop), then [register the native host](#check-register-or-update). For a single combined Store installation use `gdmfihlgaffpcdicfglppceflbikpmhg` for both `extensionId` and `chatExtensionId`. A Store update keeps the same ID.
4. [Pair the client and enable your sharing method](#pair-a-client-with-a-configured-desktop). Start with a single test page. Website decisions happen on the desktop even when you send instructions from a phone.

### Switch from an unpacked installation

Stop active shares and disable **Connect from chat** on the old build. Keep the original desktop key, host name, server policy and pairing. To run both builds during the transition, [add the Store ID to the existing registration](#desktop-bridge-and-key) with `allowStoreExtension`, then run the [check and update](#check-register-or-update). Enable chat on the Store version only. Verify a single approved page before retiring the development build. An unpacked ID and saved website permissions belong to that installation.

## Install a development build

Use Chrome 116 or later, [Node.js 24](../../../CONTRIBUTING.md) and a trusted GAIA Framework checkout. Run the commands from the framework root on the desktop, as the same operating system user who runs Chrome. Keep the checkout and Node executable in place. Chrome launches the native helper from those paths.

For a **source build**, run `yarn install --immutable` once on the build machine. The build compiles TypeScript into standard JavaScript. Chrome reads only the generated folder. A Store installation needs no build tools.

### Choose one folder

**For chat and optional toolbar sharing**, prepare a new folder outside the checkout. The script uses the same files as a Store package built **from that checkout**. Later development fixes can share a version number with an earlier [submitted build](chrome-store/README.md#reproduce-the-upload). Record the Git revision when testing. Preparation refuses to overwrite a folder and leaves registration to you.

On Windows, use PowerShell.

```powershell
node apps/local-agent/browser/native/prepare.ts "$env:LOCALAPPDATA\GAIA-Code-Chrome"
```

On macOS, use Terminal.

```sh
node apps/local-agent/browser/native/prepare.ts "$HOME/GAIA-Code-Chrome"
```

**For toolbar sharing only**, run the following command, then load `apps/local-agent/dist/browser/extension`. Keep the build directory in place while using this development install. To pick up changes, rerun the command and click **Reload** in Chrome.

```sh
yarn workspace @gaia-framework/local-agent-app browser:build
```

The [source directory](../browser/extension) contains TypeScript and cannot be loaded directly. This build has no chat switch, debugger access or persistent site permissions.

### Load the extension in Chrome

1. In the profile with the pages you want to share, open `chrome://extensions`, enable **Developer mode** and choose **Load unpacked**. Select the folder containing `manifest.json` from the previous step. Keep the folder in place. The `browser/chat` folder contains only part of the extension. The [reviewer demo](chrome-store/demo.md) runs a separate sample.
2. Confirm the name **GAIA Code · Connect from chat** or **GAIA Code · Share this tab**. The combined build adds debugger, storage and alarm permissions. Its **Chrome access** page opens on first installation. Leave both switches off for now.
3. Copy the 32-letter ID shown by Chrome. The combined build also offers **Copy ID** under **Details → Extension options**. Use this installation's ID in `bridge.json`. To show developer setup in a custom client, set its [build setting](#distribution) to `unpacked`.
4. [Configure the server and desktop](#configure-the-server-and-desktop), then [register the native host](#check-register-or-update). If an administrator already provisioned the bridge, check that it allows this exact ID before [enabling access](#pair-a-client-with-a-configured-desktop). Installing an extension alone does not register a host.

## Configure the server and desktop

The Code server authorizes the repository, user and desktop. Chrome launches a local program called the native host to connect that desktop to the server. Each Code client pairs separately. You can use the Chrome bridge with a managed repository or a linked repository.

### Server policy

Use the [task browser configuration guide](../../../docs/docs/architecture/code-task-browser.md) to set `interactive: true` on a repository in the `targets` array of the file named by `GAIA_CODE_CONFIG`. Use a new target ID when introducing a different policy so existing tasks retain their original grant. Set `agentDebug: true` on the target for agent control, including chat requests. This setting also permits debugger features. Manual viewing alone does not require it.

**Plan the change before issuing pairing codes.** A device credential is bound to the entire set of targets available to its user. Even an added target changes that binding for affected users. Check paired devices, outstanding codes, drafts, scheduled work and workflows before editing the policy. If there are active connections, schedule a change and re-pair the affected clients. Never rewrite stored credential hashes. A new target protects old task records but does not preserve active device credentials. Leave unrelated users outside its `users` list and keep previous targets unchanged.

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
  "extensionId": "abcdefghijklmnopabcdefghijklmnop",
  "chatExtensionId": "abcdefghijklmnopabcdefghijklmnop",
  "allowTaskRequests": true,
  "allowSelectedHttps": false
}
```

- Match `host` to the server entry's `id`. For `endpoint`, append `/code/browser-bridge` to the server API base (normally ending in `/api/v1`). Use HTTPS without credentials, query, fragment or redirects. HTTP is accepted only on `127.0.0.1`, which must be reachable on the machine running Chrome.
- **Toolbar only** — use its ID for `extensionId`. Omit `chatExtensionId` and omit or disable `allowTaskRequests` on both sides.
- **One combined build** — replace both sample IDs with the same ID from Chrome. Enable `allowTaskRequests` on both sides for chat. This setup can also share manually.
- **Adding chat alongside an existing toolbar installation** — retain the original `extensionId`, set `chatExtensionId` to the new build's ID and enable `allowTaskRequests` on both sides.
- **Keeping both development builds while testing the Store release** — leave both IDs in place and add `"allowStoreExtension": true` to the desktop configuration. Run the registration check and update below. This adds only the published GAIA extension ID. It inherits the existing desktop and server site restrictions. Chat still requires `allowTaskRequests` on both sides. Run **Connect from chat** in only one profile or build at a time for the same desktop. Toolbar sharing works independently.
- Both the desktop and server check `origins`. Use exact protocol, hostname and port with no path or trailing slash. A matching tab title or domain never expands the allowed origins.
- **Optional discovery** — setting `allowSelectedHttps` to `true` on both sides permits any selected HTTPS origin, including toolbar shares, and enables listing and searching tabs in chat. This is broader than an origin list. Keep `origins` as an array even if empty. HTTP loopback origins always need an explicit entry.

### Check, register or update

Keep the JSON configuration under the desktop user's home directory or local app data. For an existing installation outside those locations, set `GAIA_CODE_BRIDGE_CONFIG_ROOT` to the dedicated parent directory in the desktop environment before registration. Restart Chrome so the native host inherits the same setting. Keep permanent installations out of temporary directories used by tests.

Return to the framework root. Check the local configuration first, using the actual `bridge.json` location. A successful check prints `Bridge configuration checked. No changes made.` It validates the inputs and desktop key file without contacting the server or inspecting an existing registration.

On Windows, use PowerShell.

```powershell
$bridge = "$env:LOCALAPPDATA\GAIA-Code-Bridge\bridge.json"
node apps/local-agent/browser/native/register.ts "$bridge" --check
```

On macOS, use Terminal.

```sh
bridge="$HOME/.gaia-code-bridge/bridge.json"
node apps/local-agent/browser/native/register.ts "$bridge" --check
```

For a **first installation**, run this once in the same terminal on either platform. Chrome starts the helper automatically when it needs it.

```sh
node apps/local-agent/browser/native/register.ts "$bridge"
```

For an **existing installation**, stop sharing before you update. If the launcher still points to `native/host.mjs` from an earlier checkout, run this one-time upgrade after pulling the new source and before trying to connect. Use the same Node.js 24 executable, checkout, desktop account and configuration file as the original registration. No pairing code, replacement key or extension reinstall is needed.

Use the same command to update the allowed extension IDs after editing the configuration. Run the check above first.

```sh
node apps/local-agent/browser/native/register.ts "$bridge" --update
```

The updater accepts only a matching launcher and manifest with an already registered `extensionId`. It switches the old host command to `native/host.ts` and refreshes the manifest. If it reports a different installation, verify the original paths and extension ID. Keep the existing registration intact until you identify the mismatch. The standalone reviewer demo uses its own generated host.

Updating the launcher does not rebuild the extension. The combined build reads only the files copied during preparation. To update it, prepare a new folder and replace the contents of the original unpacked folder with those generated files before choosing **Reload** in Chrome. Keep the same path to retain its unpacked ID.

To revoke the extra Store registration, stop its shares, turn off both switches in its **Chrome access** page, remove `allowStoreExtension` and repeat the check and update. The Store build keeps access if you explicitly set either active extension ID to its ID. Review both fields when retiring a build.

To test a newer combined build, prepare a fresh folder, load it and verify the ID. If the ID changed, keep the existing primary ID while adding the new `chatExtensionId`. Disable the old listener, update the registration and enable the new build. To retire the old ID after switching, set both fields to the newly registered ID and repeat the check and update. Keep a separate toolbar ID if you still use that installation. Avoid running the same listener in multiple profiles.

Windows stores the launcher and manifest under `%LOCALAPPDATA%\GAIA\Code\Tab` and uses `HKCU\Software\Google\Chrome\NativeMessagingHosts\org.gaiaframework.code.tab`. On macOS the files are in `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`. A first installation refuses to overwrite an existing launcher or manifest.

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

## Verify a setup

With the repository's Yarn dependencies and Chrome for Testing installed, run `yarn workspace @gaia-framework/local-agent-app browser:check` from the framework root. For a live check, use an isolated profile with synthetic pages. Share two same-origin tabs and leave a third unshared. Ask the agent to edit a field on the second tab while Chrome is minimized. Check that only the second tab changed and that **Stop** ends access.

For chat, try a unique title, an ambiguous title and a disallowed site with the restricted policy. Verify that only the unique approved match connects. If discovery is enabled, request the test directory and select one tab. Disable chat, confirm Chrome removed the optional site grants and verify that a new request cannot connect.

## Distribution

GAIA Code clients offer the official Chrome Web Store listing by default. Install the reviewed extension in desktop Chrome to receive updates without enabling Developer mode. Client builds can override the installation link using `VITE_GAIA_CODE_CHROME_EXTENSION_ID` on the web or `GAIA_CODE_CHROME_EXTENSION_ID` for native clients.

| Build setting | Client behavior |
| --- | --- |
| Omitted | Use the official listing for `gdmfihlgaffpcdicfglppceflbikpmhg`. |
| `unpacked` | Show developer setup for a local checkout. |
| Another published ID | Link to that Store item. Use the 32 lowercase letters from `a` through `p` in the item's ID. |
| Malformed ID | Show developer setup. |

Use an unpacked installation's ID only for the local bridge. Keep configuration, installation scripts and keys out of the Store package. Document the use of the debugger, host permissions, paired site data, model processing and retention in the listing and privacy notice. Review the [distribution rules](https://developer.chrome.com/docs/extensions/how-to/distribute) before release.

The store distributes the extension. The [native host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) still needs to be registered once on the computer running Chrome. A deployment can use the shared extension ID with its own bridge and backend. Users running modified extension code can load their own unpacked build and register its ID. Cloning the repository does not require a separate store listing.

See the [release guide](chrome-store/README.md) for the packaged build, reviewer materials and screenshots.
