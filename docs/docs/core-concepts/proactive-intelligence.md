---
title: Proactive Intelligence
sidebar_position: 14
---

# Proactive Intelligence

**Insights** is GAIA’s private inbox for things worth checking. For example, if you save “I will rehearse the presentation tomorrow” today, GAIA can surface that commitment as the date approaches. The evidence shows what you said and when. GAIA cannot tell from that statement whether you already rehearsed.

Use a [Watcher](./watchers.md) to monitor a specific condition or a scheduled task for a reminder at an exact time. Insights can be delayed or suppressed by quiet hours, missing permissions or an unavailable source.

## Set up your inbox

Open **Insights → Inbox** from GAIA's navigation. A card belongs to your signed-in account and the selected destination. Switch the destination to see a project or a named assistant. A new card creates no chat. In-app alerts, push notifications and voice offers are optional ways to notice eligible Personal items. Notifications contain a generic invitation to open Insights. The card holds the explanation and sources.

1. Open **Insights** and its settings. Turn on proactive intelligence for your account.
2. Choose sources and categories. To try the example above, allow **Saved memory** and **Commitments**, then save your settings before saving the memory. Each new grant has its own start time.
3. Leave notifications and voice off for inbox-only use. Set your time zone, quiet hours and daily limit before allowing interruptions. Zero disables interruptions.
4. Open the inbox after the next check or request a check now. Open the card to see why it appeared, its verification time, source excerpts and available actions.

**Verified** identifies an observed result such as a failed task. **Supported** means there is evidence for the claim, such as your statement of intent. **Suggestion** marks an interpretation, such as a possible routine. Check the source before relying on it. An empty inbox can also mean that nothing could be verified.

Snooze an item until a time before it expires, dismiss it, resolve it or provide feedback. The web app offers five minutes, 15 minutes or one hour when the item will still be valid. Use **History** to undo a snooze or dismissal. Clearing history removes dismissed, resolved, expired and withdrawn insights. It leaves source memories and independent tasks alone.

**Pause** stops checks while keeping your choices. Turning Insights off removes your insight items, source permissions and alert opt-ins. When an operator pauses delivery, you can still revoke permissions. A disconnected provider may appear under a generic grant name until it reconnects.

When you make a change in one browser tab, other tabs for the same account receive a refresh signal without item details. They request fresh data from the server. The inbox also refreshes when you return to the tab, reconnect or leave it visible for 45 seconds.

### Choose how much initiative GAIA takes

In **Insights → Settings**, each person controls their own account across devices. The server can disable a capability or set a lower maximum. A connection to GAIA alone does not authorize background checks.

| Choice | What happens |
| --- | --- |
| Pause checks | Stop checks and delivery. Keep existing history and permissions. |
| Preview only | Evaluate selected sources privately. Hide cards, actions, date questions and delivery until preview ends. Existing approved tasks continue independently. |
| Daily alert limit | Start at 3. Set zero for inbox only. Voice and notifications share the allowance. |
| Daily model requests | Start at 10. Set zero for deterministic checks only. This does not cap ordinary chats or other GAIA subsystems. |
| Wait until I’m free | With this opt-in, hold interruptions during active GAIA calls, busy periods on selected calendars and recent busy signals from selected devices. A voice offer checks for *other* active calls. A failed availability check defers delivery. |
| Pause alerts | Use a temporary focus period. GAIA continues checking and filling the inbox. Quiet hours still apply after the pause. |
| Reflect on my feedback | With feedback adaptation and Adaptive Identity selected, allow new explicit feedback on an eligible learned-memory item to support a journal reflection. The original conversation must also qualify for identity learning. |

After a hold, checks reconsider current, unread items. An expired deadline does not trigger a late reminder. A missed briefing window does not cause an immediate interrupt. Use **Since my last visit** to catch up or **Why was GAIA quiet?** to check the current delivery constraints.

For feedback reflections, both conversation learning and identity learning must be on for the corresponding GAIA or named Assistant. The journal uses the original evidence, project and identity. Undo removes the automatic reflection while it is still unedited. Review, retire or forget retained entries in **GAIA Identity**. Disabling future reflection leaves previously accepted entries intact. Feedback never grants a permission. Negative ranking adjustments fade and apply only while the supporting decision remains accessible. An urgent item stays ahead of ordinary updates.

## Discuss an item in a chat

Choose **Discuss with GAIA** on an active item. Check the proposed question and quoted summary before sharing. The draft omits the list of evidence. Discussions use a new regular chat in the original destination, even when your usual default is Fresh. Cancel the review to leave your chats unchanged. If the item changed or its destination is unavailable, refresh the inbox.

