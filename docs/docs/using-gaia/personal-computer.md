# Use your personal Computer

Setting up GAIA for your users? Follow the [local Mac or Windows VM guide](../deployment/local-vm-computers.md) or the [Azure Computers guide](../deployment/azure/personal-computers.md).

If your GAIA installation offers **My Computer**, you can run tools on your own persistent Linux VM. A Computer can hold several workspaces. Each workspace has its own files and can be reopened from its conversation. A connected device, such as a phone offering a camera, has a different purpose. You do not have to pair a device to use a hosted Computer.

## Choose a default Computer

On **Computers**, choose **Make account default** on the Computer you usually use. In a conversation, use the Computer picker beside the message box to save a different destination for that chat. Choose **Account default** there to inherit your account setting again. Changes apply to future Runs. Existing workspaces and retained files stay on the Computer where they were created.

When a text Run uses a hosted or enrolled machine, GAIA checks the installation’s durable execution policy before starting the Run. Selecting a default Computer does not start the VM. Live voice sessions keep their own execution settings.

If your installation offers several Azure sizes, the picker shows their names and operator estimates. Selecting a size records your choice. The first authorized task or an explicit Start can bring up that Computer. You can use the same Computer in several conversations, subject to its workspace capacity, and use a different size for a build.

## Create a file from chat

For parallel shell, file or build work, your operator can also offer a Kubernetes workspace pool. On **Computers**, choose a pool profile when adding a Computer, start it, and choose **Use in chat**. Each workspace has its own files and disk allowance. If the pool is busy, **Details and workspaces** shows when your workspace entered the queue. For a visible browser and mouse or keyboard takeover, select a Computer with a desktop profile. [Workspace pool configuration](../deployment/kubernetes-workspaces.md)

1. Sign in and open a chat. Use the Computer selector in the composer and choose **My Computer**. Opening the Computers page or selecting the option does not start a VM.
2. Ask GAIA to use a workspace to write a small file and publish it to the conversation. Enable the necessary workspace tools in your settings and approve any requested action. The first task that needs the Computer prepares it. A later task can wake the same VM.
3. Follow the Run in that chat and click the published attachment. Closing the tab leaves the task running. To withdraw it, cancel the Run.
4. To work on the original files later, open **Computers**, choose **Details and workspaces**, then **Continue in chat** on that workspace. Check the workspace selection before sending your next message. Starting a fresh workspace on the same VM gives you a separate working directory.

If you own several Computers, choose one for each new Run. For example, you can select a small shell Computer in one conversation and a build Computer in another. Two conversations can also use the same Computer with separate workspaces. Changing the picker affects future submissions. It does not move an existing Run or its files. The current selection appears in the composer and can be carried in the conversation URL.

The Computer picker and **Computers** page show the configured CPU and RAM per workspace. Hosted sizes can also show their total VM capacity. These numbers describe the selected size and workspace allocation. Expand **Performance** in the active desktop for measured workspace usage.

### Keep a copy of important work

