# Connect Chrome to a task browser

The optional bridge runs alongside the Local Agent. A repository pairing alone gives no access to a desktop browser. The desktop user starts sharing from a specific tab and the paired client must separately approve any agent control.

## Desktop setup

Use Chrome 116 or later on Windows or macOS. For development, open `chrome://extensions`, enable developer mode, choose **Load unpacked** and select `apps/local-agent/browser/extension`. Copy the displayed extension ID. Install only reviewed builds. A signed distribution should pin a stable extension ID.

Use the profile where the site is already open, or a dedicated Chrome profile. To avoid profile data on an external site, choose **Private browser** in GAIA Code instead. Never expose a remote debugging socket or copy profile directories.

Configure a unique host entry in the target's `browser.chrome` list, as described in `docs/docs/architecture/code-task-browser.md`. Give the Code server and desktop separate protected copies of the same random 32-byte binary key. Keep keys outside source control and away from browser content. Limit read access to the relevant service identity and desktop user. On macOS the bridge installer requires no group or other permission bits.

Create the following local JSON file outside the repository. Replace every example value, including the absolute key path, the origin list and extension ID. The host value matches the server entry's ID.

```json
{
  "host": "work-pc",
  "endpoint": "https://gaia.example.org/api/v1/code/browser-bridge",
  "keyFile": "/private/gaia/work-pc.key",
  "origins": ["https://example.com"],
  "extensionId": "abcdefghijklmnopabcdefghijklmnop"
}
```

Use HTTPS. Plain HTTP is accepted for a loopback fixture at `127.0.0.1`. Match each protocol, host and port exactly. No path or trailing slash belongs in a configured origin.

From the framework root run the check with the correct local path and install for the current desktop user.

```sh
node apps/local-agent/browser/native/register.mjs /absolute/path/bridge.json --check
node apps/local-agent/browser/native/register.mjs /absolute/path/bridge.json
```

Registration writes a launcher and a native messaging manifest with one allowed extension origin. Keep the absolute Node executable and checkout location stable. Windows uses the current user's Chrome NativeMessagingHosts key for `org.gaiaframework.code.tab` and files under `%LOCALAPPDATA%\GAIA\Code\Tab`. macOS uses `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`. The installer refuses to overwrite an existing launcher or manifest.

## Share and control

1. Use a normal window on an approved site. Click **GAIA Code · Share this tab** or use Ctrl+Shift+Y on Windows or Command+Shift+Y on Mac if Chrome assigned that shortcut.
2. Before opening the connection in Code, repeat on other tabs in that window at the same origin. Up to eight explicitly chosen tabs share one connection. Each receives its own opaque selection ID and video-only stream. An existing group or pinned tab stays where it is. Group membership alone never grants access.
3. Open **Browser** in the paired task, refresh destinations and select the desktop. The first connection fixes the list of tabs. Switching within GAIA changes its capture and input target without focusing Chrome. You can keep another tab active or minimize Chrome. Keep the desktop awake.
4. Choose **Give control** only if all the selected pages can be sent to the model. Send the coding agent an instruction. The temporary group switches to an arrow label and identifies the selected position during handoff. The extension badge identifies the controlled tab. Chrome retains its own capture indicator. GAIA never rewrites a site's favicon or document title.
5. Use **Take over** to retain the connection and regain control. Use **Stop** or invoke the extension again on a shared tab to release the entire set. Chrome keeps the pages open. Unmodified temporary grouping is removed. To change the set, stop first and explicitly select the new tabs.

## Scope and recovery

The extension operates on the selected top-level documents in an isolated script world. It exposes supported actions and a video frame, without microphone or tab audio. It cannot control browser chrome, OS dialogs or arbitrary other tabs. The connected browser uses the site's normal network and sign-in state. Do not share confidential pages. Visible sensitive fields are a reason to stop sharing, and no automatic detection covers every site. Navigation, a replaced or closed shared document, a lost capture or a broken native connection ends the share. Authenticate or perform sensitive actions yourself and share a safe page again.

The local process signs each request and verifies responses with a per-host key. The backend checks freshness, sequence, task, owner and allowed origin. It offers each command once. After a disconnect, inspect the page before retrying. Revoke a connection by stopping the share, removing its configured grant, rotating its key and uninstalling the extension and its matching user registration. Inspect paths before removing only files created by this installer.

Run `node --test apps/local-agent/browser/test/*.test.mjs` for gesture, document, group, cleanup and frame tests. In an isolated Chrome profile, share two synthetic tabs. Open a third without sharing it, ask the model to change a field on the second, check that the first and third are unchanged, then stop. Repeat minimized and verify that no transfer occurs after Stop.
