# GAIA Code speech and voice delegation

## Operator setup

The Code checkout owner handles speech for paired clients. Enable `"speech": true` in its Code host file and configure the GAIA speech and voice providers you want to offer. Keep provider keys on the server. Set `"speechProviders": ["openai"]` to restrict both features to an approved provider, or include multiple provider IDs. Omitting the list uses the configured catalog. An empty list disables all provider choices. Leave this setting off to disable speech. Restart the host after configuration changes. Use HTTPS or loopback for microphone access in browsers.

The paired client obtains the catalog from `GET /code/speech`. It includes the account label, enabled provider and model identifiers, allowed voice names and the default for each model. Code offers OpenAI, Azure, Google, Vertex and xAI Realtime when configured. OpenAI and Azure GPT Live, Google Live and Duplex, and Meta Live may also be offered when the deployment supports a mono 24 kHz PCM WebSocket connection and client delegation. Update the GAIA media worker alongside the backend. A WebRTC-only policy stays in force. Familiar's current voice adapter offers audio conversations in the Assistant without caller transcripts or a way to receive task updates, so Code omits it from the delegation picker. Microphone audio is never silently routed to a second transcription service. A configured entry does not verify quota, model entitlement or network reachability. Validate each deployment with a non-sensitive task before rollout.

Device settings are independent of repository grants and server policy. The coding model selected for a new task can differ from the model handling the call. Existing tasks use their saved model, reasoning effort and session permissions. A one-turn debug permission is never promoted to session scope.

## Using a call

Open **Settings** on each device to choose a provider, model and voice separately for **Read aloud** and **Voice calls**. The headset opens setup inside the conversation. Mute and end controls stay available during work. You can answer questions, review a requested action, or follow the coding timeline during the call. Expand the saved transcript after hanging up. The speaker under a voice reply plays the original recording. The speaker under a written answer uses the Read aloud provider. Press the square to stop playback. If a task update and its spoken version match, the transcript can show one entry with audio.

When giving instructions, include any constraint in the same utterance. Some Live providers send partial captions with pauses. Wait for the task receipt, check the exact instruction and correct it if necessary. A voice conversation without an assigned task has no task archive.

Select the headphones on a new task after choosing the repository or open a call inside a task. Confirm the base revision for a Local Agent checkout. Start the call explicitly and grant microphone access. Mute releases capture on the client. Closing the call leaves accepted coding work running. If the connection drops, inspect the task and transcript before repeating instructions.

| Spoken input | Behavior |
| --- | --- |
| “Code task, read the README and check the examples.” | Starts the selected task, adds a follow-up, or queues behind the current turn when its queue is empty. |
| “Code steer, focus on mobile layouts.” | Proposes guidance for the active turn. Check the read-back and say “confirm instruction” or “cancel instruction”. A confirmed request keeps the current permissions and leaves any queued task alone. |
| “Code status” | Requests the current state, last saved review, changed files and check counts. |
| “Code answer, use the short version.” | Answers the question announced in this call if its identifier is still current. |
| “I approve” or “I reject” followed by the two words spoken for this request | Decides one eligible request. Both words must match exactly, in order. The original “Approve” and “Reject” forms also work. Use the on-screen decision if recognition is unreliable. |
| Other discussion | Stays in the voice conversation. It does not dispatch a workspace operation. |

**Gemini Live Duplex** waits for you to speak. An opening question can appear on screen before any audio. Say “Code repeat question” to request it again.

**GPT Live on Azure or OpenAI and Gemini Live Duplex** ask for confirmation before sending a task, a free-form answer or a group submission. During a pause the model can guess a word you haven't said. Check the on-screen read-back. Say “confirm instruction” to send that exact transcript or “cancel instruction” to discard it. A confirmation expires after 90 seconds, works once and cannot approve a tool. Use the keyboard for instructions longer than 600 characters in this mode. A new instruction replaces the old one. Other models may start a task immediately on a recognized command. All models require confirmation to steer work in progress.

