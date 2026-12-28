# Use the task browser

Open a task and choose **New tab → Browser** in the workspace pane. If the task already shows a browser activity card, select **View activity** to reopen the current view. You can keep the conversation visible beside the page.

## Pick a destination

Choose **Destination**, review what will open and select **Open browser**. You start in control. Availability depends on the repository, device pairing and host settings.

| Destination | When to use it | What stays after Stop |
| --- | --- | --- |
| **Workspace preview** | Test a saved project entry such as `index.html` or `src/App.tsx`. Save all drafts and wait for the current turn's review snapshot. | Saved repository files remain. Reopen to see newer edits. |
| **Private browser** | Visit an approved HTTPS site in a fresh profile on the host. Enter the full URL, including the path. | The profile is discarded. Changes submitted to a site can remain. |
| **Connected Chrome** | Use a page already open on an approved desktop. The destination uses the desktop's configured name. | Chrome keeps its tabs, site data and sign-in state. |
| **Computer** | Manually operate an authorized private desktop from an active Assistant run. | Control returns to the original run. The desktop can continue running. |

For the original **Run app** workflow, choose **Open standalone app preview** where offered. That preview uses the temporary terminal session. See [Running a standalone web app](../README.md#running-a-standalone-web-app).

### Share one or more Chrome tabs

1. On the desktop, open an approved site and use **GAIA Code · Share this tab**. Repeat on each additional tab before connecting in Code. Select up to eight tabs with the same protocol, host and port in one window. Chrome's existing tab groups do not select other tabs for you.
2. In Code, select **Refresh connections**, choose the desktop and open it. The browser strip shows the approved tabs when there is more than one. Choose a tab to change the view and input destination without bringing Chrome to the foreground.
3. Review **all** selected tabs before giving control. They remain shared when you switch tabs or minimize Chrome. The agent can select any shared tab. Code cannot add or close desktop tabs.
4. To change the set, choose **Stop** or stop sharing from the extension, then select the new set. Navigation, closing a shared tab or losing the capture may also end the connection.

The desktop must stay awake. For installation and pairing details see [Connect Chrome to a task browser](../../local-agent/docs/chrome.md).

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

## Developer checks

`src/browser/shared/SharedBrowser.tsx` renders the launcher, controls and event history. `useBrowser.ts` serializes commands, checks the session version and polls the visible view about every 1.4 seconds. It clears pending input on errors and cancels client work on unmount. The shared [BrowserViewport](../src/browser/BrowserViewport.tsx) maps pointer coordinates and handles keyboard, touch and sizing.

Run `yarn test` in `apps/code-frontend` for the client regression suite. For shared sessions, also check both themes and a narrow pane against a disposable host. Switch tabs while typing, cancel a handoff, take over during a turn, interrupt a click and verify that the refreshed page shows at most one action. Test two shared Chrome tabs and leave a third unshared. Verify that a second pairing cannot operate the first device's view.

See [Task browser architecture](../../../docs/docs/architecture/code-task-browser.md) for host setup, API fields, limits and backend tests.
