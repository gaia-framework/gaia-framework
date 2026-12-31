# Read a sample tab with GAIA Code

This desktop demo checks the Chrome extension and native bridge without a GAIA account, model, billing, server deployment or personal website. It runs the framework’s desktop sharing protocol on one temporary loopback port. The terminal stands in for a paired task. You can verify toolbar sharing, decline a chat request, approve a single read and watch the share end. The demo does not test sign-in, pairing or model output.

## Use a disposable desktop

Use a fresh Windows or macOS test account in a throwaway VM or on a test machine. Use Chrome 116 or later with a new, **signed-out, non-incognito profile** and Node.js 24 or later. Do not use your everyday OS account. Native messaging registration applies to the whole OS user, including other Chrome profiles. Keep all other profiles and personal tabs closed. Do not use administrator privileges.

Install the **GAIA Code · Connect from chat** extension under review. For a developer build, load the separately prepared extension folder through **chrome://extensions → Developer mode → Load unpacked**. Pin the extension. In **Chrome access**, choose **Copy ID**. Both sharing switches should be off. If another GAIA native host exists, stop and choose a fresh OS account. Never use `--update` for this demo.

## Start the local companion

Use the standalone demo folder containing this guide as `README.md`, `demo.mjs`, `LICENSE` and `native/`. It is separate from the Chrome extension ZIP. No dependency install or public download is needed with the supplied demo. Keep the folder in a private local directory, outside synced folders. See the developer steps below if building from source.

1. In that folder open a terminal. Replace the example letters with the **extension ID** copied from Chrome.

   ```sh
   node demo.mjs abcdefghijklmnopabcdefghijklmnop
   ```

2. Leave this terminal running. Open a second terminal in the same directory. Copy the first printed `node native/register.mjs` command ending in `--check`. It validates the temporary configuration without registering a host. Only after a successful check run the second printed command to register the test host for this OS user. Stop on any error.
3. Return to the first terminal. Open its exact `http://127.0.0.1:…/` sample URL once in the test profile. Keep the sample open for both tests. It shows a unique **GAIA Observatory** title and the fictional heading **The moon rises at 8:42 pm**. No other site is needed.

The demo generates a new 32-byte key and a temporary configuration each run. Both the bridge and the server allow only that loopback origin. There is no public listener, page control API or configurable destination. The one supported browser operation reads the page text, visible controls and a JPEG. The demo checks the expected title and heading in memory, prints only the verified sample values and discards the frame. It never sends a tab list, page contents or screenshots to an external service.

## Test toolbar sharing

1. Open the extension’s **Options**. Turn on **Toolbar sharing**. Leave **Connect from chat** off.
2. Return to the sample and click the pinned extension once. Wait for **Toolbar share connected** in the first terminal.
3. Enter `toolbar` there. Expect **Verified toolbar read** with the title and heading, followed by **Share closed**. The badge clears and the sample stays open. Entering `toolbar` again should ask you to share first.
4. Turn off **Toolbar sharing**.

## Test a chat request

1. Turn on **Connect from chat** and review Chrome’s optional permission prompt. Chrome asks for HTTPS sites and 127.0.0.1 pages. The extension matches titles locally. The demo restricts the request to its own origin. Continue only in the empty test profile. Leave **Ask before using a new site** selected.
2. Wait for **Chat listener connected**. Enter `chat` in the first terminal. This sends a fixed `@chrome "GAIA Observatory …" Read the heading.` request. Check the exact local port and sample title in Chrome’s approval window. Select **Decline** and confirm the terminal reports a declined request.
3. Enter `chat` again. Verify the same site and title and choose **Allow once**. Chrome may display its debugging notice while capturing the selected tab. Expect **Verified chat read** and **Share closed**. The debugger and sharing badge clear. No action is taken on the page.
4. Turn off **Connect from chat**. Each share ends after one read. The listener stays available until you disable it. If the listener fails to connect, confirm registration, turn the switch off and on, and wait for the connection message. Keep just one copy of the sample open.

## Finish and remove the test host

1. Turn off both switches, remove the test extension through **chrome://extensions**, and close Chrome. Enter `exit` in the first terminal. Normal shutdown and the 30-minute timeout stop the server and remove the temporary key and configuration. Closing the terminal forcibly may leave those files behind.
2. **Discard the test VM or delete the disposable OS account and its local files** to remove its registration, temporary data and profile. If you need to repeat the demo within the same disposable account, first remove only this registration by checking the exact paths below. Never remove or replace a different installation.
   - **Windows** — In Registry Editor, inspect `HKEY_CURRENT_USER\Software\Google\Chrome\NativeMessagingHosts\org.gaiaframework.code.tab`. Its default value must point to `%LOCALAPPDATA%\GAIA\Code\Tab\org.gaiaframework.code.tab.json`. Check that the manifest contains just this test extension ID and points to the matching `.cmd` launcher. Open the launcher as text and verify the exact demo folder and temporary configuration path printed at startup. If everything matches, remove only that registry subkey and the matching `.json` and `.cmd` files.
   - **macOS** — In `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`, inspect `org.gaiaframework.code.tab.json` and `org.gaiaframework.code.tab.sh` as text. Check the extension ID, launcher, demo folder and printed configuration path. If everything matches, remove only these two test files.
3. If shutdown was interrupted, remove any remaining `bridge.json` and `demo.key` from the exact temporary directory shown by the terminal. Remove the demo and developer extension folders when finished. Do not share generated configuration, temporary keys or Chrome profiles.

## Build from a framework checkout

Developers with the repository’s Yarn dependencies installed can export a standalone companion and a separate unpacked extension. From the framework root choose two new paths in an existing parent directory.

```sh
node apps/local-agent/browser/demo/build.ts ../gaia-review-demo
node apps/local-agent/browser/native/prepare.ts ../gaia-review-extension
```

The first command bundles the framework’s `DesktopShares` and chat selector with the loopback demo and compiles the native host and registration helper to standalone JavaScript. It also copies the license and this guide. Only the second folder is an unpacked extension. Keep the companion outside the extension ZIP. Neither command registers software, launches Chrome or generates a key.