**If the start of a reply gets clipped**, an unanswered group question can offer a read-back for “Answer London” without “Code”. Check the displayed words and question number. Say “confirm instruction” to save the proposed draft or “cancel instruction” to discard it. The suggestion expires after 90 seconds. It cannot replace a saved draft, submit the group or approve a tool. “Repeat question” can also read the current unanswered item. Keep the “Code” prefix for skipping, changing questions and submitting answers.

If GAIA hears only “Code answer”, you can say the exact name of a listed option within 30 seconds. GAIA reads the choice back for confirmation before saving a draft. Changing questions cancels this shortcut. For a custom response, say “Answer” followed by your reply or type it on screen.

An incomplete “Code answer” caption can wait up to 18 seconds after speech stops for the rest of the answer. If the provider sends the answer in a separate caption after the usual turn boundary, check the read-back before saving. The question must still be the one you started answering. If the provider drops “Code” from “Submit answers”, a complete set of spoken drafts can be offered for confirmation. The clipped phrase alone never submits anything. A pending tool approval still requires its own decision.

While a question is open, delegated Vertex calls signal the end of microphone input after 1.1 seconds of quiet following speech. This helps the provider return a short choice. A failed transcription leaves the call open when the provider connection is healthy. Server receipts show what was actually saved or sent.

Google and Vertex real-time calls can replace the underlying connection at a quiet boundary or after a long mute. A fresh connection retains the Code task, transcript, pending decisions and drafts in GAIA. The provider starts with the original setup, so earlier informal conversation may need to be restated. GAIA never resends previously transmitted microphone frames. An interruption during active speech or a failed handshake can still end a call.

On other supported transports, Code can replace an established connection after an unexpected network loss between utterances. It rechecks access and provider policy and retains the original managed call deadline. A short buffer keeps new microphone input and messages in order during setup. A repeated drop within a minute, an expired handshake, a full buffer or an explicit provider rejection ends the call. Review the latest server receipt before repeating an interrupted instruction. If the provider reports depleted prepaid credits, choose another configured voice provider in Speech settings.

On the web, losing a microphone mutes the call. Unmute to use the current input. On Windows, resume audio after a change of device, then unmute to speak. While audio is paused, typing and ongoing work remain available. Muting is different from ending the call. The client continues exchanging heartbeats and provider usage may still accrue.

The server parses finalized user transcripts. Realtime input holds instructions briefly after a sentence ends, since a provider can split a command and a follow-on constraint into separate captions. A longer pause can still start a new turn. Hang up after the receipt to ensure instructions have reached the coding agent.

Speech recognition can make mistakes. Use a private setting, headphones and the on-screen approval flow for sensitive work. Approval phrases expire after 90 seconds and cannot be reused within a call. If the call uses every phrase, review further decisions on screen. A phrase identifies a pending request. It does not establish who is speaking. The client must already be paired under the authenticated account.

### Deploying the voice worker

Update media workers before the API gateway. The gateway opts Code Duplex calls into client playback timing with the optional `clientPacedAudio` admission field. Older workers reject unknown fields. Assistant calls omit the field and keep server playback timing. The Code path tolerates jitter between microphone packets and forwards audio in batches of up to 100 ms for playback on the device. Held approval audio keeps its original timing.

## Reading call history

**Task status** records what the Code server accepted, requested or completed. **Voice assistant** is what the calling model said. The coding agent's final answer, changed files and checks stay in the ordinary task conversation. An exact spoken match can share the status row and its speaker button. A different spoken reply stays separate. If a decision is unclear, GAIA can ask you to repeat the phrase. Check the pending request on screen before trying again.

New transcript entries carry an opaque `callId` for grouping and a `kind` of `speech` or `status`. The history ID never grants access to a live audio exchange. Clients use speech timing when available so delayed captions can appear in the right order. Older entries without a call ID stay together in call history. The existing `Code · ` prefix remains available for older clients.

