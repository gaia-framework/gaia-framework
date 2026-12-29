# Use the task browser

Open a task and choose **New tab → Browser** in the workspace pane. If the task already shows a browser activity card, select **View activity** to reopen the current view. You can keep the conversation visible beside the page.

## Pick a destination

Choose **Destination**, review what will open and select **Open browser** or **Open desktop**. You start in control. Availability depends on the repository, device pairing and host settings.

| Destination | When to use it | What stays after Stop |
| --- | --- | --- |
| **Workspace preview** | Test a saved project entry such as `index.html` or `src/App.tsx`. Save all drafts and wait for the current turn's review snapshot. | Saved repository files remain. Reopen to see newer edits. |
| **Private browser** | Visit an approved HTTPS site in a fresh profile on the host. Enter the full URL, including the path. | The profile is discarded. Changes submitted to a site can remain. |
| **Connected Chrome** | Use a page already open on an approved desktop. The destination uses the desktop's configured name. | Chrome keeps its tabs, site data and sign-in state. |
| **Computer** | Manually operate an authorized private desktop from an active Assistant run. | Control returns to the original run. The desktop can continue running. |

For the original **Run app** workflow, choose **Open standalone app preview** where offered. That preview uses the temporary terminal session. See [Running a standalone web app](workspace.md#running-a-standalone-web-app).

### Connect Chrome on your desktop

Expand **Install Chrome extension** in the Browser pane, even if the destination list is empty. Use the Chrome profile where your tabs are open. On a phone or tablet, choose **Copy Chrome Web Store link** when available and open the link on the paired desktop.

- **Store release** — Choose **Install from Chrome Web Store** or open [GAIA Code · Connect from chat](https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg). Review the permissions in desktop Chrome and confirm installation.
- **Local development** — Follow the [Windows and macOS setup instructions](../../local-agent/docs/chrome.md#install-a-development-build). Prepare the combined build for **Connect from chat**. For toolbar sharing only, run `yarn workspace @gaia-framework/local-agent-app browser:build` in the framework root and load `apps/local-agent/dist/browser/extension`.

For either installation, [register the desktop bridge](../../local-agent/docs/chrome.md#check-register-or-update) for the installed ID, enable the sharing method you want and [pair your Code client](../../local-agent/docs/chrome.md#pair-a-client-with-a-configured-desktop). Keep Chrome running and the desktop awake.

The web app links to the official extension by default. Chrome requires confirmation before installing it. To use another listing, set `VITE_GAIA_CODE_CHROME_EXTENSION_ID` to its 32-character Chrome ID (lowercase letters a through p) at build time or pass it as a Docker build argument. Set it to `unpacked` to show development instructions instead. Empty or malformed values also select development instructions. Changing this setting does not change the desktop bridge's allowed extension IDs.

### Share one or more Chrome tabs

For the store or chat build, enable **Toolbar sharing** in **Chrome access**. Sharing sends site names, tab titles, screenshots, controls and page text, including off-screen text, to GAIA Code. Your model may receive that data and it may be saved with the run. Avoid sharing sensitive pages.

1. On the desktop, open an approved site and click GAIA Code in the toolbar. Repeat on each additional tab before connecting in Code. If available, use Ctrl+Shift+Y on Windows or Command+Shift+Y on Mac. Select up to eight tabs with the same protocol, host and port in one window. Chrome's existing tab groups do not select other tabs for you.
2. In Code, select **Refresh connections**, choose the desktop and open it. The browser strip shows the approved tabs when there is more than one. Choose a tab to change the view and input destination without bringing Chrome to the foreground.
3. Review **all** selected tabs before giving control. They remain shared when you switch tabs or minimize Chrome. The agent can select any shared tab. Code cannot add or close desktop tabs.
4. To change the set, choose **Stop** or stop sharing from the extension, then select the new set. Navigation, closing a shared tab or losing the capture may also end the connection.

### Choose a tab in chat

If your server supports it, enable **Connect from chat** in the Chrome extension on your paired desktop. Start a new turn in a paired task with a request like one of these. You can keep Chrome in the background.

| What you want | Example request |
| --- | --- |
| Open tab on a specific site | `Use my open YouTube tab and summarize it` |
| Tab with a specific title | `Use my "Field notes" tab and read the heading` |
| Active tab in the last focused Chrome window | `Check my active Chrome tab` |
| List eligible tabs | `List my open Chrome tabs` |
| Let the agent choose | `Search my open Chrome tabs for the supplies page and select it` |

**Choosing one tab** keeps matching on your desktop. If more than one tab matches, GAIA stops and you can retry with a more specific quoted title. Once approved, the agent can control that tab for one turn. Review the page for sensitive information first. Use toolbar sharing to choose several tabs manually.

**Listing or searching tabs** requires [tab discovery](../../local-agent/docs/chrome.md#connect-from-a-task-message) and shares eligible tab titles and site names with the model. A list request alone does not grant control of any tab.

You can also start a message with `@chrome youtube.com`, `@chrome "Field notes"`, `@chrome active` or `@chrome tabs` followed by your instructions.

The desktop extension controls website permissions for every paired client. New setups ask before using an unapproved site. **Allow once** authorizes this request. **Allow for this site** remembers the exact origin on that Chrome profile. **Allow for all sites** also allows future tab lists without prompting, within the desktop and server policies. Manage saved sites in the extension options. A prompt for the tab directory covers titles and sites only.

### Connect a Computer

In Assistant, choose the eligible Computer when creating the Code pairing. Use that pairing on this device. If it is missing, check that the desktop is running, belongs to the signed-in user and is available for human control. A Computer has no **Give control** action. To renew an expired Computer authorization, sign in to Assistant and pair again with that Computer selected.

## Interact with the page

- Select the page to click, type or scroll. **Tab** leaves the page so you can reach the surrounding controls. To send Tab or Shift+Tab to the page, choose it in the key picker and press **Send key**.
- On a touch device, select the page field first. Enter text in **Type into the selected field**, then press **Send text**. **Enter** is a separate action. Use test data.
- Resizable destinations follow the pane. **Actual size** lets you inspect the returned pixels. **Fit page** returns to the fitted view.
- Where available, use **Back**, **Forward** or **Reload**. In a private browser, enter an approved address and choose **Go** or **Open address in new tab**. Up to eight private tabs can share the same session. Close a tab with its × button. Use **Stop** for the last tab.
- Expand **Browser activity** to see recent actions with times and who performed them. The task's browser card shows the current controller.

## Give the agent a turn

1. Check the page for personal or sensitive information. **Give control** can send page content and screenshots to the model and save them with the run. Do not share passwords, private messages or sensitive forms.
2. Choose **Give control** and confirm. Send a new instruction in this task, for example “Open the monthly view, check whether the last column is visible and report what you find.” A turn already in progress does not acquire the browser automatically.
3. Watch the page and activity. While the agent has control, page input is paused on your device. The agent can inspect page text and controls. A compatible vision model can request a screenshot when the server enables image input.
4. Choose **Take over** to regain control without closing the browser. The agent also returns control when the turn ends. A takeover does not cancel the coding task or reverse an action already sent.

**Stop** in the Browser pane ends the browser session. Closing the pane, changing tasks or hiding the web app pauses viewing without ending the session. Stop explicitly when you are done, especially on a signed-in desktop.

For a saved project, ask a vision-capable model to take a screenshot. Expand **Browser evidence** to review the latest workspace capture and its revision even after you stop the browser. A new prompt clears the captures. Chrome and private-site screenshots stay out of this section but can still be saved with the model run.

## Recover a view

When the connection fails, the last action may have reached the page. Code pauses input and discards queued gestures. **Refresh view** checks the current state. **Reload** asks the destination to load the page again. Check the result before repeating anything.

| What you see | What to do |
| --- | --- |
| Empty destination list | Choose **Refresh connections**. Check the repository's browser policy, Chrome share or Computer pairing. |
| Disabled workspace preview | Save your drafts and wait for a completed review snapshot. Other destinations can still be available. |
| A changed page or controller | Refresh the view, inspect the active tab and confirm control again if appropriate. |
| Browser busy | Wait for the current action. Stop any unneeded sessions before opening more. |
| Session ended | Check the last action at the destination. Reopen the browser, start a fresh Chrome share or pair the Computer again as needed. |

The host normally closes a task browser after 30 minutes without activity. Visible frame reads keep it active. A host restart, a revoked device or an expired authorization can end it earlier. A conversation can outlast its live browser. Saved run content is separate from the live view.

## Implementation and testing

`src/browser/shared/SharedBrowser.tsx` renders the launcher, controls and event history. `useBrowser.ts` serializes commands, checks the session version and polls the visible view about every 1.4 seconds. It clears pending input on errors and cancels client work on unmount. The shared [BrowserViewport](../src/browser/BrowserViewport.tsx) maps pointer coordinates and handles keyboard, touch and sizing.

Run `yarn test` in `apps/code-frontend` for the client regression suite. For shared sessions, also check both themes and a narrow pane against a disposable host. Switch tabs while typing, cancel a handoff, take over during a turn, interrupt a click and verify that the refreshed page shows at most one action. Test two shared Chrome tabs and leave a third unshared. Verify that a second pairing cannot operate the first device's view.

Use the keyboard to select a second tab at the same address. A successful human tab switch increments the session version. Focus should stay on that tab while the page input clears. Open the handoff prompt and send a newer version of the page from the host. The old prompt should close without granting control.

See [Task browser architecture](../../../docs/docs/architecture/code-task-browser.md) for host setup, API fields, limits and backend tests.
