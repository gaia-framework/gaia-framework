# GAIA Code web workspace

This React client uses a scoped Code pairing from GAIA Assistant. The API and the selected task determine which tools and repository operations are available.

## Attach a file

Choose **+** in the composer or paste an image. Add instructions explaining what to inspect. Remove a file before sending with its **×** button. If you switch to a model that cannot use a selected file, choose a compatible model or remove that file. During a run, send attachments with a queued follow-up. Steering is text only.

The model catalog and the server's media settings determine which formats are available. Code supports PNG, JPEG, WebP, MP4 video, WAV, MP3, Ogg, WebM audio and M4A. The Code upload limits are 20 MiB per image, 32 MiB per audio file, 128 MiB per video and 128 MiB across up to 20 files per message. Server and model limits may be lower.

The server stages uploads in chunks. An incomplete upload can require a retry after a host change. Once processed, the original files belong to the task's Media records and can be reopened from conversation history. The model receives the media through the normal GAIA input pipeline. Attachments are never automatically copied into the checkout. The server needs `BLOB_STORAGE_ENABLED=true` and a configured filesystem or Azure Blob store.

## Delegate work

Open **Agent options** in the new task composer. Choose **Subagents** for independent assignments or **Agent team** for work the lead coordinates and reviews. Delegation starts off. The choice applies to that task, including a task started by voice.

When the host supports editing, the same menu lets you choose how agents work.

- **Shared workspace** is the default. Agents edit the same task files. A stale write leaves the newer version intact. Server approval rules still apply. When a file needs approval, the lead submits the proposed edit through the normal workspace tool.
- **Separate worktrees** gives each agent a private Git index. The lead reviews each proposed diff before applying it to the task. Unaccepted drafts are discarded when the turn ends. For a linked local agent, temporary server worktrees contain only shared files and worker drafts.
- **Advice only** keeps repository operations with the lead. Use this for a second opinion without giving workers file access.

The lead must read existing files in this turn before workers can use them. Workers can also create text files. The lead remains responsible for checks, debugging and publication. Each worker has a separate model context in all three modes.

Open **Agents** from the workspace tabs or select a turn's activity summary. Select an agent to see the assignment, visible messages, tool activity and file outcomes. The context circle shows the agent's own input budget when available. Estimates are labeled. The composer shows only the lead's context.

The server can disable delegation with `SUBAGENTS_ENABLED=false`. Teams additionally require `AGENT_TEAMS_ENABLED=true`. Choose a model capable of using tools. A model can still decline to delegate. The lead must review completed team work before reporting a successful result.

## Questions and task names

The coding agent can ask one question or a group of two to five independent questions while continuing other work. Each task can have one open request for clarification. For a single question, choose a suggestion or type a reply and press **Send**. **Skip** dismisses it without starting another turn. Avoid sharing credentials in replies.

For a group, use **Back** and **Next** to move between questions. Each has its own draft. Choose **Skip** for any item you want to leave unanswered. **Review** lets you edit any response before **Submit all** sends the whole set. If the run finishes first, your answers start one follow-up. Skipping every item closes the group without starting a follow-up.

In the reply field, press **Ctrl+Enter** or **⌘+Enter** to advance. On the last question this opens the review, where you can jump to the first unanswered item. Only **Submit all** sends the group.

During a call, say **Code answer** followed by a reply, or **Code skip question**. A spoken draft advances to the next open question and stays with the task if you hang up. Say **Code question two** to edit a reply, **Code review answers** to hear the drafts, and **Code submit answers** to send the spoken set. For a mix of spoken and typed drafts, use **Submit all** on the device where you typed. The web app keeps unsent edits in the current browser tab when session storage is available.

If a tool also needs a decision, use **View question** and **View approval** to switch between the two requests. Your unfinished reply stays in the question field while you review the action. Sending a reply leaves the tool approval pending.

In **Settings → Voice calls**, use **Test microphone** to check the input level for six seconds or **Test speaker** to play a short tone. These checks stay on the device and never start a call.

The bars next to **Listening** reflect microphone input, without indicating whether a command was understood. A temporary browser interruption shows **Mic paused** until the same input returns. If your microphone disconnects, the call stays open and muted. Choose your microphone in the browser and press **Unmute**, or continue typing. Check the task status before repeating a command. A request to confirm a draft means GAIA is waiting for your decision.

If work has already finished, a reply starts a follow-up in the same checkout. If work is still active, the agent can read the answer during its current turn. An unread reply runs as a follow-up after successful verification. A reply never approves a debugger, a commit or publication. Stopping or interrupting the task cancels pending work.

Right-click a task or use its **…** button to rename, move, pin or archive it. Right-click a project name to rename or pin the project. Renaming a task preserves the original instructions and archive status.

When the provider supports automatic compaction, the conversation can show **Compacting context…** and **Context automatically compacted**. A fast compaction can finish between refreshes. The saved history still shows earlier turns. The indicator reports the latest known operation, and only confirms a reduction after the working context has been saved.

## Conversation and calls

Use **Reuse prompt** below your message to append its text to the current draft. **Quote reply** adds a completed answer as a Markdown quotation and puts the cursor on a blank line below it. Both actions keep your existing text and wait for you to send or queue the follow-up. If the combined text exceeds the composer limit, the original draft stays intact.

Conversations open at the latest message. Scroll up to read older messages and down to return to the latest work. The client loads nearby messages as you scroll and keeps a bounded set of turns on screen. If a page fails to load, use **Retry** at that edge of the conversation. Your draft stays in the composer.

