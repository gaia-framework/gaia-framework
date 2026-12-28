# GAIA Code · Connect from chat

Share a Chrome tab with a paired GAIA Code task. Requires a separately installed desktop bridge on Windows or macOS. Open **Chrome access** to choose toolbar sharing or direct chat requests. Both start off. Read the [privacy notice](privacy.md) before sharing.

[Install and pair the desktop bridge](../chrome.md) · [Contact Johnson Tech LLC](mailto:contact@johnsontech.co) · [Test with a local sample](demo.md)

### Desktop companion for review

[Download the standalone 0.5.1 demo ZIP](gaia-code-bridge-demo-0.5.1.zip) using **Download raw file** on GitHub. Extract it in a disposable desktop account, read the included guide and follow the [sample tab walkthrough](demo.md). The companion contains only the bundled [sample](../../browser/demo/), native host, registration helper, license and instructions. It uses a temporary configuration. Keep it separate from live installations.

SHA-256 of the demo ZIP is `c8e649871a9497ffce442c66d2918c3a3308407652ac6cc6cec7bbe986dc9c4f`.

## Distribution

[GAIA Code · Connect from chat](https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg) is published as **Unlisted**. Anyone with the link can install it. A link alone gives no access to a GAIA task or desktop. Google describes [visibility options](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution) and the [review and publication flow](https://developer.chrome.com/docs/webstore/publish).

To offer the installation link in a build, set `VITE_GAIA_CODE_CHROME_EXTENSION_ID` for web or `GAIA_CODE_CHROME_EXTENSION_ID` for native clients to `gdmfihlgaffpcdicfglppceflbikpmhg`. Leave the setting empty for local development. The [desktop bridge](../chrome.md#check-register-or-update) must separately allow the installed extension ID.

## Reproduce the upload

For the submitted 0.5.1 ZIP, use [the submission revision](https://github.com/gaia-framework/gaia-framework/tree/b57897d6d6fe8ae1b68e7d6298852b3dc1097fb5/apps/local-agent/browser). Its SHA-256 is `62498e2b02d5bada7ba87e7ed56b6de198f283478d8e9817d67c3155c09bf75b`. Later [capture and badge fixes](https://github.com/gaia-framework/gaia-framework/commit/9a793b483bcfb3f8c8304b38457beea943084ed3) changed the extension while the manifest still read 0.5.1. Compare the revision and digest when reporting a test. For the latest development code, [load a fresh unpacked build](../chrome.md#install-a-development-build).

Use the repository's Node 24 toolchain, locked Yarn dependencies and Chrome for Testing. From the framework root, choose a new ZIP path in an existing directory outside the checkout.

```sh
node --test apps/local-agent/browser/test/*.test.mjs
node apps/local-agent/browser/native/store.mjs ../gaia-code-connect-0.5.1.zip
```

The command prints the manifest version, file count, size and SHA-256. It refuses an existing output path. For the same inputs it uses fixed entry order, line endings, ZIP timestamps and compression settings. To compare builds, run it again with a different name and compare the digests.

The [package definition](../../browser/native/chat-package.mjs) is shared with `prepare.mjs`. It reads the reviewed extension sources and four PNGs based on the GAIA mark in the options page. The [upload ZIP](https://developer.chrome.com/docs/webstore/prepare) has a root-level `manifest.json` and contains no native host, installer, configuration, key, test or reviewer demo. The tests compare the archive to the unpacked build, load the extracted ZIP in a temporary Chrome profile and verify the initial sharing settings. Building performs no signing, registration or upload.

## Store listing draft

- **Name** — GAIA Code · Connect from chat
- **Language** — English
- **Category** — Developer Tools

Use the description below in the [Store listing](https://developer.chrome.com/docs/webstore/cws-dashboard-listing). The shorter summary comes from the manifest.

> Connect selected Chrome tabs to a paired GAIA Code task to inspect a page, check a layout or reproduce an issue. Requires Chrome 116 or later on Windows or macOS, a GAIA Code server, a paired task and a separately installed desktop bridge.
>
> Before sharing, review your tabs for sensitive information. Your bridge sends site names, tab titles, screenshots, page text including off-screen text, and details of page controls to your GAIA Code server. Your paired client and model may receive this data. It may be saved with the run. The agent can act using your current website sign-in.
>
> Both sharing methods start off. Open Chrome access to choose one or both.
>
> • Connect from chat — Allow access to HTTPS sites and local pages at 127.0.0.1. A direct request such as @chrome "Field notes" Check the heading gives the agent control of one matching tab for that turn. Chrome’s debugger lets GAIA capture the selected tab in the background.
>
> • Toolbar sharing — Click the extension on each tab you want to share. Choose up to eight tabs at one site in one window. Connect in GAIA Code and review the tabs before you choose Give control. Click the extension again on a shared tab to stop.
>
> By default, chat asks before using a new site. Allow once, save a site or decline. Where enabled, @chrome tabs sends eligible open tab titles and sites to your model so it can choose one. Allow for all sites skips future prompts, including tab lists, within your desktop and server rules.
>
> Use Take over to interrupt agent control or Stop to end sharing. Stopping leaves saved task history intact. Turn off Connect from chat to forget saved sites and request removal of Chrome site access.

### Images

The [128 px icon](../../browser/chat/icon128.png) is in the ZIP. Upload the [listing screenshots](https://developer.chrome.com/docs/webstore/images) separately. Each is a 1280 × 800 RGB PNG rendered from the extension UI in an isolated browser with synthetic settings and a fictitious site.

1. [Choose a sharing method](images/01-chrome-access.png)
2. [Manage site permissions](images/02-website-permissions.png)
3. [Approve or decline a tab](images/03-approve-tab.png)

## Before submission

1. Check the [dashboard answers and reviewer instructions](submission.md). Make the [desktop guide](../chrome.md) and [isolated demo](demo.md) accessible to reviewers outside the checkout. Keep credentials out of public pages and archives.
2. Verify the operator, providers, data protection, retention and deletion practices. Supply the public [privacy notice](privacy.md) URL to Google. Confirm the listing, pre-install disclosures, first-run settings and privacy answers agree.
3. Once authorized to upload, select the intended publisher and use the verified ZIP. Confirm **Unlisted**, supported regions and the actual Store ID. Use a higher manifest version for each replacement. Keep automatic publication off if release timing requires a separate decision.
4. Once approved and published, verify the Store detail page and a clean installation. Register that ID on the desktop, using it for both extension IDs on a chat-only installation. Test a paired turn and confirm Stop releases access. Build the Code web client with `VITE_GAIA_CODE_CHROME_EXTENSION_ID` set to the published ID. Verify the install link in GAIA opens the same item. Leave this setting empty while the listing is unavailable.
