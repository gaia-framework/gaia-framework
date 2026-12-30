# Work with a coding agent

Choose an approved repository, check the base branch and select a model. Describe the change and how to check it. Follow-up messages in that task use the same workspace.

Use **Steer** to correct a running task or **Queue** to request another turn. A question, a tool approval and permission to use a browser are separate decisions.

## Follow several tasks

Choose **Active** to see work in progress, or **Needs you** to find questions, approvals and blocked tasks. The sidebar groups matches under **Filtered tasks**. Select the same filter again or choose **Clear filter** at the bottom to bring back **Projects**, **Recents** and any pinned items. Clear the search box to see all projects. Search also finds older tasks you haven't scrolled to yet.

When two titles start the same way, check the short branch or task reference under the title. Background updates keep the existing rows in place. Use **Refresh** to put recent activity first.

If you have an unsent draft, cancel the switch to keep writing or confirm that you want to discard it. Switching tasks leaves the other task running.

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

## Answer questions

The coding agent can ask one question or a group of two to five independent questions while continuing other work. Each task can have one open request for clarification. For a single question, choose a suggestion or type a reply and press **Send**. **Skip** dismisses it without starting another turn. Avoid sharing credentials in replies.

If a question is too long for the available space, choose **Expand** to read it and see all the suggestions. Closing the expanded view keeps your draft. Use **Reply** to answer the question. The separate follow-up field lets you steer or queue work without answering.

For a group, use **Back** and **Next** to move between questions. Each has its own draft. Choose **Skip** for any item you want to leave unanswered. **Review** lets you edit any response before **Submit all** sends the whole set. If the run finishes first, your answers start one follow-up. Skipping every item closes the group without starting a follow-up.

In the reply field, press **Ctrl+Enter** or **⌘+Enter** to advance. On the last question this opens the review, where you can jump to the first unanswered item. Only **Submit all** sends the group.

During a call, say **Code answer** followed by a reply, or **Code skip question**. A spoken draft advances to the next open question and stays with the task if you hang up. Say **Code question two** to edit a reply, **Code review answers** to hear the drafts, and **Code submit answers** to send the spoken set. For a mix of spoken and typed drafts, use **Submit all** on the device where you typed. The web app keeps unsent edits in the current browser tab when session storage is available.

If a tool also needs a decision, use **View question** and **View approval** to switch between the two requests. Your unfinished reply stays in the question field while you review the action. Sending a reply leaves the tool approval pending.

If work has already finished, a reply starts a follow-up in the same checkout. If work is still active, the agent can read the answer during its current turn. An unread reply runs as a follow-up after successful verification. A reply never approves a debugger, a commit or publication. Stopping or interrupting the task cancels pending work.

## Organize tasks and read history

Right-click a task or use its **…** button to rename, move, pin or archive it. Right-click a project name to rename or pin the project. Renaming a task preserves the original instructions and archive status.

When the provider supports automatic compaction, the conversation can show **Compacting context…** and **Context automatically compacted**. A fast compaction can finish between refreshes. The saved history still shows earlier turns. The indicator reports the latest known operation, and only confirms a reduction after the working context has been saved.

## Conversation and calls

Use **Reuse prompt** below your message to append its text to the current draft. **Quote reply** adds a completed answer as a Markdown quotation and puts the cursor on a blank line below it. Both actions keep your existing text and wait for you to send or queue the follow-up. If the combined text exceeds the composer limit, the original draft stays intact.

Conversations open at the latest message. Scroll up to read older messages and down to return to the latest work. The client loads nearby messages as you scroll and keeps a bounded set of turns on screen. If a page fails to load, use **Retry** at that edge of the conversation. Your draft stays in the composer.

During a voice call, the live transcript appears in the conversation. After you hang up, open **Call history** to review saved messages or replay a recorded response. When several calls are available, the newest comes first. A call shows its time and a preview of your spoken request. Expand it to see the transcript in speaking order. Use **Earlier messages** and **Later messages** to continue through longer calls.

The speaker plays the original audio when a recording is available. **Add to draft** copies a transcript into the composer for editing. It never sends the message.

When a grouped question offers choices, say **Code option one** for the first choice, or use the number of another choice. Listen to the read-back and say **Confirm instruction** to save that draft or **Cancel instruction** to discard it. You can still say **Code answer** followed by a custom response. Say **Code submit answers** after reviewing the group.

In **Settings → Voice calls**, use **Test microphone** to check the input level for six seconds or **Test speaker** to play a short tone. These checks stay on the device and never start a call.

The bars next to **Listening** reflect microphone input, without indicating whether a command was understood. A temporary browser interruption shows **Mic paused** until the same input returns. If your microphone disconnects, the call stays open and muted. Choose your microphone in the browser and press **Unmute**, or continue typing. Check the task status before repeating a command. A request to confirm a draft means GAIA is waiting for your decision.

## Guiding an active task

Choose **Steer** to add guidance to the current run at its next model request. The keyboard shortcut is **Ctrl+Shift+Enter** or **Cmd+Shift+Enter**. **Queue** schedules a separate follow-up and remains available through **Ctrl+Enter** or **Cmd+Enter**. You can still steer with a full queue.

During a call, say **Code steer** followed by the change. Check the read-back, then say **confirm instruction** or **cancel instruction**. Steering cannot approve a tool or change the active model or permissions.

**Guidance delivered** means the guidance was included in the run’s input. The model decides how to respond. If the run finishes first, **Not delivered** appears with the original text. Use **Reuse prompt** to edit and send it as a follow-up.

Continue with [files and previews](workspace.md) or [using the task browser](task-browser.md).