| Client | When the new chat starts |
| --- | --- |
| Web | Review or edit the text, then choose **Open new chat**. The draft stays in the composer until you select **Send**. |
| Windows | Choose **Open draft**. Edit it in the composer. Sending starts the chat. |
| Android | Edit the message, then choose **Send in new chat**. |
| iPhone and iPad | Confirm **Use a new regular chat**, review the message and select **Send**. |

Normal chat history, model selection, tools and access rules apply after you send. The history can include the message even if the original insight is later withdrawn. Background memory and identity learning skip messages containing the standard Insights quotation marker to avoid counting GAIA's own suggestion as a new observation. Removing the marker makes the message ordinary user input. Explicitly approved action Runs have their own review and chat behavior.

## Catch up across devices

Open **Since my last visit** to see new or changed insights in the selected destination. The first review starts with current items. Time-sensitive updates come first, followed by other items for review and suggestions. Snoozed items wait until they are due. You can open evidence or take an action as usual. Item details show up to 25 revisions with a reason and time. They do not preserve earlier private text.

Choose **Mark updates reviewed** when you finish the displayed page. GAIA remembers the review for your account and destination across devices. Opening the screen alone leaves the review unchanged. Reviewed items keep their read status and stay in the inbox. If another device changes an item or reviews the same page first, reload to check the latest updates. A material change can bring an item back.

## Goals and learning

Open **Insights → Goals & learning**. Select Personal, a project or an assistant. Goals and feedback are private to this destination. The four switches apply across your account and start off. A deployment restriction always takes precedence.

| Option | What changes |
| --- | --- |
| Group updates | Group current unread items by goal or topic. Urgent items appear first. After a hold, up to five eligible routine updates can share one generic notification. The normal channel, timing and budget rules still apply. Marking updates reviewed suppresses those versions across devices, including voice offers. |
| Remember feedback | Requires personalization. Keep a bounded record of explicit feedback after the original item expires. Fewer and inaccurate fade over seven days. Wrong timing has a shorter effect. Ranking applies only to the same category, primary source and destination. You can remove individual signals or reset the destination. |
| Background investigations | Requires investigation permission. Cross-check related evidence in the same destination and verify active tracking steps. A failing GitHub check can be compared with up to 100 changed files and 50 annotations. GAIA indicates uncertainty, suggests a next check and omits raw diagnostic messages. It never edits repositories or installs packages. |
| Review my feedback | Requires personalization, learned memory, Adaptive Identity and **Reflect on my feedback**. On a scheduled sweep, GAIA can review feedback given after you opt in. A summary requires two or more still-eligible, unedited journal reflections for the same topic and feedback type. Undo, retirement and loss of access can remove a summary. |

The review runs at most once per day while reviewed signals remain available. It describes patterns in your explicit feedback. Resolving an item alone does not prove it was useful. A review never creates a permission, new personality rule or extra journal entry. Turning off review removes the review history. You can still manage the original journal entries in GAIA Identity.

### Track a goal

Use **New goal**, enter a title and add one milestone per line. Check manual steps yourself. GAIA can associate current items with an active goal when the title or an unfinished step has at least two distinct significant terms and they all occur in the item's summary or primary evidence. This association can raise its priority. It cannot mark a step done. You decide when to complete or reopen the goal.

For automatic verification, enable background investigations and the dependency topic. Select the relevant GitHub repositories in Settings. Each of the following lines uses a reserved format.

```text
pr owner/framework#123
release owner/framework v1.2.3
npm @scope/package@1.2.3
consumer owner/app @scope/package@1.2.3
```

1. A pull request clears the step when merged. Successful checks and review alone leave it open.
2. A release needs a published GitHub release matching the tag. Creating a tag or saving a draft is insufficient.
3. The npm step sends **only a public package name and version** to the public npm registry without credentials. Never enter a private package on this line. GAIA checks matching publication metadata, integrity information and the tarball origin. It does not download the package.
4. The consumer step checks direct declarations in the root `package.json` on the repository's default branch. Ranges and mismatched pins need review. It cannot establish workspace coverage, lockfile resolution, installation or compatibility.

Checks can run in parallel. The suggested next step always stops at the first incomplete milestone. A missing grant, provider timeout or incomplete result leaves the check unverified. Paused and completed goals stop checking. Limits are 10 steps per goal, 12 goals and 12 active automated checks per destination, 100 goals and 48 active automated checks across the account.

Pause Insights to keep goals while stopping checks. Turning Insights off clears goals and learning controls. Removing access to a project or assistant removes its goals. Deleting a goal leaves existing tasks alone.