If a saved provider is unavailable, check the device's speech settings before trying again. An interrupted recording may have text only. Playback of a saved clip never sends the transcript to another provider for synthesis.

## Execution and access

The voice provider cannot call repository tools. The backend dispatches the user's explicitly prefixed request through the usual Code work queue. A managed task runs in the managed checkout. A Local Agent task uses its authorized computer. Only tasks that have already been accepted can continue after a call ends. Pending approvals and questions remain available in Code. Approval timing, job limits and the server's durable execution settings still apply.

The operator configures approval rules under `tools.approvals`. The separate Code host setting `sessionAutoApproveTools` declares which otherwise approval-gated tools can be delegated. The default list is empty. Code checks declared and effective policy, the target grant, debugger availability, the originally authorized tool set and current authenticated session. An operator can opt into workspace automation with `"sessionAutoApproveTools": ["code_workspace"]` where the workspace tool has a non-mandatory always-ask rule. This covers the tool's workspace operations, including edits and checks. Review the tool scope before enabling it.

Auto applies only to permitted tools. Mandatory or conditional mandatory rules, unsupported tools, compound approval requests and Git publishing stay on screen. Voice decisions for an eligible single-tool request revalidate the pending job and approval identifier and require recent login. Publishing, merging, restoring and changing permission settings have no voice command.

## Audio, privacy and recovery

- Read aloud selects the saved assistant turn by index and synthesizes sequential chunks through the configured speech service. Replay reads the original assistant audio from that task, without another synthesis request. GAIA keeps up to 120 milliseconds of digital silence on each edge of a new clip and preserves pauses within the reply. Silence alone never creates a replay button. Live audio transmission is unchanged.
- A call sends microphone audio, recent task conversation and selected updates to the chosen provider. Use a provider approved to process that repository's content. GAIA stores transcripts and available assistant clips with the task in the Code database. It does not persist user microphone PCM in the call archive. Provider retention is separate. Include this data in storage, backup and retention planning.
- A call uses a paired-device handle and ordered 24 kHz mono PCM16 exchanges. Retrying the same sequence with identical data returns the previous batch. A changed or out-of-order frame is rejected. An abandoned stream times out after 30 seconds without a heartbeat. Sign-out or revocation closes the transport. Voice transport handles are process-local. Live failover requires a new call.
- Each active Code call can exchange up to 1,000 frames per minute, including polling and retries. Normal playback uses about 600. The shared IP budget applies until the server verifies a frame. Successful audio frames and polls then count only against that call. Typed commands, failed exchanges and other API requests retain their IP charge.
- Conversation receipts carry the exact decision or action from the server. Model speech can paraphrase. Check the saved task for the authoritative outcome. An interrupted or oversize reply can have a transcript without a replay clip.
- Managed calls have an isolated, temporary worker identity. Its recording policy disables the separate Assistant archive. On normal exit, GAIA closes the lease and removes the temporary identity. A later managed call can retire a bounded batch of expired registrations for the same owner. No recovery operation identifies a temporary account by its name. An abrupt process failure before registration can leave an empty service account for administrator review.
- The backend serves each call on its checkout owner. Preserve owner affinity through any proxy. Account and repository authorization are rechecked for call, history and playback requests. Treat the task database as sensitive.

## Qualification

Use the provider list on the paired client as a deployment filter. For each model, test that a real microphone stream reaches the provider, the saved prompt includes constraints spoken in a second sentence, and the spoken update matches the server receipt. Verify the recorded reply against the actual PCM from the call. A successful WebSocket handshake alone is insufficient. Repeat on a normal Assistant call and check the two archives independently.

Use a disposable checkout with a known base revision. Run the same task in Ask and Auto modes and verify the resulting audit events. Try an outdated decision, a changed question, a revoked grant and a disallowed operation. Start a second turn while one runs, hang up, and confirm the queued task completes exactly once. Compare replay bytes with captured assistant PCM. Verify theme and voice selection after reconnecting, then repeat mute, interruption and end-call cycles and check that capture and playback are released.
