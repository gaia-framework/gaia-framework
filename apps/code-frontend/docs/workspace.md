# Files, previews and running apps

## Working with files

1. Open a task and choose **+** → **Files** in the work pane. You can also open a file directly from **Changes**.
2. Select another file from **Files**, the path above the document, or a relative link in a document. Open files keep their own source text and view. The **+** menu lists all open files, including tabs hidden in a narrow pane. Filter the list by path and press Enter to jump to the first match.
3. Switch between **Preview** and **Source** for Markdown and HTML. **Copy page** copies the full current source text, including unsaved edits. **Changes** shows the edits against the loaded file, or the saved task diff when available.
4. Use **Save** or Ctrl+S (Command+S on macOS) to update the active file in the task checkout. Closing a modified tab asks before discarding edits.

### Recovering unsaved files

With **Stay signed in on this browser**, GAIA Code can restore the latest unsent message after you reopen the browser. It checks the device, permissions and destination first. Review any settings and reattach files before sending. Other tabs on this profile can replace the saved message. Signing out removes the saved copy.

Use **Keep draft in tab** to save an encrypted copy of all modified and new files in the task. Use **Update tab draft** to refresh that copy after further editing. There is no fixed file count. Browser storage quotas still apply, and the original copy stays available if an update fails.

After reloading, open **Files** in the same task and choose **Restore tab draft**. GAIA rechecks each original file and confirms new paths are still available. Files already saved or unavailable are skipped individually. Use **Review conflicts** to compare and copy a draft when its file has changed elsewhere. This view never writes to the checkout. The encrypted copy remains until replaced, discarded or disconnected. Closing the browser tab can also clear the copy.

## Reviewing a completed task

**Completed** means the agent finished its run. Open **View diff** to inspect the edits. The unified view shows one line number per row. Deletions use the original number. Added and unchanged lines use the updated number. Use the side-by-side view to compare both sets of line numbers.

**View checks** opens the commands and output for the displayed revision. The count is the number of configured checks, not individual test cases. For example, a command that runs a dozen tests counts as one check. A successful run does not guarantee that checks passed, that the checkout is current or that anything was committed.

If the worktree changes, run the checks again. **Saved checks** belong to an earlier snapshot and do not verify a later attempt. GitHub checks on a pull request run separately.

## Preview boundaries

- Use **Copy path** in File actions or a changed file's header to copy its repository-relative path, including folders. **Copy page** copies the current source instead.
- Use **Copy code** in a reply to copy a single completed example, including indentation and internal line breaks. **Copy answer** keeps the surrounding explanation and Markdown.
- Markdown supports GitHub-style tables, checklists, strikethrough, code and links to heading sections. Use **Copy code** on a fenced example to copy just the code. Wide tables and long lines scroll independently. The static reader opens MDX without running components, expressions or imports. Raw HTML is skipped. Images appear as labels. External HTTP and HTTPS links require a click and open separately.
- The static HTML reader reconstructs supported elements inside a sandboxed frame. It disables scripts, forms, remote resources and navigation outside the document. Section links work directly. The **Linked files** menu opens other repository documents and their sections through the task's file reader. Inline raster images can render. External images, embedded applications and JavaScript-generated content may be absent.
- The reader can include up to four distinct CSS files from the same task with a combined limit of 256 KiB of applied CSS. A top-level HTML page can use a path such as `/style.css` within the repository. Nested pages use relative paths. An open editor buffer takes precedence over the saved stylesheet. Repeated links are read once and applied in source order, including media conditions.
- Markdown and HTML parse in dedicated workers. Changing files cancels pending parsing and stylesheet reads. Long Markdown documents mount progressively, and the Markdown preview remembers its scroll position while a file stays open.
- Opening a document never starts an app. If an HTML file depends entirely on JavaScript, a hint explains how to run it. **Show static layout** displays the underlying layout with scripts disabled.

For an interactive browser or a connection to a desktop, see [Browser destinations](task-browser.md#pick-a-destination). A static preview and a running app have different permissions and lifetimes.

## Running a standalone web app

1. Save your edits. Choose **Run app** on a supported HTML preview or use **New tab → Browser**. If the destination picker appears, choose **Open standalone app preview**. Select an HTML entry, a JavaScript or TypeScript file, or a React component. **Enter a path instead** accepts a path within this workspace.
2. Review the file and press **Run app** in the Browser tab. A managed host with the Chromium adapter runs the saved snapshot. Browser and Terminal share a temporary session. Visible sessions renew automatically on supported hosts, including while paused or with automatic refresh off. Hidden panes stop polling. The host clears inactive sessions after its configured idle interval. Use **Open or resume snapshot** to reconnect.
3. Click the page to interact, scroll with the wheel and type. Tab moves focus back to the surrounding controls. Use **Send key** for Tab or Shift+Tab in the guest. The text field is available for touch and composed text. Use only test data. Only services configured for the app are available.
4. On current hosts the app adapts to the space inside the pane. Resize the pane or use full view to change the guest's layout. **Desktop** switches to a fixed 1280 × 720 layout and **Fit pane** restores responsive sizing. **Refresh view** requests a new image without reloading the app. Older hosts may support only fixed-size screenshots, zoom and clicking.
5. **Stop app** stops Chromium. **End preview session** discards a browser-only snapshot. If you started in a regular shell, open Terminal, resume the shell and select **End shell** to discard it. Switching tabs does not end a running app.

### Recovering after a connection interruption

An app click, a debugger action or a terminal command may have succeeded even when the client receives no confirmation. GAIA stops accepting input and discards queued browser gestures. It does not automatically repeat the action.

- In **Browser**, use **Refresh view** to check the same session and request a fresh image. If a frame still cannot be captured, **Stop app** can verify the current app and stop it without taking another screenshot. If launch or shutdown was interrupted, use **Check session** or **Open or resume snapshot** to see what is still running.
- In **Terminal**, use **Refresh status** and inspect the output before sending another command. An interrupted interactive terminal returns to line mode.
- If the snapshot has ended, open a fresh one. Check any external effects separately before repeating an action.

## Recover a task

Open the task and inspect the saved files first. A failed task can still have useful edits. The check result and the saved diff describe the captured revision. If the Local Agent reports newer files, inspect the current checkout before continuing.

| Action | What happens |
| --- | --- |
| **Retry check** | Runs only the configured check on the same revision when GAIA can prove it never started. It does not call the model, repeat edits, commit or publish. |
| **Rerun checks** | Runs checks again after a completed verdict. Read the output of a failed test first. |
| **Continue** | Focuses the existing session’s composer. Edit the draft or give new instructions. A new turn starts only when you send it. |
| **Acknowledge failure** | Clears this failure from **Needs you** on your devices after refresh. It stays in Recent and keeps the original result and history. **Undo acknowledgment** restores the alert. |
| **Archive** | Puts an inactive task away without deleting it. Search Archived and choose **Restore** to bring it back. New activity also brings it back. |

A new failure alerts you even on the same revision. Acknowledgment never answers a question, approves a tool or clears a blocker. Pinned and project entries refer to the same task. Counts reflect the latest loaded version of each matching task, excluding current archives. A running task with an approval can also need attention.

**No check configured** means the repository has no approved check. A successful edit does not imply tests passed. **Verification outcome unknown** means GAIA could not confirm what ran. Inspect the logs and files before deciding whether to run anything else. If the checkout is unavailable, reconnect the Local Agent or check your repository access first.