## Check why GAIA stayed quiet

Open **Why was GAIA quiet?** to inspect the current alert rules. GAIA checks access, deployment switches, channels, local quiet hours, recent reservations, snoozes and eligibility. A reason with a count applies to that many items. Other reasons apply across the destination. Project and assistant updates stay in their own inbox. An eligible item can still require an active call, a running worker or device permission.

Try changing the hours, channel or daily limit in the preview. Both columns use the same check time and evidence. Equal start and end times disable quiet hours in that preview. Previewing neither saves preferences nor sends an alert. Use **Settings** to make a lasting change. This is a current explanation. It cannot establish what a device received yesterday. For a delayed source or stopped worker, check **Settings → Background activity**.

With activity access, GAIA checks for active reminders matching the complete commitment and Watchers linked to the same commitment. A match due within the evidence window suppresses a duplicate alert while keeping the item available. A failed activity check holds the alert until coverage can be checked. Different phrasing alone cannot reliably establish that two plans refer to the same task.

## What GAIA may use

| Source | What it can contribute |
| --- | --- |
| [Memory](./memory.md) | Saved and learned memory require separate grants. Learned memory also requires background learning. Examples include commitments, conflicting descriptions and repeated activities. |
| [Conversation recall](../using-gaia/conversation-recall.mdx) | An approved investigation can search for up to three matching excerpts in the current destination. Enable both recall access and investigations. |
| [Adaptive Identity](./adaptive-identity.md) | An eligible assistant lesson can suggest an approach. It keeps its original attribution. |
| Tasks and Watchers | Failed scheduled tasks or Watchers needing attention. |
| Connected services | A selected GitHub repository can verify an explicit pull request reference. Google or Microsoft mail can check a follow-up naming a specific thread ID. A selected calendar can surface accepted meetings in the next day. Linked file metadata requires its own grant. |
| Connected devices | Selected event streams can report recent errors or sustained capacity thresholds. A capacity alert requires an observed recovery baseline below 80% and uninterrupted samples. A rolling window alone cannot start a second incident. This access grants no device commands or media access. |

**Personal**, each project and each named assistant have separate views. Grant the source and each relevant destination. A conversation with a named assistant in a project requires both selections. Fresh conversations and calls are excluded. Calendar and device observations stay in the personal view. A repository or mail thread can appear in a scoped view through a matching commitment there.

GAIA rechecks evidence when displaying an item. Editing a memory, withdrawing access or switching the source chat to Fresh can make the item disappear. Fix an incorrect memory at its source to correct future checks.

### What counts as evidence

- A clock time without a day cannot establish an alert date. Say “by 3 PM tomorrow” and make sure the original time zone is available. The usual review window includes today and tomorrow. An ambiguous daylight-saving time stays unscheduled.
- A conflict about a setting or amount requires two recent independent statements. GAIA skips corrections, incompatible units and unrecognized comparisons. A linked reminder can also conflict with a later explicit schedule change.
- A possible routine needs three comparable reports from different conversations at least 24 hours apart. GAIA checks the order of recognized steps and offers a draft. A procedure with its own recorded success check can also qualify separately.
- Three independent scheduled Watcher failures may be worth reviewing. A retry cannot establish a pattern. GAIA reports a common cause only when all three checks share the same recognized reason and Watcher revision.
- An explicit preference for meeting briefs can add a preparation suggestion to an upcoming verified calendar item. This requires personalization, learned-memory access, recommendations and the calendar grant. It creates no extra alert.

General context uses the newest 300 records per memory source. On larger sources, GAIA also pages through indexed open learned commitments and potential first-person pledges in saved memory. The database updates these indexes as the source rows change. Reads use the same owner, time, project, assistant, Fresh and grant checks. The extra pass does not turn on historical imports. A source may still report incomplete general context. **Background activity** distinguishes unavailable, incomplete and blocked reads. One failed source leaves healthy sources available. A partial scan cannot prove that older history is empty.

### Linked accounts and dependency checks

Once Insights is enabled, return to **Sources and access** and select each eligible repository, mailbox, calendar, linked document source or device. Only supported adapters appear. An unavailable grant can be removed without reconnecting. The owner can revoke a grant independently of signing out from the integration. A single account can select up to 100 sources, including projects and assistants.

For a commitment that explicitly names a blocking pull request, GAIA checks the current head and available required checks, review decision and merge conflicts. Partial results and changed heads cannot establish readiness. A verified merge establishes that the PR merged. It cannot establish that packages were published or downstream applications were upgraded. Signed GitHub events can prompt a fresh check for an exact opted-in repository. Periodic checks cover missed hints.