Workspace files survive an ordinary stop and restart. For a document you need to keep, ask GAIA to publish it to the conversation, then download it to a location you back up. The attachment in chat still depends on the same GAIA installation. For code, you can choose a private repository and push the commits you want to keep. Uncommitted files need a separate copy. Ask your self-hosting operator how often they back up workspace storage and when they last tested a restore. [Self-hosted workspace backups](../deployment/self-hosted-backup.md#back-up-computer-workspaces)

### If a Run times out during approval

A Run with an execution deadline counts time spent waiting for you. If the deadline expires, its pending approval closes and the chat shows **Timed out** with the total elapsed time. Completed actions and retained workspace files remain available. To continue, reopen the retained workspace in its authorized conversation and send a new request. The old approval cannot authorize that new action. VM power follows the Computer's power policy separately.

## Watch or take control

Ask GAIA to open a GUI workspace on a desktop-enabled Computer. Choose **Desktop** beside the Computer picker in the message composer. The dot marks an available workspace desktop. The picker sets where the next task runs. The desktop opens alongside your conversation. Drag the divider or focus it and use the arrow keys to resize. On a narrow screen the desktop sits above chat. Choose **Expand desktop** for the full view, or **Exit expanded view** to see the transcript again. You can type in chat in both views. During an active Run, choose **Queue message** to send a text follow-up after the Run completes. Keep this tab and conversation open. Editing or unqueuing the draft cancels automatic delivery. The preview scales the whole workspace display, including any guest background visible behind a window. Viewing the desktop leaves input with the Run.

On a desktop-enabled guest with live video installed, opening the panel starts a continuous view of the workspace. You can see the pointer, blinking caret, scrolling and edits while you chat. **Pause live view** stops viewing and **Resume live view** reconnects to the current screen. Hiding the tab or closing the panel stops capture after the last viewer leaves. The Run continues. Shell commands and approvals appear in chat.

After **Take control**, click inside the screen to focus the guest keyboard. You can type in Firefox's address bar, use Ctrl+A, paste text, double-click a word, scroll with the wheel, or drag a scrollbar. Shift+Escape releases keyboard focus so you can use GAIA again. Browser- or OS-reserved shortcuts may stay on your own computer. **Desktop input** provides explicit keyboard and pointer actions.

An updated guest can move a scrollbar while you hold the button. Older signed guests apply the drag when you release. The guest releases a held button when contact is lost. GAIA checks the original input receipt after an interrupted response. If it cannot confirm the outcome, the panel holds further input and offers recovery in place.

The desktop opens at **30 fps** on supported guests. Choose **12 fps** in the desktop toolbar for reading or to reduce encoder load. You can change rates while watching or controlling the same workspace. Older video-capable guests use 12 fps. The frame rate controls how often a visual change can appear. Network travel and input authorization also contribute to the time it takes to see a click.

On profiles qualified for **60 fps**, that setting appears in the same menu. Expand **Performance** below the screen to compare the requested rate with fresh frames displayed per second in your browser. A low number during motion can indicate a playback stall even while the guest is rendering. Workspace CPU and memory are recent samples for your workspace. One vCPU of usage means one core's worth of CPU time over the sample interval. Closing Performance leaves the video running.

Your operator chooses the video transport for your Computer. The HTTPS viewer uses a secure browser with VP8 WebCodecs support. The LiveKit viewer uses WebRTC. Both open from **Desktop** and use the same **Take control** and **Return control** actions. If live video is unavailable, use **Refresh desktop** to request a still image.

You may briefly see **Reconnecting** when the computer renews its connection or the viewer opens a new stream with a refreshed sign-in. GAIA rechecks access before showing new frames. Leave the panel open. It automatically checks for the same workspace again while Firefox and the Run continue. If a click was in flight, GAIA checks its original result before accepting more input.

Choose **Take control** to operate the workspace desktop. With a matching guest and viewer release, your browser draws the pointer immediately during takeover and GAIA omits the guest cursor from that video. Other views still see the guest cursor. Hover highlights and application responses appear after the guest processes the movement and the next frame reaches you. Older guests keep the embedded cursor. In live view, move the pointer over a guest button or browser tab to see its hover state. Click to activate it. The screen keeps its width during takeover. Expand **Desktop input** below the screen for text, keyboard shortcuts and precise pointer coordinates. **Performance** and **About desktop control** are also below the screen. Choose **Return control to Run** when you want GAIA to act on your edit. A command already in progress can delay exclusive takeover. Check its status in the Run before trying again. The VM's management desktop and other workspaces are outside this view.

If a scroll, click or keystroke loses its confirmation, leave the desktop open. GAIA checks the original input while the connection recovers. A compatible signed guest can cancel an input that never started. When that happens, check the screen before trying the action again. If the guest has already started the input and its outcome is uncertain, **Recover original result** checks the same operation. Further input and handback wait for that result. A brief reconnect can interrupt what you see while Firefox continues running.


Signing out closes your desktop viewer. If you signed out while you had control, the workspace still reserves control for you. Sign back in, open **Desktop** in the same conversation, choose **Take control**, then **Return control to Run** when you are ready for GAIA to continue. Do this before approving a step that needs to use or finish the workspace.

## Work with a private GitHub repository

In **Settings → Integrations → GitHub**, authorize your GitHub account and link your GitHub App installation. Select that installation as the primary GitHub integration. Grant the App access to the repositories you intend to use. Ask GAIA to clone the repository, make a change on a named branch, commit and push. Review any approval in the originating chat. A managed push requires both your write permission and the installation's access to the repository. The workspace supervisor handles the credential. [Git credentials and commit attribution](../core-concepts/workflow-runs.md#git-credential-boundary)

If GAIA reports a missing advertised Git object before a push, ask it to fetch the named remote branch and retry the push in the same workspace. Fetching lets the supervisor verify which commits the push would introduce.

## Understand the Computer's state

| What you see | What to do |
| --- | --- |
| Preparing or starting | Follow the original Run while the guest connects. Submitting a duplicate task can create another Run. |
| Ready | Select the Computer for a new workspace or resume an existing one from its chat. |
| Stopped | Submit a task on the Computer or choose **Start**. Your retained workspace files are still on DATA. |
| Capacity unavailable | Check which limit GAIA reports. A deployment limit can leave preparation waiting. A busy guest can refuse a new workspace. Finish active work or contact the operator before retrying. |
| Computer offline | Check that the original VM and its GAIA agent are running, then refresh. Once the agent reconnects, the next status read clears this badge. |
| Machine access revoked | This installation no longer accepts that machine identity. Choose another Computer for new work or ask the operator about files on the original disk. |
| Recovery required | Give the operator the Computer ID and the affected Run. Preserve the original workspace while the operator checks its VM and disk. |

If the host loses power during a disk replacement, GAIA can keep that Computer unavailable until the operator verifies which disk holds the workspace. Leave the disks attached as found and keep the original Run for its action history. You can select another ready Computer for a separate task.

**Drain** closes admission for new work. **Stop** deallocates a quiescent GAIA-managed VM. Your operator controls the idle timeout and pays for retained storage. [Self-host Azure personal Computers](../deployment/azure/personal-computers.md)

## Browsing public websites

Your operator chooses whether a Computer can browse public websites or reach only approved destinations. Firefox can show **Secure Connection Failed** when the workspace proxy declines a connection before TLS starts. Ask the operator which policy applies to your workspace. A browsing-enabled workspace verifies website certificates normally.