During a voice call, the live transcript appears in the conversation. After you hang up, open **Call history** to review saved messages or replay a recorded response. When several calls are available, the newest comes first. A call shows its time and a preview of your spoken request. Expand it to see the transcript in speaking order. Use **Earlier messages** and **Later messages** to continue through longer calls.

The speaker plays the original audio when a recording is available. **Add to draft** copies a transcript into the composer for editing. It never sends the message.

When a grouped question offers choices, say **Code option one** for the first choice, or use the number of another choice. Listen to the read-back and say **Confirm instruction** to save that draft or **Cancel instruction** to discard it. You can still say **Code answer** followed by a custom response. Say **Code submit answers** after reviewing the group.

## Guiding an active task

Choose **Steer** to add guidance to the current run at its next model request. The keyboard shortcut is **Ctrl+Shift+Enter** or **Cmd+Shift+Enter**. **Queue** schedules a separate follow-up and remains available through **Ctrl+Enter** or **Cmd+Enter**. You can still steer with a full queue.

During a call, say **Code steer** followed by the change. Check the read-back, then say **confirm instruction** or **cancel instruction**. Steering cannot approve a tool or change the active model or permissions.

**Guidance delivered** means the guidance was included in the run’s input. The model decides how to respond. If the run finishes first, **Not delivered** appears with the original text. Use **Reuse prompt** to edit and send it as a follow-up.

## Working with files

1. Open a task and choose **+** → **Files** in the work pane. You can also open a file directly from **Changes**.
2. Select another file from **Files**, the path above the document, or a relative link in a document. Open files keep their own source text and view. The **+** menu lists all open files, including tabs hidden in a narrow pane. Filter the list by path and press Enter to jump to the first match.
3. Switch between **Preview** and **Source** for Markdown and HTML. **Copy page** copies the full current source text, including unsaved edits. **Changes** shows the edits against the loaded file, or the saved task diff when available.
4. Use **Save** or Ctrl+S (Command+S on macOS) to update the active file in the task checkout. Closing a modified tab asks before discarding edits.

### Recovering unsaved files

Use **Keep draft in tab** to save an encrypted copy of all modified and new files in the task. Use **Update tab draft** to refresh that copy after further editing. There is no fixed file count. Browser storage quotas still apply, and the original copy stays available if an update fails.

After reloading, open **Files** in the same task and choose **Restore tab draft**. GAIA rechecks each original file and confirms new paths are still available. Files already saved or unavailable are skipped individually. Use **Review conflicts** to compare and copy a draft when its file has changed elsewhere. This view never writes to the checkout. The encrypted copy remains until replaced, discarded or disconnected. Closing the browser tab can also clear the copy.

## Preview boundaries

- Use **Copy path** in File actions or a changed file's header to copy its repository-relative path, including folders. **Copy page** copies the current source instead.
- Use **Copy code** in a reply to copy a single completed example, including indentation and internal line breaks. **Copy answer** keeps the surrounding explanation and Markdown.
- Markdown supports GitHub-style tables, checklists, strikethrough, code and links to heading sections. Use **Copy code** on a fenced example to copy just the code. Wide tables and long lines scroll independently. The static reader opens MDX without running components, expressions or imports. Raw HTML is skipped. Images appear as labels. External HTTP and HTTPS links require a click and open separately.
- The static HTML reader reconstructs supported elements inside a sandboxed frame. It disables scripts, forms, remote resources and navigation outside the document. Section links work directly. The **Linked files** menu opens other repository documents and their sections through the task's file reader. Inline raster images can render. External images, embedded applications and JavaScript-generated content may be absent.
- The reader can include up to four distinct CSS files from the same task with a combined limit of 256 KiB of applied CSS. A top-level HTML page can use a path such as `/style.css` within the repository. Nested pages use relative paths. An open editor buffer takes precedence over the saved stylesheet. Repeated links are read once and applied in source order, including media conditions.
- Markdown and HTML parse in dedicated workers. Changing files cancels pending parsing and stylesheet reads. Long Markdown documents mount progressively, and the Markdown preview remembers its scroll position while a file stays open.
- Opening a document never starts an app. If an HTML file depends entirely on JavaScript, a hint explains how to run it. **Show static layout** displays the underlying layout with scripts disabled.

## Open a task browser

Choose **New tab → Browser** to open a saved project, an approved website, explicitly shared Chrome tabs or an authorized Computer. You start in control. See [Use the task browser](./docs/task-browser.md) for handoff, privacy, navigation and recovery.

To use an open tab directly from a message, [set up Chrome without the Store](../local-agent/docs/chrome.md#install-a-development-build) and enable **Connect from chat**. Ask “Use my open YouTube tab and summarize it” or use the `@chrome` shortcut. Once approved, access lasts for one turn.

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

## Code and tests

`Workbench.tsx` owns task selection and authorized operations. `components/Buffers.tsx` holds the per-task editors in memory. `components/Panels.tsx` provides the shared tab strip. The readers and local diff are lazy-loaded from `src/preview`. The production Nginx template forwards the Code API only.

After installing workspace dependencies from the repository root, run `yarn lint`, `yarn test` and `yarn build` here. `test/preview.test.ts` covers link resolution, static output, stylesheet bounds and cancellation. Verify rendered output in a browser as well, including both themes and a compact pane.