## Review earlier commitments

New access normally starts at the time of the grant. Open **History**, choose the destination and select **Review past commitments** to look back up to 30 days. GAIA checks the most recent saved and learned memories within the scan limits. Only eligible commitments that are still within their review window appear. Missing time-zone information can prevent a dated statement from qualifying. Review up to 50 entries at once. Nothing starts selected.

The latest preview replaces earlier previews for the account and expires in five minutes. Confirming adds the chosen items to the inbox on the next check. It does not schedule alerts, include them in briefings or authorize further actions. These are earlier statements whose completion still needs verification. Resolve or dismiss them from the inbox. Changes to the evidence or withdrawal of its source remove access.

The worker stores a digest of the exact statement, evidence and destination. It checks the digest, owner, grants, revision and expiration again before using a historical item. Removing the grant or disabling Insights clears those permissions. Other open work, including old messages, mail and external events, is never bulk imported.

## Search an item's supporting conversations

Choose **Conversation recall** and **Allow investigation previews**. Open an item, select **Investigate** and review the preview. Each search needs a new confirmation. GAIA looks for up to three short excerpts from eligible owner messages in the same project and assistant context. It excludes Fresh chats, checks the source again and ignores messages before the recall grant. A journal entry in Adaptive Identity is unnecessary.

**Use semantic search for investigations** is an additional opt-in. Subject terms from the first 180 characters of the item summary may go to the configured embedding provider. One confirmed query reserves a model request. If semantic search is off, unavailable or over budget, keyword search remains available. Conversation indexing has separate permissions and configuration. See [conversation recall](../using-gaia/conversation-recall.mdx). Related wording alone cannot authorize an action.

## Finalized voice evidence

A provider may split a spoken sentence into two final caller entries. GAIA can recover a direct, dated promise when the first ends mid-phrase and the second completes it. The entries must be consecutive, within five seconds, in the same authorized conversation and voice session. The inbox cites both messages. A new grant between the entries prevents the combined item from appearing. A pause, another speaker, a second session or a conditional promise can prevent recovery. A one-time request for a brief reply does not establish a lasting preference.

## How dates work

GAIA can recognize a direct first-person commitment or an explicit personal appointment with *today*, *tonight*, *this afternoon*, *tomorrow*, an ISO calendar date or a written English date such as *13 December 2026* or *December 13, 2026*. A numeric date such as *03/25/2027* is accepted when its month and day cannot be confused. For *03/04/2027*, spell out the month or use an ISO date. A time without a day cannot trigger an interruption. A date without a clock time is a day for review. GAIA does not assume midnight. An explicitly timed commitment can become time-sensitive in the final half hour. For example, “I will submit the report by 3 PM tomorrow” uses the Insights time zone in effect when you made that statement. An explicit UTC time uses UTC.

Changing the time zone for future briefings leaves existing commitments anchored to the original zone. To do that, GAIA stores up to 32 recent time-zone settings while enrolled and clears them when you turn off Insights. A missing original zone, a nonexistent or repeated local hour during a daylight-saving transition, or conflicting times prevent an automatic timed alert. Rephrase a commitment with an unambiguous date and time to clarify it. For exact delivery, use a scheduled task.

### Ask about missing dates

In **Insights → Settings**, select **Learned memory** and **Commitments**, then turn on **Ask about missing dates**. Save the change and start a new call if you are using voice. The switch defaults to off. The deployment must enable memory consolidation and visible Insights, and the owner must allow learning from conversations. Project and assistant access still apply. Fresh chats and calls are excluded.

For example, say “I will send the report at 5 PM.” GAIA can ask “Which day do you mean?” in that same conversation. Reply “Tomorrow.” An eligible inbox item links to both of your messages. Answering does not schedule a reminder, start a new chat or grant alert access. You can ignore the question.

The initial implementation recognizes clear English commitments and clocks. Reply directly within ten minutes with *today*, *tomorrow* or a complete date such as *2026-12-15* or *15 December 2026*. Relative days use the time of the reply in the original Insights time zone, or UTC for an explicitly UTC commitment. A changed local zone, an ambiguous daylight-saving transition, a stale reply or an unrelated turn can prevent a match. A confirmed future day enters the usual review window. No day is inferred from a clock alone.

The active chat or call model asks the question. Voice requires a connection that supports conversation instructions and final caller transcripts. GAIA checks the learned commitment, the intervening question and the immediate reply in the same conversation and call. A short assistant acknowledgment may arrive out of order. Only the two owner messages can supply the date and time. Model wording, transcript errors and an unrecognized commitment can leave the question unresolved.

Turning the switch off or removing a prerequisite withdraws insights that depend on the answer. Re-enabling starts a new permission period. The original messages and learned memories have their own deletion controls. Older servers omit the preference, and clients hide the switch until the server supports it.

## Delivery and action review

The briefing shows up to five current items. Scheduled delivery uses a 15-minute window in your chosen time zone. Only personal items qualify for interruptions. Minimal uses briefings, balanced adds time-sensitive alerts and proactive can include additional supported items. Custom uses your selected categories and the time-sensitive rule. Voice is a separate opt-in. Supported active calls can offer a generic update during a quiet turn. Other routes leave the item in the inbox. OS notification settings also apply.

Review the preview before confirming. A changed item or expired preview requires another review. A private draft stays in the review flow. A model-assisted checklist can start a separate [Run](./runs.md) in a new Fresh chat for eligible verified personal evidence. It requires model access and investigations. The preview names the model and data to be shared. The Run has no tools or additional agents, a one-request budget and a one-minute deadline. The chat remains in history. If the outcome is uncertain, check activity and your chats before trying again.

Automatic checklists and read-only evidence reports have separate grants. Each applies to one exact insight for up to 24 hours and allows four local refreshes at least six hours apart. Reports summarize the authorized records and their ages. Neither grant uses a model or writes to a connected service. Revoke either on the item. A change to the item revision, evidence or owner preferences ends the permission.

With learning, investigations, model access and the relevant tools enabled, an open learned commitment can start a reminder or Watcher review. A verified learned procedure can become an editable workflow draft. Confirm the preview, then open the new regular chat in the same destination to approve the exact operation. Normal chat context applies. The Run reserves two model requests and cannot publish a workflow. The reminder goes to that chat at the reviewed time. Watchers check every six hours and notify once if the commitment remains open after a day. Manage created resources separately in Tasks, Watchers or Workflows. Named assistants and imported history are excluded.

### Choose a reminder time

When GAIA knows an exact deadline, choose the deadline, 15 minutes before it, one hour before it, 9 AM on the same day in your Insights time zone, or a custom time. Without a confirmed instant, choose one hour from now or a custom time. Custom times are submitted with an explicit offset. The server rejects past times, times over 365 days away and times later than a known deadline. Check the timestamp before approval. The selected instant is bound to the preview and rechecked before creation.

A clear change in another eligible chat can update a unique, unpinned open learned commitment. For example, “I will send the observatory report today at 4 PM”, then “I rescheduled sending the observatory report to tomorrow at 5 PM”, then “I cancelled sending the observatory report”. Ambiguous matches cannot authorize a change.

**A separately approved reminder keeps its original time.** With Learned memory, Tasks and Watchers, commitments and conflicts enabled, Insights can flag a still-active reminder for review after a reschedule or cancellation. Both conversations must remain eligible. Adjust or cancel the reminder in **Tasks**. Once the reminder has been edited, completed or cancelled, GAIA stops showing the old conflict.

A failed response after dispatch does not authorize a retry. GAIA checks the exact authorized creation record and leaves unverified outcomes for review.

## Operator configuration

Apply database migrations and use the same configuration on the API and scheduler. In a deployment using the backend config template, the following enables a visible inbox while keeping actions and interruptions off.

```dotenv
PROACTIVE_INTELLIGENCE_ENABLED=true
PROACTIVE_INTELLIGENCE_SHADOW=false
PROACTIVE_INTELLIGENCE_ACTIONS_ENABLED=false
PROACTIVE_INTELLIGENCE_DELIVERY_ENABLED=false
```

Owners still start with Insights off and no granted sources.

### Choose the model and limit usage

Use the top-level `proactiveIntelligence` section in `apps/backend/config.yaml`. For a local override, merge these keys into the same section in `apps/backend/config.local.yaml` and restart the API and any separate scheduler. This example enables visible Insights while keeping interruption categories off.

```yaml
proactiveIntelligence:
  enabled: true
  shadow: false
  model: openai/gpt-5.4-mini
  dailyModelLimit: 10
  interruptionCategories: none
```

Each owner still chooses sources and model access. The active conversation model handles date questions within the existing turn. Memory consolidation uses its own `memory.consolidation.model`. Neither setting changes the other.

Set `proactiveIntelligence.model` and `proactiveIntelligence.dailyModelLimit` on both the API and scheduler. The default template reads these environment variables. Use a provider and model enabled on your deployment. For example, a server with the following model configured could use

```dotenv
PROACTIVE_INTELLIGENCE_MODEL=openai/gpt-5.4-mini
PROACTIVE_INTELLIGENCE_DAILY_MODEL_LIMIT=10
```

Leaving the model empty keeps deterministic checks available. The configured model can help order eligible items and run approved model-assisted actions. A confirmed semantic investigation uses the separately configured embedding provider. Requests share the Insights allowance. This limit counts requests per account per local day. It is not a price or token guarantee.

In **Insights → Settings**, choose whether to allow model use and lower **Daily model requests** as needed. Zero blocks Insights model requests, including semantic investigations, while preserving rule-based checks and ordinary chat. A discussion uses the chat model and normal chat budget. The separate interruption limit controls alerts. Choose inbox-only delivery to keep receiving cards silently.

### Deployment defaults

The table shows the defaults in `apps/backend/config.yaml`. Prefix each name with `PROACTIVE_INTELLIGENCE_`.

| Variable suffix | Default | Effect |
| --- | --- | --- |
| `ENABLED` | `false` | Start the scheduler host and allow account enrollment. |
| `SHADOW` | `false` | Evaluate authorized sources without showing cards, speaking, notifying or executing actions. |
| `VISIBLE_CATEGORIES` | `all` | Limit which categories can appear in the inbox. Other authorized categories are evaluated in shadow. |
| `INTERRUPTION_CATEGORIES` | `commitment` | Limit which visible categories may prompt notifications or speech, including scheduled briefing alerts. |
| `MEMORY_ENABLED` | `true` | Offer saved and learned memory sources. |
| `PERSONALIZATION_ENABLED` | `true` | Allow feedback ranking, model-assisted prioritization, identity lessons and new feedback reflections with the corresponding owner permissions. Disabling this takes effect on existing settings. Undo remains available. |
| `DELIVERY_ENABLED` | `true` | Master switch for notifications and voice. Turning it off suppresses both channels. |
| `NOTIFICATIONS_ENABLED` | `true` | Allow opted-in Insights push notifications and in-app alerts. |
| `VOICE_ENABLED` | `true` | Allow opted-in voice offers during eligible calls. |
| `ACTIONS_ENABLED` | `false` | Allow preview and confirmation of supported actions. |
| `GITHUB_ENABLED`, `CALENDAR_ENABLED`, `MAIL_ENABLED`, `DEVICE_ENABLED` | `true` each | Offer connected sources with the necessary account, integration and resource permissions. |
| `MODEL` | Empty | Select an optional model for ordering eligible items and approved checklist Runs. |
| `DAILY_MODEL_LIMIT` | `100` | Cap model requests per account per local day. |
| `DAILY_NOTIFICATION_LIMIT` | `25` | Cap interruptions across channels. The lower of this and the owner limit applies. |
| `RECONCILE_INTERVAL_MS` | `60000` | Delay between periodic account checks in milliseconds. |

The operator chooses the model, total per-account ceilings and allowed features. To prevent use of a connector throughout the deployment, set its switch to `false`. A forced server preview (`SHADOW=true`) takes precedence over a personal choice. Keep it explicit when upgrading a silent pilot. Review operator limits and allowed interruption categories before enabling the new template.

The scheduler runs inline unless Redis is enabled and the default queue provider is BullMQ. With both enabled, run the existing dedicated scheduler worker alongside the API. For a built source checkout, use `yarn workspace @gaia-framework/backend worker:scheduler`. Model-assisted Runs also need the normal Run execution infrastructure. Memory changes can request an earlier check. SQL leases coordinate workers and periodic sweeps recover missed requests. The worker heartbeat and oldest due time describe scheduling health. Individual provider reads can still fail.

For Helm, supply these values to the API and scheduler through the shared `envSecretName` or append them to the existing `extraEnv` list. Helm replaces arrays during an override. Keep all existing entries when adding flags. Run the supplied SQL migrations before enabling the worker. Set `PROACTIVE_INTELLIGENCE_ENABLED=false` on all roles to stop evaluation during a rollback.

### Roll out or pause delivery

Category lists accept `all`, `none` or a comma-separated list of `commitment`, `dependency`, `meeting`, `follow_up`, `failure`, `trend`, `automation`, `conflict`, `device` and `recommendation`. Unknown names fail configuration validation. The global shadow switch takes priority. Only commitments are eligible for interruptions in the stock template. Each owner must first enable Insights, grant a source and allow a delivery channel. Explicit overrides in existing deployments still apply.

For example, set `PROACTIVE_INTELLIGENCE_VISIBLE_CATEGORIES=commitment,meeting` with shadow off to show just those two categories. When testing alerts on a disposable account, set `PROACTIVE_INTELLIGENCE_INTERRUPTION_CATEGORIES=commitment`. Meetings remain in the inbox. Only time-sensitive commitments can trigger a voice offer. Suggestions and historical imports always stay quiet. None of these switches grants access on behalf of an owner.

Start with the inbox only. Before enabling delivery, check a synthetic account in each time zone you support. Confirm a Fresh conversation stays silent and a revoked event disappears. If one delivery channel needs maintenance, set `PROACTIVE_INTELLIGENCE_VOICE_ENABLED=false` or `PROACTIVE_INTELLIGENCE_NOTIFICATIONS_ENABLED=false` on the API and scheduler, then restart those roles. The channel switches preserve owner preferences. They do not cancel notifications already handed to the OS. Scheduled tasks and Watchers have their own delivery policies.

To suspend new initiatives, set `PROACTIVE_INTELLIGENCE_ACTIONS_ENABLED=false`. Inspect any existing Runs, pending approvals and created resources separately. Keep the additive migrations in place. Before resuming, check the scheduler heartbeat and queue lag, confirm provider access and review any uncertain action results. Replaying a confirmation can return a conflict.

## Check a deployment

- **Settings → Background activity** shows the last completed sweep, pending work, expired leases, reserved model requests and interruptions over the last 24 hours. The counts include reservations even if an attempt failed. Individual checks report the latest result and any retry time for attempted, authorized sources. A placeholder after changing permissions is normal until the next sweep.
- A healthy scheduler can coexist with a provider outage. Check each provider separately. Reconnect or restore access for a blocked source. Respect the reported retry window for throttled sources. Incomplete results cannot establish that an external item disappeared.
- For GitHub, **Authorize GitHub App** discovers installations and **Connect personal account** uses the separate OAuth client. The GitHub App uses `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_OAUTH_REDIRECT_URI` ending in `/api/v1/integrations/github/app/callback`. The personal client uses `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_REDIRECT_URI` ending in `/api/v1/integrations/github/oauth/callback`. Each registration needs its own callback for the active host. Link an installation and grant the specific repository in Insights. Only explicit dependencies and events after consent qualify.
- Linked operations need `INSIGHTS_TOOL_ENABLED=true`, the corresponding resource tool, an approved model and sufficient budget. Set `tools.capabilities.scheduledTasks.enabled` for reminders, `WATCHERS_TOOL_ENABLED` for Watchers or `WORKFLOWS_TOOL_ENABLED` for drafts. Keep ordinary Run authorization in place. A preview does not approve a write.

The worker emits `insights_queue_lag_ms`, `insights_sweep_ms` and `insights_due_batch_size`. Compare these with `insights_sweep_accounts_total` by result. `insights_dispatch_total` records a handoff to the notification service. Only a device test can confirm OS receipt. Monitor `insights_suppressed_total` for duplicate or over-budget dispatches. The per-account diagnostics include reservation counts for investigations and actions as well as ranking.

## API and chat tools

Use a signed-in owner session at `/api/v1/me/insights`. API keys and service actors cannot manage the inbox. Paths below are relative to that resource.

| Operation | Contract |
| --- | --- |
| Goals and learning | When `GET /status` returns `continuityEnabled: true`, use `GET /continuity` for the selected destination. Send `POST /continuity` with optional `projectId` and `assistantId`, the returned `revision` and a `settings`, `save_goal`, `delete_goal` or `reset` action. The revision is shared with preferences. On 409 reload both before applying an edit. |
| Check availability | `GET /status` returns deployment mode, heartbeat status, oldest due time, server time and model and action availability. `notificationsEnabled` and `voiceEnabled` report effective deployment switches. Each channel also requires owner consent and client support. Older servers may return 404. |
| Review changes | When `GET /status` returns `reviewEnabled: true`, request `GET /catch-up` with optional `projectId` and `assistantId`. Send those same fields and the exact non-null `checkpoint` to `POST /catch-up/acknowledge` after explicit review. Refetch for the next page of up to 30 or on 409. |
| Explain alerts | `POST /quiet` takes the same destination and an optional `preview` object with any of `level`, `quietStart`, `quietEnd`, `dailyLimit`, `toast`, `push` and `voice`. Compare `eligible` and `reasons` with the returned preview. A count of zero denotes a general rule. |
| Diagnose | `GET /diagnostics` returns the signed-in owner's recent scheduler, source and budget information. |
| Import | `POST /history/preview` takes the settings `revision` and optional `projectId` and `assistantId`. Submit the same values with `previewId` and selected `ids` to `POST /history/import` once. A 409 requires a new review. |
| Configure | `GET /sources` returns eligible source IDs. For destination navigation use `GET /sources?destinationsOnly=true` to avoid requesting connected provider catalogs. Read `GET /preferences`, then `PATCH /preferences` with the current `revision` and intended changes. When status exposes `modelRequestCeiling`, the optional integer `dailyModelLimit` can lower the server maximum. Omit it to keep the existing choice. Use `dailyLimit` up to `notificationCeiling` for alerts. Optional account fields include `shadow`, `respectAvailability`, `focusUntil` (ISO instant or null), and `reflectOnFeedback`. Status returns effective `shadow` and forced `serverShadow` separately. |
| Browse | `GET /` and `GET /briefing` accept `projectId` and `assistantId`. The inbox also supports `history=true`, `limit` and `after`. Use `GET /{id}` for detail and `GET /{id}/evidence` for supporting records. |
| Update | `POST /refresh` requests a check. `POST /{id}/feedback` includes the revision, action and a future `until` for snooze. `DELETE /history` clears past items. |
| Review | `POST /{id}/actions/preview` accepts the current revision and an offered action. After explicit confirmation, send `previewId` and the same revision to `POST /{id}/actions` once. Refresh on 409. |
| Offer voice | `POST /voice` takes an active `conversationId` and `sessionId`. A null announcement means stay silent. |

The separate flag `INSIGHTS_TOOL_ENABLED` defaults to `false`. Enabling the `insights` capability allows eligible chats to use `list_insights`, `get_insight_briefing`, `show_insight`, `record_insight_feedback` and `preview_insight_action` subject to tool selection and policy. Feedback requires approval. The owner confirms actions in Insights. The chat tools cannot grant standing permission or execute a preview.

If status contains `timedReminders: true`, a `create_reminder` preview can include `reminderTiming` set to `deadline`, `before_15m`, `before_1h`, `morning`, `custom` or `in_1h`. Only custom timing takes `remindAt`. Only use deadline-relative values when the card supplies `confirmedDueAt`. Always render the returned preview and request approval separately.

### Synchronization and storage

Include an `insight` cursor in the authenticated user session subscription to receive version 1 `insight.changed` events. The reason is one of `items`, `preferences`, `review` or `withdrawal`. Treat these as refetch hints. Never use replay to issue another toast or speech offer. Refresh on foreground and reconnect as a fallback. Older clients can omit this family. A saved-memory change requests a sweep, and periodic SQL reconciliation covers missed hints and sources without event support.

Run the Insights migrations on the shared database before starting API and scheduler processes. `insight_visits` holds the server review timestamp per owner and destination. `insight_items.reviewedDigest` tracks which decision was reviewed. `insight_dependencies` indexes opaque evidence bindings and `insight_revisions` retains bounded change metadata. Revoking source or category access purges affected decisions and resets visit timestamps. Unindexed items from earlier builds are conservatively cleared on revocation. A review is bound to the owner, destination, settings revision, previous visit and the exact rows shown.

The continuity migration adds owner-authored goals and opt-ins to `insight_accounts.continuity`. The `insight_learning` table stores up to 128 scoped feedback records per account with separate ranking and review consent. It holds references, categories, reasons and timestamps. It omits conversation text, diagnostic logs and provider tokens. Expired records no longer contribute and the scheduler removes them even for paused owners. Deleting a decision cascades to its feedback record. Rollback removes both additions, so preserve the database before downgrading.

### Read an inbox with the SDK

The browser and Node clients expose `client.insights`. Use `catchUp(scope)`, `acknowledge({ ...scope, checkpoint })` and `quiet({ ...scope, preview })` for the two review views. Use an authenticated owner session. A missing status route on an older deployment means the feature is unavailable. Handle access changes by refetching the item before displaying its evidence. Do not cache private excerpts across accounts or destinations.

```ts
const status = await client.insights.status();
if (status.available && !status.shadow) {
  const preferences = await client.insights.preferences();
  if (preferences.enabled && !preferences.paused) {
    const page = await client.insights.list({ limit: 10 });
    const first = page.items[0];
    if (first) {
      const { evidence } = await client.insights.evidence(first.id);
      // Render the evidence in the owner's private view.
    }
  }
}
```

For a project or named assistant, pass the corresponding `projectId` or `assistantId` to `list`. Send both for a named assistant inside a project. When the owner asks for more, pass the same destination and `after: page.nextCursor` if that cursor is present. For a selected action, call `preview` with the item ID, action and revision. Show the returned description and wait for explicit confirmation before calling `confirm`. If the server reports a conflict, discard the preview and fetch the current item.
